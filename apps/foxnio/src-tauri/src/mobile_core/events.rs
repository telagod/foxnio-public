use crate::mobile_core::storage::now_epoch_ms;
use axum::body::Body;
use axum::http::{header, StatusCode};
use axum::response::Response;
use bytes::Bytes;
use futures_util::Stream;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::sync::mpsc;
use uuid::Uuid;

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum EventStreamChannel {
    Running,
    Notifications {
        #[serde(rename = "clientId")]
        client_id: String,
    },
    Session {
        #[serde(rename = "sessionId")]
        session_id: String,
    },
    File {
        path: String,
        #[serde(rename = "hostId")]
        host_id: Option<String>,
        #[serde(rename = "sessionId")]
        session_id: Option<String>,
    },
    HostTools,
    Hosts,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscribeSpec {
    pub id: String,
    pub channel: EventStreamChannel,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum EventStreamRequest {
    Subscribe {
        #[serde(rename = "connectionId")]
        connection_id: String,
        subscribe: SubscribeSpec,
    },
    Unsubscribe {
        #[serde(rename = "connectionId")]
        connection_id: String,
        unsubscribe: String,
    },
}

struct SubscriptionEntry {
    channel_kind: ChannelKey,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ChannelKey {
    Running,
    Notifications(String),
    Session(String),
    File(String),
    HostTools,
    Hosts,
}

struct ConnectionState {
    tx: mpsc::UnboundedSender<String>,
    subscriptions: HashMap<String, SubscriptionEntry>,
}

pub struct EventHub {
    pub server_id: String,
    connections: Mutex<HashMap<String, ConnectionState>>,
}

impl Default for EventHub {
    fn default() -> Self {
        Self::new()
    }
}

impl EventHub {
    pub fn new() -> Self {
        Self {
            server_id: Uuid::new_v4().to_string(),
            connections: Mutex::new(HashMap::new()),
        }
    }

    pub fn open_stream(self: &Arc<Self>, heartbeat_secs: u64) -> Response {
        let conn_id = Uuid::new_v4().to_string();
        let (tx, rx) = mpsc::unbounded_channel::<String>();

        let hello = format!(
            "id: {}\nevent: mux\ndata: {}\n\n",
            now_epoch_ms(),
            json!({
                "type": "hello",
                "connectionId": conn_id,
                "serverId": self.server_id,
                "transport": "sse",
            })
        );
        let _ = tx.send(hello);

        self.connections.lock().unwrap().insert(
            conn_id.clone(),
            ConnectionState {
                tx: tx.clone(),
                subscriptions: HashMap::new(),
            },
        );

        let secs = heartbeat_secs.clamp(15, 110);
        let hb_tx = tx;
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(secs));
            ticker.tick().await;
            loop {
                ticker.tick().await;
                if hb_tx.send(":\n\n".to_string()).is_err() {
                    break;
                }
            }
        });

        struct DropStream {
            hub: Arc<EventHub>,
            conn_id: String,
            rx: mpsc::UnboundedReceiver<String>,
        }
        impl Drop for DropStream {
            fn drop(&mut self) {
                self.hub.connections.lock().unwrap().remove(&self.conn_id);
            }
        }
        impl Stream for DropStream {
            type Item = Result<Bytes, Infallible>;
            fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
                match self.rx.poll_recv(cx) {
                    Poll::Ready(Some(chunk)) => Poll::Ready(Some(Ok(Bytes::from(chunk)))),
                    Poll::Ready(None) => Poll::Ready(None),
                    Poll::Pending => Poll::Pending,
                }
            }
        }

        let stream = DropStream {
            hub: self.clone(),
            conn_id,
            rx,
        };

        Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/event-stream")
            .header(header::CACHE_CONTROL, "no-cache, no-transform")
            .header(header::CONNECTION, "keep-alive")
            .header("x-accel-buffering", "no")
            .body(Body::from_stream(stream))
            .unwrap()
    }

    pub fn has_connection(&self, conn_id: &str) -> bool {
        self.connections.lock().unwrap().contains_key(conn_id)
    }

    pub fn unsubscribe(&self, conn_id: &str, sub_id: &str) -> bool {
        let mut conns = self.connections.lock().unwrap();
        let Some(conn) = conns.get_mut(conn_id) else {
            return false;
        };
        if conn.subscriptions.remove(sub_id).is_some() {
            let frame = format!(
                "id: {}\nevent: mux\ndata: {}\n\n",
                now_epoch_ms(),
                json!({ "type": "end", "sub": sub_id })
            );
            let _ = conn.tx.send(frame);
        }
        true
    }

    pub fn subscribe(
        &self,
        conn_id: &str,
        sub_id: &str,
        channel: EventStreamChannel,
        initial_payloads: Vec<Value>,
    ) -> Result<(), (StatusCode, &'static str, &'static str)> {
        if !is_valid_sub_id(sub_id) {
            return Err((
                StatusCode::BAD_REQUEST,
                "invalid_event_stream_request",
                "Invalid subscription id",
            ));
        }

        let key = match &channel {
            EventStreamChannel::Running => ChannelKey::Running,
            EventStreamChannel::Notifications { client_id } => {
                ChannelKey::Notifications(client_id.clone())
            }
            EventStreamChannel::Session { session_id } => ChannelKey::Session(session_id.clone()),
            EventStreamChannel::File { path, .. } => ChannelKey::File(path.clone()),
            EventStreamChannel::HostTools => ChannelKey::HostTools,
            EventStreamChannel::Hosts => ChannelKey::Hosts,
        };

        let mut conns = self.connections.lock().unwrap();
        let Some(conn) = conns.get_mut(conn_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                "unknown_connection",
                "Unknown event stream connection",
            ));
        };

        conn.subscriptions
            .insert(sub_id.to_string(), SubscriptionEntry { channel_kind: key });

        let open_frame = format!(
            "id: {}\nevent: mux\ndata: {}\n\n",
            now_epoch_ms(),
            json!({ "type": "open", "sub": sub_id })
        );
        let _ = conn.tx.send(open_frame);

        for payload in initial_payloads {
            let frame = format_sse_frame(sub_id, &payload);
            let _ = conn.tx.send(frame);
        }

        Ok(())
    }

    pub fn emit_session_event(&self, session_id: &str, payload: &Value) {
        let mut dead = Vec::new();
        let mut conns = self.connections.lock().unwrap();
        for (conn_id, conn) in conns.iter() {
            for (sub_id, entry) in &conn.subscriptions {
                if matches!(&entry.channel_kind, ChannelKey::Session(sid) if sid == session_id) {
                    if conn.tx.send(format_sse_frame(sub_id, payload)).is_err() {
                        dead.push(conn_id.clone());
                    }
                }
            }
        }
        for d in dead {
            conns.remove(&d);
        }
    }

    pub fn emit_running_event(&self, payload: &Value) {
        let mut dead = Vec::new();
        let mut conns = self.connections.lock().unwrap();
        for (conn_id, conn) in conns.iter() {
            for (sub_id, entry) in &conn.subscriptions {
                if entry.channel_kind == ChannelKey::Running {
                    if conn.tx.send(format_sse_frame(sub_id, payload)).is_err() {
                        dead.push(conn_id.clone());
                    }
                }
            }
        }
        for d in dead {
            conns.remove(&d);
        }
    }

    pub(super) fn emit_notification(&self, payload: &Value) {
        let conns = self.connections.lock().unwrap();
        for conn in conns.values() {
            for (sub_id, entry) in &conn.subscriptions {
                if matches!(entry.channel_kind, ChannelKey::Notifications(_)) {
                    let _ = conn.tx.send(format_sse_frame(sub_id, payload));
                }
            }
        }
    }

    pub fn emit_hosts_event(&self, payload: &Value) {
        let conns = self.connections.lock().unwrap();
        for conn in conns.values() {
            for (sub_id, entry) in &conn.subscriptions {
                if entry.channel_kind == ChannelKey::Hosts {
                    let _ = conn.tx.send(format_sse_frame(sub_id, payload));
                }
            }
        }
    }
}

pub fn format_sse_frame(sub_id: &str, payload: &Value) -> String {
    format!("id: {}\nevent: {sub_id}\ndata: {}\n\n", now_epoch_ms(), payload)
}

pub fn is_valid_sub_id(id: &str) -> bool {
    let Some(digits) = id.strip_prefix('s') else {
        return false;
    };
    !digits.is_empty() && digits.len() <= 15 && digits.bytes().all(|b| b.is_ascii_digit())
}

pub fn parse_heartbeat_seconds(raw: Option<&str>) -> u64 {
    let Some(s) = raw else {
        return 30;
    };
    if let Ok(n) = s.trim().parse::<u64>() {
        if (15..=110).contains(&n) {
            return n;
        }
    }
    30
}
