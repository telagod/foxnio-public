use crate::mobile_core::storage::{now_epoch_ms, ResolvedModelTarget};
use crate::mobile_core::tools::ToolSpec;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use tokio::sync::watch;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallItem {
    pub tool_call_id: String,
    pub tool_name: String,
    pub input: Value,
}

#[derive(Debug, Clone)]
pub struct CompletionResult {
    pub content_blocks: Vec<Value>,
    pub tool_calls: Vec<ToolCallItem>,
    pub stop_reason: String,
    pub error_message: Option<String>,
    pub usage: Option<Value>,
}

impl CompletionResult {
    pub fn to_assistant_message(&self, target: &ResolvedModelTarget) -> Value {
        let mut msg = json!({
            "role": "assistant",
            "content": self.content_blocks,
            "provider": target.provider,
            "model": target.model_id,
            "stopReason": self.stop_reason,
            "timestamp": now_epoch_ms(),
        });
        if let Some(ref err) = self.error_message {
            msg["errorMessage"] = json!(err);
        }
        if let Some(ref usage) = self.usage {
            msg["usage"] = usage.clone();
        }
        msg
    }
}

pub async fn stream_completion<F>(
    http_client: &reqwest::Client,
    target: &ResolvedModelTarget,
    system_prompt: &str,
    history: &[Value],
    tools: &[ToolSpec],
    thinking_level: &str,
    abort_rx: &mut watch::Receiver<bool>,
    on_partial: F,
) -> Result<CompletionResult, String>
where
    F: FnMut(Value) + Send,
{
    if *abort_rx.borrow() {
        return Err("Aborted by user".to_string());
    }

    match target.api.as_str() {
        "anthropic-messages" => {
            stream_anthropic(
                http_client,
                target,
                system_prompt,
                history,
                tools,
                thinking_level,
                abort_rx,
                on_partial,
            )
            .await
        }
        "google-generative-ai" | "google-gemini-cli" | "google-vertex" => {
            stream_gemini(
                http_client,
                target,
                system_prompt,
                history,
                tools,
                abort_rx,
                on_partial,
            )
            .await
        }
        _ => {
            stream_openai(
                http_client,
                target,
                system_prompt,
                history,
                tools,
                abort_rx,
                on_partial,
            )
            .await
        }
    }
}

fn msg_text(msg: &Value) -> String {
    if let Some(content) = msg.get("content") {
        if let Some(s) = content.as_str() {
            return s.to_string();
        }
        if let Some(arr) = content.as_array() {
            let parts: Vec<&str> = arr
                .iter()
                .filter_map(|b| {
                    if b.get("type").and_then(|t| t.as_str()) == Some("text") {
                        b.get("text").and_then(|t| t.as_str())
                    } else {
                        None
                    }
                })
                .collect();
            return parts.join("\n");
        }
    }
    String::new()
}

fn build_partial_message(target: &ResolvedModelTarget, blocks: &[Value]) -> Value {
    json!({
        "role": "assistant",
        "content": blocks,
        "provider": target.provider,
        "model": target.model_id,
        "timestamp": now_epoch_ms(),
    })
}

