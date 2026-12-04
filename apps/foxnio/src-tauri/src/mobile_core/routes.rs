use crate::mobile_core::events::{
    parse_heartbeat_seconds, EventStreamChannel, EventStreamRequest,
};
use crate::mobile_core::git;
use crate::mobile_core::storage::{
    builtin_provider_presets, mask_models_config, now_epoch_ms, now_iso8601,
    restore_masked_api_keys, select_history_range, validate_models_config, ModelsFileConfig,
    SessionHistoryCursor, MAX_SYNC_MESSAGES,
};
use crate::mobile_core::EmbeddedOmpCore;
use axum::body::Body;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use bytes::Bytes;
use ignore::WalkBuilder;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::convert::Infallible;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::mpsc;

pub fn build_embedded_router(core: Arc<EmbeddedOmpCore>) -> Router {
    Router::new()
        .route("/api/app-info", get(get_app_info))
        .route("/api/omp-version", get(get_omp_version))
        .route("/api/hosts", get(get_hosts).patch(noop_ok).post(noop_ok).put(noop_ok).delete(noop_ok))
        .route("/api/events", get(get_events).post(post_events))
        .route("/api/models", get(get_models))
        .route("/api/models-config", get(get_models_config).put(put_models_config))
        .route("/api/models-config/catalog", get(get_models_catalog))
        .route("/api/models-config/test", post(post_models_test))
        .route("/api/auth/providers", get(get_auth_providers))
        .route("/api/auth/all-providers", get(get_all_auth_providers))
        .route(
            "/api/auth/api-key/{provider}",
            get(get_api_key_status)
                .post(post_api_key)
                .delete(delete_api_key),
        )
        .route("/api/default-cwd", get(get_default_cwd).post(get_default_cwd))
        .route("/api/cwd/browse", get(browse_cwd).post(create_cwd_dir))
        .route(
            "/api/projects",
            get(get_projects)
                .post(post_project)
                .patch(patch_project)
                .delete(delete_project),
        )
        .route("/api/projects/clone", post(post_clone_project).delete(noop_ok))
        .route("/api/sessions", get(get_sessions))
        .route("/api/sessions/search", get(search_sessions))
        .route(
            "/api/sessions/{id}",
            get(get_session_detail)
                .patch(patch_session)
                .delete(delete_session),
        )
        .route("/api/sessions/{id}/context", get(get_session_context))
        .route("/api/sessions/{id}/state", get(get_session_state))
        .route("/api/agent/new", post(post_agent_new))
        .route("/api/agent/{id}", get(get_agent_state).post(post_agent_command))
        .route("/api/files/{*path}", get(get_file_op))
        .route("/api/file-index", get(get_file_index))
        .route("/api/git/status", get(get_git_status))
        .route("/api/git/diff", get(get_git_diff))
        .route("/api/omp-settings", get(get_omp_settings).put(put_omp_settings))
        .route("/api/web-settings", get(get_web_settings).put(put_web_settings))
        .route("/api/fox/state", get(get_fox_state).patch(patch_fox_state))
        .route("/api/fox/briefing", get(get_fox_briefing))
        .route("/api/fox/settings", any(fox_settings_default))
        .route("/api/fox/routines", any(empty_list_wrapper))
        .route("/api/fox/rules", any(empty_list_wrapper))
        .route("/api/fox/approvals", any(empty_list_wrapper))
        .route("/api/fox/missions", any(empty_list_wrapper))
        .route("/api/notifications/history", get(empty_notifications))
        .route("/api/notifications/settings", get(noop_ok).put(noop_ok))
        .route("/api/notifications/subscriptions", any(noop_ok))
        .route("/api/skills", get(empty_items))
        .route("/api/plugins", get(empty_plugins))
        .route("/api/mcp", get(empty_mcp))
        .route("/api/agents", get(empty_agents))
        .route("/api/model-roles", get(empty_model_roles).put(noop_ok))
        .route("/api/usage", get(empty_usage))
        .route("/api/provider-usage", get(empty_usage))
        .route("/api/app-update", get(no_update_available))
        .route("/api/omp-update", get(no_update_available))
        .route("/api/app-auth/devices", get(empty_devices))
        .with_state(core)
}

fn err_resp(status: StatusCode, code: &str, message: impl Into<String>) -> Response {
    (
        status,
        Json(json!({ "error": message.into(), "code": code })),
    )
        .into_response()
}

fn compute_etag(body: &str) -> String {
    let mut h = Sha256::new();
    h.update(body.as_bytes());
    let hex: String = h.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("\"{hex}\"")
}

fn json_etag_response(headers: &HeaderMap, value: &Value, no_store: bool) -> Response {
    let text = serde_json::to_string(value).unwrap_or_else(|_| "{}".to_string());
    let etag = compute_etag(&text);
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|m| m == etag)
    {
        let mut b = Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, etag);
        if no_store {
            b = b.header(header::CACHE_CONTROL, "no-store");
        }
        return b.body(Body::empty()).unwrap();
    }
    let mut b = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ETAG, etag);
    if no_store {
        b = b.header(header::CACHE_CONTROL, "no-store");
    }
    b.body(Body::from(text)).unwrap()
}

