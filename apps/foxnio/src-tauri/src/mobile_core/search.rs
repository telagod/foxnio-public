// Keep the scoring and match coordinates aligned with lib/session-search.ts.
// Search only the visible branch, never tool output, reasoning or queue records.
use super::storage::{extract_message_plain_text, LoadedSession};
use regex::Regex;
use serde_json::{json, Value};
use std::sync::LazyLock;

static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{M}\p{N}]+").unwrap());

pub struct Query {
    terms: Vec<String>,
    phrases: Vec<Regex>,
}

fn quality(term: &str, word: &str) -> u8 {
    if word == term {
        return 100;
    }
    if word.starts_with(term) {
        return 80;
    }
    if word.contains(term) {
        return 60;
    }
    let len = term.chars().count();
    if len < 5 {
        return 0;
    }
    let max = if len >= 8 { 2 } else { 1 };
    let prefix = word.char_indices().nth(len).map(|(i, _)| &word[..i]);
    let distance = if word.chars().take(len + max + 1).count().abs_diff(len) > max {
        max + 1
    } else {
        strsim::levenshtein(term, word)
    };
    let distance = match prefix {
        Some(prefix) if distance > 1 => distance.min(strsim::levenshtein(term, prefix)),
        _ => distance,
    };
    match distance {
        1 => 45,
        2 if max == 2 => 30,
        _ => 0,
    }
}

fn visible_text(message: &Value) -> Option<String> {
    matches!(message["role"].as_str(), Some("user" | "assistant"))
        .then(|| extract_message_plain_text(message))
}

impl Query {
    pub fn new(raw: &str) -> Option<Self> {
        if raw.encode_utf16().count() > 500 {
            return None;
        }
        let mut terms = Vec::new();
        let mut phrases = Vec::new();
        for (index, part) in raw.split(['"', '“', '”', '„', '«', '»']).enumerate() {
            if index % 2 == 0 {
                terms.extend(WORD.find_iter(part).map(|w| w.as_str().to_lowercase()));
            } else if !part.trim().is_empty() {
                let pattern = part
                    .split_whitespace()
                    .map(regex::escape)
                    .collect::<Vec<_>>()
                    .join(r"\s+");
                phrases.push(Regex::new(&format!("(?i){pattern}")).unwrap());
            }
        }
        Some(Self { terms, phrases })
    }

    pub fn score(&self, session: &LoadedSession) -> Option<f64> {
        if self.terms.is_empty() && self.phrases.is_empty() {
            return None;
        }
        let title = session.info.name.as_deref().unwrap_or("").to_lowercase();
        let body = session
            .context
            .messages
            .iter()
            .filter_map(visible_text)
            .collect::<Vec<_>>()
            .join("\n")
            .to_lowercase();
        let fields = [(title.as_str(), 100), (body.as_str(), 1)];
        let mut score = 0;
        for phrase in &self.phrases {
            score += 100 * fields.iter().find(|(text, _)| phrase.is_match(text))?.1;
        }
        for term in &self.terms {
            let best = fields.iter().find_map(|(text, weight)| {
                let mut best = 0;
                for word in WORD.find_iter(text) {
                    best = best.max(quality(term, word.as_str()));
                    if best == 100 {
                        break;
                    }
                }
                (best > 0).then_some(best as usize * weight)
            })?;
            score += best;
        }
        if self.terms.len() > 1 {
            let adjacent = self.terms.join(" ");
            for (text, weight) in fields {
                let mut rest = text;
                if self.terms.iter().all(|term| {
                    if let Some((_, next)) = rest.split_once(term) {
                        rest = next;
                        true
                    } else {
                        false
                    }
                }) {
                    score += weight * if text.contains(&adjacent) { 100 } else { 50 };
                    break;
                }
            }
        }
        Some(score as f64 / 100.0)
    }

    fn spans(&self, text: &str) -> Vec<(usize, usize, u8)> {
        let mut hits = Vec::new();
        for phrase in &self.phrases {
            hits.extend(phrase.find_iter(text).map(|m| (m.start(), m.end(), 100)));
        }
        for word in WORD.find_iter(text) {
            let lower = word.as_str().to_lowercase();
            let mut best = 0;
            let mut range = word.range();
            for term in &self.terms {
                let q = quality(term, &lower);
                if q <= best {
                    continue;
                }
                best = q;
                if let Some(at) = lower.find(term) {
                    let start = word.start() + at;
                    let end = start + term.len();
                    if lower.len() == word.len() && text.get(start..end).is_some() {
                        range = start..end;
                    }
                }
            }
            if best > 0 {
                hits.push((range.start, range.end, best));
            }
        }
        hits.sort_by_key(|&(start, end, _)| (start, std::cmp::Reverse(end)));
        let mut previous = 0;
        hits.retain(|&(start, end, _)| {
            if start < previous {
                return false;
            }
            previous = end;
            true
        });
        hits
    }

    pub fn matches(&self, session: &LoadedSession, limit: usize) -> Value {
        let ctx = &session.context;
        let mut hits = Vec::new();
        let mut texts = Vec::new();
        for (i, message) in ctx.messages.iter().enumerate() {
            let Some(text) = visible_text(message) else {
                continue;
            };
            let timestamp = message["timestamp"].as_i64();
            for (ordinal, (start, end, quality)) in self.spans(&text).into_iter().enumerate() {
                hits.push((quality, timestamp, i, ordinal, texts.len(), start, end));
            }
            texts.push(text);
        }
        hits.sort_by_key(|hit| std::cmp::Reverse((hit.0, hit.1)));
        let total = hits.len();
        let matches: Vec<_> = hits.into_iter().take(limit).map(|(q, timestamp, i, ordinal, index, start, end)| {
            let text = &texts[index];
            let from = text[..start].char_indices().rev().nth(15).map_or(0, |(i, _)| i);
            let to = text[end..].char_indices().nth(90).map_or(text.len(), |(i, _)| end+i);
            json!({
                "entryId": ctx.entry_ids[i], "ordinal": ordinal, "quality": q as f64 / 100.0, "timestamp": timestamp,
                "before": format!("{}{}", if from > 0 { "…" } else { "" }, text[from..start].trim_start()),
                "match": &text[start..end],
                "after": format!("{}{}", text[end..to].trim_end(), if to < text.len() { "…" } else { "" }),
            })
        }).collect();
        json!({ "matches": matches, "total": total })
    }
}
