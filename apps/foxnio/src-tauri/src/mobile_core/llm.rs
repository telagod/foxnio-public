use crate::mobile_core::storage::{extract_message_plain_text as msg_text, now_epoch_ms, ResolvedModelTarget};
use crate::mobile_core::tools::ToolSpec;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use uuid::Uuid;

mod responses;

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
            "api": target.api,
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
    on_partial: F,
) -> Result<CompletionResult, String>
where
    F: FnMut(Value) + Send,
{
    let result = match Format::from_api(&target.api)? {
        Format::Anthropic => {
            stream_anthropic(
                http_client,
                target,
                system_prompt,
                history,
                tools,
                thinking_level,
                on_partial,
            )
            .await
        }
        Format::Gemini => {
            stream_gemini(
                http_client,
                target,
                system_prompt,
                history,
                tools,
                thinking_level,
                on_partial,
            )
            .await
        }
        Format::Responses => {
            responses::stream(http_client, target, system_prompt, history, tools, thinking_level, on_partial).await
        }
        Format::OpenAi => {
            stream_openai(
                http_client,
                target,
                system_prompt,
                history,
                tools,
                thinking_level,
                on_partial,
            )
            .await
        }
    };
    let result = result.and_then(|response| {
        if response.tool_calls.is_empty() && !response.content_blocks.iter().any(|block|
            block["type"] == "text" && block["text"].as_str().is_some_and(|s| !s.trim().is_empty())
        ) {
            return Err(format!("No text or tool calls received from {}", target.provider));
        }
        if response.tool_calls.iter().any(|call| call.tool_name.trim().is_empty() || !call.input.is_object()) {
            return Err("Invalid tool call returned by the model".into());
        }
        Ok(response)
    });
    result.map_err(|mut error| {
        // Provider errors may echo a request header. They are saved in the transcript.
        for secret in target.api_key.iter().chain(target.headers.values()).filter(|s| !s.is_empty()) {
            error = error.replace(secret, "[redacted]");
        }
        error
    })
}

#[derive(Clone, Copy)]
pub(super) enum Format {
    OpenAi,
    Responses,
    Anthropic,
    Gemini,
}

impl Format {
    pub(super) fn from_api(api: &str) -> Result<Self, String> {
        match api {
            "openai-completions" => Ok(Self::OpenAi),
            "openai-responses" => Ok(Self::Responses),
            "anthropic-messages" => Ok(Self::Anthropic),
            "google-generative-ai" | "google-gemini-cli" | "google-vertex" => Ok(Self::Gemini),
            _ => Err(format!("Unsupported on-device model API: {api}")),
        }
    }
}

fn user_parts(msg: &Value, format: Format) -> Vec<Value> {
    let text = msg_text(msg);
    let mut parts = Vec::new();
    if !text.is_empty() {
        parts.push(match format {
            Format::Gemini => json!({ "text": text }),
            Format::Responses => json!({ "type": "input_text", "text": text }),
            _ => json!({ "type": "text", "text": text }),
        });
    }
    for block in msg["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "image") {
        let (Some(mime), Some(data)) = (block["mimeType"].as_str(), block["data"].as_str()) else { continue };
        parts.push(match format {
            Format::Responses => json!({
                "type": "input_image", "image_url": format!("data:{mime};base64,{data}"),
            }),
            Format::OpenAi => json!({
                "type": "image_url", "image_url": { "url": format!("data:{mime};base64,{data}") },
            }),
            Format::Anthropic => json!({
                "type": "image", "source": { "type": "base64", "media_type": mime, "data": data },
            }),
            Format::Gemini => json!({ "inlineData": { "mimeType": mime, "data": data } }),
        });
    }
    parts
}

