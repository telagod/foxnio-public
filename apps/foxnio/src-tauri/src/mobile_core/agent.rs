use crate::mobile_core::events::EventHub;
use crate::mobile_core::llm;
use crate::mobile_core::storage::{now_epoch_ms, EmbeddedStorage, ModelRef};
use crate::mobile_core::tools;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::watch;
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
    pub is_streaming: bool,
    pub sequence: u64,
    pub streaming_message: Option<Value>,
    pub streaming_message_id: Option<String>,
    pub tool_events: Vec<Value>,
    pub response_observed: bool,
    pub abort_tx: Option<watch::Sender<bool>>,
    pub queued_messages: VecDeque<String>,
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
                is_streaming: false,
                sequence: 0,
                streaming_message: None,
                streaming_message_id: None,
                tool_events: Vec::new(),
                response_observed: false,
                abort_tx: None,
                queued_messages: VecDeque::new(),
            }),
        }
    }

    pub fn next_seq(&self) -> u64 {
        let mut st = self.state.lock().unwrap();
        st.sequence += 1;
        st.sequence
    }

    pub fn cursor(&self) -> Value {
        let st = self.state.lock().unwrap();
        json!({
            "streamId": self.stream_id,
            "sequence": st.sequence,
        })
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
        let queued: Vec<String> = st.queued_messages.iter().cloned().collect();
        let mut obj = json!({
            "sessionId": self.session_id,
            "sessionName": session_name,
            "cwd": self.cwd.to_string_lossy(),
            "model": model,
            "thinkingLevel": thinking_level,
            "isStreaming": st.is_streaming,
            "isCompacting": false,
            "contextUsage": Value::Null,
            "queuedMessages": queued,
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
            obj["systemPrompt"] = json!(build_system_prompt(&self.cwd));
        }
        obj
    }
}

pub struct AgentManager {
    pub storage: Arc<EmbeddedStorage>,
    pub events: Arc<EventHub>,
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
            http_client,
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn get_live(&self, session_id: &str) -> Option<Arc<LiveSession>> {
        self.sessions.lock().unwrap().get(session_id).cloned()
    }