fn local_host_row() -> Value {
    json!({
        "id": "local",
        "label": "This Device (OMP Core)",
        "status": "online",
        "upgradeOnly": false,
        "apiVersion": 1,
        "ompVersion": format!("omp-core-mobile/{}", env!("CARGO_PKG_VERSION")),
        "ompwebVersion": env!("CARGO_PKG_VERSION"),
        "platform": std::env::consts::OS,
        "lastSeenAt": Value::Null,
        "hostVersion": 1,
        "serverVersion": 1,
        "workspaceOps": ["browse", "files", "git"],
        "serverPlatform": std::env::consts::OS,
        "daemonManaged": true,
    })
}

async fn get_app_info() -> Json<Value> {
    Json(json!({
        "name": "foxnio",
        "version": env!("CARGO_PKG_VERSION"),
        "api": 1,
        "capabilities": {
            "heartbeatParam": true,
            "appDeviceAuth": true,
            "embeddedMobileCore": true,
        }
    }))
}

async fn get_omp_version() -> Json<Value> {
    Json(json!({
        "version": format!("omp-core-mobile/{} (in-process)", env!("CARGO_PKG_VERSION")),
        "available": true,
    }))
}

async fn get_hosts() -> Json<Value> {
    Json(json!({
        "hosts": [local_host_row()],
        "pools": [],
    }))
}

#[derive(Deserialize)]
struct EventsQuery {
    heartbeat: Option<String>,
}

async fn get_events(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Query(q): Query<EventsQuery>,
) -> Response {
    let hb = parse_heartbeat_seconds(q.heartbeat.as_deref());
    core.events.open_stream(hb)
}

async fn post_events(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(req): Json<EventStreamRequest>,
) -> Response {
    match req {
        EventStreamRequest::Unsubscribe {
            connection_id,
            unsubscribe,
        } => {
            if !core.events.unsubscribe(&connection_id, &unsubscribe) {
                return err_resp(
                    StatusCode::NOT_FOUND,
                    "unknown_connection",
                    "Unknown event stream connection",
                );
            }
            Json(json!({ "ok": true })).into_response()
        }
        EventStreamRequest::Subscribe {
            connection_id,
            subscribe,
        } => {
            if !core.events.has_connection(&connection_id) {
                return err_resp(
                    StatusCode::NOT_FOUND,
                    "unknown_connection",
                    "Unknown event stream connection",
                );
            }
            let initial_payloads = match &subscribe.channel {
                EventStreamChannel::Running => {
                    let (ids, items) = core.agent.running_sessions_payload();
                    vec![json!({
                        "type": "running",
                        "runningSessionIds": ids,
                        "runningSessions": items,
                        "exitedSessions": [],
                    })]
                }
                EventStreamChannel::Hosts => {
                    vec![json!({ "hosts": [local_host_row()], "pools": [] })]
                }
                EventStreamChannel::Session { session_id } => {
                    let Some(live) = core.agent.get_live(session_id) else {
                        return err_resp(
                            StatusCode::CONFLICT,
                            "session_not_managed",
                            "Session is not managed by FOXNIO",
                        );
                    };
                    vec![
                        json!({
                            "type": "connected",
                            "sessionId": session_id,
                            "web": live.cursor(),
                        }),
                        json!({
                            "type": "outbox_update",
                            "entries": [],
                            "settledIds": [],
                        }),
                    ]
                }
                EventStreamChannel::File { path, .. } => {
                    vec![json!({ "type": "connected", "filePath": path })]
                }
                EventStreamChannel::Notifications { .. } | EventStreamChannel::HostTools => {
                    Vec::new()
                }
            };

            match core.events.subscribe(
                &connection_id,
                &subscribe.id,
                subscribe.channel,
                initial_payloads,
            ) {
                Ok(()) => Json(json!({ "ok": true })).into_response(),
                Err((status, code, msg)) => err_resp(status, code, msg),
            }
        }
    }
}

async fn get_models(State(core): State<Arc<EmbeddedOmpCore>>) -> Json<Value> {
    let (model_list, default_model, connected_providers) =
        core.storage.resolve_models_and_providers();
    let mut models_map: BTreeMap<String, String> = BTreeMap::new();
    let mut thinking_levels: BTreeMap<String, Value> = BTreeMap::new();
    for m in &model_list {
        if let (Some(p), Some(id), Some(name)) = (
            m.get("provider").and_then(|v| v.as_str()),
            m.get("id").and_then(|v| v.as_str()),
            m.get("name").and_then(|v| v.as_str()),
        ) {
            let key = format!("{p}:{id}");
            models_map.insert(key.clone(), name.to_string());
            if let Some(tl) = m.get("thinkingLevels") {
                thinking_levels.insert(key, tl.clone());
            }
        }
    }
    Json(json!({
        "models": models_map,
        "modelList": model_list,
        "defaultModel": default_model,
        "thinkingLevels": thinking_levels,
        "connectedProviders": connected_providers,
        "anthropicSlowMode": false,
    }))
}

async fn get_models_config(State(core): State<Arc<EmbeddedOmpCore>>) -> Json<ModelsFileConfig> {
    let stored = core.storage.read_models_config();
    Json(mask_models_config(&stored))
}

