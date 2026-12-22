use crate::config::LocalServerStatus;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::{Child, Command};
use tokio::sync::{Mutex, RwLock};

const AGENT_DIR_CONFIG_FILE: &str = "omp-agent-dir.json";
const MAX_ENV_D_FILE_BYTES: u64 = 128 * 1024;

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OmpAgentDirConfig {
    agent_dir: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LaunchSpec {
    pub server_bin: PathBuf,
    pub package_dir: Option<PathBuf>,
    pub runner_bin: Option<PathBuf>,
}

pub struct LocalServerManager {
    default_port: u16,
    active_port: RwLock<u16>,
    resource_dir: Option<PathBuf>,
    data_dir: Option<PathBuf>,
    child: Mutex<Option<Child>>,
    http: reqwest::Client,
}

impl LocalServerManager {
    pub fn new(default_port: u16, resource_dir: Option<PathBuf>, data_dir: Option<PathBuf>) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_millis(750))
            .build()
            .expect("build local health client");
        Self {
            default_port,
            active_port: RwLock::new(default_port),
            resource_dir,
            data_dir,
            child: Mutex::new(None),
            http,
        }
    }

    pub async fn url(&self) -> String {
        format!("http://127.0.0.1:{}", *self.active_port.read().await)
    }

    pub fn data_dir(&self) -> Option<&Path> {
        self.data_dir.as_deref()
    }

    pub fn read_configured_agent_dir(data_dir: Option<&Path>) -> Option<PathBuf> {
        let dir = data_dir?;
        let raw = fs::read_to_string(dir.join(AGENT_DIR_CONFIG_FILE)).ok()?;
        let parsed = serde_json::from_str::<OmpAgentDirConfig>(&raw).ok()?;
        let configured = parsed.agent_dir?.trim().to_string();
        if configured.is_empty() {
            return None;
        }
        let path = PathBuf::from(configured);
        if path.is_absolute() && path.is_dir() {
            Some(path)
        } else {
            None
        }
    }

    pub fn write_configured_agent_dir(
        data_dir: &Path,
        agent_dir: Option<&Path>,
    ) -> Result<(), String> {
        let config_path = data_dir.join(AGENT_DIR_CONFIG_FILE);
        match agent_dir {
            None => {
                match fs::remove_file(&config_path) {
                    Ok(()) => Ok(()),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    Err(e) => Err(format!("remove agent dir config: {e}")),
                }
            }
            Some(path) => {
                if !path.is_absolute() || !path.is_dir() {
                    return Err("Agent directory must be an existing absolute directory".to_string());
                }
                fs::create_dir_all(data_dir).map_err(|e| format!("create data dir: {e}"))?;
                let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
                let payload = OmpAgentDirConfig {
                    agent_dir: Some(canonical.to_string_lossy().to_string()),
                };
                let serialized = serde_json::to_string_pretty(&payload)
                    .map_err(|e| format!("serialize agent dir config: {e}"))?;
                let tmp = config_path.with_extension(format!("tmp.{}", std::process::id()));
                fs::write(&tmp, format!("{serialized}\n"))
                    .map_err(|e| format!("write temp agent dir config: {e}"))?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
                }
                fs::rename(&tmp, &config_path)
                    .map_err(|e| format!("rename agent dir config: {e}"))?;
                Ok(())
            }
        }
    }

    pub fn resolve_profile_agent_dir(home: &Path, profile: &str) -> Option<PathBuf> {
        let trimmed = profile.trim();
        if trimmed.is_empty() || trimmed == "default" || trimmed.len() > 64 {
            return None;
        }
        let mut chars = trimmed.chars();
        let first = chars.next()?;
        if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
            return None;
        }
        if !chars.all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-')
        }) {
            return None;
        }
        Some(home.join(".omp").join("profiles").join(trimmed).join("agent"))
    }

    pub fn parse_environment_d_agent_dir(config_dir: &Path) -> Option<PathBuf> {
        let env_dir = config_dir.join("environment.d");
        let entries = fs::read_dir(&env_dir).ok()?;
        let mut conf_files = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("conf") {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_ENV_D_FILE_BYTES {
                continue;
            }
            conf_files.push(path);
        }
        conf_files.sort();

        let mut resolved: Option<PathBuf> = None;
        for file in conf_files {
            let Ok(content) = fs::read_to_string(&file) else {
                continue;
            };
            for raw_line in content.lines() {
                let line = raw_line.trim();
                if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
                    continue;
                }
                let Some(raw_val) = line.strip_prefix("PI_CODING_AGENT_DIR=") else {
                    continue;
                };
                let mut val = raw_val.trim();
                if val.len() >= 2
                    && ((val.starts_with('"') && val.ends_with('"'))
                        || (val.starts_with('\'') && val.ends_with('\'')))
                {
                    val = &val[1..val.len() - 1];
                }
                let candidate = if let Some(rest) = val.strip_prefix("~/") {
                    dirs::home_dir().map(|h| h.join(rest))
                } else {
                    Some(PathBuf::from(val))
                };
                if let Some(path) = candidate {
                    if path.is_absolute() && path.is_dir() {
                        resolved = Some(path);
                    }
                }
            }
        }
        resolved
    }

    pub fn resolve_launch_agent_dir(&self) -> Option<PathBuf> {
        if std::env::var_os("PI_CODING_AGENT_DIR").is_some_and(|v| !v.is_empty()) {
            return None;
        }
        if let Some(configured) = Self::read_configured_agent_dir(self.data_dir.as_deref()) {
            return Some(configured);
        }
        let profile_env = std::env::var("OMP_PROFILE")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| std::env::var("PI_PROFILE").ok().filter(|s| !s.trim().is_empty()));
        if let (Some(home), Some(profile)) = (dirs::home_dir(), profile_env) {
            if let Some(dir) = Self::resolve_profile_agent_dir(&home, &profile) {
                return Some(dir);
            }
        }
        #[cfg(unix)]
        {
            let xdg_config = std::env::var_os("XDG_CONFIG_HOME")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
                .or_else(|| dirs::home_dir().map(|h| h.join(".config")));
            if let Some(config_dir) = xdg_config {
                if let Some(dir) = Self::parse_environment_d_agent_dir(&config_dir) {
                    return Some(dir);
                }
            }
        }
        None
    }

    fn server_exe_name() -> &'static str {
        if cfg!(windows) {
            "foxnio-server.exe"
        } else {
            "foxnio-server"
        }
    }

    fn legacy_server_exe_name() -> &'static str {
        if cfg!(windows) {
            "ompweb.exe"
        } else {
            "ompweb"
        }
    }

    fn core_exe_name() -> &'static str {
        if cfg!(windows) {
            "omp-core.exe"
        } else {
            "omp-core"
        }
    }

    fn legacy_core_exe_name() -> &'static str {
        if cfg!(windows) {
            "ompweb-omp.exe"
        } else {
            "ompweb-omp"
        }
    }

    fn dev_staged_binaries_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries")
    }

    fn dev_staged_runtime_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("runtime")
    }

    fn staged_server(dir: &Path) -> Option<PathBuf> {
        let triple = env!("TAURI_ENV_TARGET_TRIPLE");
        let path = dir.join(format!("foxnio-server-{triple}{}", std::env::consts::EXE_SUFFIX));
        path.is_file().then_some(path)
    }

    pub fn find_binary() -> Option<PathBuf> {
        let server_exe = Self::server_exe_name();

        if let Ok(current_exe) = std::env::current_exe() {
            if let Some(dir) = current_exe.parent() {
                let sibling = dir.join(server_exe);
                if sibling.is_file() {
                    return Some(sibling);
                }
                if let Some(found) =
                    Self::staged_server(&dir.join("binaries"))
                {
                    return Some(found);
                }
            }
        }

        if let Some(found) =
            Self::staged_server(&Self::dev_staged_binaries_dir())
        {
            return Some(found);
        }

        if let Some(path_var) = std::env::var_os("PATH") {
            for name in [server_exe, Self::legacy_server_exe_name()] {
                for dir in std::env::split_paths(&path_var) {
                    let candidate = dir.join(name);
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                }
            }
        }

        None
    }

    fn has_spa_index(dir: &Path) -> bool {
        dir.join("dist").join("index.html").is_file()
    }

    pub fn resolve_package_dir(&self, server_bin: &Path) -> Option<PathBuf> {
        if let Some(res) = &self.resource_dir {
            let bundled = res.join("runtime");
            if Self::has_spa_index(&bundled) {
                return Some(bundled);
            }
        }
        if let Some(parent) = server_bin.parent() {
            if Self::has_spa_index(parent) {
                return Some(parent.to_path_buf());
            }
        }
        let dev_runtime = Self::dev_staged_runtime_dir();
        if Self::has_spa_index(&dev_runtime) {
            return Some(dev_runtime);
        }
        None
    }

    fn resolve_runner_override(server_bin: &Path) -> Option<PathBuf> {
        // Only development binaries have a target suffix. The installed server
        // discovers its sibling omp-core itself, so Update OMP can still select
        // a verified newer runner without overwriting the application bundle.
        let suffix = server_bin.file_name()?.to_str()?.strip_prefix("foxnio-server-")?;
        let path = server_bin.with_file_name(format!("omp-core-{suffix}"));
        path.is_file().then_some(path)
    }

    pub fn has_bundled_runner(&self) -> bool {
        let Some(server_bin) = Self::find_binary() else {
            return false;
        };
        if Self::resolve_runner_override(&server_bin).is_some() {
            return true;
        }
        server_bin.parent().is_some_and(|dir| {
            dir.join(Self::core_exe_name()).is_file()
                || dir.join(Self::legacy_core_exe_name()).is_file()
        })
    }

    pub fn resolve_launch_spec(&self) -> Option<LaunchSpec> {
        let server_bin = Self::find_binary()?;
        let package_dir = self.resolve_package_dir(&server_bin);
        let runner_bin = Self::resolve_runner_override(&server_bin);
        Some(LaunchSpec {
            server_bin,
            package_dir,
            runner_bin,
        })
    }

    async fn is_healthy_at(&self, port: u16) -> bool {
        let base = format!("http://127.0.0.1:{port}");
        let probe_urls = [
            format!("{base}/api/app-auth/login"),
            format!("{base}/api/app-info"),
        ];
        for url in probe_urls {
            if let Ok(resp) = self.http.get(&url).send().await {
                let code = resp.status().as_u16();
                if code == 200 || code == 401 {
                    return true;
                }
            }
        }
        false
    }

    async fn has_live_child(&self) -> bool {
        let mut guard = self.child.lock().await;
        if let Some(child) = guard.as_mut() {
            match child.try_wait() {
                Ok(None) => return true,
                Ok(Some(_)) | Err(_) => {
                    *guard = None;
                }
            }
        }
        false
    }

    pub async fn status(&self) -> LocalServerStatus {
        let managed = self.has_live_child().await;
        let port = *self.active_port.read().await;
        let binary_available = Self::find_binary().is_some();
        let running = if binary_available {
            managed && self.is_healthy_at(port).await
        } else {
            self.is_healthy_at(port).await
        };
        LocalServerStatus {
            running,
            managed,
            url: format!("http://127.0.0.1:{port}"),
            binary_available,
            bundled_runner_available: self.has_bundled_runner(),
        }
    }

    async fn wait_for_local_host_ready(&self, port: u16, timeout: Duration) {
        let url = format!("http://127.0.0.1:{port}/api/hosts");
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if let Ok(resp) = self.http.get(&url).send().await {
                if resp.status().is_success() {
                    if let Ok(body) = resp.json::<serde_json::Value>().await {
                        let ready = body
                            .get("hosts")
                            .and_then(|hosts| hosts.as_array())
                            .is_some_and(|hosts| {
                                hosts.iter().any(|host| {
                                    host.get("id").and_then(|v| v.as_str()) == Some("local")
                                        && matches!(
                                            host.get("status").and_then(|v| v.as_str()),
                                            Some("online" | "omp-missing")
                                        )
                                })
                            });
                        if ready {
                            return;
                        }
                    }
                }
            }
            if !self.has_live_child().await || tokio::time::Instant::now() >= deadline {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    fn pick_launch_port(preferred: u16) -> Result<u16, String> {
        if preferred != 0 {
            if let Ok(listener) = std::net::TcpListener::bind(("127.0.0.1", preferred)) {
                let port = listener.local_addr().map(|a| a.port()).unwrap_or(preferred);
                drop(listener);
                return Ok(port);
            }
            for candidate in preferred.saturating_add(1)..=preferred.saturating_add(10) {
                if candidate == 0 || candidate == preferred {
                    continue;
                }
                if let Ok(listener) = std::net::TcpListener::bind(("127.0.0.1", candidate)) {
                    let port = listener.local_addr().map(|a| a.port()).unwrap_or(candidate);
                    drop(listener);
                    return Ok(port);
                }
            }
        }
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0))
            .map_err(|e| format!("Could not allocate a free loopback port: {e}"))?;
        let port = listener
            .local_addr()
            .map(|e| e.port())
            .map_err(|e| format!("Could not read allocated loopback port: {e}"))?;
        drop(listener);
        Ok(port)
    }

    pub async fn ensure_started(&self) -> Result<String, String> {
        let current_port = *self.active_port.read().await;
        let Some(spec) = self.resolve_launch_spec() else {
            if self.is_healthy_at(current_port).await {
                return Ok(format!("http://127.0.0.1:{current_port}"));
            }
            if current_port != self.default_port && self.is_healthy_at(self.default_port).await {
                *self.active_port.write().await = self.default_port;
                return Ok(format!("http://127.0.0.1:{}", self.default_port));
            }
            return Err(
                "Bundled FOXNIO server and OMP core runtime were not found. Reinstall FOXNIO Desktop or connect to a remote FOXNIO server."
                    .to_string(),
            );
        };

        if self.has_live_child().await && self.is_healthy_at(current_port).await {
            return Ok(format!("http://127.0.0.1:{current_port}"));
        }

        let launch_port = {
            let mut guard = self.child.lock().await;
            let need_spawn = match guard.as_mut() {
                Some(child) => !matches!(child.try_wait(), Ok(None)),
                None => true,
            };
            if need_spawn {
                let port = Self::pick_launch_port(self.default_port)?;
                *self.active_port.write().await = port;

                let mut cmd = Command::new(&spec.server_bin);
                cmd.args(["-H", "127.0.0.1", "-p", &port.to_string(), "--no-open"])
                    .env("OMP_WEB_NAME", "Foxnio")
                    .env("OMP_WEB_READONLY_BIN_DIR", "1")
                    .env("OMP_WEB_DESKTOP_MANAGED", "1")
                    .env("OMP_WEB_NO_OPEN", "1")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());

                if let Some(pkg_dir) = &spec.package_dir {
                    cmd.env("OMP_WEB_PACKAGE_DIR", pkg_dir);
                }
                if let Some(runner_bin) = &spec.runner_bin {
                    cmd.env("OMP_WEB_OMP_BIN", runner_bin);
                }
                if let Some(data_dir) = &self.data_dir {
                    cmd.env("FOXNIO_DATA_DIR", data_dir);
                }
                if let Some(agent_dir) = self.resolve_launch_agent_dir() {
                    cmd.env("PI_CODING_AGENT_DIR", agent_dir);
                }

                #[cfg(windows)]
                {
                    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
                }
                let child = cmd
                    .spawn()
                    .map_err(|e| format!("Failed to start {}: {e}", spec.server_bin.display()))?;
                *guard = Some(child);
                port
            } else {
                *self.active_port.read().await
            }
        };

        for _ in 0..100 {
            if self.is_healthy_at(launch_port).await {
                self.wait_for_local_host_ready(launch_port, Duration::from_secs(8)).await;
                return Ok(format!("http://127.0.0.1:{launch_port}"));
            }
            if !self.has_live_child().await {
                return Err("Local Foxnio server process exited before becoming ready".to_string());
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }

        Err("Timed out waiting for Foxnio server & OMP core to become ready".to_string())
    }

    pub async fn stop(&self) {
        let child = {
            let mut guard = self.child.lock().await;
            guard.take()
        };
        if let Some(mut child) = child {
            let _ = child.start_kill();
            let _ = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
        }
    }

    pub fn stop_blocking(&self) {
        if let Ok(mut guard) = self.child.try_lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.start_kill();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::LocalServerManager;

    #[test]
    fn staged_binaries_match_the_host_and_installed_cores_do_not_force_an_override() {
        let dir = std::env::temp_dir().join(format!("foxnio-staged-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let ext = std::env::consts::EXE_SUFFIX;
        let triple = env!("TAURI_ENV_TARGET_TRIPLE");
        std::fs::write(dir.join(format!("foxnio-server-other-arch{ext}")), b"").unwrap();
        assert!(LocalServerManager::staged_server(&dir).is_none());
        let server = dir.join(format!("foxnio-server-{triple}{ext}"));
        let runner = dir.join(format!("omp-core-{triple}{ext}"));
        std::fs::write(&server, b"").unwrap();
        std::fs::write(&runner, b"").unwrap();
        assert_eq!(LocalServerManager::staged_server(&dir), Some(server.clone()));
        assert_eq!(LocalServerManager::resolve_runner_override(&server), Some(runner));
        std::fs::write(dir.join(LocalServerManager::core_exe_name()), b"").unwrap();
        let installed = dir.join(LocalServerManager::server_exe_name());
        assert!(LocalServerManager::resolve_runner_override(&installed).is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn pick_launch_port_allocates_alternate_port_when_preferred_is_busy() {
        let busy = std::net::TcpListener::bind(("127.0.0.1", 0)).expect("bind busy loopback port");
        let busy_port = busy.local_addr().expect("busy port addr").port();
        let next_free = busy_port
            .checked_add(1)
            .and_then(|p| std::net::TcpListener::bind(("127.0.0.1", p)).ok());
        let expected_next = next_free.as_ref().map(|_| busy_port + 1);
        drop(next_free);
        let chosen = LocalServerManager::pick_launch_port(busy_port).expect("allocate alternate port");
        assert_ne!(chosen, 0);
        assert_ne!(chosen, busy_port);
        if let Some(next_port) = expected_next {
            assert_eq!(chosen, next_port);
        }
        drop(busy);
    }

    #[test]
    fn configured_agent_dir_persists_validates_and_clears() {
        let root = std::env::temp_dir().join(format!("foxnio-sidecar-cfg-{}", uuid::Uuid::new_v4()));
        let data_dir = root.join("data");
        let target_dir = root.join("custom-agent");
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::create_dir_all(&target_dir).unwrap();

        assert_eq!(LocalServerManager::read_configured_agent_dir(Some(&data_dir)), None);
        assert!(LocalServerManager::write_configured_agent_dir(&data_dir, Some(&root.join("missing"))).is_err());

        LocalServerManager::write_configured_agent_dir(&data_dir, Some(&target_dir)).unwrap();
        let expected = std::fs::canonicalize(&target_dir).unwrap();
        assert_eq!(
            LocalServerManager::read_configured_agent_dir(Some(&data_dir)),
            Some(expected)
        );

        LocalServerManager::write_configured_agent_dir(&data_dir, None).unwrap();
        assert_eq!(LocalServerManager::read_configured_agent_dir(Some(&data_dir)), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn parse_environment_d_and_profile_agent_dir_behave_deterministically() {
        let root = std::env::temp_dir().join(format!("foxnio-sidecar-envd-{}", uuid::Uuid::new_v4()));
        let cfg = root.join("config");
        let env_d = cfg.join("environment.d");
        let dir_a = root.join("agent-a");
        let dir_b = root.join("agent-b");
        std::fs::create_dir_all(&env_d).unwrap();
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();

        std::fs::write(
            env_d.join("10-omp.conf"),
            format!("# comment\nPI_CODING_AGENT_DIR=\"{}\"\n", dir_a.display()),
        )
        .unwrap();
        std::fs::write(
            env_d.join("20-omp.conf"),
            format!("PI_CODING_AGENT_DIR={}\nPI_CODING_AGENT_DIR={}\n", dir_b.display(), root.join("nonexistent").display()),
        )
        .unwrap();

        assert_eq!(LocalServerManager::parse_environment_d_agent_dir(&cfg), Some(dir_b));

        assert_eq!(
            LocalServerManager::resolve_profile_agent_dir(&root, "work.dev-1"),
            Some(root.join(".omp").join("profiles").join("work.dev-1").join("agent"))
        );
        assert_eq!(LocalServerManager::resolve_profile_agent_dir(&root, "default"), None);
        assert_eq!(LocalServerManager::resolve_profile_agent_dir(&root, "../escape"), None);
        assert_eq!(LocalServerManager::resolve_profile_agent_dir(&root, "Upper"), None);
        let _ = std::fs::remove_dir_all(&root);
    }
}
