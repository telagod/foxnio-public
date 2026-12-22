// /api/sessions/messages/search follows lib/session-message-search.ts. Unlike
// sidebar scoring, it looks at message records on every branch, newest first.
use super::{storage::extract_message_plain_text, EmbeddedOmpCore};
use axum::{
    extract::{Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    fs::File,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant, SystemTime},
};
use tokio::sync::{oneshot, Semaphore};
use uuid::Uuid;

const MIB: usize = 1024 * 1024;
const CHUNK: usize = MIB / 4;
const MAX_LINE: usize = MIB;
static WHITESPACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());

#[derive(Deserialize)]
pub(super) struct Params {
    #[serde(default)]
    q: String,
    limit: Option<String>,
    cursor: Option<String>,
}

struct Source {
    path: PathBuf,
    modified: SystemTime,
    size: u64,
}

// Cursors are opaque. File paths and byte offsets never come from the client.
// Retain just the metadata for the four most recent continuations, no text.
#[derive(Clone)]
struct Cursor {
    query: String,
    files: Arc<[Source]>,
    index: usize,
    end: u64,
    skip_line: bool,
}

pub(super) struct Search {
    pub(super) slots: Arc<Semaphore>,
    snapshots: Mutex<VecDeque<(Uuid, Instant, Cursor)>>,
}

impl Search {
    pub(super) fn new() -> Self {
        Self {
            slots: Arc::new(Semaphore::new(2)),
            snapshots: Mutex::default(),
        }
    }

    fn resume(&self, id: Uuid) -> Option<Cursor> {
        let mut saved = self.snapshots.lock().unwrap();
        saved.retain(|(_, at, _)| at.elapsed() < Duration::from_secs(300));
        saved
            .iter()
            .find(|(key, _, _)| *key == id)
            .map(|(_, _, c)| c.clone())
    }

    fn save(&self, cursor: Cursor) -> String {
        let mut saved = self.snapshots.lock().unwrap();
        let key = Uuid::new_v4();
        saved.push_front((key, Instant::now(), cursor));
        saved.truncate(4);
        key.to_string()
    }
}

fn error(status: StatusCode, code: &str, message: &str) -> Response {
    (
        status,
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"code":code,"error":message})),
    )
        .into_response()
}

pub(super) async fn get(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Query(params): Query<Params>,
) -> Response {
    let query = params.q.trim();
    let bad = |code, message| error(StatusCode::BAD_REQUEST, code, message);
    if query.is_empty() {
        return bad("query_required", "Search query is required");
    }
    if query.encode_utf16().count() > 200 {
        return bad("query_too_long", "Search query is too long (max 200)");
    }
    let raw = params.limit.as_deref().unwrap_or("20");
    let limit = match raw.parse::<usize>() {
        Ok(value @ 1..=100) if raw.len() <= 3 && !raw.starts_with('+') => value,
        _ => return bad("invalid_limit", "Expected an integer between 1 and 100"),
    };
    let cursor = if let Some(raw) = params.cursor {
        let Ok(id) = Uuid::parse_str(&raw) else {
            return bad("invalid_cursor", "Invalid search cursor");
        };
        let Some(cursor) = core.message_search.resume(id) else {
            return error(
                StatusCode::CONFLICT,
                "cursor_expired",
                "Search cursor expired, start the search again",
            );
        };
        if cursor.query != query {
            return bad("cursor_query_mismatch", "Cursor belongs to another search");
        }
        Some(cursor)
    } else {
        None
    };
    let Ok(permit) = core.message_search.slots.clone().try_acquire_owned() else {
        let mut response = error(
            StatusCode::TOO_MANY_REQUESTS,
            "search_busy",
            "Too many searches in flight",
        );
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, "1".parse().unwrap());
        return response;
    };
    let query = query.to_string();
    let (tx, rx) = oneshot::channel();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let mut cursor = cursor.unwrap_or_else(|| {
            let mut files: Vec<_> = core
                .storage
                .session_files()
                .take_while(|_| !tx.is_closed())
                .filter_map(|path| {
                    let m = path.metadata().ok()?;
                    Some(Source {
                        path,
                        modified: m.modified().ok()?,
                        size: m.len(),
                    })
                })
                .collect();
            files.sort_unstable_by(|a, b| {
                b.modified
                    .cmp(&a.modified)
                    .then_with(|| a.path.cmp(&b.path))
            });
            let end = files.first().map_or(0, |file| file.size);
            Cursor {
                query: query.clone(),
                files: files.into(),
                index: 0,
                end,
                skip_line: false,
            }
        });
        let mut page = Page {
            matcher: Regex::new(&format!("(?i){}", regex::escape(&query))).unwrap(),
            limit,
            hits: Vec::new(),
            scanned: 0,
            bytes: 0,
            skipped: 0,
            deadline: Instant::now() + Duration::from_secs(5),
        };
        while let Some(file) = cursor.files.get(cursor.index) {
            if tx.is_closed() {
                return;
            }
            if page.hits.len() == limit || page.bytes >= 64 * MIB || Instant::now() >= page.deadline
            {
                break;
            }
            if file.size > (64 * MIB) as u64 {
                page.skipped += 1;
            } else {
                page.scanned += 1;
                // A session may be archived or deleted while the listing is open.
                match page.scan(file, &mut cursor.end, &mut cursor.skip_line, &tx) {
                    Ok(()) if cursor.end != 0 => break,
                    Ok(()) => (),
                    Err(_) => page.skipped += 1,
                }
            }
            cursor.index += 1;
            cursor.end = cursor.files.get(cursor.index).map_or(0, |f| f.size);
            cursor.skip_line = false;
        }
        if tx.is_closed() {
            return;
        }
        let partial = cursor.index < cursor.files.len();
        let next = partial.then(|| core.message_search.save(cursor));
        let _ = tx.send(json!({
            "query":query, "scope":"local", "results":page.hits, "partial":partial, "cursor":next,
            "scannedFiles":page.scanned, "scannedBytes":page.bytes, "skippedFiles":page.skipped,
        }));
    });
    match rx.await {
        Ok(body) => ([(header::CACHE_CONTROL, "no-store")], Json(body)).into_response(),
        Err(_) => error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "search_failed",
            "Search failed",
        ),
    }
}

