use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;
use uuid::Uuid;

pub const EMBEDDED_SERVER_ID: &str = "embedded";
pub const EMBEDDED_SERVER_URL: &str = "embedded://omp-core-mobile";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ServerProfile {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub token: Option<String>,
    #[serde(default)]
    pub is_local: bool,
    #[serde(default)]
    pub is_embedded: bool,
    #[serde(default)]
    pub allow_insecure_http: bool,
    #[serde(default)]
    pub last_connected_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublicServerProfile {
    pub id: String,
    pub name: String,
    pub url: String,
    pub is_local: bool,
    pub is_embedded: bool,
    pub has_token: bool,
    pub last_connected_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalServerStatus {
    pub running: bool,
    pub managed: bool,
    pub url: String,
    pub binary_available: bool,
    pub bundled_runner_available: bool,
}

impl From<&ServerProfile> for PublicServerProfile {
    fn from(profile: &ServerProfile) -> Self {
        Self {
            id: profile.id.clone(),
            name: profile.name.clone(),
            url: profile.url.clone(),
            is_local: profile.is_local,
            is_embedded: profile.is_embedded,
            has_token: profile.token.as_ref().is_some_and(|t| !t.is_empty()),
            last_connected_at: profile.last_connected_at.clone(),
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProfilesFile {
    #[serde(default)]
    profiles: Vec<ServerProfile>,
    #[serde(default)]
    active_id: Option<String>,
}

#[derive(Debug)]
pub struct ProfileStore {
    path: Option<PathBuf>,
    profiles: Vec<ServerProfile>,
    active_id: Option<String>,
}

impl ProfileStore {
    pub fn in_memory() -> Self {
        Self {
            path: None,
            profiles: Vec::new(),
            active_id: None,
        }
    }

    pub fn load(path: PathBuf) -> Self {
        let mut store = Self {
            path: Some(path.clone()),
            profiles: Vec::new(),
            active_id: None,
        };
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(parsed) = serde_json::from_str::<ProfilesFile>(&raw) {
                store.profiles = parsed.profiles;
                if let Some(active) = parsed.active_id {
                    if store.profiles.iter().any(|p| p.id == active) {
                        store.active_id = Some(active);
                    }
                }
            }
        }
        store
    }

    pub fn list_public(&self) -> Vec<PublicServerProfile> {
        self.profiles.iter().map(PublicServerProfile::from).collect()
    }

    pub fn get(&self, id: &str) -> Option<&ServerProfile> {
        self.profiles.iter().find(|p| p.id == id)
    }

    pub fn active(&self) -> Option<&ServerProfile> {
        let id = self.active_id.as_deref()?;
        self.get(id)
    }

    pub fn upsert(&mut self, mut profile: ServerProfile) -> Result<ServerProfile, String> {
        profile.url = normalize_server_url(&profile.url)?;
        if profile.id.trim().is_empty() {
            profile.id = Uuid::new_v4().to_string();
        }
        if profile.name.trim().is_empty() {
            profile.name = default_server_label(&profile.url);
        } else {
            profile.name = profile.name.trim().to_string();
        }

        if let Some(existing) = self
            .profiles
            .iter_mut()
            .find(|p| p.id == profile.id || p.url == profile.url)
        {
            existing.name = profile.name.clone();
            existing.url = profile.url.clone();
            if profile.token.is_some() {
                existing.token = profile.token.clone();
            }
            existing.is_local = profile.is_local;
            existing.is_embedded = profile.is_embedded;
            existing.allow_insecure_http = profile.allow_insecure_http;
            if profile.last_connected_at.is_some() {
                existing.last_connected_at = profile.last_connected_at.clone();
            }
            let saved = existing.clone();
            self.save()?;
            return Ok(saved);
        }

        self.profiles.push(profile.clone());
        self.save()?;
        Ok(profile)
    }

    pub fn ensure_embedded_profile(&mut self, activate: bool) -> Result<ServerProfile, String> {
        let saved = self.upsert(ServerProfile {
            id: EMBEDDED_SERVER_ID.to_string(),
            name: "This Device (OMP Core)".to_string(),
            url: EMBEDDED_SERVER_URL.to_string(),
            token: None,
            is_local: true,
            is_embedded: true,
            allow_insecure_http: true,
            last_connected_at: if activate { Some(now_iso8601()) } else { None },
        })?;
        if activate {
            Ok(self
                .set_active(Some(&saved.id))?
                .unwrap_or(saved))
        } else {
            Ok(saved)
        }
    }

    pub fn set_active(&mut self, id: Option<&str>) -> Result<Option<ServerProfile>, String> {
        match id {
            None => {
                self.active_id = None;
                self.save()?;
                Ok(None)
            }
            Some(target_id) => {
                let mut found = None;
                let now = now_iso8601();
                for profile in &mut self.profiles {
                    if profile.id == target_id {
                        profile.last_connected_at = Some(now.clone());
                        found = Some(profile.clone());
                        break;
                    }
                }
                let Some(profile) = found else {
                    return Ok(None);
                };
                self.active_id = Some(profile.id.clone());
                self.save()?;
                Ok(Some(profile))
            }
        }
    }

    pub fn remove(&mut self, id: &str) -> Result<bool, String> {
        let before = self.profiles.len();
        self.profiles.retain(|p| p.id != id);
        if self.profiles.len() == before {
            return Ok(false);
        }
        if self.active_id.as_deref() == Some(id) {
            self.active_id = None;
        }
        self.save()?;
        Ok(true)
    }

    fn save(&self) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create config dir: {e}"))?;
        }
        let payload = ProfilesFile {
            profiles: self.profiles.clone(),
            active_id: self.active_id.clone(),
        };
        let serialized = serde_json::to_string_pretty(&payload)
            .map_err(|e| format!("serialize profiles: {e}"))?;
        let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
        fs::write(&tmp, format!("{serialized}\n")).map_err(|e| format!("write temp file: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        }
        fs::rename(&tmp, path).map_err(|e| format!("rename profiles file: {e}"))?;
        Ok(())
    }
}

pub fn normalize_server_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Server URL is required".to_string());
    }
    if trimmed == EMBEDDED_SERVER_URL {
        return Ok(EMBEDDED_SERVER_URL.to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|e| format!("Invalid server URL: {e}"))?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("Server URL must use http:// or https://".to_string());
    }
    if parsed.host_str().is_none() {
        return Err("Server URL must include a host".to_string());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("Server URL must not contain query parameters or fragments".to_string());
    }
    let origin = parsed.origin().ascii_serialization();
    let path = parsed.path().trim_end_matches('/');
    if path.is_empty() {
        Ok(origin)
    } else {
        Ok(format!("{origin}{path}"))
    }
}

pub fn default_server_label(normalized_url: &str) -> String {
    if normalized_url == EMBEDDED_SERVER_URL {
        return "This Device (OMP Core)".to_string();
    }
    Url::parse(normalized_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| "Foxnio Server".to_string())
}

pub fn now_iso8601() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format_unix_secs(secs)
}

fn format_unix_secs(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;

    // Howard Hinnant civil_from_days algorithm (days since 1970-01-01)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = y + if m <= 2 { 1 } else { 0 };

    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_urls_and_rejects_invalid_schemes() {
        assert_eq!(
            normalize_server_url("https://fox.example.com/").unwrap(),
            "https://fox.example.com"
        );
        assert_eq!(
            normalize_server_url("http://127.0.0.1:30177///").unwrap(),
            "http://127.0.0.1:30177"
        );
        assert!(normalize_server_url("ftp://example.com").is_err());
        assert!(normalize_server_url("https://example.com/?a=1").is_err());
    }

    #[test]
    fn profile_store_persists_and_omits_tokens_from_public_view() {
        let dir = std::env::temp_dir().join(format!("foxnio-profiles-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("profiles.json");

        let mut store = ProfileStore::load(file.clone());
        let saved = store
            .upsert(ServerProfile {
                id: "s1".into(),
                name: "Home".into(),
                url: "https://fox.local:30177/".into(),
                token: Some("fox_app_secret".into()),
                is_local: false,
                is_embedded: false,
                allow_insecure_http: false,
                last_connected_at: None,
            })
            .unwrap();
        assert_eq!(saved.url, "https://fox.local:30177");
        store.set_active(Some("s1")).unwrap();

        let public = store.list_public();
        assert_eq!(public.len(), 1);
        assert!(public[0].has_token);

        let reloaded = ProfileStore::load(file);
        assert_eq!(reloaded.active().unwrap().token.as_deref(), Some("fox_app_secret"));

        let _ = fs::remove_dir_all(&dir);
    }
}