async fn put_models_config(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(incoming): Json<ModelsFileConfig>,
) -> Response {
    let stored = core.storage.read_models_config();
    let restored = restore_masked_api_keys(incoming, &stored);
    if let Err(err) = validate_models_config(&restored) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))).into_response();
    }
    match core.storage.write_models_config(&restored) {
        Ok(()) => Json(json!({ "success": true })).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "models_config_error", err),
    }
}

#[derive(Deserialize)]
struct CatalogQuery {
    q: Option<String>,
    provider: Option<String>,
    limit: Option<usize>,
}

async fn get_models_catalog(Query(q): Query<CatalogQuery>) -> Json<Value> {
    let query = q.q.unwrap_or_default().to_lowercase();
    let prov_filter = q.provider.unwrap_or_default().to_lowercase();
    let limit = q.limit.unwrap_or(50).min(200);
    let mut models = Vec::new();
    for preset in builtin_provider_presets() {
        if !prov_filter.is_empty() && !preset.id.contains(&prov_filter) {
            continue;
        }
        for (id, name, reasoning, ctx, max_tok) in preset.models {
            if !query.is_empty()
                && !id.to_lowercase().contains(&query)
                && !name.to_lowercase().contains(&query)
                && !preset.id.contains(&query)
            {
                continue;
            }
            models.push(json!({
                "id": id,
                "name": name,
                "provider": preset.id,
                "api": preset.api,
                "reasoning": reasoning,
                "contextWindow": ctx,
                "maxTokens": max_tok,
            }));
            if models.len() >= limit {
                break;
            }
        }
    }
    Json(json!({
        "models": models,
        "recommendation": Value::Null,
        "source": "embedded-presets",
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestModelBody {
    provider_name: Option<String>,
    provider: Option<crate::mobile_core::storage::ProviderEntry>,
    model: Option<crate::mobile_core::storage::ModelEntry>,
}

async fn post_models_test(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(body): Json<TestModelBody>,
) -> Json<Value> {
    let Some(pname) = body.provider_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return Json(json!({ "ok": false, "error": "providerName is required", "code": "provider_name_required" }));
    };
    let Some(prov) = body.provider else {
        return Json(json!({ "ok": false, "error": "provider is required", "code": "provider_required" }));
    };
    let Some(model) = body.model else {
        return Json(json!({ "ok": false, "error": "model is required", "code": "model_required" }));
    };
    let mut cfg = ModelsFileConfig::default();
    let mut p = prov;
    let model_id = model.id.clone();
    p.models = Some(vec![model]);
    cfg.providers.insert(pname.to_string(), p);
    let restored = restore_masked_api_keys(cfg, &core.storage.read_models_config());
    match validate_models_config(&restored) {
        Ok(()) => Json(json!({
            "ok": true,
            "latencyMs": 1,
            "responseText": format!("{pname}/{model_id} validated in-process"),
        })),
        Err(err) => Json(json!({ "ok": false, "error": err })),
    }
}

async fn get_auth_providers() -> Json<Value> {
    Json(json!({ "providers": [] }))
}

async fn get_all_auth_providers(State(core): State<Arc<EmbeddedOmpCore>>) -> Json<Value> {
    let cfg = core.storage.read_models_config();
    let list: Vec<Value> = builtin_provider_presets()
        .iter()
        .map(|preset| {
            let configured = cfg
                .providers
                .get(preset.id)
                .is_some_and(|p| p.api_key.as_deref().is_some_and(|k| !k.is_empty()));
            json!({
                "id": preset.id,
                "displayName": preset.display_name,
                "configured": configured,
                "modelCount": preset.models.len(),
            })
        })
        .collect();
    Json(json!({ "providers": list }))
}

async fn get_api_key_status(
    State(core): State<Arc<EmbeddedOmpCore>>,
    AxumPath(provider): AxumPath<String>,
) -> Json<Value> {
    let cfg = core.storage.read_models_config();
    let configured = cfg
        .providers
        .get(&provider)
        .is_some_and(|p| p.api_key.as_deref().is_some_and(|k| !k.is_empty()));
    let model_count = cfg
        .providers
        .get(&provider)
        .and_then(|p| p.models.as_ref())
        .map_or(0, Vec::len);
    Json(json!({
        "provider": provider,
        "displayName": provider,
        "configured": configured,
        "models": model_count,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiKeyBody {
    api_key: String,
}

async fn post_api_key(
    State(core): State<Arc<EmbeddedOmpCore>>,
    AxumPath(provider): AxumPath<String>,
    Json(body): Json<ApiKeyBody>,
) -> Response {
    match core.storage.set_provider_api_key(&provider, &body.api_key) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "invalid_api_key", err),
    }
}

async fn delete_api_key(
    State(core): State<Arc<EmbeddedOmpCore>>,
    AxumPath(provider): AxumPath<String>,
) -> Response {
    match core.storage.remove_provider_api_key(&provider) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "api_key_remove_failed", err),
    }
}

async fn get_default_cwd(State(core): State<Arc<EmbeddedOmpCore>>) -> Json<Value> {
    let _ = fs::create_dir_all(&core.storage.default_cwd);
    Json(json!({ "cwd": core.storage.default_cwd.to_string_lossy() }))
}

#[derive(Deserialize)]
struct BrowseQuery {
    path: Option<String>,
}

async fn browse_cwd(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Query(q): Query<BrowseQuery>,
) -> Response {
    let target = match q.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => match core.storage.authorize_workspace_path(Path::new(raw)) {
            Ok(p) => p,
            Err(e) => return err_resp(StatusCode::FORBIDDEN, "access_denied", e),
        },
        None => core.storage.workspaces_dir.clone(),
    };
    if !target.is_dir() {
        return err_resp(StatusCode::NOT_FOUND, "directory_not_found", "Directory does not exist");
    }
    let parent_path = if target != core.storage.workspaces_dir {
        target
            .parent()
            .filter(|p| core.storage.authorize_workspace_path(p).is_ok())
            .map(|p| p.to_string_lossy().to_string())
    } else {
        None
    };
    let mut dirs = Vec::new();
    if let Ok(rd) = fs::read_dir(&target) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                let name = e.file_name().to_string_lossy().to_string();
                if !name.starts_with('.') {
                    dirs.push(json!({
                        "name": name,
                        "path": p.to_string_lossy(),
                    }));
                }
            }
        }
    }
    dirs.sort_by(|a, b| {
        a.get("name")
            .and_then(|v| v.as_str())
            .cmp(&b.get("name").and_then(|v| v.as_str()))
    });
    Json(json!({
        "path": target.to_string_lossy(),
        "parentPath": parent_path,
        "directories": dirs,
    }))
    .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateDirBody {
    parent_path: Option<String>,
    name: String,
}

