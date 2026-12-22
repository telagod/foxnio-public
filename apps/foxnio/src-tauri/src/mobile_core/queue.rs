// The WebView can retry the same send after it loses a receipt. Persist a queued
// input before acknowledging it. Its native user entry consumes it by ID, so a
// restart between a file write and a stream event cannot deliver it twice.
use super::storage::{now_epoch_ms, EmbeddedStorage};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    pub id: String,
    mode: String,
    message: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    images: Vec<Value>,
    created_at: i64,
}

impl Prompt {
    pub fn parse(body: &Value) -> Result<Self, String> {
        let command = body["type"].as_str().unwrap_or("prompt");
        let mode = match command {
            "outbox_add" => body["mode"].as_str().ok_or("mode is required")?,
            "steer" | "abort_and_prompt" => "steer",
            "follow_up" => "followUp",
            _ => "prompt",
        };
        if !matches!(mode, "prompt" | "steer" | "followUp") {
            return Err("mode must be prompt, steer or followUp".into());
        }
        let id = if command == "outbox_add" {
            body["id"].as_str().ok_or("id is required")?.to_string()
        } else {
            body["clientMessageId"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| Uuid::new_v4().to_string())
        };
        if id.is_empty()
            || id.len() > 64
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err("Invalid client message id".into());
        }
        if body
            .get("uploads")
            .is_some_and(|v| !v.as_array().is_some_and(Vec::is_empty))
        {
            return Err("File uploads require a connected Foxnio server".into());
        }
        let message = body["message"].as_str().ok_or("message is required")?;
        let images = match body.get("images") {
            None => Vec::new(),
            Some(v) => {
                let items = v.as_array().ok_or("images must be an array")?;
                if items.len() > 10 {
                    return Err("A message can include at most 10 images".into());
                }
                let mut size = 0;
                for image in items {
                    if image["type"] != "image"
                        || !matches!(
                            image["mimeType"].as_str(),
                            Some("image/png" | "image/jpeg" | "image/webp" | "image/gif")
                        )
                    {
                        return Err("Unsupported image format".into());
                    }
                    let data = image["data"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .ok_or("Missing image data")?;
                    size += STANDARD
                        .decode(data)
                        .map_err(|_| "Invalid image data")?
                        .len();
                    if size > 5 * 1024 * 1024 {
                        return Err("Attached images must total 5 MB or less".into());
                    }
                }
                items.clone()
            }
        };
        if message.trim().is_empty() && images.is_empty() {
            return Err("message is required".into());
        }
        Ok(Self {
            id,
            mode: mode.to_string(),
            message: message.to_string(),
            images,
            created_at: now_epoch_ms(),
        })
    }

    fn label(&self) -> &str {
        if self.message.trim().is_empty() {
            "[Image]"
        } else {
            &self.message
        }
    }

