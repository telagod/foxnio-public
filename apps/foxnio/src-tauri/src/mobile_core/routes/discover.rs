//! Read a draft provider's model list without saving the draft or exposing
//! provider response bodies. Same limits as lib/omp/models-discover.ts.
use super::{config_error, err_resp, EmbeddedOmpCore};
use crate::mobile_core::{llm::Format, storage::MASKED_API_KEY};
use axum::{
    body::{to_bytes, Body},
    extract::State,
    http::StatusCode,
    response::Response,
    Json,
};
use serde_json::{json, Value};
use std::{collections::HashSet, sync::Arc, time::Duration};

fn text(value: &Value) -> Option<&str> {
    value.as_str().map(str::trim).filter(|s| !s.is_empty())
}

fn listing_url(base: &str, format: Format) -> String {
    let base = match format {
        Format::OpenAi => base.strip_suffix("/chat/completions").unwrap_or(base),
        Format::Responses => base.strip_suffix("/responses").unwrap_or(base),
        Format::Anthropic => {
            let prefix = base.strip_suffix("/messages").unwrap_or(base);
            if prefix == base && !prefix.ends_with("/v1") {
                return format!("{prefix}/v1/models");
            }
            prefix
        }
        Format::Gemini => {
            if !base.ends_with("/v1beta") && !base.ends_with("/v1") {
                return format!("{base}/v1beta/models");
            }
            base
        }
    };
    format!("{base}/models")
}

pub(super) async fn models(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(draft): Json<Value>,
) -> Result<Json<Value>, Response> {
    let bad = |code, message| err_resp(StatusCode::BAD_REQUEST, code, message);
    let base = text(&draft["baseUrl"])
        .unwrap_or_default()
        .trim_end_matches('/');
    if !url::Url::parse(base).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
    }) {
        return Err(bad("discovery_url", "Enter a valid HTTP(S) base URL"));
    }
    let api = text(&draft["api"]).unwrap_or("openai-completions");
    let format = Format::from_api(api)
        .map_err(|_| bad("discovery_protocol", "Unsupported provider protocol"))?;
    let mut req = core
        .http_client
        .get(listing_url(base, format))
        .header("accept", "application/json")
        .timeout(Duration::from_secs(15));
    if matches!(format, Format::Anthropic) {
        req = req.header("anthropic-version", "2023-06-01");
    }
    if draft["auth"] != "none" {
        let mut key = text(&draft["apiKey"])
            .filter(|k| *k != MASKED_API_KEY)
            .map(str::to_owned);
        if let (None, Some(name)) = (&key, text(&draft["providerName"])) {
            let stored = core.storage.read_models_config().map_err(config_error)?;
            if let Some(provider) = stored
                .providers
                .get(name)
                .filter(|p| p.auth.as_deref() != Some("none"))
            {
                key = provider.api_key.clone();
                // A draft can point at a different server while the editor still
                // shows the saved key as masked. Never send it to the new URL.
                if key.is_some()
                    && (provider
                        .base_url
                        .as_deref()
                        .map(|s| s.trim().trim_end_matches('/'))
                        != Some(base)
                        || provider.api.as_deref().unwrap_or("openai-completions") != api)
                {
                    return Err(bad(
                        "discovery_key_required",
                        "Enter a key for the changed endpoint",
                    ));
                }
            }
        }
        if let Some(key) = key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
            if key.contains(MASKED_API_KEY) || key.chars().any(char::is_control) {
                return Err(bad("discovery_key_required", "Enter a valid key"));
            }
            req = match format {
                Format::Anthropic => req.header("x-api-key", key),
                Format::Gemini => req.header("x-goog-api-key", key),
                _ => req.bearer_auth(key),
            };
        }
    }
    // The gateway client does not follow redirects. Do not include request URLs,
    // headers, upstream errors or unparsed content in the public error message.
    let upstream = |code, message| err_resp(StatusCode::BAD_GATEWAY, code, message);
    let unavailable = || {
        upstream(
            "discovery_unavailable",
            "Could not fetch the provider model list",
        )
    };
    let response = req.send().await.map_err(|_| unavailable())?;
    match response.status() {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            return Err(upstream("discovery_auth", "Check the provider API key"))
        }
        status if !status.is_success() => return Err(unavailable()),
        _ => (),
    }
    let invalid = || {
        upstream(
            "discovery_invalid_response",
            "Invalid or oversized model list",
        )
    };
    let bytes = to_bytes(Body::from_stream(response.bytes_stream()), 4 * 1024 * 1024)
        .await
        .map_err(|_| invalid())?;
    let payload: Value = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    let rows = payload["data"]
        .as_array()
        .or_else(|| payload["models"].as_array())
        .ok_or_else(invalid)?;
    let mut seen = HashSet::new();
    let mut models = vec![];
    for row in rows {
        let Some(mut id) = text(&row["id"]).or_else(|| text(&row["name"])) else {
            continue;
        };
        if matches!(format, Format::Gemini) {
            if row["supportedGenerationMethods"]
                .as_array()
                .is_some_and(|m| !m.iter().any(|v| v == "generateContent"))
            {
                continue;
            }
            id = id.strip_prefix("models/").unwrap_or(id);
        }
        if id.is_empty() || !seen.insert(id) {
            continue;
        }
        let mut model = json!({"id": id});
        if let Some(name) = ["display_name", "displayName", "name"]
            .iter()
            .find_map(|k| text(&row[*k]))
            .filter(|n| *n != id && !n.starts_with("models/"))
        {
            model["name"] = json!(name);
        }
        for (dest, keys) in [
            (
                "contextWindow",
                ["context_window", "context_length", "inputTokenLimit"],
            ),
            (
                "maxTokens",
                ["max_output_tokens", "max_tokens", "outputTokenLimit"],
            ),
        ] {
            if let Some(n) = keys
                .iter()
                .find_map(|k| row[*k].as_u64().filter(|n| *n > 0))
            {
                model[dest] = json!(n);
            }
        }
        models.push(model);
    }
    Ok(Json(json!({"models":models})))
}