async fn create_cwd_dir(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(body): Json<CreateDirBody>,
) -> Response {
    let clean_name = body.name.trim();
    if clean_name.is_empty()
        || clean_name == "."
        || clean_name == ".."
        || clean_name.contains('/')
        || clean_name.contains('\\')
    {
        return err_resp(StatusCode::BAD_REQUEST, "invalid_directory_name", "Invalid directory name");
    }
    let parent = match body.parent_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => match core.storage.authorize_workspace_path(Path::new(p)) {
            Ok(ok) => ok,
            Err(e) => return err_resp(StatusCode::FORBIDDEN, "access_denied", e),
        },
        None => core.storage.workspaces_dir.clone(),
    };
    let dest = parent.join(clean_name);
    if let Err(e) = fs::create_dir_all(&dest) {
        return err_resp(StatusCode::BAD_REQUEST, "create_dir_failed", format!("{e}"));
    }
    (
        StatusCode::CREATED,
        Json(json!({ "path": dest.to_string_lossy() })),
    )
        .into_response()
}

async fn get_projects(State(core): State<Arc<EmbeddedOmpCore>>) -> Json<Value> {
    Json(json!({ "projects": core.storage.list_projects() }))
}

async fn post_project(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(body): Json<Value>,
) -> Response {
    let cwd = body.get("cwd").and_then(|v| v.as_str()).unwrap_or("");
    match core.storage.add_project(cwd) {
        Ok(project) => Json(json!({ "project": project })).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "invalid_target", err),
    }
}

async fn patch_project(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(body): Json<Value>,
) -> Response {
    let path = body.get("path").and_then(|v| v.as_str()).unwrap_or("");
    if path.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "invalid_target", "path is required");
    }
    let alias = body.get("alias").map(|v| v.as_str().map(str::to_string));
    let sort_order = body.get("sortOrder").map(|v| v.as_i64());
    let pin_order = body.get("pinOrder").map(|v| v.as_i64());
    match core.storage.update_project(path, alias, sort_order, pin_order) {
        Ok(projects) => Json(json!({ "projects": projects })).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "invalid_target", err),
    }
}

#[derive(Deserialize)]
struct DeleteProjectQuery {
    cwd: Option<String>,
    path: Option<String>,
}

async fn delete_project(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Query(q): Query<DeleteProjectQuery>,
) -> Response {
    let target = q.cwd.or(q.path).unwrap_or_default();
    if target.is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "invalid_target", "path is required");
    }
    match core.storage.remove_project(&target) {
        Ok(removed) => Json(json!({ "ok": removed })).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "invalid_target", err),
    }
}

#[derive(Deserialize)]
struct CloneBody {
    parent: String,
    url: String,
}

async fn post_clone_project(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(body): Json<CloneBody>,
) -> Response {
    let parent_path = PathBuf::from(body.parent.trim());
    let authorized_parent = match core.storage.authorize_workspace_path(&parent_path) {
        Ok(p) => p,
        Err(err) => return err_resp(StatusCode::FORBIDDEN, "access_denied", err),
    };
    let repo_name = body
        .url
        .trim()
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("repo")
        .trim_end_matches(".git");
    let safe_name = if repo_name.is_empty() || repo_name == "." || repo_name == ".." {
        "repo"
    } else {
        repo_name
    };
    let dest = authorized_parent.join(safe_name);
    let (tx, rx) = mpsc::unbounded_channel::<String>();
    let client = core.http_client.clone();
    let url = body.url.clone();
    let storage = core.storage.clone();

    tokio::spawn(async move {
        let send_line = |v: Value| {
            let _ = tx.send(format!("{v}\n"));
        };
        let res = git::git_clone(&client, &url, &dest, |msg| {
            send_line(json!({ "type": "output", "text": format!("{msg}\n") }));
        })
        .await;
        match res {
            Ok(_) => {
                let _ = storage.add_project(&dest.to_string_lossy());
                send_line(json!({ "type": "done", "path": dest.to_string_lossy() }));
            }
            Err(err) => {
                send_line(json!({ "type": "error", "code": "clone_failed", "error": err }));
            }
        }
    });

    let stream = async_stream_from_rx(rx);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/x-ndjson; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from_stream(stream))
        .unwrap()
}