async fn read_sse_stream<F>(
    response: reqwest::Response,
    abort_rx: &mut watch::Receiver<bool>,
    mut on_event: F,
) -> Result<(), String>
where
    F: FnMut(&str, &str) -> Result<bool, String> + Send,
{
    let mut byte_stream = response.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    let mut current_event = String::new();
    let mut current_data: Vec<String> = Vec::new();

    loop {
        tokio::select! {
            changed = abort_rx.changed() => {
                if changed.is_ok() && *abort_rx.borrow() {
                    return Err("Aborted by user".to_string());
                }
            }
            next_chunk = byte_stream.next() => {
                match next_chunk {
                    Some(Ok(bytes)) => {
                        buf.extend_from_slice(&bytes);
                        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                            let line_bytes: Vec<u8> = buf.drain(..=pos).collect();
                            let raw_line = String::from_utf8_lossy(&line_bytes);
                            let line = raw_line.trim_end_matches(['\r', '\n']);
                            if line.is_empty() {
                                if !current_data.is_empty() {
                                    let joined = current_data.join("\n");
                                    let ev_name = if current_event.is_empty() { "message" } else { current_event.as_str() };
                                    let cont = on_event(ev_name, &joined)?;
                                    current_event.clear();
                                    current_data.clear();
                                    if !cont {
                                        return Ok(());
                                    }
                                } else {
                                    current_event.clear();
                                }
                            } else if let Some(ev) = line.strip_prefix("event:") {
                                current_event = ev.trim().to_string();
                            } else if let Some(data) = line.strip_prefix("data:") {
                                let d = data.strip_prefix(' ').unwrap_or(data);
                                current_data.push(d.to_string());
                            }
                        }
                    }
                    Some(Err(err)) => return Err(format!("Stream read error: {err}")),
                    None => {
                        if !buf.is_empty() {
                            let line = String::from_utf8_lossy(&buf);
                            let trimmed = line.trim();
                            if let Some(data) = trimmed.strip_prefix("data:") {
                                let d = data.strip_prefix(' ').unwrap_or(data);
                                current_data.push(d.to_string());
                            }
                        }
                        if !current_data.is_empty() {
                            let joined = current_data.join("\n");
                            let ev_name = if current_event.is_empty() { "message" } else { current_event.as_str() };
                            let _ = on_event(ev_name, &joined)?;
                        }
                        break;
                    }
                }
            }
        }
    }
    Ok(())
}

