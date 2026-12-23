use crate::mobile_core::events::EventHub;
use crate::mobile_core::llm;
use crate::mobile_core::queue::{MessageQueue, Prompt};
use crate::mobile_core::storage::{
    extract_message_plain_text, now_epoch_ms, EmbeddedStorage, ModelRef,
};
use crate::mobile_core::{shell, tools};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{oneshot, watch};
use uuid::Uuid;

const MAX_TOOL_ROUNDS: usize = 25;

pub struct LiveSession {
    pub session_id: String,
    pub cwd: PathBuf,
    pub provider: Mutex<Option<String>>,
    pub model_id: Mutex<Option<String>>,
    pub thinking_level: Mutex<String>,
    pub name: Mutex<Option<String>>,
    pub stream_id: String,
    pub state: Mutex<LiveRunState>,
}

pub struct LiveRunState {
    pub is_running: bool,
    closing: bool,
    pub is_streaming: bool,
    pub sequence: u64,
    pub streaming_message: Option<Value>,
    pub streaming_message_id: Option<String>,
    pub tool_events: Vec<Value>,
    pub response_observed: bool,
    pub abort_tx: Option<watch::Sender<bool>>,
    shell_abort: Option<watch::Sender<bool>>,
    approval: Option<(Value, oneshot::Sender<bool>)>,
    queue: MessageQueue,
}

impl LiveRunState {
    pub(super) fn pending_approval(&self) -> Option<&Value> {
        if self.abort_tx.as_ref().is_some_and(|tx| *tx.borrow()) {
            return None;
        }
        self.approval.as_ref().map(|(request, _)| request)
    }

    pub(super) fn queue_frame(&self) -> Value {
        self.queue.frame()
    }

    fn start(&mut self) -> watch::Receiver<bool> {
        let (tx, rx) = watch::channel(false);
        self.is_running = true;
        self.is_streaming = true;
        self.response_observed = false;
        self.abort_tx = Some(tx);
        rx
    }
}

impl LiveSession {
    fn new(
        session_id: String,
        cwd: PathBuf,
        provider: Option<String>,
        model_id: Option<String>,
        thinking_level: String,
        name: Option<String>,
    ) -> Self {
        Self {
            session_id,
            cwd,
            provider: Mutex::new(provider),
            model_id: Mutex::new(model_id),
            thinking_level: Mutex::new(thinking_level),
            name: Mutex::new(name),
            stream_id: format!("mob-{}", &Uuid::new_v4().simple().to_string()[..12]),
            state: Mutex::new(LiveRunState {
                is_running: false,
                closing: false,
                is_streaming: false,
                sequence: 0,
                streaming_message: None,
                streaming_message_id: None,
                tool_events: Vec::new(),
                response_observed: false,
                abort_tx: None,
                shell_abort: None,
                approval: None,
                queue: MessageQueue::default(),
            }),
        }
    }

    pub fn next_seq(&self) -> u64 {
        let mut st = self.state.lock().unwrap();
        st.sequence += 1;
        st.sequence
    }

    pub fn stream_snapshot(&self) -> Value {
        let st = self.state.lock().unwrap();
        json!({
            "cursor": { "streamId": self.stream_id, "sequence": st.sequence },
            "isStreaming": st.is_streaming,
            "isPromptRunning": st.is_running,
            "isCompacting": false,
            "streamingMessage": st.streaming_message,
            "streamingMessageId": st.streaming_message_id,
            "toolEvents": st.tool_events,
            "responseObserved": st.response_observed,
        })
    }

    pub fn dispatched(&self, id: &str) -> bool {
        let st = self.state.lock().unwrap();
        st.queue.contains(id) && !st.queue.was_removed(id)
    }

    pub fn agent_state(&self, storage: &EmbeddedStorage, include_system_prompt: bool) -> Value {
        let st = self.state.lock().unwrap();
        let mut provider = self.provider.lock().unwrap().clone();
        let mut model_id = self.model_id.lock().unwrap().clone();
        if provider.is_none() || model_id.is_none() {
            if let Ok(resolved) =
                storage.resolve_model_target(provider.as_deref(), model_id.as_deref())
            {
                provider = Some(resolved.provider);
                model_id = Some(resolved.model_id);
            }
        }
        let thinking_level = self.thinking_level.lock().unwrap().clone();
        let session_name = self.name.lock().unwrap().clone();
        let model = match (provider, model_id) {
            (Some(p), Some(m)) => json!({ "provider": p, "id": m, "name": m }),
            _ => Value::Null,
        };
        let mut obj = json!({
            "sessionId": self.session_id,
            "sessionName": session_name,
            "cwd": self.cwd.to_string_lossy(),
            "model": model,
            "thinkingLevel": thinking_level,
            "configuredThinkingLevel": thinking_level,
            "observedThinkingLevel": if thinking_level == "auto" { None } else { Some(&thinking_level) },
            "isStreaming": st.is_streaming,
            "isCompacting": false,
            "contextUsage": Value::Null,
            "queuedMessages": st.queue.snapshot(),
            "isBashRunning": st.shell_abort.is_some(),
            "todoPhases": [],
            "fastModeEnabled": false,
            "fastModeActive": false,
            "slowModeSupported": false,
            "slowModeEnabled": false,
            "autoRetryEnabled": false,
            "interruptMode": "steer",
            "autoCompactionEnabled": false,
            "steeringMode": "one-at-a-time",
            "followUpMode": "one-at-a-time",
            "extensionStatuses": [],
            "extensionWidgets": [],
        });
        if include_system_prompt {
            match build_system_prompt(storage, &self.cwd) {
                Ok(prompt) => obj["systemPrompt"] = json!(prompt),
                Err(error) => obj["errorMessage"] = json!(error),
            }
        }
        obj
    }
}