fn async_stream_from_rx(
    rx: mpsc::UnboundedReceiver<String>,
) -> impl futures_util::Stream<Item = Result<Bytes, Infallible>> {
    struct RxStream(mpsc::UnboundedReceiver<String>);
    impl futures_util::Stream for RxStream {
        type Item = Result<Bytes, Infallible>;
        fn poll_next(
            mut self: std::pin::Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Option<Self::Item>> {
            match self.0.poll_recv(cx) {
                std::task::Poll::Ready(Some(line)) => {
                    std::task::Poll::Ready(Some(Ok(Bytes::from(line))))
                }
                std::task::Poll::Ready(None) => std::task::Poll::Ready(None),
                std::task::Poll::Pending => std::task::Poll::Pending,
            }
        }
    }
    RxStream(rx)
}

#[derive(Deserialize)]
struct SessionsQuery {
    id: Option<String>,
}

async fn get_sessions(
    State(core): State<Arc<EmbeddedOmpCore>>,
    headers: HeaderMap,
    Query(q): Query<SessionsQuery>,
) -> Response {
    let mut sessions = core.storage.list_sessions();
    if let Some(filter_id) = q.id.as_deref() {
        sessions.retain(|s| s.id == filter_id);
    }
    let (running_ids, running_sessions) = core.agent.running_sessions_payload();
    let payload = json!({
        "sessions": sessions,
        "runningSessionIds": running_ids,
        "runningSessions": running_sessions,
    });
    json_etag_response(&headers, &payload, true)
}

#[derive(Deserialize)]
struct SearchQuery {
    q: Option<String>,
}

async fn search_sessions(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Query(q): Query<SearchQuery>,
) -> Json<Value> {
    let query = q.q.unwrap_or_default();
    let results = core.storage.search_sessions(&query);
    Json(json!({ "results": results }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionDetailQuery {
    meta: Option<String>,
    include_state: Option<String>,
}

async fn get_session_detail(
    State(core): State<Arc<EmbeddedOmpCore>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<SessionDetailQuery>,
) -> Response {
    let Some(loaded) = core.storage.load_session(&id) else {
        return err_resp(StatusCode::NOT_FOUND, "session_not_found", "Session not found");
    };
    let meta = q.meta.as_deref() == Some("1");
    let include_state = q.include_state.is_some();
    let state_alive = q.include_state.as_deref() == Some("alive");

    let mut payload = json!({
        "sessionId": id,
        "info": loaded.info,
        "tree": loaded.tree,
        "leafId": loaded.leaf_id,
    });
    if !meta {
        payload["context"] = json!(loaded.context);
    }
    if include_state {
        let agent_val = if let Some(live) = core.agent.get_live(&id) {
            let is_running = live.state.lock().unwrap().is_running;
            let state = live.agent_state(&core.storage, true);
            if state_alive {
                json!({ "running": is_running, "alive": true, "state": state })
            } else {
                json!({ "running": true, "state": state })
            }
        } else if state_alive {
            json!({ "running": false, "alive": false })
        } else {
            json!({ "running": false })
        };
        payload["agent"] = agent_val;
    }
    Json(payload).into_response()
}

#[derive(Deserialize)]
struct RenameSessionBody {
    name: String,
}

async fn patch_session(
    State(core): State<Arc<EmbeddedOmpCore>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<RenameSessionBody>,
) -> Response {
    if let Some(live) = core.agent.get_live(&id) {
        *live.name.lock().unwrap() = Some(body.name.trim().to_string());
    }
    match core.storage.rename_session(&id, &body.name) {
        Ok(true) => Json(json!({ "ok": true })).into_response(),
        Ok(false) => err_resp(StatusCode::NOT_FOUND, "session_not_found", "Session not found"),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "session_name_required", err),
    }
}

async fn delete_session(
    State(core): State<Arc<EmbeddedOmpCore>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if let Some(live) = core.agent.get_live(&id) {
        if let Some(ref tx) = live.state.lock().unwrap().abort_tx {
            let _ = tx.send(true);
        }
    }
    match core.storage.delete_session(&id) {
        Ok(true) => Json(json!({ "ok": true, "deleted": true })).into_response(),
        Ok(false) => err_resp(StatusCode::NOT_FOUND, "session_not_found", "Session not found"),
        Err(err) => err_resp(StatusCode::INTERNAL_SERVER_ERROR, "delete_failed", err),
    }
}

#[derive(Deserialize)]
struct ContextQuery {
    sync: Option<String>,
    boundary: Option<String>,
    cursor: Option<String>,
    limit: Option<usize>,
}

async fn get_session_context(
    State(core): State<Arc<EmbeddedOmpCore>>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<ContextQuery>,
) -> Response {
    let Some(loaded) = core.storage.load_session(&id) else {
        return err_resp(StatusCode::NOT_FOUND, "session_not_found", "Session not found");
    };
    if q.boundary.as_deref() == Some("1") {
        let payload = json!({ "entryIds": loaded.context.entry_ids });
        return json_etag_response(&headers, &payload, true);
    }
    if q.sync.as_deref() == Some("1") {
        let cursor: Option<SessionHistoryCursor> = q
            .cursor
            .as_deref()
            .and_then(|raw| serde_json::from_str(raw).ok());
        let limit = q.limit.unwrap_or(MAX_SYNC_MESSAGES).clamp(1, MAX_SYNC_MESSAGES);
        let (mode, base_entry_id, start, end, next_cursor, has_more) =
            select_history_range(&loaded.context.entry_ids, cursor.as_ref(), limit);

        let paged_context = json!({
            "messages": &loaded.context.messages[start..end],
            "entryIds": &loaded.context.entry_ids[start..end],
            "thinkingLevel": loaded.context.thinking_level,
            "model": loaded.context.model,
            "compactionCount": loaded.context.compaction_count,
            "todoPhases": loaded.context.todo_phases,
            "lastMessageAt": loaded.context.last_message_at,
        });
        let live = core
            .agent
            .get_live(&id)
            .map(|l| l.stream_snapshot())
            .unwrap_or(Value::Null);
        let payload = json!({
            "mode": mode,
            "baseEntryId": base_entry_id,
            "context": paged_context,
            "cursor": next_cursor,
            "hasMore": has_more,
            "sessionId": id,
            "leafId": loaded.leaf_id,
            "live": live,
        });
        return json_etag_response(&headers, &payload, true);
    }

    let payload = json!(loaded.context);
    json_etag_response(&headers, &payload, false)
}

async fn get_session_state(
    State(core): State<Arc<EmbeddedOmpCore>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if let Some(live) = core.agent.get_live(&id) {
        return Json(json!({
            "running": true,
            "state": live.agent_state(&core.storage, true),
        }))
        .into_response();
    }
    Json(json!({ "running": false })).into_response()
}

async fn post_agent_new(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(body): Json<Value>,
) -> Response {
    match core.agent.start_new_session(&body) {
        Ok(res) => Json(res).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "invalid_creation_intent", err),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentStateQuery {
    system_prompt: Option<String>,
}

async fn get_agent_state(
    State(core): State<Arc<EmbeddedOmpCore>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<AgentStateQuery>,
) -> Json<Value> {
    let inc_sp = q.system_prompt.as_deref() != Some("0");
    if let Some(live) = core.agent.get_live(&id) {
        return Json(json!({
            "running": true,
            "state": live.agent_state(&core.storage, inc_sp),
        }));
    }
    Json(json!({ "running": false }))
}

async fn post_agent_command(
    State(core): State<Arc<EmbeddedOmpCore>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<Value>,
) -> Response {
    match core.agent.handle_command(&id, &body) {
        Ok(res) => Json(res).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "rpc_command_failed", err),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileQuery {
    #[serde(rename = "type")]
    req_type: Option<String>,
    root: Option<String>,
}

fn path_from_segments(raw_path: &str) -> PathBuf {
    let trimmed = raw_path.trim_start_matches('/');
    #[cfg(windows)]
    {
        PathBuf::from(trimmed)
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(format!("/{trimmed}"))
    }
}

async fn get_file_op(
    State(core): State<Arc<EmbeddedOmpCore>>,
    AxumPath(raw_path): AxumPath<String>,
    Query(q): Query<FileQuery>,
) -> Response {
    let candidate = path_from_segments(&raw_path);
    let resolved = match core.storage.authorize_workspace_path(&candidate) {
        Ok(p) => p,
        Err(err) => return err_resp(StatusCode::FORBIDDEN, "access_denied", err),
    };
    if let Some(root_str) = q.root.as_deref().filter(|s| !s.is_empty()) {
        let Ok(root_canon) = fs::canonicalize(root_str) else {
            return err_resp(StatusCode::FORBIDDEN, "outside_root", "Outside the explorer root");
        };
        if !resolved.starts_with(&root_canon) {
            return err_resp(StatusCode::FORBIDDEN, "outside_root", "Outside the explorer root");
        }
    }

    let op = q.req_type.as_deref().unwrap_or("list");
    match op {
        "list" => {
            if !resolved.is_dir() {
                return err_resp(StatusCode::BAD_REQUEST, "not_a_directory", "Not a directory");
            }
            let mut entries = Vec::new();
            if let Ok(rd) = fs::read_dir(&resolved) {
                for e in rd.flatten() {
                    let name = e.file_name().to_string_lossy().to_string();
                    let ep = e.path();
                    let is_dir = ep.is_dir();
                    let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                    entries.push((is_dir, name, size));
                }
            }
            entries.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
            let json_entries: Vec<Value> = entries
                .into_iter()
                .map(|(is_dir, name, size)| {
                    json!({
                        "name": name,
                        "isDir": is_dir,
                        "size": size,
                        "modified": "",
                    })
                })
                .collect();
            Json(json!({
                "path": resolved.to_string_lossy(),
                "entries": json_entries,
            }))
            .into_response()
        }
        "meta" => {
            if !resolved.is_file() {
                return err_resp(StatusCode::BAD_REQUEST, "not_a_file", "Not a file");
            }
            let size = resolved.metadata().map(|m| m.len()).unwrap_or(0);
            let mime = mime_guess::from_path(&resolved)
                .first_or_octet_stream()
                .to_string();
            Json(json!({
                "size": size,
                "language": guess_language(&resolved),
                "mime": mime,
                "previewKind": Value::Null,
            }))
            .into_response()
        }
        "read" => {
            if !resolved.is_file() {
                return err_resp(StatusCode::BAD_REQUEST, "not_a_file", "Not a file");
            }
            let mime = mime_guess::from_path(&resolved)
                .first_or_octet_stream()
                .to_string();
            let Ok(bytes) = fs::read(&resolved) else {
                return err_resp(StatusCode::NOT_FOUND, "not_found", "Cannot read file");
            };
            if mime.starts_with("image/") || mime.starts_with("audio/") || mime == "application/pdf" {
                let mut builder = Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, &mime)
                    .header("x-content-type-options", "nosniff");
                if mime == "image/svg+xml" {
                    builder = builder.header(
                        header::CONTENT_SECURITY_POLICY,
                        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                    );
                }
                return builder.body(Body::from(bytes)).unwrap();
            }
            if bytes.len() > 256 * 1024 {
                return err_resp(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "file_too_large_preview",
                    "File too large for preview (>256KB)",
                );
            }
            let content = String::from_utf8_lossy(&bytes).to_string();
            Json(json!({
                "content": content,
                "language": guess_language(&resolved),
                "size": bytes.len(),
            }))
            .into_response()
        }
        "download" => {
            if !resolved.is_file() {
                return err_resp(StatusCode::BAD_REQUEST, "not_a_file", "Not a file");
            }
            let Ok(bytes) = fs::read(&resolved) else {
                return err_resp(StatusCode::NOT_FOUND, "not_found", "Cannot read file");
            };
            let mime = mime_guess::from_path(&resolved)
                .first_or_octet_stream()
                .to_string();
            let fname = resolved
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("download")
                .replace('"', "");
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, mime)
                .header(
                    header::CONTENT_DISPOSITION,
                    format!("attachment; filename=\"{fname}\""),
                )
                .header(
                    header::CONTENT_SECURITY_POLICY,
                    "default-src 'none'; sandbox",
                )
                .header("x-content-type-options", "nosniff")
                .body(Body::from(bytes))
                .unwrap()
        }
        _ => err_resp(StatusCode::BAD_REQUEST, "invalid_request_type", "Invalid file request type"),
    }
}

fn guess_language(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "rs" => "rust",
        "ts" | "tsx" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "py" => "python",
        "json" => "json",
        "md" => "markdown",
        "yml" | "yaml" => "yaml",
        "toml" => "toml",
        "sh" | "bash" => "bash",
        "html" => "html",
        "css" => "css",
        _ => "plaintext",
    }
}

#[derive(Deserialize)]
struct FileIndexQuery {
    cwd: Option<String>,
    q: Option<String>,
    limit: Option<usize>,
    kind: Option<String>,
}

async fn get_file_index(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Query(q): Query<FileIndexQuery>,
) -> Response {
    let cwd_str = q
        .cwd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| core.default_cwd_string());
    let authorized = match core.storage.authorize_workspace_path(Path::new(&cwd_str)) {
        Ok(p) => p,
        Err(err) => return err_resp(StatusCode::FORBIDDEN, "access_denied", err),
    };
    let needle = q.q.unwrap_or_default().to_lowercase();
    let limit = q.limit.unwrap_or(50).clamp(1, 500);
    let files_only = q.kind.as_deref() == Some("file");

    let mut items = Vec::new();
    let walker = WalkBuilder::new(&authorized)
        .hidden(false)
        .filter_entry(|e| e.file_name() != ".git" && e.file_name() != "node_modules")
        .build();
    for entry in walker.flatten() {
        let p = entry.path();
        if p == authorized {
            continue;
        }
        let is_dir = p.is_dir();
        if files_only && is_dir {
            continue;
        }
        let rel = p
            .strip_prefix(&authorized)
            .unwrap_or(p)
            .to_string_lossy()
            .replace('\\', "/");
        if !needle.is_empty() && !rel.to_lowercase().contains(&needle) {
            continue;
        }
        items.push(json!({
            "path": rel,
            "isDir": is_dir,
        }));
        if items.len() >= limit {
            break;
        }
    }
    Json(json!({ "items": items })).into_response()
}

#[derive(Deserialize)]
struct GitQuery {
    cwd: Option<String>,
    path: Option<String>,
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
}

fn resolve_git_cwd(core: &EmbeddedOmpCore, q: &GitQuery) -> Result<PathBuf, String> {
    if let Some(sid) = q.session_id.as_deref().filter(|s| !s.is_empty()) {
        if let Some(loaded) = core.storage.load_session(sid) {
            return core.storage.authorize_workspace_path(Path::new(&loaded.info.cwd));
        }
    }
    let raw = q
        .cwd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| core.storage.default_cwd.clone());
    core.storage.authorize_workspace_path(&raw)
}