    fn queue(&self) -> &'static str {
        if self.mode == "steer" {
            "steering"
        } else {
            "followUp"
        }
    }

    pub fn receipt(&self, session_id: &str, removed: bool) -> Value {
        json!({ "entry": {
            "id": self.id, "sessionId": session_id, "mode": self.mode, "message": "",
            "createdAt": self.created_at, "state": "delivered",
            "settlement": if removed { "none" } else { "native" },
        }})
    }

    pub fn user_message(&self) -> Value {
        let mut content = Vec::new();
        if !self.message.trim().is_empty() {
            content.push(json!({ "type": "text", "text": self.message }));
        }
        content.extend_from_slice(&self.images);
        json!({
            "role": "user", "content": content, "timestamp": now_epoch_ms(),
            "clientMessageId": self.id,
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Change {
    Add(Prompt),
    Promote(String),
    Remove(Vec<String>),
}

#[derive(Default)]
pub struct MessageQueue {
    pending: VecDeque<Prompt>,
    // Includes removed inputs so a late browser retry cannot re-queue one.
    accepted: HashSet<String>,
    removed: HashSet<String>,
}

impl MessageQueue {
    pub fn from_entries(entries: &[Value]) -> Result<Self, String> {
        let mut queue = Self::default();
        for entry in entries {
            if entry["type"] == "message" && entry["message"]["role"] == "user" {
                if let Some(id) = entry["message"]["clientMessageId"]
                    .as_str()
                    .or_else(|| entry["clientMessageId"].as_str())
                {
                    queue.consumed(id);
                }
            } else if entry["type"] == "custom" && entry["customType"] == "foxnio-queue" {
                let change = Change::deserialize(&entry["data"])
                    .map_err(|e| format!("Invalid saved queue entry: {e}"))?;
                queue.apply(change);
            }
        }
        Ok(queue)
    }

    fn apply(&mut self, change: Change) {
        match change {
            Change::Add(prompt) => {
                if self.accepted.insert(prompt.id.clone()) {
                    self.pending.push_back(prompt);
                }
            }
            Change::Promote(id) => {
                if let Some(p) = self.pending.iter_mut().find(|p| p.id == id) {
                    p.mode = "steer".into();
                }
            }
            Change::Remove(ids) => {
                self.removed.extend(ids);
                self.pending.retain(|p| !self.removed.contains(&p.id));
            }
        }
    }

    fn persist(
        &mut self,
        storage: &EmbeddedStorage,
        sid: &str,
        change: Change,
    ) -> Result<(), String> {
        storage.append_entry(
            sid,
            json!({ "type": "custom", "customType": "foxnio-queue", "data": change }),
        )?;
        self.apply(change);
        Ok(())
    }

    pub fn consumed(&mut self, id: &str) {
        self.accepted.insert(id.to_string());
        self.pending.retain(|entry| entry.id != id);
    }

    pub fn contains(&self, id: &str) -> bool {
        self.accepted.contains(id)
    }

    pub fn was_removed(&self, id: &str) -> bool {
        self.removed.contains(id)
    }

    pub fn enqueue(
        &mut self,
        storage: &EmbeddedStorage,
        sid: &str,
        prompt: &Prompt,
    ) -> Result<(), String> {
        self.persist(storage, sid, Change::Add(prompt.clone()))
    }

    pub fn next(&self, steering_only: bool) -> Option<&Prompt> {
        self.pending.iter().find(|p| p.mode == "steer").or_else(|| {
            if steering_only {
                None
            } else {
                self.pending.front()
            }
        })
    }

    pub fn change(
        &mut self,
        storage: &EmbeddedStorage,
        sid: &str,
        body: &Value,
    ) -> Result<Value, String> {
        let promote = body["type"] == "promote_queued_message";
        let queue = if promote {
            "followUp"
        } else {
            body["queue"].as_str().ok_or("queue is required")?
        };
        let message = body["message"].as_str().ok_or("message is required")?;
        let entry = self
            .pending
            .iter()
            .find(|p| p.queue() == queue && p.label() == message);
        if promote {
            let Some(entry) = entry else {
                return Ok(json!({ "promoted": false }));
            };
            self.persist(storage, sid, Change::Promote(entry.id.clone()))?;
            Ok(json!({ "promoted": true }))
        } else {
            let Some(entry) = entry else {
                return Ok(json!({ "removed": false }));
            };
            let result = json!({ "removed": true, "images": entry.images });
            self.persist(storage, sid, Change::Remove(vec![entry.id.clone()]))?;
            Ok(result)
        }
    }

    pub fn restore(&mut self, storage: &EmbeddedStorage, sid: &str) -> Result<Value, String> {
        let mut restored = json!({ "steering": [], "followUp": [] });
        let mut ids = Vec::new();
        for p in &self.pending {
            restored[p.queue()]
                .as_array_mut()
                .unwrap()
                .push(json!({ "text": p.label(), "images": p.images }));
            ids.push(p.id.clone());
        }
        if !ids.is_empty() {
            self.persist(storage, sid, Change::Remove(ids))?;
        }
        Ok(restored)
    }

    pub fn snapshot(&self) -> Value {
        let mut snapshot = json!({
            "steering": [], "followUp": [],
            "clientMessageIds": { "steering": [], "followUp": [] },
        });
        for p in &self.pending {
            snapshot[p.queue()]
                .as_array_mut()
                .unwrap()
                .push(json!(p.label()));
            snapshot["clientMessageIds"][p.queue()]
                .as_array_mut()
                .unwrap()
                .push(json!(p.id));
        }
        snapshot
    }

    pub fn frame(&self) -> Value {
        let mut frame = self.snapshot();
        frame["type"] = json!("queue_update");
        frame
    }

    pub fn status(&self, ids: &Value) -> Result<Value, String> {
        let ids = ids
            .as_array()
            .filter(|ids| (1..=32).contains(&ids.len()))
            .ok_or("Expected 1 to 32 client message ids")?;
        let mut pending = Vec::new();
        let mut persisted = Vec::new();
        let mut resolved = Vec::new();
        let mut seen = HashSet::new();
        for item in ids {
            let id = item
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 128 && seen.insert(*id))
                .ok_or("Invalid client message id")?;
            if self.removed.contains(id) {
                resolved.push(id);
            } else if !self.accepted.contains(id) {
                pending.push(id);
            } else if !self.pending.iter().any(|p| p.id == id) {
                persisted.push(id);
            }
        }
        Ok(json!({
            "queuedMessages": self.snapshot(), "messages": [],
            "unresolvedClientMessageIds": pending, "persistedClientMessageIds": persisted,
            "resolvedClientMessageIds": resolved,
        }))
    }
}
