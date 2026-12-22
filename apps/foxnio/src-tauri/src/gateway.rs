use crate::config::{
    default_server_label, normalize_server_url, now_iso8601, LocalServerStatus, ProfileStore,
    PublicServerProfile, ServerProfile, EMBEDDED_SERVER_URL,
};
use crate::mobile_core::EmbeddedOmpCore;
#[cfg(desktop)]
use crate::sidecar::LocalServerManager;

use axum::body::Body;
use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxumPath, Query, Request, State};
use axum::http::header::{self, HeaderMap, HeaderName, HeaderValue};
use axum::http::{Method, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{any, delete, get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::sync::{Mutex, RwLock};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message as TungsteniteMessage;
use tower::ServiceExt;
use uuid::Uuid;

pub const GATEWAY_COOKIE_NAME: &str = "__foxnio_gw";
const BRIDGE_SCRIPT_TAG: &str = r#"<script src="/_foxnio/bridge.js" defer></script>"#;

pub trait AssetSource: Send + Sync {
    fn get(&self, rel_path: &str) -> Option<(Vec<u8>, String)>;
}

pub struct TauriAssetSource<R: tauri::Runtime>(pub tauri::AppHandle<R>);

impl<R: tauri::Runtime> AssetSource for TauriAssetSource<R> {
    fn get(&self, rel_path: &str) -> Option<(Vec<u8>, String)> {
        let clean = rel_path.trim_start_matches('/');
        let resolver = self.0.asset_resolver();
        let asset = resolver
            .get(clean.to_string())
            .or_else(|| resolver.get(format!("/{clean}")))?;
        let mime = if asset.mime_type.is_empty() {
            mime_guess::from_path(clean)
                .first_or_octet_stream()
                .to_string()
        } else {
            asset.mime_type.clone()
        };
        Some((asset.bytes.to_vec(), mime))
    }
}

#[derive(Default)]
pub struct MemoryAssetSource {
    files: HashMap<String, (Vec<u8>, String)>,
}

impl MemoryAssetSource {
    pub fn insert(&mut self, rel_path: impl Into<String>, bytes: impl Into<Vec<u8>>, mime: &str) {
        self.files.insert(
            rel_path.into().trim_start_matches('/').to_string(),
            (bytes.into(), mime.to_string()),
        );
    }
}

impl AssetSource for MemoryAssetSource {
    fn get(&self, rel_path: &str) -> Option<(Vec<u8>, String)> {
        let clean = rel_path.trim_start_matches('/');
        self.files.get(clean).cloned()
    }
}

pub fn current_platform() -> &'static str {
    if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "unknown"
    }
}

pub fn is_desktop_platform() -> bool {
    !cfg!(any(target_os = "android", target_os = "ios"))
}

fn random_token_b64() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalBootStatus {
    pub state: String,
    pub message: String,
    pub url: Option<String>,
}

impl Default for LocalBootStatus {
    fn default() -> Self {
        Self {
            state: "idle".to_string(),
            message: String::new(),
            url: None,
        }
    }
}

pub struct GatewayState {
    pub launch_token: Mutex<Option<String>>,
    pub session_cookie: String,
    pub bound_origin: String,
    pub active_server: RwLock<Option<ServerProfile>>,
    pub profiles: Mutex<ProfileStore>,
    pub http_client: reqwest::Client,
    pub assets: Arc<dyn AssetSource>,
    pub platform: &'static str,
    pub is_desktop: bool,
    pub app_version: &'static str,
    pub local_boot: RwLock<LocalBootStatus>,
    pub embedded_core: Arc<EmbeddedOmpCore>,
    pub embedded_router: Router,
    #[cfg(desktop)]
    pub local_server: Option<Arc<LocalServerManager>>,
}

impl GatewayState {
    pub fn new(
        data_dir: PathBuf,
        bound_origin: String,
        store: ProfileStore,
        assets: Arc<dyn AssetSource>,
        #[cfg(desktop)] local_server: Option<Arc<LocalServerManager>>,
    ) -> Result<(Arc<Self>, String), String> {
        let launch_token = random_token_b64();
        let session_cookie = random_token_b64();
        let active = store.active().cloned();
        let http_client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("build gateway reqwest client");
        let embedded_core = EmbeddedOmpCore::new(data_dir, http_client.clone())?;
        let embedded_router = embedded_core.router();
        let state = Arc::new(Self {
            launch_token: Mutex::new(Some(launch_token.clone())),
            session_cookie,
            bound_origin,
            active_server: RwLock::new(active),
            profiles: Mutex::new(store),
            http_client,
            assets,
            platform: current_platform(),
            is_desktop: is_desktop_platform(),
            app_version: env!("CARGO_PKG_VERSION"),
            local_boot: RwLock::new(LocalBootStatus::default()),
            embedded_core,
            embedded_router,
            #[cfg(desktop)]
            local_server,
        });
        Ok((state, launch_token))
    }

    async fn local_status(&self) -> Option<LocalServerStatus> {
        #[cfg(desktop)]
        if let Some(manager) = &self.local_server {
            return Some(manager.status().await);
        }
        None
    }
}

pub async fn activate_embedded_profile(state: &GatewayState) -> Result<PublicServerProfile, String> {
    let profile = {
        let mut store = state.profiles.lock().await;
        store.ensure_embedded_profile(true)?
    };
    let public = PublicServerProfile::from(&profile);
    *state.active_server.write().await = Some(profile);
    *state.local_boot.write().await = LocalBootStatus {
        state: "ready".to_string(),
        message: String::new(),
        url: Some(EMBEDDED_SERVER_URL.to_string()),
    };
    Ok(public)
}

pub async fn auto_boot_local_if_needed(state: Arc<GatewayState>) {
    #[cfg(desktop)]
    {
        let Some(manager) = &state.local_server else {
            return;
        };
        enum ActiveKind {
            NoneOrLocal,
            Embedded,
            Remote,
        }
        let kind = {
            let active = state.active_server.read().await;
            match active.as_ref() {
                None => ActiveKind::NoneOrLocal,
                Some(s) if s.is_local && !s.is_embedded => ActiveKind::NoneOrLocal,
                Some(s) if s.is_embedded => ActiveKind::Embedded,
                Some(_) => ActiveKind::Remote,
            }
        };
        let should_boot = match kind {
            ActiveKind::NoneOrLocal => true,
            ActiveKind::Embedded => manager.status().await.binary_available,
            ActiveKind::Remote => false,
        };
        if !should_boot {
            return;
        }
        *state.local_boot.write().await = LocalBootStatus {
            state: "starting".to_string(),
            message: "Starting Foxnio & OMP core...".to_string(),
            url: None,
        };
        tokio::spawn(async move {
            let Some(manager) = &state.local_server else {
                return;
            };
            match manager.ensure_started().await {
                Ok(url) => {
                    match save_and_activate_profile(
                        &state,
                        url.clone(),
                        Some("This Computer".to_string()),
                        None,
                        true,
                    )
                    .await
                    {
                        Ok(_) => {
                            *state.local_boot.write().await = LocalBootStatus {
                                state: "ready".to_string(),
                                message: String::new(),
                                url: Some(url),
                            };
                        }
                        Err(err) => {
                            *state.local_boot.write().await = LocalBootStatus {
                                state: "error".to_string(),
                                message: err,
                                url: None,
                            };
                        }
                    }
                }
                Err(err) => {
                    *state.local_boot.write().await = LocalBootStatus {
                        state: "error".to_string(),
                        message: err,
                        url: None,
                    };
                }
            }
        });
    }
    #[cfg(not(desktop))]
    {
        let should_activate = {
            let active = state.active_server.read().await;
            active.as_ref().is_none_or(|s| s.is_embedded)
        };
        if should_activate {
            let _ = activate_embedded_profile(&state).await;
        }
    }
}