async fn get_git_status(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Query(q): Query<GitQuery>,
) -> Response {
    let cwd = match resolve_git_cwd(&core, &q) {
        Ok(p) => p,
        Err(e) => return err_resp(StatusCode::FORBIDDEN, "access_denied", e),
    };
    match git::git_status(&cwd) {
        Ok(st) => Json(st).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "git_error", err),
    }
}

async fn get_git_diff(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Query(q): Query<GitQuery>,
) -> Response {
    let cwd = match resolve_git_cwd(&core, &q) {
        Ok(p) => p,
        Err(e) => return err_resp(StatusCode::FORBIDDEN, "access_denied", e),
    };
    let target = q.path.as_deref().filter(|s| !s.is_empty()).map(Path::new);
    match git::git_diff(&cwd, target) {
        Ok(diff) => Json(diff).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "git_error", err),
    }
}

async fn get_omp_settings(State(core): State<Arc<EmbeddedOmpCore>>) -> Json<Value> {
    Json(json!({ "settings": core.storage.read_omp_settings() }))
}

async fn put_omp_settings(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(body): Json<Value>,
) -> Response {
    let Some(settings) = body.get("settings") else {
        return err_resp(StatusCode::BAD_REQUEST, "invalid_settings", "settings must be an object");
    };
    match core.storage.write_omp_settings(settings) {
        Ok(saved) => Json(json!({ "success": true, "settings": saved })).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "invalid_settings", err),
    }
}

