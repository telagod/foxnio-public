use super::agent::{AgentManager, LiveSession};
use super::routes::err_resp;
use super::storage::now_epoch_ms;
use super::EmbeddedOmpCore;
use axum::extract::{rejection::JsonRejection, DefaultBodyLimit, Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

// One local WebView. It sends its saved preferences at startup and reports
// visibility changes. Only the history needs to outlive the running engine.
#[derive(Default)]
pub(super) struct Device {
    prefs: Preferences,
    presence: Option<Presence>,
}

#[derive(Default, Deserialize)]
struct Preferences {
    enabled: bool,
    types: std::collections::HashMap<String, bool>,
}

#[derive(Deserialize)]
struct DeviceUpdate {
    prefs: Preferences,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Presence {
    client_id: String,
    seq: u64,
    visible: bool,
    session_id: Option<String>,
}

pub(super) fn routes() -> Router<Arc<EmbeddedOmpCore>> {
    Router::new()
        .route("/api/notifications/devices", put(set_prefs))
        .route("/api/notifications/presence", post(set_presence))
        .route(
            "/api/notifications/history",
            get(history).patch(mark_read).delete(remove),
        )
        .layer(DefaultBodyLimit::max(32 * 1024))
}

async fn set_prefs(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(update): Json<DeviceUpdate>,
) -> Json<Value> {
    core.agent.notifications.lock().unwrap().prefs = update.prefs;
    Json(json!({"subscribed": false}))
}

async fn set_presence(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(report): Json<Presence>,
) -> StatusCode {
    let mut device = core.agent.notifications.lock().unwrap();
    if device
        .presence
        .as_ref()
        .is_none_or(|p| p.client_id != report.client_id || p.seq < report.seq)
    {
        device.presence = Some(report);
    }
    StatusCode::NO_CONTENT
}

fn history_error(error: String) -> Response {
    err_resp(
        StatusCode::INTERNAL_SERVER_ERROR,
        "notification_history_error",
        error,
    )
}

async fn history(State(core): State<Arc<EmbeddedOmpCore>>) -> Result<Json<Value>, Response> {
    let entries = core.storage.notification_history().map_err(history_error)?;
    Ok(Json(json!({ "entries": entries })))
}

#[derive(Deserialize)]
struct MarkRead {
    ids: Vec<String>,
}

fn invalid_request() -> Response {
    err_resp(
        StatusCode::BAD_REQUEST,
        "invalid_history_request",
        "Invalid history request",
    )
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.encode_utf16().count() <= 256
}

async fn mark_read(
    State(core): State<Arc<EmbeddedOmpCore>>,
    body: Result<Json<MarkRead>, JsonRejection>,
) -> Result<Json<Value>, Response> {
    let Json(body) = body.map_err(|e| {
        if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
            err_resp(
                e.status(),
                "request_too_large",
                "History request is too large",
            )
        } else {
            invalid_request()
        }
    })?;
    if body.ids.len() > 100 || !body.ids.iter().all(|id| valid_id(id)) {
        return Err(invalid_request());
    }
    core.storage
        .update_notifications(|entries| {
            let mut changed = false;
            for entry in entries {
                if entry["read"] == false && body.ids.iter().any(|id| entry["id"] == *id) {
                    entry["read"] = json!(true);
                    changed = true;
                }
            }
            changed
        })
        .map_err(history_error)?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
struct Removal {
    id: Option<String>,
    all: Option<String>,
}

async fn remove(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Query(query): Query<Removal>,
) -> Result<Json<Value>, Response> {
    let id = match (query.id, query.all.as_deref()) {
        (None, Some("1")) => None,
        (Some(id), _) if valid_id(&id) => Some(id),
        _ => return Err(invalid_request()),
    };
    core.storage
        .update_notifications(|entries| {
            let before = entries.len();
            if let Some(id) = id {
                entries.retain(|entry| entry["id"] != id);
            } else {
                entries.clear();
            }
            before != entries.len()
        })
        .map_err(history_error)?;
    Ok(Json(json!({"ok":true})))
}

impl AgentManager {
    pub(super) fn notify(&self, live: &LiveSession, kind: &str, approval: Option<&Value>) {
        let read = {
            let device = self.notifications.lock().unwrap();
            if !device.prefs.enabled || device.prefs.types.get(kind) != Some(&true) {
                return;
            }
            device
                .presence
                .as_ref()
                .is_some_and(|p| p.visible && p.session_id.as_deref() == Some(&live.session_id))
        };
        // Keep commands, file contents, model responses and provider errors
        // inside the conversation. The notification only needs a destination.
        let id = format!("{}:{kind}", live.session_id);
        let mut event = json!({
            "type": kind, "sessionId": live.session_id, "sessionName": *live.name.lock().unwrap(),
        });
        if let Some(request) = approval {
            event["requestId"] = request["id"].clone();
            event["detail"] = request["args"][0]["compact"].clone();
        }
        if let Err(e) = self.storage.update_notifications(|entries| {
            entries.retain(|entry| entry["id"] != id);
            entries.insert(
                0,
                json!({"id":id, "at":now_epoch_ms(), "read":read, "event":event}),
            );
            entries.truncate(100);
            true
        }) {
            eprintln!("Could not save notification: {e}");
            return;
        }
        if read {
            self.events
                .emit_notification(&json!({"type":"notification-history-changed"}));
        } else {
            self.events
                .emit_notification(&json!({"type":"notification", "kind":"toast", "event":event}));
        }
    }

    pub(super) fn end_approval(&self, session_id: &str, request: &Value) {
        let request_id = &request["id"];
        self.events
            .emit_session_event(session_id, &json!({"type":"ui_end", "id":request_id}));
        let tag = format!("{session_id}:input");
        if let Err(e) = self.storage.update_notifications(|entries| {
            let Some(entry) = entries.iter_mut().find(|entry| {
                entry["id"] == tag
                    && entry["event"]["requestId"] == *request_id
                    && entry["read"] == false
            }) else {
                return false;
            };
            entry["read"] = json!(true);
            true
        }) {
            eprintln!("Could not mark approval notification read: {e}");
        }
        self.events.emit_notification(&json!({
            "type":"notification-dismiss", "tag":tag, "requestId":request_id,
        }));
    }
}