// WebView storage is keyed by origin, including the port. Reuse the OS-assigned
// port across launches so preferences, drafts and pending sends stay reachable.
async fn bind_gateway(data_dir: &std::path::Path) -> std::io::Result<TcpListener> {
    use std::io::ErrorKind;

    let path = data_dir.join("gateway-port");
    let port = match std::fs::read_to_string(&path) {
        Ok(saved) => saved.trim().parse::<u16>()
            .map_err(|e| std::io::Error::new(ErrorKind::InvalidData, e))?,
        Err(e) if e.kind() == ErrorKind::NotFound => 0,
        Err(e) => return Err(e),
    };
    let listener = match TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
        Ok(listener) => listener,
        Err(e) if port != 0 && e.kind() == ErrorKind::AddrInUse => {
            // Another instance owns the usual origin. Never navigate to it or
            // overwrite the original port with a temporary instance's address.
            eprintln!("Foxnio gateway port in use, using temporary WebView storage");
            return TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await;
        }
        Err(e) => return Err(e),
    };
    if port == 0 {
        std::fs::create_dir_all(data_dir)?;
        std::fs::write(path, listener.local_addr()?.port().to_string())?;
    }
    Ok(listener)
}

pub async fn start_gateway(
    data_dir: PathBuf,
    store: ProfileStore,
    assets: Arc<dyn AssetSource>,
    #[cfg(desktop)] local_server: Option<Arc<LocalServerManager>>,
) -> Result<(u16, String, Arc<GatewayState>), String> {
    let listener = bind_gateway(&data_dir)
        .await
        .map_err(|e| format!("Failed to bind loopback gateway: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read bound port: {e}"))?
        .port();
    let bound_origin = format!("http://127.0.0.1:{port}");
    let (state, launch_token) = GatewayState::new(
        data_dir,
        bound_origin,
        store,
        assets,
        #[cfg(desktop)]
        local_server,
    )?;
    let router = build_router(state.clone());

    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    Ok((port, launch_token, state))
}

pub fn build_router(state: Arc<GatewayState>) -> Router {
    Router::new()
        .route("/_foxnio/bootstrap", get(bootstrap_handler))
        .route("/_foxnio", get(redirect_foxnio_slash))
        .route("/_foxnio/", get(serve_shell_index))
        .route("/_foxnio/boot", get(serve_boot_page))
        .route("/_foxnio/api/runtime", get(get_runtime))
        .route("/_foxnio/api/embedded/activate", post(activate_embedded_handler))
        .route("/_foxnio/api/servers", get(list_servers))
        .route("/_foxnio/api/servers/{id}", delete(delete_server))
        .route("/_foxnio/api/servers/{id}/connect", post(connect_server))
        .route("/_foxnio/api/servers/disconnect", post(disconnect_server))
        .route("/_foxnio/api/servers/probe", post(probe_server))
        .route("/_foxnio/api/servers/pair", post(pair_server))
        .route("/_foxnio/api/servers/login", post(login_server))
        .route("/_foxnio/api/local/boot-status", get(get_local_boot_status))
        .route("/_foxnio/api/local/start", post(start_local_server))
        .route("/_foxnio/api/local/stop", post(stop_local_server))
        .route(
            "/_foxnio/api/local/agent-dir",
            get(get_local_agent_dir).post(set_local_agent_dir),
        )
        .route("/_foxnio/{*rest}", get(serve_shell_asset))
        .route("/api/events/link", get(proxy_ws_link))
        .route("/api/{*rest}", any(proxy_api))
        .fallback(get(serve_spa_or_asset))
        .layer(middleware::from_fn_with_state(state.clone(), auth_guard))
        .with_state(state)
}

fn extract_cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name {
                return Some(v.trim());
            }
        }
    }
    None
}

async fn auth_guard(
    State(state): State<Arc<GatewayState>>,
    request: Request,
    next: Next,
) -> Response {
    if request.uri().path() == "/_foxnio/bootstrap" {
        return next.run(request).await;
    }

    let cookie_ok = extract_cookie(request.headers(), GATEWAY_COOKIE_NAME)
        .is_some_and(|val| constant_time_eq(val.as_bytes(), state.session_cookie.as_bytes()));
    if !cookie_ok {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }

    if let Some(origin) = request.headers().get(header::ORIGIN) {
        let Ok(origin_str) = origin.to_str() else {
            return (StatusCode::FORBIDDEN, "Forbidden").into_response();
        };
        if origin_str != state.bound_origin {
            return (StatusCode::FORBIDDEN, "Forbidden").into_response();
        }
    }

    if let Some(fetch_site) = request.headers().get("sec-fetch-site") {
        if let Ok(site) = fetch_site.to_str() {
            if site.eq_ignore_ascii_case("cross-site") {
                return (StatusCode::FORBIDDEN, "Forbidden").into_response();
            }
        }
    }

    next.run(request).await
}

#[derive(Deserialize)]
struct BootstrapQuery {
    token: String,
    pair: Option<String>,
}

async fn resolve_entry_target(state: &GatewayState) -> &'static str {
    let active = state.active_server.read().await;
    let boot = state.local_boot.read().await;
    if let Some(server) = active.as_ref() {
        if server.is_embedded || !server.is_local {
            return "/";
        }
        if boot.state == "starting" || boot.state == "error" {
            return "/_foxnio/boot";
        }
        return "/";
    }
    if boot.state == "starting" || boot.state == "error" {
        "/_foxnio/boot"
    } else {
        "/_foxnio/"
    }
}

async fn bootstrap_handler(
    State(state): State<Arc<GatewayState>>,
    Query(query): Query<BootstrapQuery>,
) -> Response {
    let valid = {
        let mut guard = state.launch_token.lock().await;
        match guard.as_ref() {
            Some(expected) if constant_time_eq(expected.as_bytes(), query.token.as_bytes()) => {
                *guard = None;
                true
            }
            _ => false,
        }
    };

    if !valid {
        return (StatusCode::FORBIDDEN, "Invalid or already used launch token").into_response();
    }

    let target = if let Some(pair_uri) = query.pair {
        format!("/_foxnio/?pair={}", url::form_urlencoded::byte_serialize(pair_uri.as_bytes()).collect::<String>())
    } else {
        resolve_entry_target(&state).await.to_string()
    };

    let cookie_val = format!(
        "{GATEWAY_COOKIE_NAME}={}; Path=/; HttpOnly; SameSite=Strict",
        state.session_cookie
    );

    Response::builder()
        .status(StatusCode::FOUND)
        .header(header::LOCATION, target)
        .header(header::SET_COOKIE, cookie_val)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::empty())
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn redirect_foxnio_slash() -> Response {
    Redirect::temporary("/_foxnio/").into_response()
}

fn is_safe_rel_path(rel_path: &str) -> bool {
    !rel_path.contains('\0')
        && !rel_path.contains('\\')
        && !rel_path.split('/').any(|seg| seg == "..")
}

fn serve_static_asset(
    assets: &dyn AssetSource,
    rel_path: &str,
    cache_control: &'static str,
) -> Response {
    let clean = rel_path.trim_start_matches('/');
    if clean.is_empty() || !is_safe_rel_path(clean) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Some((bytes, mime)) = assets.get(clean) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, cache_control)
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn serve_shell_index(State(state): State<Arc<GatewayState>>) -> Response {
    serve_static_asset(state.assets.as_ref(), "_foxnio/index.html", "no-store")
}

async fn serve_boot_page(State(state): State<Arc<GatewayState>>) -> Response {
    serve_static_asset(state.assets.as_ref(), "_foxnio/boot.html", "no-store")
}

async fn get_local_boot_status(State(state): State<Arc<GatewayState>>) -> Json<LocalBootStatus> {
    Json(state.local_boot.read().await.clone())
}

async fn serve_shell_asset(
    State(state): State<Arc<GatewayState>>,
    AxumPath(rest): AxumPath<String>,
) -> Response {
    let clean = rest.trim_start_matches('/');
    if clean.is_empty() {
        return serve_static_asset(state.assets.as_ref(), "_foxnio/index.html", "no-store");
    }
    serve_static_asset(
        state.assets.as_ref(),
        &format!("_foxnio/{clean}"),
        "no-cache",
    )
}