async fn get_web_settings(State(core): State<Arc<EmbeddedOmpCore>>) -> Json<Value> {
    Json(core.storage.read_web_settings())
}

async fn put_web_settings(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(body): Json<Value>,
) -> Response {
    match core.storage.write_web_settings(&body) {
        Ok(saved) => Json(saved).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "invalid_settings", err),
    }
}

async fn get_fox_state(State(core): State<Arc<EmbeddedOmpCore>>) -> Json<Value> {
    Json(core.storage.read_fox_state())
}

async fn patch_fox_state(
    State(core): State<Arc<EmbeddedOmpCore>>,
    Json(body): Json<Value>,
) -> Response {
    match core.storage.patch_fox_primary(&body) {
        Ok(primary) => Json(json!({ "primary": primary })).into_response(),
        Err(err) => err_resp(StatusCode::BAD_REQUEST, "fox_state_error", err),
    }
}

async fn get_fox_briefing(State(core): State<Arc<EmbeddedOmpCore>>) -> Json<Value> {
    let sessions = core.storage.list_sessions();
    let (running_ids, _) = core.agent.running_sessions_payload();
    Json(json!({
        "generatedAt": now_epoch_ms(),
        "partial": false,
        "offlineHosts": [],
        "hosts": [{
            "hostId": "local",
            "label": "This Device (OMP Core)",
            "status": "online",
            "online": true,
            "sessionCount": sessions.len(),
        }],
        "counts": {
            "totalSessions": sessions.len(),
            "running": running_ids.len(),
            "awaitingInput": 0,
            "deliverables": 0,
            "errors": 0,
            "suppressedTransientErrors": 0,
        },
        "items": [],
    }))
}

