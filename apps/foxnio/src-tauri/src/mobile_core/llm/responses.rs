// OpenAI Responses uses flat input items, including tool calls and their outputs.
// Rebuild the selected branch on every request so editing and forking need no
// provider-side conversation or previous_response_id.
use super::{
    build_partial_message, msg_text, openai_request, parse_frame, parse_tool_args, read_sse_stream,
    user_parts, CompletionResult, Format, ResolvedModelTarget, ToolCallItem, ToolSpec,
};
use serde_json::{json, Value};

fn input_items(history: &[Value], target: &ResolvedModelTarget) -> Vec<Value> {
    let mut input = Vec::new();
    for message in history {
        match message["role"].as_str() {
            Some("user") => input.push(json!({
                "role": "user", "content": user_parts(message, Format::Responses),
            })),
            Some("assistant") => {
                for part in message["content"].as_array().into_iter().flatten() {
                    match part["type"].as_str() {
                        Some("text") => input.push(json!({
                            "role": "assistant", "content": part["text"],
                        })),
                        Some("toolCall") => input.push(json!({
                            "type": "function_call", "call_id": part["toolCallId"],
                            "name": part["toolName"], "arguments": part["input"].to_string(),
                        })),
                        // Opaque reasoning items only belong to the model that produced them.
                        Some("thinking") if message["provider"] == target.provider
                            && message["model"] == target.model_id && message["api"] == target.api =>
                        {
                            if let Some(item) = part["thinkingSignature"].as_str()
                                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                                .filter(|v| v["type"] == "reasoning" && v["encrypted_content"].is_string())
                            {
                                input.push(item);
                            }
                        }
                        _ => {}
                    }
                }
            }
            Some("toolResult") => input.push(json!({
                "type": "function_call_output", "call_id": message["toolCallId"],
                "output": msg_text(message),
            })),
            _ => {}
        }
    }
    input
}

fn completed(response: &Value) -> Result<CompletionResult, String> {
    let mut content_blocks = Vec::new();
    let mut tool_calls = Vec::new();
    for item in response["output"].as_array().ok_or("Missing response output")? {
        match item["type"].as_str() {
            Some("message") => {
                for part in item["content"].as_array().into_iter().flatten() {
                    if let Some(text) = part["text"].as_str().or_else(|| part["refusal"].as_str()) {
                        content_blocks.push(json!({ "type": "text", "text": text }));
                    }
                }
            }
            Some("reasoning") => {
                let summary = item["summary"].as_array().into_iter().flatten()
                    .filter_map(|s| s["text"].as_str()).collect::<Vec<_>>().join("\n");
                let mut block = json!({ "type": "thinking", "thinking": summary });
                if item["encrypted_content"].is_string() {
                    block["thinkingSignature"] = json!(item.to_string());
                }
                content_blocks.push(block);
            }
            Some("function_call") => {
                let id = item["call_id"].as_str().ok_or("Missing function call id")?;
                let name = item["name"].as_str().ok_or("Missing function name")?;
                let input = parse_tool_args(item["arguments"].as_str().ok_or("Missing function arguments")?)?;
                content_blocks.push(json!({
                    "type": "toolCall", "toolCallId": id, "toolName": name, "input": input,
                }));
                tool_calls.push(ToolCallItem {
                    tool_call_id: id.into(), tool_name: name.into(), input,
                });
            }
            _ => {}
        }
    }
    let usage = response.get("usage").filter(|u| u.is_object()).map(|u| {
        let input = u["input_tokens"].as_u64().unwrap_or_default();
        let output = u["output_tokens"].as_u64().unwrap_or_default();
        let cached = u["input_tokens_details"]["cached_tokens"].as_u64().unwrap_or_default().min(input);
        let reasoning = u["output_tokens_details"]["reasoning_tokens"].as_u64().unwrap_or_default();
        super::token_usage(input - cached, output, cached, 0, reasoning)
    });
    Ok(CompletionResult {
        stop_reason: if tool_calls.is_empty() { "stop" } else { "toolUse" }.into(),
        content_blocks, tool_calls, error_message: None, usage,
    })
}

pub(super) async fn stream<F: FnMut(Value) + Send>(
    client: &reqwest::Client,
    target: &ResolvedModelTarget,
    system_prompt: &str,
    history: &[Value],
    tools: &[ToolSpec],
    thinking_level: &str,
    mut on_partial: F,
) -> Result<CompletionResult, String> {
    let mut body = json!({
        "model": target.model_id, "instructions": system_prompt, "stream": true, "store": false,
        "input": input_items(history, target), "max_output_tokens": target.max_tokens,
        "tools": tools.iter().map(|tool| json!({
            "type": "function", "name": tool.name, "description": tool.description,
            "parameters": tool.parameters, "strict": false,
        })).collect::<Vec<_>>(),
    });
    if target.reasoning {
        body["include"] = json!(["reasoning.encrypted_content"]);
        if !matches!(thinking_level, "auto" | "off") {
            body["reasoning"] = json!({ "effort": thinking_level });
        }
    }
    let response = openai_request(client, target, "responses", &body).await?;
    let mut text = String::new();
    let mut result = None;
    read_sse_stream(response, |event, data| {
        let frame = parse_frame(data)?;
        match frame["type"].as_str().unwrap_or(event) {
            "response.output_text.delta" | "response.refusal.delta" => {
                if let Some(delta) = frame["delta"].as_str() {
                    text.push_str(delta);
                    on_partial(build_partial_message(target, &[json!({ "type": "text", "text": text })]));
                }
            }
            "response.completed" => {
                // A complete item can still be followed by a failed turn. Only
                // the terminal event authorizes executing its function calls.
                result = Some(completed(&frame["response"])?);
                return Ok(false);
            }
            "response.failed" | "response.incomplete" | "response.cancelled" | "error" => {
                let reason = frame["response"]["error"]["message"].as_str()
                    .or_else(|| frame["response"]["incomplete_details"]["reason"].as_str())
                    .or_else(|| frame["message"].as_str()).unwrap_or("Incomplete model response");
                return Err(reason.into());
            }
            _ => {}
        }
        Ok(true)
    }).await?;
    result.ok_or_else(|| "Model stream ended before response.completed".into())
}