async fn serve_spa_or_asset(State(state): State<Arc<GatewayState>>, uri: Uri) -> Response {
    let path = uri.path();
    if path == "/" || path == "/login" {
        let target = resolve_entry_target(&state).await;
        if target != "/" {
            return Redirect::temporary(target).into_response();
        }
        let Some((bytes, _)) = state.assets.get("index.html") else {
            return (StatusCode::NOT_FOUND, "Bundled Foxnio UI dist/index.html missing").into_response();
        };
        let html = String::from_utf8_lossy(&bytes)
            .replace("<title>omp web</title>", "<title>Foxnio</title>")
            .replace(r#"content="omp web""#, r#"content="Foxnio""#)
            .replace("Loading omp web", "Loading Foxnio");
        // The SPA reads draft storage before the asynchronous bridge loads.
        let html = match state.active_server.read().await.as_ref() {
            Some(server) if server.is_embedded => html.replacen("<html", "<html data-foxnio-embedded", 1),
            Some(server) if !server.is_local => {
                let id = URL_SAFE_NO_PAD.encode(&server.id);
                html.replacen("<html", &format!(r#"<html data-foxnio-remote="{id}""#), 1)
            }
            _ => html,
        };
        let injected = if let Some(idx) = html.rfind("</body>") {
            format!("{}{BRIDGE_SCRIPT_TAG}{}", &html[..idx], &html[idx..])
        } else {
            format!("{html}{BRIDGE_SCRIPT_TAG}")
        };
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header(header::CACHE_CONTROL, "private, no-cache")
            .body(Body::from(injected))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let clean = path.trim_start_matches('/');
    let cache = if path.starts_with("/assets/") {
        "public, max-age=31536000, immutable"
    } else if path == "/sw.js" || path == "/event-stream-worker.js" {
        "no-cache"
    } else {
        "public, max-age=0"
    };
    serve_static_asset(state.assets.as_ref(), clean, cache)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EmbeddedCoreStatus {
    available: bool,
    version: String,
    default_workspace: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeResponse {
    platform: &'static str,
    is_desktop: bool,
    app_version: &'static str,
    active_server: Option<PublicServerProfile>,
    local_server: Option<LocalServerStatus>,
    embedded_core: EmbeddedCoreStatus,
}

async fn get_runtime(State(state): State<Arc<GatewayState>>) -> Json<RuntimeResponse> {
    let active = state
        .active_server
        .read()
        .await
        .as_ref()
        .map(PublicServerProfile::from);
    let local_server = state.local_status().await;
    Json(RuntimeResponse {
        platform: state.platform,
        is_desktop: state.is_desktop,
        app_version: state.app_version,
        active_server: active,
        local_server,
        embedded_core: EmbeddedCoreStatus {
            available: !state.is_desktop,
            version: format!("omp-core-mobile/{}", state.app_version),
            default_workspace: state.embedded_core.default_cwd_string(),
        },
    })
}

async fn activate_embedded_handler(State(state): State<Arc<GatewayState>>) -> Response {
    match activate_embedded_profile(&state).await {
        Ok(server) => Json(serde_json::json!({ "ok": true, "server": server })).into_response(),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

#[derive(Serialize)]
struct ServersListResponse {
    servers: Vec<PublicServerProfile>,
}

async fn list_servers(State(state): State<Arc<GatewayState>>) -> Json<ServersListResponse> {
    let store = state.profiles.lock().await;
    Json(ServersListResponse {
        servers: store.list_public(),
    })
}

fn json_error(status: StatusCode, message: impl Into<String>) -> Response {
    (status, Json(serde_json::json!({ "error": message.into() }))).into_response()
}

async fn delete_server(
    State(state): State<Arc<GatewayState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let removed = {
        let mut store = state.profiles.lock().await;
        match store.remove(&id) {
            Ok(removed) => removed,
            Err(err) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        }
    };
    if !removed {
        return json_error(StatusCode::NOT_FOUND, "Server not found");
    }
    let mut active = state.active_server.write().await;
    if active.as_ref().is_some_and(|p| p.id == id) {
        *active = None;
    }
    Json(serde_json::json!({ "ok": true })).into_response()
}

async fn connect_server(
    State(state): State<Arc<GatewayState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let selected = {
        let mut store = state.profiles.lock().await;
        match store.set_active(Some(&id)) {
            Ok(opt) => opt,
            Err(err) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        }
    };
    let Some(profile) = selected else {
        return json_error(StatusCode::NOT_FOUND, "Server not found");
    };
    let public = PublicServerProfile::from(&profile);
    *state.active_server.write().await = Some(profile);
    Json(serde_json::json!({ "ok": true, "server": public })).into_response()
}

async fn disconnect_server(State(state): State<Arc<GatewayState>>) -> Response {
    {
        let mut store = state.profiles.lock().await;
        if let Err(err) = store.set_active(None) {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, err);
        }
    }
    *state.active_server.write().await = None;
    Json(serde_json::json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
struct ProbeBody {
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpstreamLoginInfo {
    version: Option<String>,
    auth_required: Option<bool>,
}

async fn probe_server(
    State(state): State<Arc<GatewayState>>,
    Json(body): Json<ProbeBody>,
) -> Response {
    let Ok(base) = normalize_server_url(&body.url) else {
        return Json(serde_json::json!({ "reachable": false, "error": "Invalid server URL" }))
            .into_response();
    };
    if base == EMBEDDED_SERVER_URL {
        return Json(serde_json::json!({
            "reachable": true,
            "version": format!("omp-core-mobile/{}", state.app_version),
            "authRequired": false,
        }))
        .into_response();
    }
    let login_probe = format!("{base}/api/app-auth/login");
    match state.http_client.get(&login_probe).send().await {
        Ok(resp) if resp.status().is_success() => {
            let info = resp.json::<UpstreamLoginInfo>().await.ok();
            return Json(serde_json::json!({
                "reachable": true,
                "version": info.as_ref().and_then(|i| i.version.clone()),
                "authRequired": info.as_ref().and_then(|i| i.auth_required).unwrap_or(false),
            }))
            .into_response();
        }
        Ok(resp) if resp.status() == StatusCode::NOT_FOUND => {
            // Fallback for older ompweb servers without /api/app-auth/*
            let app_info = format!("{base}/api/app-info");
            if let Ok(fallback) = state.http_client.get(&app_info).send().await {
                let code = fallback.status().as_u16();
                if code == 200 || code == 401 {
                    return Json(serde_json::json!({
                        "reachable": true,
                        "authRequired": code == 401,
                    }))
                    .into_response();
                }
            }
            Json(serde_json::json!({ "reachable": false, "error": "Upstream returned 404" }))
                .into_response()
        }
        Ok(resp) => Json(serde_json::json!({
            "reachable": false,
            "error": format!("Upstream returned HTTP {}", resp.status().as_u16())
        }))
        .into_response(),
        Err(err) => Json(serde_json::json!({
            "reachable": false,
            "error": format!("Connection failed: {err}")
        }))
        .into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairRequestBody {
    server_url: String,
    code: String,
    server_name: Option<String>,
    device_name: String,
}

#[derive(Deserialize)]
struct UpstreamTokenResponse {
    token: String,
}

#[derive(Deserialize)]
struct UpstreamErrorBody {
    error: Option<String>,
}

async fn save_and_activate_profile(
    state: &GatewayState,
    url: String,
    name: Option<String>,
    token: Option<String>,
    is_local: bool,
) -> Result<PublicServerProfile, String> {
    let allow_insecure_http = url.starts_with("http://");
    let label = name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_server_label(&url));
    let mut store = state.profiles.lock().await;
    let saved = store.upsert(ServerProfile {
        id: if is_local {
            "local".to_string()
        } else {
            Uuid::new_v4().to_string()
        },
        name: label,
        url,
        token,
        is_local,
        is_embedded: false,
        allow_insecure_http,
        last_connected_at: Some(now_iso8601()),
    })?;
    let active = store
        .set_active(Some(&saved.id))?
        .unwrap_or_else(|| saved.clone());
    drop(store);
    let public = PublicServerProfile::from(&active);
    *state.active_server.write().await = Some(active);
    Ok(public)
}

async fn pair_server(
    State(state): State<Arc<GatewayState>>,
    Json(body): Json<PairRequestBody>,
) -> Response {
    let base = match normalize_server_url(&body.server_url) {
        Ok(u) => u,
        Err(err) => return json_error(StatusCode::BAD_REQUEST, err),
    };
    let device_name = body.device_name.trim();
    if device_name.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Device name is required");
    }
    let code = body.code.trim();
    if code.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Pairing code is required");
    }

    let endpoint = format!("{base}/api/app-auth/pair/redeem");
    let resp = match state
        .http_client
        .post(&endpoint)
        .json(&serde_json::json!({
            "code": code,
            "deviceName": device_name,
            "platform": state.platform,
        }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => return json_error(StatusCode::BAD_GATEWAY, format!("Failed to reach server: {err}")),
    };

    if !resp.status().is_success() {
        let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        let msg = resp
            .json::<UpstreamErrorBody>()
            .await
            .ok()
            .and_then(|e| e.error)
            .unwrap_or_else(|| format!("Pairing failed (HTTP {})", status.as_u16()));
        return json_error(status, msg);
    }

    let Ok(parsed) = resp.json::<UpstreamTokenResponse>().await else {
        return json_error(StatusCode::BAD_GATEWAY, "Invalid pairing response from server");
    };

    match save_and_activate_profile(&state, base, body.server_name, Some(parsed.token), false).await {
        Ok(server) => Json(serde_json::json!({ "ok": true, "server": server })).into_response(),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginRequestBody {
    server_url: String,
    server_name: Option<String>,
    device_name: String,
    #[serde(default)]
    password: String,
}

async fn login_server(
    State(state): State<Arc<GatewayState>>,
    Json(body): Json<LoginRequestBody>,
) -> Response {
    let base = match normalize_server_url(&body.server_url) {
        Ok(u) => u,
        Err(err) => return json_error(StatusCode::BAD_REQUEST, err),
    };
    let device_name = body.device_name.trim();
    if device_name.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Device name is required");
    }

    let endpoint = format!("{base}/api/app-auth/login");
    let resp = match state
        .http_client
        .post(&endpoint)
        .json(&serde_json::json!({
            "password": body.password,
            "deviceName": device_name,
            "platform": state.platform,
        }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => return json_error(StatusCode::BAD_GATEWAY, format!("Failed to reach server: {err}")),
    };

    if !resp.status().is_success() {
        let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        let msg = resp
            .json::<UpstreamErrorBody>()
            .await
            .ok()
            .and_then(|e| e.error)
            .unwrap_or_else(|| format!("Sign in failed (HTTP {})", status.as_u16()));
        return json_error(status, msg);
    }

    let Ok(parsed) = resp.json::<UpstreamTokenResponse>().await else {
        return json_error(StatusCode::BAD_GATEWAY, "Invalid login response from server");
    };

    match save_and_activate_profile(&state, base, body.server_name, Some(parsed.token), false).await {
        Ok(server) => Json(serde_json::json!({ "ok": true, "server": server })).into_response(),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn start_local_server(State(state): State<Arc<GatewayState>>) -> Response {
    #[cfg(desktop)]
    {
        let Some(manager) = &state.local_server else {
            return json_error(StatusCode::BAD_REQUEST, "Local server manager unavailable");
        };
        *state.local_boot.write().await = LocalBootStatus {
            state: "starting".to_string(),
            message: "Starting Foxnio & OMP core...".to_string(),
            url: None,
        };
        let url = match manager.ensure_started().await {
            Ok(url) => url,
            Err(err) => {
                *state.local_boot.write().await = LocalBootStatus {
                    state: "error".to_string(),
                    message: err.clone(),
                    url: None,
                };
                return json_error(StatusCode::BAD_GATEWAY, err);
            }
        };
        return match save_and_activate_profile(
            &state,
            url.clone(),
            Some("This Computer".to_string()),
            None,
            true,
        )
        .await
        {
            Ok(server) => {
                *state.local_boot.write().await = LocalBootStatus {
                    state: "ready".to_string(),
                    message: String::new(),
                    url: Some(url),
                };
                Json(serde_json::json!({ "ok": true, "server": server })).into_response()
            }
            Err(err) => {
                *state.local_boot.write().await = LocalBootStatus {
                    state: "error".to_string(),
                    message: err.clone(),
                    url: None,
                };
                json_error(StatusCode::INTERNAL_SERVER_ERROR, err)
            }
        };
    }
    #[cfg(not(desktop))]
    {
        let _ = state;
        json_error(
            StatusCode::BAD_REQUEST,
            "Local server hosting is only supported on desktop platforms",
        )
    }
}

async fn stop_local_server(State(state): State<Arc<GatewayState>>) -> Response {
    #[cfg(desktop)]
    {
        if let Some(manager) = &state.local_server {
            manager.stop().await;
        }
        *state.local_boot.write().await = LocalBootStatus::default();
        return Json(serde_json::json!({ "ok": true })).into_response();
    }
    #[cfg(not(desktop))]
    {
        let _ = state;
        json_error(
            StatusCode::BAD_REQUEST,
            "Local server hosting is only supported on desktop platforms",
        )
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetLocalAgentDirBody {
    #[cfg(desktop)]
    agent_dir: Option<String>,
}

async fn get_local_agent_dir(State(state): State<Arc<GatewayState>>) -> Response {
    #[cfg(desktop)]
    {
        let Some(manager) = &state.local_server else {
            return json_error(StatusCode::BAD_REQUEST, "Local server manager unavailable");
        };
        let configured = LocalServerManager::read_configured_agent_dir(manager.data_dir())
            .map(|p| p.to_string_lossy().to_string());
        let effective = manager
            .resolve_launch_agent_dir()
            .map(|p| p.to_string_lossy().to_string());
        return Json(serde_json::json!({
            "ok": true,
            "configuredAgentDir": configured,
            "effectiveOverride": effective,
        }))
        .into_response();
    }
    #[cfg(not(desktop))]
    {
        let _ = state;
        json_error(
            StatusCode::BAD_REQUEST,
            "Local server hosting is only supported on desktop platforms",
        )
    }
}

async fn set_local_agent_dir(
    State(state): State<Arc<GatewayState>>,
    Json(body): Json<SetLocalAgentDirBody>,
) -> Response {
    #[cfg(desktop)]
    {
        let Some(manager) = &state.local_server else {
            return json_error(StatusCode::BAD_REQUEST, "Local server manager unavailable");
        };
        let Some(data_dir) = manager.data_dir() else {
            return json_error(StatusCode::BAD_REQUEST, "Desktop data directory unavailable");
        };

        let next_path = body
            .agent_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        if let Some(ref p) = next_path {
            if !p.is_absolute() || !p.is_dir() {
                return json_error(
                    StatusCode::BAD_REQUEST,
                    "agentDir must be an existing absolute directory",
                );
            }
        }
        if let Err(err) = LocalServerManager::write_configured_agent_dir(data_dir, next_path.as_deref()) {
            return json_error(StatusCode::BAD_REQUEST, err);
        }

        *state.local_boot.write().await = LocalBootStatus {
            state: "starting".to_string(),
            message: "Restarting Foxnio & OMP core with selected data directory...".to_string(),
            url: None,
        };
        manager.stop().await;
        let url = match manager.ensure_started().await {
            Ok(url) => url,
            Err(err) => {
                *state.local_boot.write().await = LocalBootStatus {
                    state: "error".to_string(),
                    message: err.clone(),
                    url: None,
                };
                return json_error(StatusCode::BAD_GATEWAY, err);
            }
        };
        let configured = LocalServerManager::read_configured_agent_dir(Some(data_dir))
            .map(|p| p.to_string_lossy().to_string());
        match save_and_activate_profile(
            &state,
            url.clone(),
            Some("This Computer".to_string()),
            None,
            true,
        )
        .await
        {
            Ok(_) => {
                *state.local_boot.write().await = LocalBootStatus {
                    state: "ready".to_string(),
                    message: String::new(),
                    url: Some(url.clone()),
                };
                return Json(serde_json::json!({
                    "ok": true,
                    "configuredAgentDir": configured,
                    "url": url,
                }))
                .into_response();
            }
            Err(err) => {
                *state.local_boot.write().await = LocalBootStatus {
                    state: "error".to_string(),
                    message: err.clone(),
                    url: None,
                };
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, err);
            }
        }
    }
    #[cfg(not(desktop))]
    {
        let _ = (state, body);
        json_error(
            StatusCode::BAD_REQUEST,
            "Local server hosting is only supported on desktop platforms",
        )
    }
}

fn should_strip_request_header(name: &HeaderName) -> bool {
    matches!(
        name.as_str(),
        "host"
            | "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailers"
            | "transfer-encoding"
            | "upgrade"
            | "content-length"
            | "origin"
            | "referer"
            | "cookie"
            | "authorization"
            | "sec-fetch-site"
            | "sec-fetch-mode"
            | "sec-fetch-dest"
            | "sec-fetch-user"
    )
}

fn should_strip_response_header(name: &HeaderName) -> bool {
    matches!(
        name.as_str(),
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailers"
            | "transfer-encoding"
            | "upgrade"
            | "set-cookie"
    )
}

async fn proxy_api(
    State(state): State<Arc<GatewayState>>,
    request: Request,
) -> Response {
    let active = state.active_server.read().await.clone();
    let Some(server) = active else {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, "No active Foxnio server configured");
    };

    if server.is_embedded {
        let (mut parts, body) = request.into_parts();
        parts.extensions = http::Extensions::new();
        let clean_req = Request::from_parts(parts, body);
        match state.embedded_router.clone().oneshot(clean_req).await {
            Ok(resp) => return resp,
            Err(infallible) => match infallible {},
        }
    }

    let path_and_query = request
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or_else(|| request.uri().path());
    let target_url = format!("{}{}", server.url, path_and_query);

    let Ok(method) = reqwest::Method::from_bytes(request.method().as_str().as_bytes()) else {
        return json_error(StatusCode::METHOD_NOT_ALLOWED, "Unsupported HTTP method");
    };

    let mut req_builder = state.http_client.request(method, &target_url);
    for (name, value) in request.headers() {
        if should_strip_request_header(name) {
            continue;
        }
        if let Ok(v) = reqwest::header::HeaderValue::from_bytes(value.as_bytes()) {
            req_builder = req_builder.header(name.as_str(), v);
        }
    }
    if let Some(token) = server.token.as_deref().filter(|t| !t.is_empty()) {
        req_builder = req_builder.header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"));
    }

    if request.method() != Method::GET && request.method() != Method::HEAD {
        let body_stream = request.into_body().into_data_stream();
        req_builder = req_builder.body(reqwest::Body::wrap_stream(body_stream));
    }

    let upstream = match req_builder.send().await {
        Ok(resp) => resp,
        Err(err) => return json_error(StatusCode::BAD_GATEWAY, format!("Upstream request failed: {err}")),
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut builder = Response::builder().status(status);
    for (name, value) in upstream.headers() {
        let Ok(axum_name) = HeaderName::from_bytes(name.as_str().as_bytes()) else {
            continue;
        };
        if should_strip_response_header(&axum_name) {
            continue;
        }
        if let Ok(axum_val) = HeaderValue::from_bytes(value.as_bytes()) {
            builder = builder.header(axum_name, axum_val);
        }
    }

    let stream = upstream.bytes_stream();
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn to_ws_url(http_base: &str, path_and_query: &str) -> Result<String, String> {
    let tail = if let Some(rest) = http_base.strip_prefix("https://") {
        format!("wss://{rest}{path_and_query}")
    } else if let Some(rest) = http_base.strip_prefix("http://") {
        format!("ws://{rest}{path_and_query}")
    } else {
        return Err("Unsupported upstream URL scheme".to_string());
    };
    Ok(tail)
}

async fn proxy_ws_link(
    State(state): State<Arc<GatewayState>>,
    ws: WebSocketUpgrade,
    uri: Uri,
    headers: HeaderMap,
) -> Response {
    let active = state.active_server.read().await.clone();
    let Some(server) = active else {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, "No active Foxnio server configured");
    };
    if server.is_embedded {
        return json_error(
            StatusCode::NOT_IMPLEMENTED,
            "Embedded mobile runtime uses SSE transport",
        );
    }

    let pq = uri
        .path_and_query()
        .map(|v| v.as_str())
        .unwrap_or("/api/events/link");
    let ws_url = match to_ws_url(&server.url, pq) {
        Ok(u) => u,
        Err(err) => return json_error(StatusCode::BAD_REQUEST, err),
    };

    let mut ws_req = match ws_url.into_client_request() {
        Ok(req) => req,
        Err(err) => return json_error(StatusCode::BAD_REQUEST, format!("Invalid WS URL: {err}")),
    };
    if let Some(token) = server.token.as_deref().filter(|t| !t.is_empty()) {
        if let Ok(val) = format!("Bearer {token}").parse() {
            ws_req.headers_mut().insert("Authorization", val);
        }
    }
    if let Some(proto) = headers.get("sec-websocket-protocol") {
        if let Ok(val) = proto.to_str().unwrap_or_default().parse() {
            ws_req.headers_mut().insert("Sec-WebSocket-Protocol", val);
        }
    }

    let (upstream_ws, upstream_resp) = match tokio_tungstenite::connect_async(ws_req).await {
        Ok(pair) => pair,
        Err(tokio_tungstenite::tungstenite::Error::Http(resp)) => {
            let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            return json_error(status, format!("Upstream WebSocket rejected ({})", status.as_u16()));
        }
        Err(err) => {
            return json_error(StatusCode::BAD_GATEWAY, format!("Upstream WebSocket connect failed: {err}"));
        }
    };

    let negotiated_proto = upstream_resp
        .headers()
        .get("sec-websocket-protocol")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let upgrade = if let Some(proto) = negotiated_proto {
        ws.protocols([proto])
    } else {
        ws
    };

    upgrade.on_upgrade(move |client_ws| bridge_websockets(client_ws, upstream_ws))
}

async fn bridge_websockets(
    client_ws: WebSocket,
    upstream_ws: tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
) {
    let (mut client_tx, mut client_rx) = client_ws.split();
    let (mut upstream_tx, mut upstream_rx) = upstream_ws.split();

    loop {
        tokio::select! {
            msg = client_rx.next() => {
                match msg {
                    Some(Ok(AxumWsMessage::Text(text))) => {
                        if upstream_tx.send(TungsteniteMessage::Text(text.to_string().into())).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(AxumWsMessage::Binary(bin))) => {
                        if upstream_tx.send(TungsteniteMessage::Binary(bin)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(AxumWsMessage::Ping(ping))) => {
                        if upstream_tx.send(TungsteniteMessage::Ping(ping)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(AxumWsMessage::Pong(pong))) => {
                        if upstream_tx.send(TungsteniteMessage::Pong(pong)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(AxumWsMessage::Close(_))) | None | Some(Err(_)) => {
                        let _ = upstream_tx.send(TungsteniteMessage::Close(None)).await;
                        break;
                    }
                }
            }
            msg = upstream_rx.next() => {
                match msg {
                    Some(Ok(TungsteniteMessage::Text(text))) => {
                        if client_tx.send(AxumWsMessage::Text(text.to_string().into())).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(TungsteniteMessage::Binary(bin))) => {
                        if client_tx.send(AxumWsMessage::Binary(bin)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(TungsteniteMessage::Ping(ping))) => {
                        if client_tx.send(AxumWsMessage::Ping(ping)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(TungsteniteMessage::Pong(pong))) => {
                        if client_tx.send(AxumWsMessage::Pong(pong)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(TungsteniteMessage::Close(_))) | None | Some(Err(_)) => {
                        let _ = client_tx.send(AxumWsMessage::Close(None)).await;
                        break;
                    }
                    Some(Ok(TungsteniteMessage::Frame(_))) => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::ws::WebSocketUpgrade as TestWsUpgrade;
    use bytes::Bytes;
    use futures_util::stream;
    use std::convert::Infallible;
    use tokio::sync::mpsc;

    fn test_assets() -> Arc<MemoryAssetSource> {
        let mut assets = MemoryAssetSource::default();
        assets.insert(
            "index.html",
            b"<html><head><title>omp web</title></head><body><div id='root'></div></body></html>"
                .to_vec(),
            "text/html; charset=utf-8",
        );
        assets.insert(
            "_foxnio/index.html",
            b"<html><body>Foxnio Shell</body></html>".to_vec(),
            "text/html; charset=utf-8",
        );
        assets.insert(
            "_foxnio/boot.html",
            b"<html><body>Foxnio Booting</body></html>".to_vec(),
            "text/html; charset=utf-8",
        );
        assets.insert(
            "_foxnio/bridge.js",
            b"console.log('bridge');".to_vec(),
            "application/javascript; charset=utf-8",
        );
        Arc::new(assets)
    }

    async fn spawn_mock_upstream() -> (String, mpsc::Receiver<(String, String)>) {
        let (tx, rx) = mpsc::channel(16);
        let app = Router::new()
            .route(
                "/api/app-auth/pair/redeem",
                post(|| async {
                    Json(serde_json::json!({
                        "ok": true,
                        "device": { "id": "dev-1", "name": "TestApp", "platform": "linux" },
                        "token": "fox_app_paired_secret_123"
                    }))
                }),
            )
            .route(
                "/api/echo",
                get({
                    let tx = tx.clone();
                    move |headers: HeaderMap| {
                        let tx = tx.clone();
                        async move {
                            let auth = headers
                                .get(header::AUTHORIZATION)
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_string();
                            let cookie = headers
                                .get(header::COOKIE)
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_string();
                            let _ = tx.send((auth.clone(), cookie.clone())).await;
                            Json(serde_json::json!({ "auth": auth, "cookie": cookie }))
                        }
                    }
                }),
            )
            .route(
                "/api/events",
                get(|| async {
                    let s = stream::iter(vec![
                        Ok::<_, Infallible>(Bytes::from_static(b"data: hello\n\n")),
                        Ok::<_, Infallible>(Bytes::from_static(b"data: world\n\n")),
                    ]);
                    Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "text/event-stream")
                        .body(Body::from_stream(s))
                        .unwrap()
                }),
            )
            .route(
                "/api/events/link",
                get(|headers: HeaderMap, ws: TestWsUpgrade| async move {
                    let auth = headers
                        .get(header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    ws.on_upgrade(move |mut socket| async move {
                        let _ = socket.send(AxumWsMessage::Text(format!("auth:{auth}").into())).await;
                        while let Some(Ok(msg)) = socket.next().await {
                            if let AxumWsMessage::Text(t) = msg {
                                let _ = socket.send(AxumWsMessage::Text(format!("echo:{t}").into())).await;
                            }
                        }
                    })
                }),
            );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://127.0.0.1:{port}"), rx)
    }

    #[tokio::test]
    async fn gateway_keeps_webview_origin_and_never_takes_over_an_occupied_port() {
        let dir = std::env::temp_dir().join(format!("foxnio-port-test-{}", Uuid::new_v4()));
        let first = bind_gateway(&dir).await.unwrap();
        let origin = first.local_addr().unwrap();
        assert!(origin.ip().is_loopback());
        let second = bind_gateway(&dir).await.unwrap();
        assert_ne!(second.local_addr().unwrap(), origin);
        drop(first);
        let restarted = bind_gateway(&dir).await.unwrap();
        assert_eq!(restarted.local_addr().unwrap(), origin);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn gateway_enforces_bootstrap_origin_pairing_sse_and_ws() {
        let data_dir = std::env::temp_dir().join(format!("foxnio-gw-test-{}", Uuid::new_v4()));
        let (upstream_url, mut seen_rx) = spawn_mock_upstream().await;
        let (port, launch_token, _state) = start_gateway(
            data_dir.clone(),
            ProfileStore::in_memory(),
            test_assets(),
            #[cfg(desktop)]
            None,
        )
        .await
        .unwrap();

        let base = format!("http://127.0.0.1:{port}");
        let no_redirect = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();

        // 1. Unauthenticated request is rejected with 403
        let unauth = no_redirect.get(format!("{base}/_foxnio/")).send().await.unwrap();
        assert_eq!(unauth.status(), 403);

        // 2. Bootstrap exchanges single-use launch token for HttpOnly SameSite=Strict cookie
        let boot = no_redirect
            .get(format!("{base}/_foxnio/bootstrap?token={launch_token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(boot.status(), 302);
        let set_cookie = boot
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert!(set_cookie.contains("HttpOnly"));
        assert!(set_cookie.contains("SameSite=Strict"));
        let cookie_pair = set_cookie.split(';').next().unwrap().to_string();

        // Reusing launch_token fails with 403
        let replay_boot = no_redirect
            .get(format!("{base}/_foxnio/bootstrap?token={launch_token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(replay_boot.status(), 403);

        // 3. Cross-origin request even with cookie is rejected with 403
        let cross_origin = no_redirect
            .get(format!("{base}/_foxnio/api/runtime"))
            .header(header::COOKIE, &cookie_pair)
            .header(header::ORIGIN, "https://evil.example")
            .send()
            .await
            .unwrap();
        assert_eq!(cross_origin.status(), 403);

        // 4. Pair against mock upstream; token stays hidden from public response
        let pair_resp = no_redirect
            .post(format!("{base}/_foxnio/api/servers/pair"))
            .header(header::COOKIE, &cookie_pair)
            .header(header::ORIGIN, &base)
            .json(&serde_json::json!({
                "serverUrl": upstream_url,
                "code": "fox_pair_abc",
                "serverName": "MockBox",
                "deviceName": "RustTest"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(pair_resp.status(), 200);
        let pair_text = pair_resp.text().await.unwrap();
        assert!(!pair_text.contains("fox_app_paired_secret_123"));

        // 5. `/` injects bridge.js into index.html
        let index_resp = no_redirect
            .get(format!("{base}/"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap();
        assert_eq!(index_resp.status(), 200);
        let html = index_resp.text().await.unwrap();
        assert!(html.contains("<title>Foxnio</title>"));
        assert!(!html.contains("data-foxnio-embedded"));
        assert!(html.contains("data-foxnio-remote="));
        assert!(html.contains(r#"<script src="/_foxnio/bridge.js" defer></script></body>"#));

        // 6. `/api/echo` injects Bearer token and strips gateway cookie
        let echo_resp = no_redirect
            .get(format!("{base}/api/echo"))
            .header(header::COOKIE, &cookie_pair)
            .header(header::ORIGIN, &base)
            .send()
            .await
            .unwrap();
        assert_eq!(echo_resp.status(), 200);
        let (seen_auth, seen_cookie) = seen_rx.recv().await.unwrap();
        assert_eq!(seen_auth, "Bearer fox_app_paired_secret_123");
        assert_eq!(seen_cookie, "");

        // 7. `/api/events` streams SSE frames
        let sse_resp = no_redirect
            .get(format!("{base}/api/events"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap();
        assert_eq!(sse_resp.status(), 200);
        assert_eq!(
            sse_resp.headers().get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "text/event-stream"
        );
        let sse_body = sse_resp.text().await.unwrap();
        assert!(sse_body.contains("data: hello\n\n"));
        assert!(sse_body.contains("data: world\n\n"));

        // 8. `/api/events/link` proxies WebSocket with Bearer injection
        let mut ws_req = format!("ws://127.0.0.1:{port}/api/events/link")
            .into_client_request()
            .unwrap();
        ws_req.headers_mut().insert("Cookie", cookie_pair.parse().unwrap());
        ws_req.headers_mut().insert("Origin", base.parse().unwrap());
        let (mut ws_stream, _) = tokio_tungstenite::connect_async(ws_req).await.unwrap();
        let first = ws_stream.next().await.unwrap().unwrap().into_text().unwrap();
        assert_eq!(first.as_str(), "auth:Bearer fox_app_paired_secret_123");
        ws_stream
            .send(TungsteniteMessage::Text("ping1".into()))
            .await
            .unwrap();
        let second = ws_stream.next().await.unwrap().unwrap().into_text().unwrap();
        assert_eq!(second.as_str(), "echo:ping1");

        let _ = std::fs::remove_dir_all(&data_dir);
    }

    #[tokio::test]
    async fn gateway_redirects_to_boot_splash_while_local_engine_starts() {
        let data_dir = std::env::temp_dir().join(format!("foxnio-gw-boot-{}", Uuid::new_v4()));
        let (port, launch_token, state) = start_gateway(
            data_dir.clone(),
            ProfileStore::in_memory(),
            test_assets(),
            #[cfg(desktop)]
            None,
        )
        .await
        .unwrap();

        *state.local_boot.write().await = LocalBootStatus {
            state: "starting".to_string(),
            message: "Booting...".to_string(),
            url: None,
        };

        let base = format!("http://127.0.0.1:{port}");
        let no_redirect = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();

        let boot = no_redirect
            .get(format!("{base}/_foxnio/bootstrap?token={launch_token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(boot.status(), 302);
        assert_eq!(
            boot.headers().get(header::LOCATION).unwrap().to_str().unwrap(),
            "/_foxnio/boot"
        );
        let cookie_pair = boot
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();

        let splash = no_redirect
            .get(format!("{base}/_foxnio/boot"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap();
        assert_eq!(splash.status(), 200);
        assert!(splash.text().await.unwrap().contains("Foxnio Booting"));

        let root_while_booting = no_redirect
            .get(format!("{base}/"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap();
        assert_eq!(root_while_booting.status(), 307);
        assert_eq!(
            root_while_booting.headers().get(header::LOCATION).unwrap().to_str().unwrap(),
            "/_foxnio/boot"
        );

        save_and_activate_profile(
            &state,
            "http://127.0.0.1:30177".to_string(),
            Some("This Computer".to_string()),
            None,
            true,
        )
        .await
        .unwrap();
        *state.local_boot.write().await = LocalBootStatus {
            state: "ready".to_string(),
            message: String::new(),
            url: Some("http://127.0.0.1:30177".to_string()),
        };

        let root_ready = no_redirect
            .get(format!("{base}/"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap();
        assert_eq!(root_ready.status(), 200);
        assert!(root_ready.text().await.unwrap().contains("bridge.js"));

        let _ = std::fs::remove_dir_all(&data_dir);
    }

    #[tokio::test]
    async fn embedded_core_e2e_sse_tools_git_and_anthropic() {
        let data_dir = std::env::temp_dir().join(format!("foxnio-embedded-e2e-{}", Uuid::new_v4()));
        let (port, launch_token, state) = start_gateway(
            data_dir.clone(),
            ProfileStore::in_memory(),
            test_assets(),
            #[cfg(desktop)]
            None,
        )
        .await
        .unwrap();

        let base = format!("http://127.0.0.1:{port}");
        let no_redirect = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();

        let boot = no_redirect
            .get(format!("{base}/_foxnio/bootstrap?token={launch_token}"))
            .send()
            .await
            .unwrap();
        let cookie_pair = boot
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();

        // 1. Activate embedded core & verify `/` opens Foxnio UI directly
        let act_resp = no_redirect
            .post(format!("{base}/_foxnio/api/embedded/activate"))
            .header(header::COOKIE, &cookie_pair)
            .header(header::ORIGIN, &base)
            .send()
            .await
            .unwrap();
        assert_eq!(act_resp.status(), 200);
        let root_resp = no_redirect
            .get(format!("{base}/"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap();
        assert_eq!(root_resp.status(), 200);
        let html = root_resp.text().await.unwrap();
        assert!(html.contains("bridge.js"));
        assert!(html.contains("data-foxnio-embedded"));
        assert!(!html.contains("data-foxnio-remote"));

        // 2. Spin up mock OpenAI-compatible SSE server + mock Anthropic SSE server
        let openai_app = Router::new().route(
            "/v1/chat/completions",
            post(|Json(payload): Json<serde_json::Value>| async move {
                let msgs = payload
                    .get("messages")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let has_tool_result = msgs.iter().any(|m| {
                    m.get("role").and_then(|r| r.as_str()) == Some("tool")
                });
                let sse = if !has_tool_result {
                    let tc_chunk = serde_json::json!({
                        "choices": [{
                            "delta": {
                                "tool_calls": [
                                    {
                                        "index": 0,
                                        "id": "call_w1",
                                        "function": {
                                            "name": "write",
                                            "arguments": serde_json::to_string(&serde_json::json!({
                                                "path": "hello.txt",
                                                "content": "hello embedded foxnio"
                                            })).unwrap()
                                        }
                                    },
                                    {
                                        "index": 1,
                                        "id": "call_s1",
                                        "function": {
                                            "name": "bash",
                                            "arguments": serde_json::to_string(&serde_json::json!({
                                                "command": "cat hello.txt | wc -w && git init && git add . && git commit -m 'init'"
                                            })).unwrap()
                                        }
                                    }
                                ]
                            },
                            "finish_reason": null
                        }]
                    });
                    let end_chunk = serde_json::json!({
                        "choices": [{ "delta": {}, "finish_reason": "tool_calls" }]
                    });
                    format!("data: {tc_chunk}\n\ndata: {end_chunk}\n\ndata: [DONE]\n\n")
                } else {
                    let t1 = serde_json::json!({
                        "choices": [{ "delta": { "content": "Done creating hello.txt" }, "finish_reason": "stop" }]
                    });
                    format!("data: {t1}\n\ndata: [DONE]\n\n")
                };
                Response::builder()
                    .header(header::CONTENT_TYPE, "text/event-stream")
                    .body(Body::from(sse))
                    .unwrap()
            }),
        );
        let openai_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let openai_port = openai_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(openai_listener, openai_app).await;
        });

        let anth_app = Router::new().route(
            "/v1/messages",
            post(|Json(_payload): Json<serde_json::Value>| async move {
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":10}}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Hello from mock Claude\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":5}}\n\n",
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                );
                Response::builder()
                    .header(header::CONTENT_TYPE, "text/event-stream")
                    .body(Body::from(sse))
                    .unwrap()
            }),
        );
        let anth_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let anth_port = anth_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(anth_listener, anth_app).await;
        });

        // 3. Save models config via PUT /api/models-config (masked secret must NOT leak on GET)
        let put_cfg = no_redirect
            .put(format!("{base}/api/models-config"))
            .header(header::COOKIE, &cookie_pair)
            .header(header::ORIGIN, &base)
            .json(&serde_json::json!({
                "providers": {
                    "openai": {
                        "baseUrl": format!("http://127.0.0.1:{openai_port}/v1"),
                        "api": "openai-completions",
                        "apiKey": "sk-mock-openai-1234",
                        "models": [{ "id": "gpt-5", "name": "Mock GPT-5" }]
                    },
                    "anthropic": {
                        "baseUrl": format!("http://127.0.0.1:{anth_port}"),
                        "api": "anthropic-messages",
                        "apiKey": "sk-mock-anth-5678",
                        "models": [{ "id": "claude-sonnet-4-5", "name": "Mock Claude" }]
                    }
                }
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(put_cfg.status(), 200);
        let masked_cfg = no_redirect
            .get(format!("{base}/api/models-config"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(!masked_cfg.contains("sk-mock-openai-1234"));
        assert!(!masked_cfg.contains("sk-mock-anth-5678"));

        // 4. Open /api/events SSE stream and verify hello announces transport: "sse"
        let mut sse_resp = reqwest::Client::new()
            .get(format!("{base}/api/events"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap();
        assert_eq!(sse_resp.status(), 200);
        let first_chunk = sse_resp.chunk().await.unwrap().unwrap();
        let hello_text = String::from_utf8_lossy(&first_chunk).to_string();
        assert!(hello_text.contains("\"transport\":\"sse\""));
        let conn_id = hello_text
            .lines()
            .find_map(|l| l.strip_prefix("data: "))
            .and_then(|d| serde_json::from_str::<serde_json::Value>(d).ok())
            .and_then(|v| v.get("connectionId").and_then(|c| c.as_str()).map(str::to_string))
            .unwrap();

        // Verify UI boot endpoints respond 200 in embedded mode
        for path in [
            "/api/models",
            "/api/projects",
            "/api/hosts",
            "/api/fox/state",
            "/api/fox/briefing",
        ] {
            let r = no_redirect
                .get(format!("{base}{path}"))
                .header(header::COOKIE, &cookie_pair)
                .send()
                .await
                .unwrap();
            assert_eq!(r.status(), 200, "GET {path} failed");
        }

        // 5. Create session (`ensure_session`), subscribe on SSE, then send `prompt` triggering write + bash/git tool loop
        let default_cwd = state.embedded_core.default_cwd_string();
        let new_resp: serde_json::Value = no_redirect
            .post(format!("{base}/api/agent/new"))
            .header(header::COOKIE, &cookie_pair)
            .header(header::ORIGIN, &base)
            .json(&serde_json::json!({
                "cwd": default_cwd,
                "provider": "openai",
                "modelId": "gpt-5",
                "type": "ensure_session"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(new_resp["success"], true);
        let sid = new_resp["sessionId"].as_str().unwrap().to_string();

        // Subscribe to session channel BEFORE starting the prompt so every frame arrives cleanly
        let sub_resp = no_redirect
            .post(format!("{base}/api/events"))
            .header(header::COOKIE, &cookie_pair)
            .header(header::ORIGIN, &base)
            .json(&serde_json::json!({
                "connectionId": conn_id,
                "subscribe": { "id": "s1", "channel": { "kind": "session", "sessionId": sid } }
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(sub_resp.status(), 200);

        let prompt_http = no_redirect
            .post(format!("{base}/api/agent/{sid}"))
            .header(header::COOKIE, &cookie_pair)
            .header(header::ORIGIN, &base)
            .json(&serde_json::json!({
                "type": "prompt",
                "message": "Create hello.txt and commit it"
            }))
            .send()
            .await
            .unwrap();
        let prompt_status = prompt_http.status();
        let prompt_text = prompt_http.text().await.unwrap();
        assert_eq!(prompt_status, 200, "POST /api/agent/{sid} failed: {prompt_text}");
        let prompt_resp: serde_json::Value = serde_json::from_str(&prompt_text).unwrap();
        assert_eq!(prompt_resp["success"], true);

        // Read SSE frames until terminal agent_end arrives
        let mut collected_sse = String::new();
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
        while tokio::time::Instant::now() < deadline {
            if let Ok(Ok(Some(bytes))) =
                tokio::time::timeout(std::time::Duration::from_millis(250), sse_resp.chunk()).await
            {
                collected_sse.push_str(&String::from_utf8_lossy(&bytes));
                if collected_sse.contains("\"agent_end\"") {
                    break;
                }
            }
        }
        assert!(collected_sse.contains("\"agent_start\""), "SSE: {collected_sse}");
        assert!(collected_sse.contains("\"tool_execution_start\""), "SSE: {collected_sse}");
        assert!(collected_sse.contains("\"tool_execution_end\""), "SSE: {collected_sse}");
        assert!(collected_sse.contains("\"message_end\""), "SSE: {collected_sse}");
        assert!(collected_sse.contains("\"agent_end\""), "SSE: {collected_sse}");

        // Verify workspace artifact + git repo + /api/files read + /api/files path escape block
        let hello_disk = PathBuf::from(&default_cwd).join("hello.txt");
        assert_eq!(std::fs::read_to_string(&hello_disk).unwrap(), "hello embedded foxnio");

        let read_file_resp: serde_json::Value = no_redirect
            .get(format!(
                "{base}/api/files/{}?type=read",
                hello_disk.to_string_lossy().trim_start_matches('/')
            ))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(read_file_resp["content"], "hello embedded foxnio");

        let escape_resp = no_redirect
            .get(format!("{base}/api/files/etc/passwd?type=read"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap();
        assert_eq!(escape_resp.status(), 403);

        let git_st_resp: serde_json::Value = no_redirect
            .get(format!(
                "{base}/api/git/status?cwd={}",
                url::form_urlencoded::byte_serialize(default_cwd.as_bytes()).collect::<String>()
            ))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(git_st_resp["isGitRepository"], true);

        let ctx_resp: serde_json::Value = no_redirect
            .get(format!("{base}/api/sessions/{sid}/context?sync=1"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let msgs = ctx_resp["context"]["messages"].as_array().unwrap();
        assert!(msgs.len() >= 4, "expected user + toolCall + toolResult + final assistant messages, got {}", msgs.len());
        assert_eq!(
            msgs.last().unwrap()["content"][0]["text"],
            "Done creating hello.txt"
        );

        // 6. Test Anthropic SSE streaming flow cleanly as well
        let anth_new: serde_json::Value = no_redirect
            .post(format!("{base}/api/agent/new"))
            .header(header::COOKIE, &cookie_pair)
            .header(header::ORIGIN, &base)
            .json(&serde_json::json!({
                "cwd": default_cwd,
                "provider": "anthropic",
                "modelId": "claude-sonnet-4-5",
                "type": "prompt",
                "message": "Hi Claude"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let anth_sid = anth_new["sessionId"].as_str().unwrap().to_string();
        for _ in 0..40 {
            if !state
                .embedded_core
                .agent
                .get_live(&anth_sid)
                .unwrap()
                .state
                .lock()
                .unwrap()
                .is_running
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        let anth_ctx: serde_json::Value = no_redirect
            .get(format!("{base}/api/sessions/{anth_sid}/context?sync=1"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            anth_ctx["context"]["messages"][1]["content"][0]["text"],
            "Hello from mock Claude"
        );

        let _ = std::fs::remove_dir_all(&data_dir);
    }

    #[tokio::test]
    async fn runtime_hides_embedded_mobile_core_on_desktop() {
        let data_dir = std::env::temp_dir().join(format!("foxnio-gw-runtime-{}", Uuid::new_v4()));
        let (port, launch_token, _state) = start_gateway(
            data_dir.clone(),
            ProfileStore::in_memory(),
            test_assets(),
            #[cfg(desktop)]
            None,
        )
        .await
        .unwrap();

        let base = format!("http://127.0.0.1:{port}");
        let no_redirect = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();

        let boot = no_redirect
            .get(format!("{base}/_foxnio/bootstrap?token={launch_token}"))
            .send()
            .await
            .unwrap();
        let cookie_pair = boot
            .headers()
            .get(header::SET_COOKIE)
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();

        let runtime: serde_json::Value = no_redirect
            .get(format!("{base}/_foxnio/api/runtime"))
            .header(header::COOKIE, &cookie_pair)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();

        assert_eq!(runtime["isDesktop"], is_desktop_platform());
        assert_eq!(runtime["embeddedCore"]["available"], !is_desktop_platform());

        let _ = std::fs::remove_dir_all(&data_dir);
    }
}