async fn stream_openai<F>(
    http_client: &reqwest::Client,
    target: &ResolvedModelTarget,
    system_prompt: &str,
    history: &[Value],
    tools: &[ToolSpec],
    abort_rx: &mut watch::Receiver<bool>,
    mut on_partial: F,
) -> Result<CompletionResult, String>
where
    F: FnMut(Value) + Send,
{
    let mut messages = vec![json!({ "role": "system", "content": system_prompt })];
    for m in history {
        match m.get("role").and_then(|r| r.as_str()) {
            Some("user") => {
                messages.push(json!({ "role": "user", "content": msg_text(m) }));
            }
            Some("assistant") => {
                let text = msg_text(m);
                let mut tcs = Vec::new();
                if let Some(blocks) = m.get("content").and_then(|c| c.as_array()) {
                    for b in blocks {
                        if b.get("type").and_then(|t| t.as_str()) == Some("toolCall") {
                            let id = b.get("toolCallId").and_then(|v| v.as_str()).unwrap_or("");
                            let name = b.get("toolName").and_then(|v| v.as_str()).unwrap_or("");
                            let args = b.get("input").cloned().unwrap_or_else(|| json!({}));
                            tcs.push(json!({
                                "id": id,
                                "type": "function",
                                "function": {
                                    "name": name,
                                    "arguments": serde_json::to_string(&args).unwrap_or_else(|_| "{}".to_string()),
                                }
                            }));
                        }
                    }
                }
                let mut msg = json!({
                    "role": "assistant",
                    "content": if text.is_empty() && !tcs.is_empty() { Value::Null } else { json!(text) },
                });
                if !tcs.is_empty() {
                    msg["tool_calls"] = json!(tcs);
                }
                messages.push(msg);
            }
            Some("toolResult") => {
                let id = m.get("toolCallId").and_then(|v| v.as_str()).unwrap_or("");
                messages.push(json!({
                    "role": "tool",
                    "tool_call_id": id,
                    "content": msg_text(m),
                }));
            }
            _ => {}
        }
    }

    let endpoint = if target.base_url.ends_with("/chat/completions") {
        target.base_url.clone()
    } else {
        format!("{}/chat/completions", target.base_url)
    };

    let tool_defs: Vec<Value> = tools
        .iter()
        .map(|t| {
            json!({
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.parameters,
                }
            })
        })
        .collect();

    let mut body = json!({
        "model": target.model_id,
        "messages": messages,
        "stream": true,
    });
    if !tool_defs.is_empty() {
        body["tools"] = json!(tool_defs);
    }

    let mut req = http_client.post(&endpoint).json(&body);
    if !target.auth_none {
        if let Some(ref key) = target.api_key {
            req = req.header("authorization", format!("Bearer {key}"));
        }
    }
    for (k, v) in &target.headers {
        req = req.header(k, v);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Request to {} failed: {e}", target.provider))?;
    if !resp.status().is_success() {
        let code = resp.status();
        let err_text = resp.text().await.unwrap_or_default();
        return Err(format!("HTTP {code} from {}: {err_text}", target.provider));
    }

    let mut reasoning_text = String::new();
    let mut assistant_text = String::new();
    #[derive(Default)]
    struct PartialToolCall {
        id: String,
        name: String,
        args: String,
    }
    let mut tc_map: BTreeMap<usize, PartialToolCall> = BTreeMap::new();
    let mut stop_reason = "stop".to_string();
    let mut usage: Option<Value> = None;

    let build_blocks = |r: &str, t: &str, tcs: &BTreeMap<usize, PartialToolCall>| -> Vec<Value> {
        let mut blocks = Vec::new();
        if !r.is_empty() {
            blocks.push(json!({ "type": "thinking", "thinking": r }));
        }
        if !t.is_empty() {
            blocks.push(json!({ "type": "text", "text": t }));
        }
        for tc in tcs.values() {
            let parsed_input = serde_json::from_str::<Value>(&tc.args).unwrap_or_else(|_| json!({}));
            blocks.push(json!({
                "type": "toolCall",
                "toolCallId": tc.id,
                "toolName": tc.name,
                "input": parsed_input,
            }));
        }
        blocks
    };

    read_sse_stream(resp, abort_rx, |_ev, data| {
        if data.trim() == "[DONE]" {
            return Ok(false);
        }
        let Ok(chunk) = serde_json::from_str::<Value>(data) else {
            return Ok(true);
        };
        if let Some(err) = chunk.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()) {
            return Err(err.to_string());
        }
        if let Some(u) = chunk.get("usage") {
            usage = Some(normalize_openai_usage(u));
        }
        if let Some(choice) = chunk.get("choices").and_then(|c| c.as_array()).and_then(|a| a.first()) {
            if let Some(reason) = choice.get("finish_reason").and_then(|r| r.as_str()) {
                stop_reason = match reason {
                    "tool_calls" | "function_call" => "toolUse".to_string(),
                    "length" => "length".to_string(),
                    _ => "stop".to_string(),
                };
            }
            if let Some(delta) = choice.get("delta") {
                let mut changed = false;
                if let Some(rc) = delta
                    .get("reasoning_content")
                    .or_else(|| delta.get("reasoning"))
                    .and_then(|v| v.as_str())
                {
                    reasoning_text.push_str(rc);
                    changed = true;
                }
                if let Some(txt) = delta.get("content").and_then(|v| v.as_str()) {
                    assistant_text.push_str(txt);
                    changed = true;
                }
                if let Some(tcs) = delta.get("tool_calls").and_then(|v| v.as_array()) {
                    for item in tcs {
                        let idx = item.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                        let entry = tc_map.entry(idx).or_default();
                        if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                            entry.id = id.to_string();
                        }
                        if entry.id.is_empty() {
                            entry.id = format!("tc_{idx}_{}", &Uuid::new_v4().simple().to_string()[..8]);
                        }
                        if let Some(func) = item.get("function") {
                            if let Some(name) = func.get("name").and_then(|v| v.as_str()) {
                                entry.name.push_str(name);
                            }
                            if let Some(args) = func.get("arguments").and_then(|v| v.as_str()) {
                                entry.args.push_str(args);
                            }
                        }
                        changed = true;
                    }
                }
                if changed {
                    let blocks = build_blocks(&reasoning_text, &assistant_text, &tc_map);
                    on_partial(build_partial_message(target, &blocks));
                }
            }
        }
        Ok(true)
    })
    .await?;

    let content_blocks = build_blocks(&reasoning_text, &assistant_text, &tc_map);
    let tool_calls: Vec<ToolCallItem> = tc_map
        .into_values()
        .filter(|tc| !tc.name.is_empty())
        .map(|tc| ToolCallItem {
            tool_call_id: tc.id,
            tool_name: tc.name,
            input: serde_json::from_str::<Value>(&tc.args).unwrap_or_else(|_| json!({})),
        })
        .collect();
    if !tool_calls.is_empty() {
        stop_reason = "toolUse".to_string();
    }

    Ok(CompletionResult {
        content_blocks,
        tool_calls,
        stop_reason,
        error_message: None,
        usage,
    })
}