pub struct AgentManager {
    pub storage: Arc<EmbeddedStorage>,
    pub events: Arc<EventHub>,
    pub(super) notifications: Mutex<super::notifications::Device>,
    pub http_client: reqwest::Client,
    sessions: Mutex<HashMap<String, Arc<LiveSession>>>,
}

impl AgentManager {
    pub fn new(
        storage: Arc<EmbeddedStorage>,
        events: Arc<EventHub>,
        http_client: reqwest::Client,
    ) -> Self {
        Self {
            storage,
            events,
            notifications: Mutex::default(),
            http_client,
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn get_live(&self, session_id: &str) -> Option<Arc<LiveSession>> {
        self.sessions.lock().unwrap().get(session_id).cloned()
    }

    pub fn ensure_live(&self, session_id: &str) -> Result<Arc<LiveSession>, String> {
        // Loading and registering must not straddle removal of the underlying log.
        let mut sessions = self.sessions.lock().unwrap();
        if let Some(existing) = sessions.get(session_id) {
            return Ok(existing.clone());
        }
        let loaded = self
            .storage
            .load_session(session_id)
            .ok_or("Session not found")?;
        let session = Arc::new(LiveSession::new(
            session_id.to_string(),
            PathBuf::from(&loaded.info.cwd),
            loaded.context.model.as_ref().map(|m| m.provider.clone()),
            loaded.context.model.as_ref().map(|m| m.model_id.clone()),
            loaded.context.configured_thinking_level,
            loaded.info.name,
        ));
        session.state.lock().unwrap().queue = MessageQueue::from_entries(&loaded.raw_entries)?;
        sessions.insert(session_id.to_string(), session.clone());
        Ok(session)
    }

    pub async fn remove_session(&self, id: &str, archive: bool) -> Result<Option<PathBuf>, String> {
        // Stop the writer before moving the log. A restored session keeps pending
        // follow-ups, but a closing loop must never execute them on its way out.
        let abort = {
            let sessions = self.sessions.lock().unwrap();
            let Some(live) = sessions.get(id) else {
                // Keep ensure_live from opening the log between lookup and removal.
                return self.remove_log(id, archive);
            };
            let mut st = live.state.lock().unwrap();
            if st.closing {
                return Err("Session is already closing".into());
            }
            st.closing = true;
            [st.abort_tx.clone(), st.shell_abort.clone()]
        };
        for tx in abort.iter().flatten() {
            let _ = tx.send(true);
        }
        for tx in abort.iter().flatten() {
            tx.closed().await;
        }
        let mut sessions = self.sessions.lock().unwrap();
        sessions.remove(id);
        self.remove_log(id, archive)
    }

    fn remove_log(&self, id: &str, archive: bool) -> Result<Option<PathBuf>, String> {
        let result = self.storage.remove_session(id, archive)?;
        self.events.emit_running_event(&json!({
            "type": "sessions-changed", "sessionIds": [id], "refreshSessionList": true,
        }));
        Ok(result)
    }

    pub fn running_sessions_payload(&self) -> (Vec<String>, Vec<Value>) {
        let map = self.sessions.lock().unwrap();
        let mut ids = Vec::new();
        let mut items = Vec::new();
        for (id, sess) in map.iter() {
            if sess.state.lock().unwrap().is_running {
                ids.push(id.clone());
                items.push(json!({
                    "id": id,
                    "cwd": sess.cwd.to_string_lossy(),
                    "hostId": "local",
                    "awaitingInput": false,
                }));
            }
        }
        (ids, items)
    }

    pub fn broadcast_running(&self) {
        let (ids, items) = self.running_sessions_payload();
        self.events.emit_running_event(&json!({
            "type": "running",
            "runningSessionIds": ids,
            "runningSessions": items,
            "exitedSessions": [],
        }));
    }

    pub fn start_new_session(self: &Arc<Self>, body: &Value) -> Result<Value, String> {
        let command = body["type"]
            .as_str()
            .unwrap_or(if body.get("message").is_some() {
                "prompt"
            } else {
                "ensure_session"
            });
        let prompt = match command {
            "ensure_session" => None,
            "prompt" => Some(Prompt::parse(body)?),
            _ => return Err("Expected ensure_session or prompt".into()),
        };
        let raw_cwd = body
            .get("cwd")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| self.storage.default_cwd.clone());

        let provider = body
            .get("provider")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let model_id = body
            .get("modelId")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let thinking = body
            .get("thinkingLevel")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let name = body
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let settings = self.storage.read_omp_settings()?;
        let (models, default_model, _) = self.storage.models_for_settings(&settings)?;
        let (resolved_provider, resolved_model, role_effort) = match (provider, model_id) {
            (Some(p), Some(m)) => (Some(p), Some(m), None),
            (None, None) => match default_model {
                Some(ModelRef {
                    provider,
                    model_id,
                    role_effort,
                }) => (Some(provider), Some(model_id), role_effort),
                None => (None, None, None),
            },
            _ => return Err("provider and modelId must be specified together".into()),
        };
        let thinking = thinking.or(role_effort).unwrap_or_else(|| {
            let levels = models
                .iter()
                .find(|m| {
                    m["provider"].as_str() == resolved_provider.as_deref()
                        && m["id"].as_str() == resolved_model.as_deref()
                })
                .and_then(|m| m["thinkingLevels"].as_array());
            let Some(levels) = levels.filter(|levels| levels.len() > 1) else {
                return "off".to_string();
            };
            settings["defaultThinkingLevel"]
                .as_str()
                .filter(|level| levels.iter().any(|v| v == level))
                .unwrap_or("auto")
                .to_string()
        });

        let session_id = self.storage.create_session(
            &raw_cwd,
            resolved_provider.as_deref(),
            resolved_model.as_deref(),
            Some(&thinking),
            name.as_deref(),
            None,
        )?;

        let authorized_cwd = self.storage.authorize_workspace_path(&raw_cwd)?;
        let live = Arc::new(LiveSession::new(
            session_id.clone(),
            authorized_cwd,
            resolved_provider,
            resolved_model,
            thinking,
            name,
        ));
        self.sessions
            .lock()
            .unwrap()
            .insert(session_id.clone(), live.clone());

        if let Some(prompt) = prompt {
            self.submit(&live, prompt, "prompt")?;
        }
        Ok(json!({
            "success": true,
            "sessionId": session_id,
            "hostId": "local",
            "cwd": live.cwd,
            "data": Value::Null,
        }))
    }

    pub async fn handle_command(
        self: &Arc<Self>,
        session_id: &str,
        body: &Value,
    ) -> Result<Value, String> {
        let Some(cmd_type) = body.get("type").and_then(|v| v.as_str()) else {
            return Err("command type is required".to_string());
        };
        match cmd_type {
            "predict_word" => {
                return Ok(json!({ "success": true, "data": { "suffix": Value::Null } }))
            }
            "predict_word_feedback" => return Ok(json!({ "success": true, "data": Value::Null })),
            "get_btw_history" => return Ok(json!({ "success": true, "data": { "records": [] } })),
            "btw_cancel" => return Ok(json!({ "success": true, "data": { "cancelled": false } })),
            "outbox_scope" => {
                return Ok(
                    json!({ "success": true, "data": { "scope": self.storage.outbox_scope } }),
                )
            }
            "set_host_tools"
            | "set_host_uri_schemes"
            | "ui_input"
            | "host_tool_result"
            | "host_uri_result" => {
                return Ok(json!({ "success": true, "data": Value::Null }));
            }
            _ => {}
        }

        let live = self.ensure_live(session_id)?;
        let data = if cmd_type == "bash" {
            let command = body["command"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("command is required")?
                .to_owned();
            let excluded = match body.get("excludeFromContext") {
                None => false,
                Some(v) => v.as_bool().ok_or("excludeFromContext must be a boolean")?,
            };
            // Once accepted, the command must settle even if the WebView disconnects.
            tokio::spawn(self.clone().run_shell(live, command, excluded))
                .await
                .map_err(|e| format!("Shell task failed: {e}"))??
        } else {
            self.dispatch_to_live(&live, body)?
        };
        Ok(json!({ "success": true, "data": data }))
    }

    fn dispatch_to_live(
        self: &Arc<Self>,
        live: &Arc<LiveSession>,
        body: &Value,
    ) -> Result<Value, String> {
        let cmd_type = body.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match cmd_type {
            "ui_response" => {
                let mut st = live.state.lock().unwrap();
                if st
                    .pending_approval()
                    .is_none_or(|request| request["id"] != body["id"])
                {
                    return Err("Approval is no longer pending".into());
                }
                let (request, answer) = st.approval.take().unwrap();
                self.end_approval(&live.session_id, &request);
                answer
                    .send(body["value"] == "once")
                    .map_err(|_| "Approval was cancelled")?;
                Ok(json!({}))
            }
            "get_state" => {
                let inc_sp = body
                    .get("systemPrompt")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                Ok(live.agent_state(&self.storage, inc_sp))
            }
            "get_messages" => {
                let msgs = self
                    .storage
                    .load_session(&live.session_id)
                    .map(|l| l.context.messages)
                    .unwrap_or_default();
                Ok(json!({ "messages": msgs }))
            }
            "get_commands" => Ok(json!({ "commands": [] })),
            "get_subagents" => Ok(json!({ "subagents": [] })),
            "get_client_message_status" => live
                .state
                .lock()
                .unwrap()
                .queue
                .status(&body["clientMessageIds"]),
            "fork" | "edit_message" => {
                let fork = cmd_type == "fork";
                let entry = if fork && body["clone"] == true {
                    None
                } else {
                    Some(body["entryId"].as_str().ok_or("entryId is required")?)
                };
                self.branch(live, entry, fork)
            }
            "set_model" => {
                let provider = body["provider"].as_str().ok_or("provider is required")?;
                let model_id = body["modelId"].as_str().ok_or("modelId is required")?;
                let (models, _, _) = self.storage.resolve_models_and_providers()?;
                let model = models
                    .iter()
                    .find(|m| m["provider"] == provider && m["id"] == model_id)
                    .ok_or("Model is not available")?;
                self.storage.append_entry(
                    &live.session_id,
                    json!({
                        "type": "model_change", "model": format!("{provider}/{model_id}"),
                        "provider": provider, "modelId": model_id,
                    }),
                )?;
                *live.provider.lock().unwrap() = Some(provider.to_string());
                *live.model_id.lock().unwrap() = Some(model_id.to_string());
                self.emit(live, json!({ "type": "model_changed", "model": model }));
                Ok(model.clone())
            }
            "set_thinking_level" | "cycle_thinking_level" => {
                let (models, _, _) = self.storage.resolve_models_and_providers()?;
                let provider = live.provider.lock().unwrap().clone();
                let model_id = live.model_id.lock().unwrap().clone();
                let mut levels = vec!["auto", "off"];
                if let Some(model) = models.iter().find(|m| {
                    m["provider"].as_str() == provider.as_deref()
                        && m["id"].as_str() == model_id.as_deref()
                }) {
                    if let Some(options) = model["thinkingLevels"].as_array() {
                        levels.extend(
                            options
                                .iter()
                                .filter_map(Value::as_str)
                                .filter(|s| *s != "off"),
                        );
                    }
                }
                let level = if cmd_type == "cycle_thinking_level" {
                    let current = live.thinking_level.lock().unwrap();
                    let i = levels
                        .iter()
                        .position(|l| *l == current.as_str())
                        .unwrap_or(0);
                    levels[(i + 1) % levels.len()]
                } else {
                    body["level"]
                        .as_str()
                        .filter(|l| levels.contains(l))
                        .ok_or("Unsupported thinking level")?
                };
                self.storage.append_entry(&live.session_id, json!({
                    "type": "thinking_level_change", "thinkingLevel": level, "configured": level,
                }))?;
                *live.thinking_level.lock().unwrap() = level.to_string();
                self.emit(live, json!({ "type": "thinking_level_changed", "thinkingLevel": level, "configured": level }));
                Ok(json!({ "level": level }))
            }
            "set_session_name" => {
                let name = body["name"].as_str().ok_or("name is required")?.trim();
                if !self.storage.rename_session(&live.session_id, name)? {
                    return Err("Session not found".into());
                }
                *live.name.lock().unwrap() = Some(name.to_string());
                Ok(json!({ "ok": true }))
            }
            "abort_bash" => {
                let st = live.state.lock().unwrap();
                if let Some(tx) = &st.shell_abort {
                    let _ = tx.send(true);
                }
                Ok(json!({ "aborted": st.shell_abort.is_some() }))
            }
            "abort" | "abort_and_restore_queue" => {
                let mut st = live.state.lock().unwrap();
                let result = if cmd_type == "abort_and_restore_queue" {
                    let restored = st.queue.restore(&self.storage, &live.session_id)?;
                    self.emit_queue(live, &st);
                    restored
                } else {
                    json!({ "aborted": st.is_running })
                };
                if let Some(tx) = &st.abort_tx {
                    let _ = tx.send(true);
                }
                Ok(result)
            }
            "remove_queued_message" | "promote_queued_message" => {
                let mut st = live.state.lock().unwrap();
                let result = st.queue.change(&self.storage, &live.session_id, body)?;
                self.emit_queue(live, &st);
                Ok(result)
            }
            "prompt" | "steer" | "follow_up" | "abort_and_prompt" | "outbox_add" => {
                self.submit(live, Prompt::parse(body)?, cmd_type)
            }
            other => Err(format!(
                "Unsupported agent command in mobile runtime: {other}"
            )),
        }
    }

    async fn run_shell(
        self: Arc<Self>,
        live: Arc<LiveSession>,
        command: String,
        excluded: bool,
    ) -> Result<Value, String> {
        let (tx, mut rx) = watch::channel(false);
        {
            let mut st = live.state.lock().unwrap();
            if st.closing {
                return Err("Session is closing".into());
            }
            if st.shell_abort.is_some() {
                return Err("A shell command is already running".into());
            }
            st.shell_abort = Some(tx);
        }
        let result = tokio::select! {
            biased;
            _ = rx.changed() => None,
            result = shell::exec_shell(&live.cwd, &live.cwd, &command, &self.http_client) => Some(result),
        };
        let mut st = live.state.lock().unwrap();
        st.shell_abort = None;
        let mut message = json!({
            "role": "bashExecution", "command": command, "timestamp": now_epoch_ms(),
            "excludeFromContext": excluded, "cancelled": result.is_none(),
            "exitCode": result.as_ref().map(|r| r.exit_code),
            "output": result.as_ref().map_or("", |r| r.output.as_str()),
            "truncated": result.is_some_and(|r| r.truncated),
        });
        self.storage.append_entry(
            &live.session_id,
            json!({ "type": "message", "message": message }),
        )?;
        message["deferred"] = json!(st.is_running);
        drop(st);
        self.events.emit_running_event(&json!({
            "type": "sessions-changed", "sessionIds": [live.session_id], "refreshSessionList": true,
        }));
        Ok(message)
    }

    fn branch(
        &self,
        live: &LiveSession,
        entry_id: Option<&str>,
        fork: bool,
    ) -> Result<Value, String> {
        let st = live.state.lock().unwrap();
        if st.is_running || st.shell_abort.is_some() || st.closing || st.queue.next(false).is_some()
        {
            return Err("Cannot change history with pending work".into());
        }
        let sid = &live.session_id;
        let loaded = self
            .storage
            .load_session_at(sid, entry_id.filter(|_| fork))
            .ok_or("Session or entry not found")?;
        let context = &loaded.context;
        // The newest assistant reply clones the full active transcript. A
        // prompt fork keeps only earlier messages and returns the draft.
        let (index, draft) = if let Some(target) = entry_id {
            let index = context
                .entry_ids
                .iter()
                .position(|id| id == target)
                .ok_or("Message is not in the active conversation")?;
            let prompt = &context.messages[index];
            if prompt["role"] != "user" {
                return Err("Select a user message".into());
            }
            (index, extract_message_plain_text(prompt))
        } else {
            (context.messages.len(), String::new())
        };
        if fork {
            let model = context.model.as_ref();
            let id = self.storage.create_session(
                &live.cwd,
                model.map(|m| m.provider.as_str()),
                model.map(|m| m.model_id.as_str()),
                Some(&context.configured_thinking_level),
                None,
                Some((sid, &context.messages[..index])),
            )?;
            self.events.emit_running_event(&json!({
                "type": "sessions-changed", "sessionIds": [id], "refreshSessionList": true,
            }));
            return Ok(json!({
                "cancelled": false, "newSessionId": id, "text": draft,
            }));
        }

        // Keep the original branch addressable. Even editing the very first prompt
        // gets a distinct history marker for the client's SSE/reload reconciliation.
        let entry = loaded
            .raw_entries
            .iter()
            .find(|e| e["id"] == context.entry_ids[index])
            .unwrap();
        let leaf = self.storage.append_entry(
            sid,
            json!({
                "type": "custom", "customType": "foxnio-edit", "parentId": entry["parentId"],
            }),
        )?;
        let active = self
            .storage
            .load_session(sid)
            .ok_or("Could not reload edited session")?;
        *live.provider.lock().unwrap() = active.context.model.as_ref().map(|m| m.provider.clone());
        *live.model_id.lock().unwrap() = active.context.model.map(|m| m.model_id);
        *live.thinking_level.lock().unwrap() = active.context.configured_thinking_level;
        *live.name.lock().unwrap() = active.info.name;
        drop(st);
        self.emit(
            live,
            json!({ "type": "session_history_changed", "leafId": leaf }),
        );
        self.events.emit_running_event(&json!({
            "type": "sessions-changed", "sessionIds": [sid], "refreshSessionList": true,
        }));
        Ok(json!({ "cancelled": false, "sessionId": sid, "leafId": leaf }))
    }

    fn emit(&self, live: &LiveSession, mut frame: Value) {
        frame["web"] = json!({ "streamId": live.stream_id, "sequence": live.next_seq() });
        self.events.emit_session_event(&live.session_id, &frame);
    }

    fn emit_queue(&self, live: &LiveSession, st: &LiveRunState) {
        self.events
            .emit_session_event(&live.session_id, &st.queue.frame());
    }

    fn submit(
        self: &Arc<Self>,
        live: &Arc<LiveSession>,
        input: Prompt,
        command: &str,
    ) -> Result<Value, String> {
        let mut st = live.state.lock().unwrap();
        let sid = &live.session_id;
        if st.closing {
            return Err("Session is closing".into());
        }
        let queued = st.is_running;
        if !st.queue.contains(&input.id) {
            if queued || st.queue.next(false).is_some() {
                if queued && command == "prompt" {
                    return Err("Session is currently busy".into());
                }
                st.queue.enqueue(&self.storage, sid, &input)?;
                self.emit_queue(live, &st);
                if command == "abort_and_prompt" {
                    if let Some(tx) = &st.abort_tx {
                        let _ = tx.send(true);
                    }
                }
                if !queued {
                    self.take_next(live, &mut st, false)?;
                }
            } else {
                self.record_input(live, &mut st, &input)?;
            }
            if !queued {
                // Install the abort handle before acknowledging, including for a stop
                // arriving before the spawned task gets its first poll.
                let rx = st.start();
                let manager = self.clone();
                let session = live.clone();
                tokio::spawn(async move { manager.run_turn_loop(session, rx).await });
            }
        }
        if command == "outbox_add" {
            let removed = st.queue.was_removed(&input.id);
            self.events.emit_session_event(
                sid,
                &json!({
                    "type": "outbox_update", "entries": [], "settledIds": [input.id],
                    "nativeSettledIds": if removed { vec![] } else { vec![&input.id] },
                }),
            );
            Ok(input.receipt(sid, removed))
        } else {
            Ok(json!({ "queued": queued }))
        }
    }

    fn record_input(
        &self,
        live: &LiveSession,
        st: &mut LiveRunState,
        input: &Prompt,
    ) -> Result<(), String> {
        let message = input.user_message();
        self.storage.append_entry(
            &live.session_id,
            json!({
                "type": "message", "message": message, "clientMessageId": input.id,
            }),
        )?;
        st.queue.consumed(&input.id);
        st.sequence += 1;
        self.events.emit_session_event(
            &live.session_id,
            &json!({
                "type": "message_end", "message": message, "clientMessageId": input.id,
                "web": { "streamId": live.stream_id, "sequence": st.sequence },
            }),
        );
        Ok(())
    }

    fn take_next(
        &self,
        live: &LiveSession,
        st: &mut LiveRunState,
        steering_only: bool,
    ) -> Result<bool, String> {
        if st.closing {
            return Ok(false);
        }
        let Some(input) = st.queue.next(steering_only).cloned() else {
            return Ok(false);
        };
        self.record_input(live, st, &input)?;
        self.emit_queue(live, st);
        Ok(true)
    }

    async fn run_turn_loop(
        self: Arc<Self>,
        live: Arc<LiveSession>,
        mut abort_rx: watch::Receiver<bool>,
    ) {
        self.broadcast_running();
        loop {
            self.emit(&live, json!({ "type": "agent_start" }));
            let mut error = tokio::select! {
                biased;
                _ = abort_rx.changed() => None,
                result = self.run_turn(&live) => result.err(),
            };
            if *abort_rx.borrow() {
                error = None;
            } else if let Some(detail) = error.as_ref() {
                let message = json!({
                    "role": "assistant", "content": [{ "type": "text", "text": detail }],
                    "provider": live.provider.lock().unwrap().as_deref().unwrap_or("omp-core-mobile"),
                    "model": live.model_id.lock().unwrap().as_deref().unwrap_or("unconfigured"),
                    "stopReason": "error", "errorMessage": detail, "timestamp": now_epoch_ms(),
                });
                match self.storage.append_entry(
                    &live.session_id,
                    json!({ "type": "message", "message": message }),
                ) {
                    Ok(_) => self.emit(&live, json!({ "type": "message_end", "message": message })),
                    Err(e) => error = Some(format!("{detail} ({e})")),
                }
            }

            // Taking the next item and becoming idle are serialized with submit.
            // A concurrent follow-up must either land in this loop or start its own.
            let mut st = live.state.lock().unwrap();
            st.streaming_message = None;
            st.streaming_message_id = None;
            st.tool_events.clear();
            if let Some((request, _)) = st.approval.take() {
                self.end_approval(&live.session_id, &request);
            }
            st.sequence += 1;
            self.events.emit_session_event(&live.session_id, &json!({
                "type": "turn_end", "web": { "streamId": live.stream_id, "sequence": st.sequence },
            }));
            match self.take_next(&live, &mut st, false) {
                Ok(true) => {
                    abort_rx = st.start();
                    continue;
                }
                Ok(false) => {}
                Err(e) => error = Some(e),
            }
            st.is_running = false;
            st.is_streaming = false;
            st.abort_tx = None;
            st.sequence += 1;
            let mut end = json!({
                "type": "agent_end", "isTerminal": true,
                "web": { "streamId": live.stream_id, "sequence": st.sequence },
            });
            if let Some(detail) = error {
                end["errorMessage"] = json!(detail);
            }
            self.events.emit_session_event(&live.session_id, &end);
            if !*abort_rx.borrow() {
                self.notify(&live, if end["errorMessage"].is_string() { "error" } else { "completed" }, None);
            }
            break;
        }
        self.broadcast_running();
        self.events.emit_running_event(&json!({
            "type": "sessions-changed", "sessionIds": [live.session_id], "refreshSessionList": true,
        }));
    }

    async fn allow_tool(
        &self,
        live: &LiveSession,
        call: &llm::ToolCallItem,
    ) -> Result<bool, String> {
        let settings = self.storage.read_omp_settings()?;
        match tools::permission(&settings, &call.tool_name, &call.input) {
            tools::Permission::Allow => return Ok(true),
            tools::Permission::Deny => return Ok(false),
            tools::Permission::Ask => {}
        }
        // A turn runs tools one at a time. Keep the current question until the
        // user answers or cancels, including across a WebView reconnect.
        let details = match (
            call.tool_name.as_str(),
            call.input["content"].as_str(),
            call.input["command"].as_str(),
        ) {
            ("write", Some(content), _) => format!("{}\n\n{content}", call.input["path"]),
            ("bash", _, Some(command)) => command.to_owned(),
            _ => format!("{:#}", call.input),
        };
        let request = json!({
            "type":"ui_request", "method":"approve", "id":Uuid::new_v4().to_string(),
            "args":[{"compact":call.tool_name, "full": format!("{}\n{}",call.tool_name,details)}]
        });
        let (answer, receive) = oneshot::channel();
        {
            let mut st = live.state.lock().unwrap();
            st.approval = Some((request.clone(), answer));
            self.events.emit_session_event(&live.session_id, &request);
            self.notify(live, "input", Some(&request));
        }
        receive
            .await
            .map_err(|_| "Approval was cancelled".to_string())
    }

    async fn run_turn(&self, live: &Arc<LiveSession>) -> Result<(), String> {
        let available_tools = tools::available_tools();
        let system_prompt = build_system_prompt(&self.storage, &live.cwd)?;
        for round in 0..MAX_TOOL_ROUNDS {
            if round > 0 {
                self.take_next(live, &mut live.state.lock().unwrap(), true)?;
            }
            let history = model_history(
                self.storage
                    .load_session(&live.session_id)
                    .ok_or("Could not read session history")?
                    .context
                    .messages,
            );
            let req_prov = live.provider.lock().unwrap().clone();
            let req_model = live.model_id.lock().unwrap().clone();
            let thinking = live.thinking_level.lock().unwrap().clone();
            let target = self
                .storage
                .resolve_model_target(req_prov.as_deref(), req_model.as_deref())?;

            *live.provider.lock().unwrap() = Some(target.provider.clone());
            *live.model_id.lock().unwrap() = Some(target.model_id.clone());

            let msg_id = format!("msg_{}", &Uuid::new_v4().simple().to_string()[..10]);
            let initial_partial = json!({
                "role": "assistant",
                "content": [],
                "provider": target.provider,
                "model": target.model_id,
                "timestamp": now_epoch_ms(),
            });
            {
                let mut st = live.state.lock().unwrap();
                st.is_streaming = true;
                st.streaming_message = Some(initial_partial.clone());
                st.streaming_message_id = Some(msg_id.clone());
            }
            let start_seq = live.next_seq();
            self.events.emit_session_event(
                &live.session_id,
                &json!({
                    "type": "message_start",
                    "messageId": msg_id,
                    "message": initial_partial,
                    "web": { "streamId": live.stream_id, "sequence": start_seq },
                }),
            );

            let mut last_emit = Instant::now() - Duration::from_millis(100);
            let live_ref = live.clone();
            let events_ref = self.events.clone();
            let msg_id_ref = msg_id.clone();

            let completion = llm::stream_completion(
                &self.http_client,
                &target,
                &system_prompt,
                &history,
                &available_tools,
                &thinking,
                move |partial| {
                    {
                        let mut st = live_ref.state.lock().unwrap();
                        st.streaming_message = Some(partial.clone());
                        st.response_observed = true;
                    }
                    if last_emit.elapsed() >= Duration::from_millis(35) {
                        last_emit = Instant::now();
                        let seq = live_ref.next_seq();
                        events_ref.emit_session_event(
                            &live_ref.session_id,
                            &json!({
                                "type": "message_update",
                                "messageId": msg_id_ref,
                                "message": partial,
                                "web": { "streamId": live_ref.stream_id, "sequence": seq },
                            }),
                        );
                    }
                },
            )
            .await;

            let result = completion?;
            let final_msg = result.to_assistant_message(&target);
            {
                let mut st = live.state.lock().unwrap();
                st.streaming_message = None;
                st.streaming_message_id = None;
                st.response_observed = true;
            }
            self.storage.append_entry(
                &live.session_id,
                json!({ "type": "message", "message": final_msg }),
            )?;
            let end_seq = live.next_seq();
            self.events.emit_session_event(
                &live.session_id,
                &json!({
                    "type": "message_end",
                    "messageId": msg_id,
                    "message": final_msg,
                    "web": { "streamId": live.stream_id, "sequence": end_seq },
                }),
            );

            if result.tool_calls.is_empty() {
                return Ok(());
            }

            for tc in result.tool_calls {
                // Give a queued stop priority before the next tool can change files.
                tokio::task::yield_now().await;
                let allowed = self.allow_tool(live, &tc).await?;
                let start_ev = json!({
                    "type": "tool_execution_start",
                    "toolCallId": tc.tool_call_id,
                    "toolName": tc.tool_name,
                    "args": tc.input,
                });
                {
                    live.state
                        .lock()
                        .unwrap()
                        .tool_events
                        .push(start_ev.clone());
                }
                let t_start_seq = live.next_seq();
                let mut start_frame = start_ev;
                start_frame["web"] = json!({ "streamId": live.stream_id, "sequence": t_start_seq });
                self.events
                    .emit_session_event(&live.session_id, &start_frame);

                let exec_out = if allowed {
                    tools::execute_tool(
                        &self.storage,
                        &live.cwd,
                        &self.http_client,
                        &tc.tool_name,
                        &tc.input,
                    )
                    .await
                } else {
                    tools::ToolExecutionOutput {
                        text: format!("Permission denied for {}", tc.tool_name),
                        is_error: true,
                    }
                };

                let tool_result_payload = json!({
                    "content": [{ "type": "text", "text": exec_out.text }],
                    "isError": exec_out.is_error,
                });
                let tool_msg = json!({
                    "role": "toolResult",
                    "toolCallId": tc.tool_call_id,
                    "toolName": tc.tool_name,
                    "content": [{ "type": "text", "text": exec_out.text }],
                    "isError": exec_out.is_error,
                    "timestamp": now_epoch_ms(),
                });

                {
                    live.state.lock().unwrap().tool_events.retain(|ev| {
                        ev.get("toolCallId").and_then(|v| v.as_str()) != Some(&tc.tool_call_id)
                    });
                }

                let t_end_seq = live.next_seq();
                self.events.emit_session_event(
                    &live.session_id,
                    &json!({
                        "type": "tool_execution_end",
                        "toolCallId": tc.tool_call_id,
                        "toolName": tc.tool_name,
                        "result": tool_result_payload,
                        "isError": exec_out.is_error,
                        "web": { "streamId": live.stream_id, "sequence": t_end_seq },
                    }),
                );

                self.storage.append_entry(
                    &live.session_id,
                    json!({ "type": "message", "message": tool_msg }),
                )?;

                let m_end_seq = live.next_seq();
                self.events.emit_session_event(
                    &live.session_id,
                    &json!({
                        "type": "message_end",
                        "message": tool_msg,
                        "web": { "streamId": live.stream_id, "sequence": m_end_seq },
                    }),
                );
            }
        }
        Err(format!("Stopped after {MAX_TOOL_ROUNDS} tool rounds"))
    }
}

// Bang commands are visible in the transcript immediately. Only a subsequent user
// prompt brings their output into the model context. Double bang stays private.
pub(super) fn model_history(mut messages: Vec<Value>) -> Vec<Value> {
    let mut seen_prompt = false;
    let mut results = HashSet::new();
    for message in messages.iter_mut().rev() {
        match message["role"].as_str() {
            Some("user") => {
                seen_prompt = true;
                results.clear();
            }
            Some("toolResult") => {
                if let Some(id) = message["toolCallId"].as_str() {
                    results.insert(id.to_owned());
                }
            }
            Some("assistant") => {
                // Stopping mid-turn can leave some calls unanswered. Keep their
                // transcript on disk, but never send an unpaired call to a model.
                if let Some(blocks) = message["content"].as_array_mut() {
                    let before = blocks.len();
                    blocks.retain(|b| {
                        b["type"] != "toolCall"
                            || b["toolCallId"]
                                .as_str()
                                .is_some_and(|id| results.contains(id))
                    });
                    if blocks.len() < before && blocks.iter().all(|b| b["type"] == "thinking") {
                        *message = Value::Null;
                    }
                }
                results.clear();
            }
            Some("bashExecution") if seen_prompt && message["excludeFromContext"] != true => {
                let command = message["command"].as_str().unwrap_or_default();
                let output = message["output"].as_str().unwrap_or_default();
                let status = if message["cancelled"] == true {
                    "cancelled".into()
                } else {
                    format!("exit {}", message["exitCode"])
                };
                *message = json!({
                    "role": "user", "content": format!("User ran `{command}` ({status}):\n{output}"),
                });
            }
            _ => {}
        }
    }
    messages.retain(|m| !m.is_null() && m["role"] != "bashExecution");
    messages
}

fn build_system_prompt(storage: &EmbeddedStorage, cwd: &Path) -> Result<String, String> {
    let mut prompt = format!(
        "You are Foxnio + OMP (in-process mobile core engine running locally on this device).\n\
         Working directory: {}\n\
         You can read, write, edit, glob, and grep workspace files, run sandboxed commands and saved scripts (`bash` with `sh file.sh`), use in-process Git (`git`), and fetch HTTP/HTTPS URLs (`fetch`).\n\
         The shell supports a POSIX subset. Use the write tool for multiline files. External executables, package managers, and desktop language runtimes are unavailable.\n\
         Be concise, verify edits directly with read/grep/git diff, and only report observed outputs.",
        cwd.display()
    );
    if cwd == storage.fox_cwd {
        let memory = storage.fox_memory(None)?;
        if let Some(text) = memory["content"]
            .as_str()
            .filter(|text| !text.trim().is_empty())
        {
            prompt.push_str("\n\nFOX personal memory (MEMORY.md):\n");
            prompt.push_str(text);
        }
    }
    Ok(prompt)
}