async fn send_request(req: reqwest::RequestBuilder, provider: &str) -> Result<reqwest::Response, String> {
    let resp = req.send().await.map_err(|e| format!("Request to {provider} failed: {}", e.without_url()))?;
    if !resp.status().is_success() {
        let code = resp.status();
        let text = resp.text().await.map_err(|e| format!("HTTP {code} from {provider}: {}", e.without_url()))?;
        return Err(format!("HTTP {code} from {provider}: {text}"));
    }
    Ok(resp)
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

fn parse_frame(data: &str) -> Result<Value, String> {
    serde_json::from_str(data).map_err(|e| format!("Invalid JSON in model stream: {e}"))
}

// Partial previews may have unfinished arguments. Execute only a complete object.
fn parse_tool_args(raw: &str) -> Result<Value, String> {
    serde_json::from_str(raw).map_err(|e| format!("Invalid tool arguments: {e}"))
}

async fn read_sse_stream<F>(
    response: reqwest::Response,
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
        match byte_stream.next().await {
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
            Some(Err(err)) => return Err(format!("Stream read error: {}", err.without_url())),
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
    Ok(())
}

async fn openai_request(
    http_client: &reqwest::Client,
    target: &ResolvedModelTarget,
    path: &str,
    body: &Value,
) -> Result<reqwest::Response, String> {
    let endpoint = if target.base_url.ends_with(&format!("/{path}")) {
        target.base_url.clone()
    } else {
        format!("{}/{path}", target.base_url)
    };
    let mut req = http_client.post(&endpoint).json(body);
    if !target.auth_none {
        if let Some(ref key) = target.api_key {
            req = req.header("authorization", format!("Bearer {key}"));
        }
    }
    for (k, v) in &target.headers {
        req = req.header(k, v);
    }

    send_request(req, &target.provider).await
}

fn chat_request_body(
    target: &ResolvedModelTarget,
    system_prompt: &str,
    history: &[Value],
    tools: &[ToolSpec],
    thinking_level: &str,
) -> Value {
    let deepseek = url::Url::parse(&target.base_url)
        .is_ok_and(|url| url.host_str() == Some("api.deepseek.com"));
    let mut messages = vec![json!({ "role": "system", "content": system_prompt })];
    for m in history {
        match m.get("role").and_then(|r| r.as_str()) {
            Some("user") => {
                let parts = user_parts(m, Format::OpenAi);
                let content = if parts.len() == 1 && parts[0]["type"] == "text" {
                    parts.into_iter().next().unwrap()["text"].take()
                } else {
                    Value::Array(parts)
                };
                messages.push(json!({ "role": "user", "content": content }));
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
                // DeepSeek requires its original reasoning on subsequent tool turns.
                if deepseek && !tools.is_empty() && m["provider"] == target.provider && m["api"] == target.api {
                    if let Some(thinking) = m["content"].as_array().and_then(|blocks| {
                        blocks.iter().find(|b| b["type"] == "thinking")
                    }) {
                        msg["reasoning_content"] = thinking["thinking"].clone();
                    }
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
        "stream_options": { "include_usage": true },
    });
    if target.reasoning && !matches!(thinking_level, "off" | "auto") {
        body["reasoning_effort"] = json!(thinking_level);
    }
    if deepseek && thinking_level == "off" {
        body["thinking"] = json!({"type": "disabled"});
    }
    if !tool_defs.is_empty() {
        body["tools"] = json!(tool_defs);
    }
    body
}

async fn stream_openai<F>(
    http_client: &reqwest::Client,
    target: &ResolvedModelTarget,
    system_prompt: &str,
    history: &[Value],
    tools: &[ToolSpec],
    thinking_level: &str,
    mut on_partial: F,
) -> Result<CompletionResult, String>
where
    F: FnMut(Value) + Send,
{
    let body = chat_request_body(target, system_prompt, history, tools, thinking_level);
    let resp = openai_request(http_client, target, "chat/completions", &body).await?;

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

    read_sse_stream(resp, |_ev, data| {
        if data.trim() == "[DONE]" {
            return Ok(false);
        }
        let chunk = parse_frame(data)?;
        if let Some(err) = chunk.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()) {
            return Err(err.to_string());
        }
        if let Some(u) = chunk.get("usage").filter(|u| u.is_object()) {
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
    let mut tool_calls = Vec::new();
    for tc in tc_map.into_values() {
        tool_calls.push(ToolCallItem {
            tool_call_id: tc.id,
            tool_name: tc.name,
            input: parse_tool_args(&tc.args)?,
        });
    }
    if !tool_calls.is_empty() {
        if stop_reason == "length" {
            return Err("Model output limit reached during a tool call".into());
        }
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
    mut on_partial: F,
) -> Result<CompletionResult, String>
where
    F: FnMut(Value) + Send,
{
    let mut messages: Vec<Value> = Vec::new();
    for m in history {
        match m.get("role").and_then(|r| r.as_str()) {
            Some("user") => {
                let blocks = user_parts(m, Format::Anthropic);
                if let Some(last) = messages.last_mut() {
                    if last.get("role").and_then(|r| r.as_str()) == Some("user") {
                        if let Some(arr) = last.get_mut("content").and_then(|c| c.as_array_mut()) {
                            arr.extend(blocks);
                            continue;
                        }
                    }
                }
                messages.push(json!({ "role": "user", "content": blocks }));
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
    if target.reasoning && !matches!(thinking_level, "off" | "auto") {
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

    let resp = send_request(req, &target.provider).await?;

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
    let mut cache_read = 0u64;
    let mut cache_write = 0u64;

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

    read_sse_stream(resp, |ev, data| {
        let payload = parse_frame(data)?;
        if ev == "error" || payload.get("type").and_then(|v| v.as_str()) == Some("error") {
            let msg = payload
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(|m| m.as_str())
                .unwrap_or("Anthropic API error");
            return Err(msg.to_string());
        }
        let ev = payload["type"].as_str().unwrap_or(ev);
        match ev {
            "message_start" => {
                let u = &payload["message"]["usage"];
                input_tokens = u["input_tokens"].as_u64().unwrap_or_default();
                output_tokens = u["output_tokens"].as_u64().unwrap_or_default();
                cache_read = u["cache_read_input_tokens"].as_u64().unwrap_or_default();
                cache_write = u["cache_creation_input_tokens"].as_u64().unwrap_or_default();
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
                                    raw_json: cb.get("input").filter(|v| v.as_object().is_some_and(|o| !o.is_empty()))
                                        .map(Value::to_string).unwrap_or_default(),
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
    let mut tool_calls = Vec::new();
    for block in blocks.into_values() {
        if let BlockAcc::Tool { id, name, raw_json } = block {
            tool_calls.push(ToolCallItem {
                tool_call_id: id,
                tool_name: name,
                input: if raw_json.is_empty() { json!({}) } else { parse_tool_args(&raw_json)? },
            });
        }
    }
    if !tool_calls.is_empty() {
        if stop_reason == "length" {
            return Err("Model output limit reached during a tool call".into());
        }
        stop_reason = "toolUse".to_string();
    }

    let usage = Some(token_usage(input_tokens, output_tokens, cache_read, cache_write, 0));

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
    thinking_level: &str,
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
                    "parts": user_parts(m, Format::Gemini),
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
    if target.reasoning && thinking_level != "auto" {
        let config = if target.model_id.starts_with("gemini-3") {
            let level = match thinking_level {
                "off" | "minimal" if target.model_id.contains("flash") => "minimal",
                "off" | "minimal" | "low" => "low",
                "medium" if target.model_id.contains("flash") => "medium",
                _ => "high",
            };
            json!({ "thinkingLevel": level })
        } else {
            let budget = match thinking_level {
                "off" if target.model_id.contains("flash") => 0,
                "off" | "minimal" => 1024,
                "low" => 2048,
                "medium" => 4096,
                _ => 8192,
            };
            json!({ "thinkingBudget": budget })
        };
        body["generationConfig"]["thinkingConfig"] = config;
    }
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

    let resp = send_request(req, &target.provider).await?;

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

    read_sse_stream(resp, |_ev, data| {
        let payload = parse_frame(data)?;
        if let Some(err) = payload.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()) {
            return Err(err.to_string());
        }
        if let Some(u) = payload.get("usageMetadata") {
            usage = Some(normalize_gemini_usage(u));
        }
        if payload["candidates"][0]["finishReason"] == "MAX_TOKENS" {
            return Err("Model output limit reached".into());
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
    let input = u["prompt_tokens"].as_u64().unwrap_or_default();
    let output = u["completion_tokens"].as_u64().unwrap_or_default();
    let cached = u["prompt_tokens_details"]["cached_tokens"].as_u64().unwrap_or_default().min(input);
    let reasoning = u["completion_tokens_details"]["reasoning_tokens"].as_u64().unwrap_or_default();
    token_usage(input - cached, output, cached, 0, reasoning)
}

fn normalize_gemini_usage(u: &Value) -> Value {
    let input = u["promptTokenCount"].as_u64().unwrap_or_default();
    let cached = u["cachedContentTokenCount"].as_u64().unwrap_or_default().min(input);
    let tool_input = u["toolUsePromptTokenCount"].as_u64().unwrap_or_default();
    let reasoning = u["thoughtsTokenCount"].as_u64().unwrap_or_default();
    let output = u["candidatesTokenCount"].as_u64().unwrap_or_default().saturating_add(reasoning);
    token_usage((input - cached).saturating_add(tool_input), output, cached, 0, reasoning)
}

// OMP reports uncached input and includes reasoning in the output total.
fn token_usage(input: u64, output: u64, read: u64, write: u64, reasoning: u64) -> Value {
    json!({
        "input": input, "output": output, "reasoning": reasoning,
        "cacheRead": read, "cacheWrite": write,
        "totalTokens": input.saturating_add(output).saturating_add(read).saturating_add(write),
        "cost": { "input": 0.0, "output": 0.0, "cacheRead": 0.0, "cacheWrite": 0.0, "total": 0.0 },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deepseek_tool_turns_replay_only_matching_provider_reasoning_and_respect_off() {
        let mut target = ResolvedModelTarget {
            provider: "deepseek".into(),
            model_id: "deepseek-flash".into(),
            api: "openai-completions".into(),
            base_url: "https://api.deepseek.com/v1".into(),
            api_key: None,
            auth_none: true,
            headers: BTreeMap::new(),
            max_tokens: 4096,
            reasoning: true,
        };
        let tools = crate::mobile_core::tools::available_tools();
        let history = [
            json!({"role":"assistant","provider":"other","api":"openai-completions",
                "content":[{"type":"thinking","thinking":"other-provider"},{"type":"text","text":"Done"}]}),
            json!({"role":"assistant","provider":"deepseek","api":"openai-completions","content":[
                {"type":"thinking","thinking":"test-replay"},
                {"type":"toolCall","toolCallId":"tool_1","toolName":"read","input":{"path":"index.html"}}
            ]}),
            json!({"role":"toolResult","toolCallId":"tool_1","content":"<title>Test</title>"}),
        ];
        let body = chat_request_body(&target, "test", &history, &tools, "low");
        assert_eq!(body["reasoning_effort"], "low");
        assert_eq!(body["messages"][2]["reasoning_content"], "test-replay");
        assert_eq!(body["messages"][2]["tool_calls"][0]["id"], "tool_1");
        assert_eq!(body["messages"][3]["tool_call_id"], "tool_1");
        assert!(!body.to_string().contains("other-provider"));
        let off = chat_request_body(&target, "test", &history, &[], "off");
        assert_eq!(off["thinking"]["type"], "disabled");
        assert!(!off.to_string().contains("test-replay"));
        target.base_url = "https://example.com/v1".into();
        let other = chat_request_body(&target, "test", &history, &tools, "off");
        assert!(other.get("thinking").is_none());
        assert!(!other.to_string().contains("test-replay"));
    }

    #[test]
    fn cache_and_reasoning_are_counted_once_for_each_protocol() {
        let chat = normalize_openai_usage(&json!({
            "prompt_tokens": 24, "completion_tokens": 9, "prompt_tokens_details": {"cached_tokens": 10},
            "completion_tokens_details": {"reasoning_tokens": 4},
        }));
        let gemini = normalize_gemini_usage(&json!({
            "promptTokenCount": 22, "cachedContentTokenCount": 10, "toolUsePromptTokenCount": 2,
            "candidatesTokenCount": 5, "thoughtsTokenCount": 4,
        }));
        assert_eq!(chat, gemini);
        assert_eq!(chat["input"], 14);
        assert_eq!(chat["output"], 9);
        assert_eq!(chat["reasoning"], 4);
        assert_eq!(chat["cacheRead"], 10);
        assert_eq!(chat["totalTokens"], 33);
        assert_eq!(token_usage(4, 9, 10, 10, 0)["totalTokens"], 33);
    }
}