async fn stream_anthropic<F>(
    http_client: &reqwest::Client,
    target: &ResolvedModelTarget,
    system_prompt: &str,
    history: &[Value],
    tools: &[ToolSpec],
    thinking_level: &str,
    abort_rx: &mut watch::Receiver<bool>,
    mut on_partial: F,
) -> Result<CompletionResult, String>
where
    F: FnMut(Value) + Send,
{
    let mut messages: Vec<Value> = Vec::new();
    for m in history {
        match m.get("role").and_then(|r| r.as_str()) {
            Some("user") => {
                let text = msg_text(m);
                let block = json!({ "type": "text", "text": text });
                if let Some(last) = messages.last_mut() {
                    if last.get("role").and_then(|r| r.as_str()) == Some("user") {
                        if let Some(arr) = last.get_mut("content").and_then(|c| c.as_array_mut()) {
                            arr.push(block);
                            continue;
                        }
                    }
                }
                messages.push(json!({ "role": "user", "content": [block] }));
            }
            Some("assistant") => {
                let mut blocks = Vec::new();
                if let Some(arr) = m.get("content").and_then(|c| c.as_array()) {
                    for b in arr {
                        match b.get("type").and_then(|t| t.as_str()) {
                            Some("text") => {
                                if let Some(t) = b.get("text").and_then(|v| v.as_str()) {
                                    if !t.is_empty() {
                                        blocks.push(json!({ "type": "text", "text": t }));
                                    }
                                }
                            }
                            Some("toolCall") => {
                                blocks.push(json!({
                                    "type": "tool_use",
                                    "id": b.get("toolCallId").and_then(|v| v.as_str()).unwrap_or(""),
                                    "name": b.get("toolName").and_then(|v| v.as_str()).unwrap_or(""),
                                    "input": b.get("input").cloned().unwrap_or_else(|| json!({})),
                                }));
                            }
                            _ => {}
                        }
                    }
                }
                if blocks.is_empty() {
                    blocks.push(json!({ "type": "text", "text": "" }));
                }
                messages.push(json!({ "role": "assistant", "content": blocks }));
            }
            Some("toolResult") => {
                let block = json!({
                    "type": "tool_result",
                    "tool_use_id": m.get("toolCallId").and_then(|v| v.as_str()).unwrap_or(""),
                    "content": msg_text(m),
                    "is_error": m.get("isError").and_then(|v| v.as_bool()).unwrap_or(false),
                });
                if let Some(last) = messages.last_mut() {
                    if last.get("role").and_then(|r| r.as_str()) == Some("user") {
                        if let Some(arr) = last.get_mut("content").and_then(|c| c.as_array_mut()) {
                            arr.push(block);
                            continue;
                        }
                    }
                }
                messages.push(json!({ "role": "user", "content": [block] }));
            }
            _ => {}
        }
    }

    let endpoint = if target.base_url.ends_with("/messages") {
        target.base_url.clone()
    } else if target.base_url.ends_with("/v1") {
        format!("{}/messages", target.base_url)
    } else {
        format!("{}/v1/messages", target.base_url)
    };

    let tool_defs: Vec<Value> = tools
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": t.description,
                "input_schema": t.parameters,
            })
        })
        .collect();

    let mut body = json!({
        "model": target.model_id,
        "system": system_prompt,
        "messages": messages,
        "max_tokens": target.max_tokens.max(1024),
        "stream": true,
    });
    if !tool_defs.is_empty() {
        body["tools"] = json!(tool_defs);
    }
    if target.reasoning && thinking_level != "off" {
        let budget = match thinking_level {
            "minimal" => 1024,
            "low" => 2048,
            "high" | "xhigh" | "max" => 8192,
            _ => 4096,
        };
        if (target.max_tokens as usize) > budget + 512 {
            body["thinking"] = json!({ "type": "enabled", "budget_tokens": budget });
        }
    }

    let mut req = http_client
        .post(&endpoint)
        .header("anthropic-version", "2023-06-01")
        .json(&body);
    if !target.auth_none {
        if let Some(ref key) = target.api_key {
            req = req.header("x-api-key", key);
        }
    }
    for (k, v) in &target.headers {
        req = req.header(k, v);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Request to {} failed: {e}", target.provider))?;
    if !resp.status().is_success() {
        let code = resp.status();
        let err_text = resp.text().await.unwrap_or_default();
        return Err(format!("HTTP {code} from {}: {err_text}", target.provider));
    }

    enum BlockAcc {
        Thinking(String),
        Text(String),
        Tool {
            id: String,
            name: String,
            raw_json: String,
        },
    }
    let mut blocks: BTreeMap<usize, BlockAcc> = BTreeMap::new();
    let mut stop_reason = "stop".to_string();
    let mut input_tokens = 0u64;
    let mut output_tokens = 0u64;

    let render = |blocks: &BTreeMap<usize, BlockAcc>| -> Vec<Value> {
        blocks
            .values()
            .map(|b| match b {
                BlockAcc::Thinking(t) => json!({ "type": "thinking", "thinking": t }),
                BlockAcc::Text(t) => json!({ "type": "text", "text": t }),
                BlockAcc::Tool { id, name, raw_json } => {
                    let input = serde_json::from_str::<Value>(raw_json).unwrap_or_else(|_| json!({}));
                    json!({
                        "type": "toolCall",
                        "toolCallId": id,
                        "toolName": name,
                        "input": input,
                    })
                }
            })
            .collect()
    };

    read_sse_stream(resp, abort_rx, |ev, data| {
        let Ok(payload) = serde_json::from_str::<Value>(data) else {
            return Ok(true);
        };
        if ev == "error" || payload.get("type").and_then(|v| v.as_str()) == Some("error") {
            let msg = payload
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(|m| m.as_str())
                .unwrap_or("Anthropic API error");
            return Err(msg.to_string());
        }
        match ev {
            "message_start" => {
                if let Some(it) = payload
                    .get("message")
                    .and_then(|m| m.get("usage"))
                    .and_then(|u| u.get("input_tokens"))
                    .and_then(|v| v.as_u64())
                {
                    input_tokens = it;
                }
            }
            "content_block_start" => {
                let idx = payload.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                if let Some(cb) = payload.get("content_block") {
                    match cb.get("type").and_then(|v| v.as_str()) {
                        Some("thinking") => {
                            let initial = cb.get("thinking").and_then(|v| v.as_str()).unwrap_or("");
                            blocks.insert(idx, BlockAcc::Thinking(initial.to_string()));
                        }
                        Some("tool_use") => {
                            let id = cb.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let name = cb.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            blocks.insert(
                                idx,
                                BlockAcc::Tool {
                                    id,
                                    name,
                                    raw_json: String::new(),
                                },
                            );
                        }
                        _ => {
                            let initial = cb.get("text").and_then(|v| v.as_str()).unwrap_or("");
                            blocks.insert(idx, BlockAcc::Text(initial.to_string()));
                        }
                    }
                    on_partial(build_partial_message(target, &render(&blocks)));
                }
            }
            "content_block_delta" => {
                let idx = payload.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                if let (Some(acc), Some(delta)) = (blocks.get_mut(&idx), payload.get("delta")) {
                    match delta.get("type").and_then(|v| v.as_str()) {
                        Some("text_delta") => {
                            if let (BlockAcc::Text(t), Some(d)) =
                                (acc, delta.get("text").and_then(|v| v.as_str()))
                            {
                                t.push_str(d);
                            }
                        }
                        Some("thinking_delta") => {
                            if let (BlockAcc::Thinking(t), Some(d)) =
                                (acc, delta.get("thinking").and_then(|v| v.as_str()))
                            {
                                t.push_str(d);
                            }
                        }
                        Some("input_json_delta") => {
                            if let (BlockAcc::Tool { raw_json, .. }, Some(d)) =
                                (acc, delta.get("partial_json").and_then(|v| v.as_str()))
                            {
                                raw_json.push_str(d);
                            }
                        }
                        _ => {}
                    }
                    on_partial(build_partial_message(target, &render(&blocks)));
                }
            }
            "message_delta" => {
                if let Some(sr) = payload
                    .get("delta")
                    .and_then(|d| d.get("stop_reason"))
                    .and_then(|v| v.as_str())
                {
                    stop_reason = match sr {
                        "tool_use" => "toolUse".to_string(),
                        "max_tokens" => "length".to_string(),
                        _ => "stop".to_string(),
                    };
                }
                if let Some(ot) = payload
                    .get("usage")
                    .and_then(|u| u.get("output_tokens"))
                    .and_then(|v| v.as_u64())
                {
                    output_tokens = ot;
                }
            }
            "message_stop" => return Ok(false),
            _ => {}
        }
        Ok(true)
    })
    .await?;

    let content_blocks = render(&blocks);
    let tool_calls: Vec<ToolCallItem> = blocks
        .into_values()
        .filter_map(|b| match b {
            BlockAcc::Tool { id, name, raw_json } if !name.is_empty() => Some(ToolCallItem {
                tool_call_id: id,
                tool_name: name,
                input: serde_json::from_str::<Value>(&raw_json).unwrap_or_else(|_| json!({})),
            }),
            _ => None,
        })
        .collect();
    if !tool_calls.is_empty() {
        stop_reason = "toolUse".to_string();
    }

    let usage = Some(json!({
        "input": input_tokens,
        "output": output_tokens,
        "cacheRead": 0,
        "cacheWrite": 0,
        "totalTokens": input_tokens + output_tokens,
        "cost": { "input": 0.0, "output": 0.0, "cacheRead": 0.0, "cacheWrite": 0.0, "total": 0.0 },
    }));

    Ok(CompletionResult {
        content_blocks,
        tool_calls,
        stop_reason,
        error_message: None,
        usage,
    })
}