async fn fox_settings_default() -> Json<Value> {
    Json(json!({
        "attention": {
            "enabled": true,
            "dailyCap": 12,
            "quietHours": { "enabled": false, "start": "22:00", "end": "08:00" }
        },
        "proactiveUsage": {
            "dateKey": now_iso8601().split('T').next().unwrap_or("2026-01-01"),
            "sentCount": 0,
            "suppressedQuietCount": 0,
            "suppressedBudgetCount": 0,
            "transientRetriesUsed": 0
        }
    }))
}

async fn empty_list_wrapper() -> Json<Value> {
    Json(json!({ "items": [], "rules": [], "routines": [], "approvals": [], "missions": [] }))
}

async fn empty_notifications() -> Json<Value> {
    Json(json!({ "history": [], "items": [] }))
}

async fn empty_items() -> Json<Value> {
    Json(json!({ "items": [], "skills": [] }))
}

async fn empty_plugins() -> Json<Value> {
    Json(json!({ "plugins": [] }))
}

async fn empty_mcp() -> Json<Value> {
    Json(json!({ "servers": [] }))
}

async fn empty_agents() -> Json<Value> {
    Json(json!({ "agents": [] }))
}

async fn empty_model_roles() -> Json<Value> {
    Json(json!({ "roles": {} }))
}

async fn empty_usage() -> Json<Value> {
    Json(json!({ "records": [], "providers": [] }))
}

async fn no_update_available() -> Json<Value> {
    Json(json!({ "updateAvailable": false, "currentVersion": env!("CARGO_PKG_VERSION") }))
}

async fn empty_devices() -> Json<Value> {
    Json(json!({ "devices": [], "unsupportedReason": "Embedded mobile runtime does not host remote device pairing." }))
}

async fn noop_ok() -> Json<Value> {
    Json(json!({ "ok": true }))
}