struct Page {
    matcher: Regex,
    limit: usize,
    hits: Vec<Value>,
    scanned: usize,
    bytes: usize,
    skipped: usize,
    deadline: Instant,
}

impl Page {
    fn scan(
        &mut self,
        source: &Source,
        end: &mut u64,
        skip: &mut bool,
        client: &oneshot::Sender<Value>,
    ) -> io::Result<()> {
        let mut file = File::open(&source.path)?;
        let mut line = String::new();
        BufReader::new((&file).take(MAX_LINE as u64)).read_line(&mut line)?;
        let header: Value = serde_json::from_str(&line)?;
        if header["type"] != "session" || !header["id"].is_string() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut tail = Vec::new();
        let budget = (self.bytes + 16 * MIB).min(64 * MIB);
        while *end > 0 {
            if client.is_closed() || self.bytes >= budget || Instant::now() >= self.deadline {
                // Resume at the last complete delimiter. An oversized line has
                // no buffered bytes: carry just the discard flag across pages.
                *end += tail.len() as u64;
                return Ok(());
            }
            let size = CHUNK.min(*end as usize);
            *end -= size as u64;
            file.seek(SeekFrom::Start(*end))?;
            let mut block = vec![0; size];
            file.read_exact(&mut block)?;
            self.bytes += size;
            block.append(&mut tail);
            let mut right = block.len();
            while let Some(lf) = block[..right].iter().rposition(|b| *b == b'\n') {
                if !*skip {
                    self.match_line(&block[lf + 1..right], &header);
                    if self.hits.len() == self.limit {
                        *end += (lf + 1) as u64;
                        return Ok(());
                    }
                }
                *skip = false;
                right = lf;
            }
            *skip |= right > MAX_LINE;
            if !*skip {
                block.truncate(right);
                tail = block;
            }
        }
        // The remaining prefix is the session header.
        Ok(())
    }

    fn match_line(&mut self, bytes: &[u8], header: &Value) {
        if bytes.is_empty() || bytes.len() > MAX_LINE {
            return;
        }
        let Ok(entry) = serde_json::from_slice::<Value>(bytes) else {
            return;
        };
        let msg = &entry["message"];
        if entry["type"] != "message"
            || entry["id"].as_str().is_none_or(str::is_empty)
            || !matches!(msg["role"].as_str(), Some("user" | "assistant"))
        {
            return;
        }
        let text = extract_message_plain_text(msg);
        let Some(found) = self.matcher.find(&text) else {
            return;
        };
        let before = &text[..found.start()];
        let after = &text[found.end()..];
        let prefix = before.len() - context_bytes(before.chars().rev());
        let suffix = context_bytes(after.chars());
        let mut snippet = String::new();
        if !before.is_empty() {
            snippet.push('…');
        }
        snippet.push_str(&WHITESPACE.replace_all(&before[prefix..], " "));
        let start = snippet.encode_utf16().count();
        snippet.push_str(&WHITESPACE.replace_all(found.as_str(), " "));
        let end = snippet.encode_utf16().count();
        snippet.push_str(&WHITESPACE.replace_all(&after[..suffix], " "));
        if !after.is_empty() {
            snippet.push('…');
        }
        let timestamp = entry["timestamp"]
            .as_str()
            .filter(|t| !t.is_empty())
            .map(str::to_owned)
            .or_else(|| {
                chrono::DateTime::from_timestamp_millis(msg["timestamp"].as_i64()?)
                    .map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
            })
            .unwrap_or_default();
        self.hits.push(json!({
            "sessionId":header["id"], "title":header["title"].as_str().unwrap_or(""),
            "cwd":header["cwd"].as_str().unwrap_or(""), "entryId":entry["id"],
            "timestamp":timestamp,"role":msg["role"],"snippet":snippet,"matchStart":start,"matchEnd":end
        }));
    }
}

// Web and native clients count the 80 units on either side in UTF-16.
// Stop on a character boundary if an emoji would straddle the cut.
fn context_bytes(chars: impl Iterator<Item = char>) -> usize {
    let (mut bytes, mut units) = (0, 0);
    for c in chars {
        units += c.len_utf16();
        if units > 80 {
            break;
        }
        bytes += c.len_utf8();
    }
    bytes
}