async fn stream_gemini<F>(
    http_client: &reqwest::Client,
    target: &ResolvedModelTarget,
    system_prompt: &str,
    history: &[Value],
    tools: &[ToolSpec],
    abort_rx: &mut watch::Receiver<bool>,
    mut on_partial: F,
) -> Result<CompletionResult, String>
where
    F: FnMut(Value) + Send,
{
    let mut contents: Vec<Value> = Vec::new();
    for m in history {
        match m.get("role").and_then(|r| r.as_str()) {
            Some("user") => {
                contents.push(json!({
                    "role": "user",
                    "parts": [{ "text": msg_text(m) }],
                }));
            }
            Some("assistant") => {
                let mut parts = Vec::new();
                if let Some(arr) = m.get("content").and_then(|c| c.as_array()) {
                    for b in arr {
                        match b.get("type").and_then(|t| t.as_str()) {
                            Some("text") => {
                                if let Some(t) = b.get("text").and_then(|v| v.as_str()) {
                                    if !t.is_empty() {
                                        parts.push(json!({ "text": t }));
                                    }
                                }
                            }
                            Some("toolCall") => {
                                parts.push(json!({
                                    "functionCall": {
                                        "name": b.get("toolName").and_then(|v| v.as_str()).unwrap_or(""),
                                        "args": b.get("input").cloned().unwrap_or_else(|| json!({})),
                                    }
                                }));
                            }
                            _ => {}
                        }
                    }
                }
                if !parts.is_empty() {
                    contents.push(json!({ "role": "model", "parts": parts }));
                }
            }
            Some("toolResult") => {
                let part = json!({
                    "functionResponse": {
                        "name": m.get("toolName").and_then(|v| v.as_str()).unwrap_or("tool"),
                        "response": {
                            "output": msg_text(m),
                            "isError": m.get("isError").and_then(|v| v.as_bool()).unwrap_or(false),
                        }
                    }
                });
                if let Some(last) = contents.last_mut() {
                    if last.get("role").and_then(|r| r.as_str()) == Some("user") {
                        if let Some(arr) = last.get_mut("parts").and_then(|c| c.as_array_mut()) {
                            arr.push(part);
                            continue;
                        }
                    }
                }
                contents.push(json!({ "role": "user", "parts": [part] }));
            }
            _ => {}
        }
    }

    let prefix = if target.base_url.ends_with("/v1beta") || target.base_url.ends_with("/v1") {
        target.base_url.clone()
    } else {
        format!("{}/v1beta", target.base_url)
    };
    let endpoint = format!("{prefix}/models/{}:streamGenerateContent?alt=sse", target.model_id);

    let decls: Vec<Value> = tools
        .iter()
        .map(|t| {
            json!({
                "name": t.name,
                "description": t.description,
                "parameters": t.parameters,
            })
        })
        .collect();

    let mut body = json!({
        "systemInstruction": { "parts": [{ "text": system_prompt }] },
        "contents": contents,
        "generationConfig": { "maxOutputTokens": target.max_tokens },
    });
    if !decls.is_empty() {
        body["tools"] = json!([{ "functionDeclarations": decls }]);
    }

    let mut req = http_client.post(&endpoint).json(&body);
    if !target.auth_none {
        if let Some(ref key) = target.api_key {
            req = req.header("x-goog-api-key", key);
        }
    }
    for (k, v) in &target.headers {
        req = req.header(k, v);
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("Request to {} failed: {e}", target.provider))?;
    if !resp.status().is_success() {
        let code = resp.status();
        let err_text = resp.text().await.unwrap_or_default();
        return Err(format!("HTTP {code} from {}: {err_text}", target.provider));
    }

    let mut thinking_text = String::new();
    let mut assistant_text = String::new();
    let mut tool_calls = Vec::new();
    let mut usage: Option<Value> = None;

    let build_blocks = |r: &str, t: &str, tcs: &[ToolCallItem]| -> Vec<Value> {
        let mut blocks = Vec::new();
        if !r.is_empty() {
            blocks.push(json!({ "type": "thinking", "thinking": r }));
        }
        if !t.is_empty() {
            blocks.push(json!({ "type": "text", "text": t }));
        }
        for tc in tcs {
            blocks.push(json!({
                "type": "toolCall",
                "toolCallId": tc.tool_call_id,
                "toolName": tc.tool_name,
                "input": tc.input,
            }));
        }
        blocks
    };

    read_sse_stream(resp, abort_rx, |_ev, data| {
        let Ok(payload) = serde_json::from_str::<Value>(data) else {
            return Ok(true);
        };
        if let Some(err) = payload.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()) {
            return Err(err.to_string());
        }
        if let Some(u) = payload.get("usageMetadata") {
            let input = u.get("promptTokenCount").and_then(|v| v.as_u64()).unwrap_or(0);
            let output = u.get("candidatesTokenCount").and_then(|v| v.as_u64()).unwrap_or(0);
            usage = Some(json!({
                "input": input,
                "output": output,
                "cacheRead": 0,
                "cacheWrite": 0,
                "totalTokens": input + output,
                "cost": { "input": 0.0, "output": 0.0, "cacheRead": 0.0, "cacheWrite": 0.0, "total": 0.0 },
            }));
        }
        if let Some(parts) = payload
            .get("candidates")
            .and_then(|c| c.as_array())
            .and_then(|a| a.first())
            .and_then(|c| c.get("content"))
            .and_then(|c| c.get("parts"))
            .and_then(|p| p.as_array())
        {
            for p in parts {
                if let Some(txt) = p.get("text").and_then(|v| v.as_str()) {
                    if p.get("thought").and_then(|v| v.as_bool()) == Some(true) {
                        thinking_text.push_str(txt);
                    } else {
                        assistant_text.push_str(txt);
                    }
                }
                if let Some(fc) = p.get("functionCall") {
                    let name = fc.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    if !name.is_empty() {
                        let args = fc.get("args").cloned().unwrap_or_else(|| json!({}));
                        tool_calls.push(ToolCallItem {
                            tool_call_id: format!("gem_{}", &Uuid::new_v4().simple().to_string()[..10]),
                            tool_name: name,
                            input: args,
                        });
                    }
                }
            }
            on_partial(build_partial_message(
                target,
                &build_blocks(&thinking_text, &assistant_text, &tool_calls),
            ));
        }
        Ok(true)
    })
    .await?;

    let content_blocks = build_blocks(&thinking_text, &assistant_text, &tool_calls);
    let stop_reason = if tool_calls.is_empty() { "stop" } else { "toolUse" }.to_string();
    Ok(CompletionResult {
        content_blocks,
        tool_calls,
        stop_reason,
        error_message: None,
        usage,
    })
}

fn normalize_openai_usage(u: &Value) -> Value {
    let input = u.get("prompt_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
    let output = u.get("completion_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
    json!({
        "input": input,
        "output": output,
        "cacheRead": 0,
        "cacheWrite": 0,
        "totalTokens": input + output,
        "cost": { "input": 0.0, "output": 0.0, "cacheRead": 0.0, "cacheWrite": 0.0, "total": 0.0 },
    })
}