    pub fn ensure_live(&self, session_id: &str) -> Option<Arc<LiveSession>> {
        if let Some(existing) = self.get_live(session_id) {
            return Some(existing);
        }
        let loaded = self.storage.load_session(session_id)?;
        let session = Arc::new(LiveSession::new(
            session_id.to_string(),
            PathBuf::from(&loaded.info.cwd),
            loaded.context.model.as_ref().map(|m| m.provider.clone()),
            loaded.context.model.as_ref().map(|m| m.model_id.clone()),
            loaded.context.thinking_level,
            loaded.info.name,
        ));
        let mut map = self.sessions.lock().unwrap();
        let entry = map
            .entry(session_id.to_string())
            .or_insert_with(|| session.clone());
        Some(entry.clone())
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
            .unwrap_or("off")
            .to_string();
        let name = body
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let (resolved_provider, resolved_model) = match (&provider, &model_id) {
            (Some(p), Some(m)) => (Some(p.clone()), Some(m.clone())),
            _ => {
                let (_, def, _) = self.storage.resolve_models_and_providers();
                match def {
                    Some(ModelRef { provider: p, model_id: m }) => (Some(p), Some(m)),
                    None => (provider, model_id),
                }
            }
        };

        let session_id = self.storage.create_session(
            &raw_cwd,
            resolved_provider.as_deref(),
            resolved_model.as_deref(),
            Some(&thinking),
            name.as_deref(),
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

        let cmd_type = body.get("type").and_then(|v| v.as_str()).unwrap_or("ensure_session");
        if cmd_type == "ensure_session" {
            return Ok(json!({
                "success": true,
                "sessionId": session_id,
                "data": Value::Null,
            }));
        }

        let res = self.dispatch_to_live(&live, body)?;
        Ok(json!({
            "success": true,
            "sessionId": session_id,
            "data": res,
        }))
    }

    pub fn handle_command(self: &Arc<Self>, session_id: &str, body: &Value) -> Result<Value, String> {
        let Some(cmd_type) = body.get("type").and_then(|v| v.as_str()) else {
            return Err("command type is required".to_string());
        };
        match cmd_type {
            "predict_word" => return Ok(json!({ "success": true, "data": { "suffix": Value::Null } })),
            "predict_word_feedback" => return Ok(json!({ "success": true, "data": Value::Null })),
            "get_btw_history" => return Ok(json!({ "success": true, "data": { "records": [] } })),
            "btw_cancel" => return Ok(json!({ "success": true, "data": { "cancelled": false } })),
            "set_host_tools" | "set_host_uri_schemes" | "ui_response" | "ui_input"
            | "host_tool_result" | "host_uri_result" | "outbox_add" | "outbox_remove"
            | "outbox_scope" => {
                return Ok(json!({ "success": true, "data": Value::Null }));
            }
            _ => {}
        }

        let live = self
            .ensure_live(session_id)
            .ok_or_else(|| format!("Session not found: {session_id}"))?;
        let data = self.dispatch_to_live(&live, body)?;
        Ok(json!({ "success": true, "data": data }))
    }

    fn dispatch_to_live(
        self: &Arc<Self>,
        live: &Arc<LiveSession>,
        body: &Value,
    ) -> Result<Value, String> {
        let cmd_type = body.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match cmd_type {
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
            "set_model" => {
                let provider = body.get("provider").and_then(|v| v.as_str()).map(str::to_string);
                let model_id = body.get("modelId").and_then(|v| v.as_str()).map(str::to_string);
                if let (Some(p), Some(m)) = (&provider, &model_id) {
                    *live.provider.lock().unwrap() = Some(p.clone());
                    *live.model_id.lock().unwrap() = Some(m.clone());
                    let _ = self.storage.append_entry(
                        &live.session_id,
                        json!({
                            "type": "model_change",
                            "model": format!("{p}/{m}"),
                            "provider": p,
                            "modelId": m,
                        }),
                    );
                    let seq = live.next_seq();
                    self.events.emit_session_event(
                        &live.session_id,
                        &json!({
                            "type": "model_changed",
                            "web": { "streamId": live.stream_id, "sequence": seq },
                        }),
                    );
                }
                Ok(json!({ "ok": true }))
            }
            "set_thinking_level" => {
                if let Some(level) = body.get("level").and_then(|v| v.as_str()) {
                    *live.thinking_level.lock().unwrap() = level.to_string();
                    let _ = self.storage.append_entry(
                        &live.session_id,
                        json!({
                            "type": "thinking_level_change",
                            "thinkingLevel": level,
                        }),
                    );
                    let seq = live.next_seq();
                    self.events.emit_session_event(
                        &live.session_id,
                        &json!({
                            "type": "thinking_level_changed",
                            "thinkingLevel": level,
                            "web": { "streamId": live.stream_id, "sequence": seq },
                        }),
                    );
                }
                Ok(json!({ "ok": true }))
            }
            "set_session_name" => {
                if let Some(name) = body.get("name").and_then(|v| v.as_str()) {
                    *live.name.lock().unwrap() = Some(name.trim().to_string());
                    let _ = self.storage.rename_session(&live.session_id, name);
                }
                Ok(json!({ "ok": true }))
            }
            "abort" => {
                let st = live.state.lock().unwrap();
                if let Some(ref tx) = st.abort_tx {
                    let _ = tx.send(true);
                }
                Ok(json!({ "aborted": true }))
            }
            "compact" => Ok(json!({ "compacted": false })),
            "prompt" | "steer" | "follow_up" => {
                let message = body
                    .get("message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let client_msg_id = body
                    .get("clientMessageId")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
                if message.is_empty() {
                    return Err("message is required".to_string());
                }

                let mut should_spawn = false;
                {
                    let mut st = live.state.lock().unwrap();
                    if st.is_running {
                        if cmd_type == "prompt" {
                            return Err("Session is currently busy".to_string());
                        }
                        st.queued_messages.push_back(message.clone());
                    } else {
                        st.is_running = true;
                        should_spawn = true;
                    }
                }

                // Persist user message immediately so ?sync=1 sees it cleanly
                let mut user_msg = json!({
                    "role": "user",
                    "content": [{ "type": "text", "text": message }],
                    "timestamp": now_epoch_ms(),
                });
                if let Some(ref cid) = client_msg_id {
                    user_msg["clientMessageId"] = json!(cid);
                }
                let mut entry = json!({
                    "type": "message",
                    "message": user_msg,
                });
                if let Some(ref cid) = client_msg_id {
                    entry["clientMessageId"] = json!(cid);
                }
                self.storage.append_entry(&live.session_id, entry)?;

                if should_spawn {
                    let mgr = self.clone();
                    let sess = live.clone();
                    tokio::spawn(async move {
                        mgr.run_turn_loop(sess).await;
                    });
                }

                Ok(json!({ "queued": !should_spawn }))
            }
            "abort_and_prompt" => {
                {
                    let st = live.state.lock().unwrap();
                    if let Some(ref tx) = st.abort_tx {
                        let _ = tx.send(true);
                    }
                }
                let msg = body
                    .get("message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if !msg.is_empty() {
                    let mut st = live.state.lock().unwrap();
                    if st.is_running {
                        st.queued_messages.push_back(msg.clone());
                    } else {
                        st.is_running = true;
                        drop(st);
                        self.storage.append_entry(
                            &live.session_id,
                            json!({
                                "type": "message",
                                "message": {
                                    "role": "user",
                                    "content": [{ "type": "text", "text": msg }],
                                    "timestamp": now_epoch_ms(),
                                }
                            }),
                        )?;
                        let mgr = self.clone();
                        let sess = live.clone();
                        tokio::spawn(async move {
                            mgr.run_turn_loop(sess).await;
                        });
                    }
                }
                Ok(json!({ "ok": true }))
            }
            other => Err(format!("Unsupported agent command in mobile runtime: {other}")),
        }
    }

    async fn run_turn_loop(self: Arc<Self>, live: Arc<LiveSession>) {
        let (abort_tx, mut abort_rx) = watch::channel(false);
        {
            let mut st = live.state.lock().unwrap();
            st.is_running = true;
            st.is_streaming = true;
            st.response_observed = false;
            st.abort_tx = Some(abort_tx);
        }
        self.broadcast_running();

        let seq_start = live.next_seq();
        self.events.emit_session_event(
            &live.session_id,
            &json!({
                "type": "agent_start",
                "web": { "streamId": live.stream_id, "sequence": seq_start },
            }),
        );

        let available_tools = tools::available_tools();
        let system_prompt = build_system_prompt(&live.cwd);
        let mut terminal_error: Option<String> = None;

        for _round in 0..MAX_TOOL_ROUNDS {
            if *abort_rx.borrow() {
                break;
            }

            // Drain any follow-up user message queued mid-run
            let queued = { live.state.lock().unwrap().queued_messages.pop_front() };
            if let Some(next_user_msg) = queued {
                let _ = self.storage.append_entry(
                    &live.session_id,
                    json!({
                        "type": "message",
                        "message": {
                            "role": "user",
                            "content": [{ "type": "text", "text": next_user_msg }],
                            "timestamp": now_epoch_ms(),
                        }
                    }),
                );
            }

            let history = self
                .storage
                .load_session(&live.session_id)
                .map(|s| s.context.messages)
                .unwrap_or_default();
            let req_prov = live.provider.lock().unwrap().clone();
            let req_model = live.model_id.lock().unwrap().clone();
            let thinking = live.thinking_level.lock().unwrap().clone();

            let target = match self
                .storage
                .resolve_model_target(req_prov.as_deref(), req_model.as_deref())
            {
                Ok(t) => t,
                Err(err) => {
                    terminal_error = Some(err.clone());
                    let err_msg = json!({
                        "role": "assistant",
                        "content": [{ "type": "text", "text": err }],
                        "provider": req_prov.unwrap_or_else(|| "omp-core-mobile".to_string()),
                        "model": req_model.unwrap_or_else(|| "unconfigured".to_string()),
                        "stopReason": "error",
                        "errorMessage": err,
                        "timestamp": now_epoch_ms(),
                    });
                    let _ = self.storage.append_entry(
                        &live.session_id,
                        json!({ "type": "message", "message": err_msg }),
                    );
                    let seq = live.next_seq();
                    self.events.emit_session_event(
                        &live.session_id,
                        &json!({
                            "type": "message_end",
                            "message": err_msg,
                            "web": { "streamId": live.stream_id, "sequence": seq },
                        }),
                    );
                    break;
                }
            };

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
                &mut abort_rx,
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

            match completion {
                Ok(result) => {
                    let final_msg = result.to_assistant_message(&target);
                    {
                        let mut st = live.state.lock().unwrap();
                        st.streaming_message = None;
                        st.streaming_message_id = None;
                        st.response_observed = true;
                    }
                    let _ = self.storage.append_entry(
                        &live.session_id,
                        json!({ "type": "message", "message": final_msg }),
                    );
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

                    if result.tool_calls.is_empty() || *abort_rx.borrow() {
                        break;
                    }

                    for tc in result.tool_calls {
                        if *abort_rx.borrow() {
                            break;
                        }
                        let start_ev = json!({
                            "type": "tool_execution_start",
                            "toolCallId": tc.tool_call_id,
                            "toolName": tc.tool_name,
                            "args": tc.input,
                        });
                        {
                            live.state.lock().unwrap().tool_events.push(start_ev.clone());
                        }
                        let t_start_seq = live.next_seq();
                        let mut start_frame = start_ev;
                        start_frame["web"] = json!({ "streamId": live.stream_id, "sequence": t_start_seq });
                        self.events.emit_session_event(&live.session_id, &start_frame);

                        let exec_out = tools::execute_tool(
                            &self.storage,
                            &live.cwd,
                            &self.http_client,
                            &tc.tool_name,
                            &tc.input,
                        )
                        .await;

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
                            live.state
                                .lock()
                                .unwrap()
                                .tool_events
                                .retain(|ev| ev.get("toolCallId").and_then(|v| v.as_str()) != Some(&tc.tool_call_id));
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

                        let _ = self.storage.append_entry(
                            &live.session_id,
                            json!({ "type": "message", "message": tool_msg }),
                        );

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
                Err(err) => {
                    if err != "Aborted by user" {
                        terminal_error = Some(err.clone());
                        let err_msg = json!({
                            "role": "assistant",
                            "content": [{ "type": "text", "text": err }],
                            "provider": target.provider,
                            "model": target.model_id,
                            "stopReason": "error",
                            "errorMessage": err,
                            "timestamp": now_epoch_ms(),
                        });
                        let _ = self.storage.append_entry(
                            &live.session_id,
                            json!({ "type": "message", "message": err_msg }),
                        );
                        let m_end_seq = live.next_seq();
                        self.events.emit_session_event(
                            &live.session_id,
                            &json!({
                                "type": "message_end",
                                "message": err_msg,
                                "web": { "streamId": live.stream_id, "sequence": m_end_seq },
                            }),
                        );
                    }
                    break;
                }
            }
        }

        {
            let mut st = live.state.lock().unwrap();
            st.is_running = false;
            st.is_streaming = false;
            st.streaming_message = None;
            st.streaming_message_id = None;
            st.tool_events.clear();
            st.abort_tx = None;
        }

        let seq_turn_end = live.next_seq();
        self.events.emit_session_event(
            &live.session_id,
            &json!({
                "type": "turn_end",
                "web": { "streamId": live.stream_id, "sequence": seq_turn_end },
            }),
        );

        let seq_agent_end = live.next_seq();
        let mut end_frame = json!({
            "type": "agent_end",
            "isTerminal": true,
            "web": { "streamId": live.stream_id, "sequence": seq_agent_end },
        });
        if let Some(err) = terminal_error {
            end_frame["errorMessage"] = json!(err);
        }
        self.events.emit_session_event(&live.session_id, &end_frame);

        self.broadcast_running();
        self.events.emit_running_event(&json!({
            "type": "sessions-changed",
            "sessionIds": [live.session_id],
            "refreshSessionList": true,
        }));
    }
}

pub fn build_system_prompt(cwd: &Path) -> String {
    format!(
        "You are Foxnio + OMP (in-process mobile core engine running locally on this device).\n\
         Working directory: {}\n\
         You have tools to read, write, edit, glob, and grep workspace files, run sandboxed in-process POSIX shell commands (`bash`), run in-process Git operations (`git`), and fetch HTTP/HTTPS URLs (`fetch`).\n\
         Be concise, verify edits directly with read/grep/git diff, and only report observed outputs.",
        cwd.display()
    )
}
