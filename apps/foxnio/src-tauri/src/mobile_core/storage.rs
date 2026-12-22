use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use uuid::Uuid;

pub const MASKED_API_KEY: &str = "••••••••";
pub const MAX_SYNC_MESSAGES: usize = 200;
const FOX_MEMORY_LIMIT: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelCost {
    #[serde(default)]
    pub input: f64,
    #[serde(default)]
    pub output: f64,
    #[serde(default)]
    pub cache_read: f64,
    #[serde(default)]
    pub cache_write: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThinkingConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub efforts: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_level: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort_map: Option<BTreeMap<String, String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking: Option<ThinkingConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headers: Option<BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cost: Option<ModelCost>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderEntry {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headers: Option<BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<ModelEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelsFileConfig {
    #[serde(default)]
    pub providers: BTreeMap<String, ProviderEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedModelTarget {
    pub provider: String,
    pub model_id: String,
    pub api: String,
    pub base_url: String,
    pub api_key: Option<String>,
    pub auth_none: bool,
    pub headers: BTreeMap<String, String>,
    pub max_tokens: u64,
    pub reasoning: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedProject {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub added_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sort_order: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pin_order: Option<i64>,
    pub host_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRef {
    #[serde(skip)]
    pub role_effort: Option<String>,
    pub provider: String,
    pub model_id: String,
}

type ModelCatalog = (Vec<Value>, Option<ModelRef>, Vec<Value>);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub path: String,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_session_id: Option<String>,
    pub cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub created: String,
    pub modified: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_message_at: Option<String>,
    pub message_count: usize,
    pub first_message: String,
    pub host_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<ModelRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_level: Option<String>,
    pub configured_thinking_level: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionContext {
    pub messages: Vec<Value>,
    pub entry_ids: Vec<String>,
    pub thinking_level: String,
    pub configured_thinking_level: String,
    pub model: Option<ModelRef>,
    pub compaction_count: usize,
    pub todo_phases: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_message_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionHistoryCursor {
    pub first_entry_id: Option<String>,
    pub last_entry_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTreeNode {
    pub entry: Value,
    pub children: Vec<SessionTreeNode>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub compressed_entry_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedSession {
    pub info: SessionInfo,
    pub leaf_id: Option<String>,
    pub context: SessionContext,
    pub raw_entries: Vec<Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinProviderPreset {
    pub id: &'static str,
    pub display_name: &'static str,
    pub base_url: &'static str,
    pub api: &'static str,
    pub env_vars: &'static [&'static str],
    pub models: Vec<ModelEntry>,
}

fn model(id: &str, name: &str, input: &[&str], efforts: &[&str], context: u64, max: u64) -> ModelEntry {
    ModelEntry {
        id: id.into(),
        name: Some(name.into()),
        api: None,
        base_url: None,
        reasoning: Some(!efforts.is_empty()),
        thinking: (!efforts.is_empty()).then(|| ThinkingConfig {
            mode: None,
            efforts: Some(efforts.iter().map(|s| s.to_string()).collect()),
            default_level: None,
            effort_map: None,
        }),
        input: Some(input.iter().map(|s| s.to_string()).collect()),
        context_window: Some(context),
        max_tokens: Some(max),
        headers: None,
        cost: None,
    }
}

pub fn builtin_provider_presets() -> &'static [BuiltinProviderPreset] {
    // A small offline selection from the pinned OMP catalog. Existing user
    // definitions keep their own protocol, limits and model ids.
    const VISION: &[&str] = &["text", "image"];
    const EFFORTS: &[&str] = &["minimal", "low", "medium", "high"];
    static PROVIDERS: LazyLock<Vec<BuiltinProviderPreset>> = LazyLock::new(|| vec![
        BuiltinProviderPreset {
            id: "anthropic",
            display_name: "Anthropic",
            base_url: "https://api.anthropic.com",
            api: "anthropic-messages",
            env_vars: &["ANTHROPIC_API_KEY"],
            models: vec![
                model("claude-sonnet-4-5", "Claude Sonnet 4.5", VISION, &["low", "medium", "high"], 200_000, 64_000),
                model("claude-opus-4-6", "Claude Opus 4.6", VISION, &["low", "medium", "high"], 1_000_000, 128_000),
                model("claude-haiku-4-5", "Claude Haiku 4.5", VISION, &["low", "medium", "high"], 200_000, 64_000),
            ],
        },
        BuiltinProviderPreset {
            id: "openai",
            display_name: "OpenAI",
            base_url: "https://api.openai.com/v1",
            api: "openai-responses",
            env_vars: &["OPENAI_API_KEY"],
            models: vec![
                model("gpt-5", "GPT-5", VISION, EFFORTS, 400_000, 128_000),
                model("gpt-4.1", "GPT-4.1", VISION, &[], 1_047_576, 32_768),
                model("gpt-4.1-mini", "GPT-4.1 mini", VISION, &[], 1_047_576, 32_768),
                model("o4-mini", "o4-mini", VISION, &["low", "medium", "high"], 200_000, 100_000),
            ],
        },
        BuiltinProviderPreset {
            id: "google",
            display_name: "Google Gemini",
            base_url: "https://generativelanguage.googleapis.com",
            api: "google-generative-ai",
            env_vars: &["GEMINI_API_KEY", "GOOGLE_API_KEY"],
            models: vec![
                model("gemini-2.5-pro", "Gemini 2.5 Pro", VISION, EFFORTS, 1_048_576, 65_536),
                model("gemini-2.5-flash", "Gemini 2.5 Flash", VISION, EFFORTS, 1_048_576, 65_536),
            ],
        },
        BuiltinProviderPreset {
            id: "deepseek",
            display_name: "DeepSeek",
            base_url: "https://api.deepseek.com/v1",
            api: "openai-completions",
            env_vars: &["DEEPSEEK_API_KEY"],
            models: vec![
                model("deepseek-v4-flash", "DeepSeek V4 Flash", VISION, &["low", "high", "max"], 1_048_576, 393_216),
                model("deepseek-v4-pro", "DeepSeek V4 Pro", &["text"], &["low", "high", "max"], 1_048_576, 393_216),
            ],
        },
        BuiltinProviderPreset {
            id: "openrouter",
            display_name: "OpenRouter",
            base_url: "https://openrouter.ai/api/v1",
            api: "openai-completions",
            env_vars: &["OPENROUTER_API_KEY"],
            models: vec![
                model("anthropic/claude-sonnet-4.5", "Claude Sonnet 4.5 (OpenRouter)", VISION, &["low", "medium", "high"], 1_000_000, 64_000),
                model("openai/gpt-5", "GPT-5 (OpenRouter)", VISION, &["low", "medium", "high"], 400_000, 128_000),
                model("google/gemini-3.5-flash", "Gemini 3.5 Flash (OpenRouter)", VISION, &["low", "medium", "high"], 1_048_576, 65_536),
            ],
        },
    ]);
    &PROVIDERS
}

fn find_preset(id: &str) -> Option<&'static BuiltinProviderPreset> {
    builtin_provider_presets().iter().find(|p| p.id == id)
}

fn preset_provider_entry(preset: &BuiltinProviderPreset, api_key: Option<String>) -> ProviderEntry {
    ProviderEntry {
        base_url: Some(preset.base_url.to_string()),
        api: Some(preset.api.to_string()),
        api_key,
        auth: Some("apiKey".to_string()),
        headers: None,
        models: Some(preset.models.clone()),
    }
}

pub fn now_iso8601() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn now_epoch_ms() -> i64 {
    Utc::now().timestamp_millis()
}

pub fn is_valid_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn encode_cwd_dirname(cwd: &str) -> String {
    let replaced: String = cwd
        .chars()
        .map(|ch| if matches!(ch, '/' | '\\' | ':') { '-' } else { ch })
        .collect();
    let trimmed = replaced.trim_matches('-');
    if trimmed.is_empty() {
        "root".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn mask_models_config(config: &ModelsFileConfig) -> ModelsFileConfig {
    let mut out = ModelsFileConfig::default();
    for (id, prov) in &config.providers {
        let mut p = prov.clone();
        if p.api_key.as_deref().is_some_and(|k| !k.is_empty()) {
            p.api_key = Some(MASKED_API_KEY.to_string());
        }
        if let Some(headers) = &p.headers {
            let masked_headers = headers
                .iter()
                .map(|(k, v)| {
                    (
                        k.clone(),
                        if v.is_empty() {
                            String::new()
                        } else {
                            MASKED_API_KEY.to_string()
                        },
                    )
                })
                .collect();
            p.headers = Some(masked_headers);
        }
        if let Some(models) = &p.models {
            p.models = Some(
                models
                    .iter()
                    .map(|m| {
                        let mut m2 = m.clone();
                        if let Some(headers) = &m2.headers {
                            m2.headers = Some(
                                headers
                                    .iter()
                                    .map(|(k, v)| {
                                        (
                                            k.clone(),
                                            if v.is_empty() {
                                                String::new()
                                            } else {
                                                MASKED_API_KEY.to_string()
                                            },
                                        )
                                    })
                                    .collect(),
                            );
                        }
                        m2
                    })
                    .collect(),
            );
        }
        out.providers.insert(id.clone(), p);
    }
    out
}

pub fn restore_masked_api_keys(
    incoming: ModelsFileConfig,
    stored: &ModelsFileConfig,
) -> ModelsFileConfig {
    let submitted_ids: HashSet<&String> = incoming.providers.keys().collect();
    let orphan_providers: Vec<&ProviderEntry> = stored
        .providers
        .iter()
        .filter(|(id, _)| !submitted_ids.contains(id))
        .map(|(_, p)| p)
        .collect();

    let mut out = ModelsFileConfig::default();
    for (id, mut prov) in incoming.providers {
        let stored_prov = stored.providers.get(&id).or_else(|| {
            if orphan_providers.len() == 1 {
                Some(orphan_providers[0])
            } else {
                None
            }
        });
        if prov.api_key.as_deref() == Some(MASKED_API_KEY) {
            prov.api_key = stored_prov
                .and_then(|s| s.api_key.clone())
                .filter(|k| !k.is_empty());
        }
        if let Some(headers) = prov.headers.as_mut() {
            let stored_headers = stored_prov.and_then(|s| s.headers.as_ref());
            let mut next = BTreeMap::new();
            for (k, v) in headers.iter() {
                if v == MASKED_API_KEY {
                    if let Some(sv) = stored_headers.and_then(|m| m.get(k)).filter(|s| !s.is_empty())
                    {
                        next.insert(k.clone(), sv.clone());
                    }
                } else {
                    next.insert(k.clone(), v.clone());
                }
            }
            *headers = next;
        }
        if let (Some(models), Some(stored_models)) = (
            prov.models.as_mut(),
            stored_prov.and_then(|s| s.models.as_ref()),
        ) {
            let submitted_model_ids: HashSet<String> =
                models.iter().map(|m| m.id.clone()).collect();
            let orphan_models: Vec<&ModelEntry> = stored_models
                .iter()
                .filter(|m| !submitted_model_ids.contains(&m.id))
                .collect();
            for m in models.iter_mut() {
                if let Some(m_headers) = m.headers.as_mut() {
                    let stored_m = stored_models
                        .iter()
                        .find(|sm| sm.id == m.id)
                        .or_else(|| if orphan_models.len() == 1 { Some(orphan_models[0]) } else { None });
                    let stored_mh = stored_m.and_then(|sm| sm.headers.as_ref());
                    let mut next = BTreeMap::new();
                    for (k, v) in m_headers.iter() {
                        if v == MASKED_API_KEY {
                            if let Some(sv) = stored_mh.and_then(|h| h.get(k)).filter(|s| !s.is_empty()) {
                                next.insert(k.clone(), sv.clone());
                            }
                        } else {
                            next.insert(k.clone(), v.clone());
                        }
                    }
                    *m_headers = next;
                }
            }
        }
        out.providers.insert(id, prov);
    }
    out
}

pub fn validate_models_config(config: &ModelsFileConfig) -> Result<(), String> {
    for (provider_id, provider) in &config.providers {
        if let Some(key) = &provider.api_key {
            if key.contains(MASKED_API_KEY) {
                return Err(format!(
                    "Provider {provider_id}: \"apiKey\" contains the masked placeholder — clear the field and type the full value"
                ));
            }
        }
        if let Some(headers) = &provider.headers {
            for (hk, hv) in headers {
                if hv.contains(MASKED_API_KEY) {
                    return Err(format!(
                        "Provider {provider_id}: \"headers.{hk}\" contains the masked placeholder"
                    ));
                }
            }
        }
        let models = provider.models.as_deref().unwrap_or(&[]);
        if !models.is_empty() {
            let auth_none = provider.auth.as_deref() == Some("none");
            if !auth_none && provider.api_key.as_deref().is_none_or(|k| k.trim().is_empty()) {
                return Err(format!(
                    "Provider {provider_id}: \"apiKey\" is required unless auth is \"none\"."
                ));
            }
        }
        for model in models {
            if model.id.trim().is_empty() {
                return Err(format!("Provider {provider_id}: model missing \"id\""));
            }
            let base_url = model.base_url.as_ref().or(provider.base_url.as_ref());
            if !base_url.is_some_and(|s| url::Url::parse(s)
                .is_ok_and(|u| matches!(u.scheme(), "http" | "https") && u.has_host())) {
                return Err(format!(
                    "Provider {provider_id}, model {}: baseUrl must be an HTTP(S) URL.",
                    model.id
                ));
            }
            let api = model.api.as_deref().or(provider.api.as_deref()).unwrap_or_default();
            super::llm::Format::from_api(api)
                .map_err(|error| format!("Provider {provider_id}, model {}: {error}", model.id))?;
            if let Some(cw) = model.context_window {
                if cw == 0 {
                    return Err(format!(
                        "Provider {provider_id}, model {}: invalid contextWindow",
                        model.id
                    ));
                }
            }
            if let Some(mt) = model.max_tokens {
                if mt == 0 {
                    return Err(format!(
                        "Provider {provider_id}, model {}: invalid maxTokens",
                        model.id
                    ));
                }
            }
        }
    }
    Ok(())
}

pub fn select_history_range(
    entry_ids: &[String],
    cursor: Option<&SessionHistoryCursor>,
    limit: usize,
) -> (String, Option<String>, usize, usize, SessionHistoryCursor, bool) {
    let first_entry_id = entry_ids.first().cloned();
    let cursor_index = cursor
        .and_then(|c| c.last_entry_id.as_ref())
        .and_then(|last| entry_ids.iter().position(|id| id == last));
    let append = match cursor {
        Some(c) if c.first_entry_id == first_entry_id => {
            cursor_index.is_some() || (c.last_entry_id.is_none() && entry_ids.is_empty())
        }
        _ => false,
    };
    let start = if append {
        cursor_index.map_or(0, |idx| idx + 1)
    } else {
        0
    };
    let end = (start + limit).min(entry_ids.len());
    let mode = if append { "append" } else { "replace" }.to_string();
    let base_entry_id = if append {
        cursor.and_then(|c| c.last_entry_id.clone())
    } else {
        None
    };
    let next_last = if end > 0 {
        entry_ids.get(end - 1).cloned()
    } else {
        None
    };
    let next_cursor = SessionHistoryCursor {
        first_entry_id,
        last_entry_id: next_last,
    };
    let has_more = end < entry_ids.len();
    (mode, base_entry_id, start, end, next_cursor, has_more)
}

struct SessionSummary {
    modified: std::time::SystemTime,
    size: u64,
    info: SessionInfo,
}

// Same private registry and limit as lib/session-pin-registry.ts. Pins are UI
// state, so pinning never changes a transcript's activity time or its leaf.
const MAX_SESSION_PINS: usize = 200;

#[derive(Serialize, Deserialize)]
struct SessionPins {
    pins: Vec<String>,
}

pub(super) enum PinChange<'a> {
    Pin,
    PlaceBefore(Option<&'a str>),
    Unpin,
}

pub(super) enum PinResult {
    Applied,
    Missing,
    Full,
}

pub struct EmbeddedStorage {
    pub data_dir: PathBuf,
    pub agent_dir: PathBuf,
    pub sessions_dir: PathBuf,
    archive_dir: PathBuf,
    pub web_dir: PathBuf,
    pub workspaces_dir: PathBuf,
    pub default_cwd: PathBuf,
    pub fox_cwd: PathBuf,
    pub outbox_scope: String,
    io_lock: Mutex<()>,
    summaries: Mutex<HashMap<PathBuf, SessionSummary>>,
}

impl EmbeddedStorage {
    pub fn new(data_dir: PathBuf) -> Result<Self, String> {
        let agent_dir = data_dir.join("omp").join("agent");
        let sessions_dir = agent_dir.join("sessions");
        let archive_dir = agent_dir.join("archive");
        let web_dir = agent_dir.join("omp-web");
        let workspaces_dir = data_dir.join("workspaces");
        let default_cwd = workspaces_dir.join("default");
        let fox_cwd = workspaces_dir.join(".fox");

        for dir in [&agent_dir, &sessions_dir, &archive_dir, &web_dir, &workspaces_dir, &default_cwd, &fox_cwd] {
            fs::create_dir_all(dir).map_err(|e| format!("create dir {}: {e}", dir.display()))?;
        }

        let canonical_workspaces = fs::canonicalize(&workspaces_dir).unwrap_or(workspaces_dir);
        let canonical_default = fs::canonicalize(&default_cwd).map_err(|e| e.to_string())?;
        let canonical_fox = canonical_workspaces.join(".fox");
        if fs::canonicalize(&fox_cwd).map_err(|e| e.to_string())? != canonical_fox {
            return Err("The FOX workspace must be a local directory".into());
        }

        // A browser-held message must stay bound to this installation across restarts.
        let scope_path = web_dir.join("outbox-scope");
        let outbox_scope = match fs::read_to_string(&scope_path) {
            Ok(scope) => Uuid::parse_str(&scope).map_err(|e| format!("read outbox scope: {e}"))?.to_string(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let scope = Uuid::new_v4().to_string();
                fs::write(&scope_path, &scope).map_err(|e| format!("write outbox scope: {e}"))?;
                scope
            }
            Err(e) => return Err(format!("read outbox scope: {e}")),
        };
        let storage = Self {
            data_dir,
            agent_dir,
            sessions_dir,
            archive_dir,
            web_dir,
            workspaces_dir: canonical_workspaces,
            default_cwd: canonical_default,
            fox_cwd: canonical_fox,
            outbox_scope,
            io_lock: Mutex::new(()),
            summaries: Mutex::new(HashMap::new()),
        };
        storage.ensure_default_project_registered()?;
        Ok(storage)
    }

    pub fn models_config_path(&self) -> PathBuf {
        self.agent_dir.join("models-config.json")
    }

    pub fn projects_path(&self) -> PathBuf {
        self.web_dir.join("projects.json")
    }

    pub fn omp_settings_path(&self) -> PathBuf {
        self.agent_dir.join("omp-settings.json")
    }

    pub fn web_settings_path(&self) -> PathBuf {
        self.web_dir.join("web-settings.json")
    }

    pub fn fox_state_path(&self) -> PathBuf {
        self.web_dir.join("fox-v2-state.json")
    }

    fn write_private_file(&self, path: &Path, content: &[u8]) -> Result<(), String> {
        let tmp = path.with_extension(format!("tmp.{}", Uuid::new_v4()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
        let written = file.write_all(content);
        drop(file);
        if let Err(error) = written.and_then(|_| fs::rename(&tmp, path)) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("save {}: {error}", path.display()));
        }
        Ok(())
    }

    fn ensure_default_project_registered(&self) -> Result<(), String> {
        let mut projects = self.load_registered_projects();
        let default_str = self.default_cwd.to_string_lossy().to_string();
        if !projects.iter().any(|p| p.path == default_str) {
            projects.insert(
                0,
                ManagedProject {
                    path: default_str,
                    added_at: Some(now_iso8601()),
                    alias: Some("Default Workspace".to_string()),
                    sort_order: Some(0),
                    pin_order: None,
                    host_id: "local".to_string(),
                },
            );
            self.save_registered_projects(&projects)?;
        }
        Ok(())
    }

    fn load_registered_projects(&self) -> Vec<ManagedProject> {
        let Ok(raw) = fs::read_to_string(self.projects_path()) else {
            return Vec::new();
        };
        serde_json::from_str::<Vec<ManagedProject>>(&raw).unwrap_or_default()
    }

    fn save_registered_projects(&self, projects: &[ManagedProject]) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(projects).map_err(|e| format!("serialize projects: {e}"))?;
        self.write_private_file(&self.projects_path(), &bytes)
    }

    pub fn allowed_roots(&self) -> Vec<PathBuf> {
        let mut roots = vec![self.workspaces_dir.clone(), self.default_cwd.clone()];
        for project in self.load_registered_projects() {
            let p = PathBuf::from(&project.path);
            let resolved = fs::canonicalize(&p).unwrap_or(p);
            if !roots.contains(&resolved) {
                roots.push(resolved);
            }
        }
        for s in self.list_sessions() {
            if !s.cwd.is_empty() {
                let p = PathBuf::from(&s.cwd);
                let resolved = fs::canonicalize(&p).unwrap_or(p);
                if !roots.contains(&resolved) {
                    roots.push(resolved);
                }
            }
        }
        roots
    }

    pub fn normalize_lexical(path: &Path) -> PathBuf {
        let mut out = PathBuf::new();
        for comp in path.components() {
            match comp {
                Component::CurDir => {}
                Component::ParentDir => {
                    out.pop();
                }
                other => out.push(other),
            }
        }
        out
    }

    pub fn authorize_workspace_path(&self, requested: &Path) -> Result<PathBuf, String> {
        if requested.as_os_str().is_empty() {
            return Err("Path is required".to_string());
        }
        if requested.to_string_lossy().contains('\0') {
            return Err("Access denied: invalid path".to_string());
        }
        let resolved = if requested.exists() {
            fs::canonicalize(requested).map_err(|e| format!("Access denied: {e}"))?
        } else {
            // Walk up to deepest existing ancestor to catch symlink escapes even for new files.
            let mut cur = requested.to_path_buf();
            let mut tail: Vec<std::ffi::OsString> = Vec::new();
            while !cur.exists() {
                let Some(name) = cur.file_name() else {
                    break;
                };
                tail.push(name.to_os_string());
                if !cur.pop() {
                    break;
                }
            }
            let base = if cur.exists() {
                fs::canonicalize(&cur).map_err(|e| format!("Access denied: {e}"))?
            } else {
                Self::normalize_lexical(requested)
            };
            let mut combined = base;
            for seg in tail.into_iter().rev() {
                let seg_str = seg.to_string_lossy();
                if seg_str == ".." || seg_str == "." {
                    return Err("Access denied: path traversal not allowed".to_string());
                }
                combined.push(seg);
            }
            combined
        };

        // A normal on-device file access should not scan every saved transcript.
        if resolved.starts_with(&self.workspaces_dir)
            || self.allowed_roots().iter().any(|root| resolved.starts_with(root)) {
            Ok(resolved)
        } else {
            Err(format!(
                "Access denied: path {} is outside authorized workspaces",
                requested.display()
            ))
        }
    }

    pub fn authorize_session_path(
        &self,
        session_cwd: &Path,
        requested: &str,
        allow_nonexistent: bool,
    ) -> Result<PathBuf, String> {
        if requested.contains('\0') {
            return Err("Access denied: invalid path".to_string());
        }
        let req_path = Path::new(requested);
        let candidate = if req_path.is_absolute() {
            req_path.to_path_buf()
        } else {
            session_cwd.join(req_path)
        };
        let canonical_cwd = fs::canonicalize(session_cwd).unwrap_or_else(|_| session_cwd.to_path_buf());
        let resolved = if candidate.exists() {
            fs::canonicalize(&candidate).map_err(|e| format!("Access denied: {e}"))?
        } else if allow_nonexistent {
            self.authorize_workspace_path(&candidate)?
        } else {
            return Err(format!("Path does not exist: {}", candidate.display()));
        };
        if resolved.starts_with(&canonical_cwd) || resolved.starts_with(&self.workspaces_dir)
            || self.allowed_roots().iter().any(|r| resolved.starts_with(r)) {
            Ok(resolved)
        } else {
            Err("Access denied: path escapes workspace".to_string())
        }
    }

    pub fn list_projects(&self) -> Vec<ManagedProject> {
        let mut by_path: BTreeMap<String, ManagedProject> = BTreeMap::new();
        for p in self.load_registered_projects() {
            by_path.insert(p.path.clone(), p);
        }
        for s in self.list_sessions() {
            if !s.cwd.is_empty() && Path::new(&s.cwd) != self.fox_cwd && !by_path.contains_key(&s.cwd) {
                by_path.insert(
                    s.cwd.clone(),
                    ManagedProject {
                        path: s.cwd,
                        added_at: None,
                        alias: None,
                        sort_order: None,
                        pin_order: None,
                        host_id: "local".to_string(),
                    },
                );
            }
        }
        let mut items: Vec<ManagedProject> = by_path.into_values().collect();
        items.sort_by(|a, b| {
            let ap = a.pin_order.unwrap_or(i64::MAX);
            let bp = b.pin_order.unwrap_or(i64::MAX);
            ap.cmp(&bp)
                .then(a.sort_order.unwrap_or(i64::MAX).cmp(&b.sort_order.unwrap_or(i64::MAX)))
                .then(a.path.cmp(&b.path))
        });
        items
    }

    pub fn add_project(&self, raw_cwd: &str) -> Result<ManagedProject, String> {
        let trimmed = raw_cwd.trim();
        if trimmed.is_empty() {
            return Err("cwd is required".to_string());
        }
        let candidate = PathBuf::from(trimmed);
        let abs = if candidate.is_absolute() {
            candidate
        } else {
            self.workspaces_dir.join(candidate)
        };
        if !abs.exists() {
            fs::create_dir_all(&abs).map_err(|e| format!("create project dir: {e}"))?;
        }
        let canonical = fs::canonicalize(&abs).map_err(|e| format!("canonicalize: {e}"))?;
        let _ = self.authorize_workspace_path(&canonical)?;
        let _guard = self.io_lock.lock().unwrap();
        let mut projects = self.load_registered_projects();
        let path_str = canonical.to_string_lossy().to_string();
        if let Some(existing) = projects.iter().find(|p| p.path == path_str) {
            return Ok(existing.clone());
        }
        let proj = ManagedProject {
            path: path_str,
            added_at: Some(now_iso8601()),
            alias: None,
            sort_order: Some(projects.len() as i64),
            pin_order: None,
            host_id: "local".to_string(),
        };
        projects.push(proj.clone());
        self.save_registered_projects(&projects)?;
        Ok(proj)
    }

    pub fn update_project(
        &self,
        path: &str,
        alias: Option<Option<String>>,
        sort_order: Option<Option<i64>>,
        pin_order: Option<Option<i64>>,
    ) -> Result<Vec<ManagedProject>, String> {
        let _guard = self.io_lock.lock().unwrap();
        let mut projects = self.load_registered_projects();
        if let Some(proj) = projects.iter_mut().find(|p| p.path == path) {
            if let Some(a) = alias {
                proj.alias = a;
            }
            if let Some(s) = sort_order {
                proj.sort_order = s;
            }
            if let Some(p) = pin_order {
                proj.pin_order = p;
            }
        } else {
            projects.push(ManagedProject {
                path: path.to_string(),
                added_at: Some(now_iso8601()),
                alias: alias.flatten(),
                sort_order: sort_order.flatten(),
                pin_order: pin_order.flatten(),
                host_id: "local".to_string(),
            });
        }
        self.save_registered_projects(&projects)?;
        Ok(projects)
    }

    pub fn remove_project(&self, path: &str) -> Result<bool, String> {
        let _guard = self.io_lock.lock().unwrap();
        let mut projects = self.load_registered_projects();
        let before = projects.len();
        projects.retain(|p| p.path != path);
        if projects.len() != before {
            self.save_registered_projects(&projects)?;
            Ok(true)
        } else {
            Ok(false)
        }
    }

    fn read_config<T: serde::de::DeserializeOwned + Default>(&self, path: PathBuf) -> Result<T, String> {
        let raw = match fs::read(&path) {
            Ok(raw) => raw,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(T::default()),
            Err(e) => return Err(format!("read {}: {e}", path.display())),
        };
        // Do not include the offending value in an error: it may be a credential.
        serde_json::from_slice(&raw).map_err(|e| format!(
            "Invalid {} at line {}, column {}", path.display(), e.line(), e.column()
        ))
    }

    pub fn read_models_config(&self) -> Result<ModelsFileConfig, String> {
        self.read_config(self.models_config_path())
    }

    pub fn write_models_config(&self, config: &ModelsFileConfig) -> Result<(), String> {
        validate_models_config(config)?;
        let bytes = serde_json::to_vec_pretty(config)
            .map_err(|e| format!("serialize models config: {e}"))?;
        let _guard = self.io_lock.lock().unwrap();
        self.write_private_file(&self.models_config_path(), &bytes)
    }

    pub fn set_provider_api_key(&self, provider_id: &str, api_key: &str) -> Result<(), String> {
        let trimmed = api_key.trim();
        if trimmed.is_empty() {
            return Err("API key is required".to_string());
        }
        if trimmed.contains(MASKED_API_KEY) {
            return Err("API key contains masked placeholder".to_string());
        }
        let mut cfg = self.read_models_config()?;
        if let Some(existing) = cfg.providers.get_mut(provider_id) {
            existing.api_key = Some(trimmed.to_string());
            existing.auth = Some("apiKey".to_string());
            if existing.models.as_deref().is_none_or(|m| m.is_empty()) {
                if let Some(preset) = find_preset(provider_id) {
                    let filled = preset_provider_entry(preset, Some(trimmed.to_string()));
                    existing.base_url.get_or_insert_with(|| filled.base_url.unwrap());
                    existing.api.get_or_insert_with(|| filled.api.unwrap());
                    existing.models = filled.models;
                }
            }
        } else if let Some(preset) = find_preset(provider_id) {
            cfg.providers.insert(
                provider_id.to_string(),
                preset_provider_entry(preset, Some(trimmed.to_string())),
            );
        } else {
            return Err(format!(
                "Unknown built-in provider \"{provider_id}\"; configure custom providers in Providers editor"
            ));
        }
        self.write_models_config(&cfg)
    }

    pub fn remove_provider_api_key(&self, provider_id: &str) -> Result<(), String> {
        let mut cfg = self.read_models_config()?;
        if let Some(entry) = cfg.providers.get_mut(provider_id) {
            entry.api_key = None;
            if find_preset(provider_id).is_some() {
                cfg.providers.remove(provider_id);
            }
        }
        self.write_models_config(&cfg)
    }

    pub fn resolve_models_and_providers(&self) -> Result<ModelCatalog, String> {
        self.models_for_settings(&self.read_omp_settings()?)
    }

    pub(super) fn models_for_settings(&self, settings: &Value) -> Result<ModelCatalog, String> {
        let cfg = self.read_models_config()?;
        let disabled: HashSet<String> = settings
            .get("disabledProviders")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();

        let mut models: Vec<Value> = Vec::new();
        let mut connected_providers: Vec<Value> = Vec::new();
        let from_env = builtin_provider_presets().iter()
            .filter(|p| !cfg.providers.contains_key(p.id))
            .filter_map(|p| env_key_for_provider(p.id).map(|key|
                (p.id.to_string(), preset_provider_entry(p, Some(key)))))
            .collect::<Vec<_>>();
        // Keep user-configured providers ahead of environment defaults.
        for (provider_id, provider) in cfg.providers.into_iter().chain(from_env) {
            let provider_id = provider_id.as_str();
            let has_key = provider.api_key.as_deref().is_some_and(|k| !k.trim().is_empty())
                || provider.auth.as_deref() == Some("none")
                || env_key_for_provider(provider_id).is_some();
            if !has_key {
                continue;
            }
            let display_name = find_preset(provider_id)
                .map(|p| p.display_name)
                .unwrap_or(provider_id);
            connected_providers.push(json!({
                "id": provider_id,
                "name": display_name,
                "disabled": disabled.contains(provider_id),
            }));
            if disabled.contains(provider_id) {
                continue;
            }
            let list = provider.models.as_deref().filter(|models| !models.is_empty())
                .or_else(|| find_preset(provider_id).map(|p| p.models.as_slice()))
                .unwrap_or_default();
            for m in list {
                let reasoning = m.reasoning.unwrap_or(false);
                let mut thinking_levels = vec!["off".to_string()];
                if reasoning {
                    if let Some(efforts) = m.thinking.as_ref().and_then(|t| t.efforts.as_ref()) {
                        thinking_levels.extend(efforts.iter().cloned());
                    } else {
                        thinking_levels.extend(["low".to_string(), "medium".to_string(), "high".to_string()]);
                    }
                }
                models.push(json!({
                    "id": m.id,
                    "name": m.name.as_deref().unwrap_or(&m.id),
                    "provider": provider_id,
                    "api": m.api.as_ref().or(provider.api.as_ref()),
                    "input": m.input,
                    "supportsVision": m.input.as_ref().is_some_and(|input| input.iter().any(|k| k == "image")),
                    "thinkingLevels": thinking_levels,
                    "supportsFastMode": false,
                    "supportsSlowMode": false,
                    "contextWindow": m.context_window,
                    "maxTokens": m.max_tokens,
                }));
            }
        }

        let default_model = settings
            .get("modelRoles")
            .and_then(|v| v.get("default"))
            .and_then(|v| v.as_str())
            .and_then(|raw| resolve_default_model_from_role(&models, raw))
            .or_else(|| {
                models.first().and_then(|m| {
                    Some(ModelRef {
                        role_effort: None,
                        provider: m.get("provider")?.as_str()?.to_string(),
                        model_id: m.get("id")?.as_str()?.to_string(),
                    })
                })
            });

        Ok((models, default_model, connected_providers))
    }

    pub fn resolve_model_target(
        &self,
        requested_provider: Option<&str>,
        requested_model_id: Option<&str>,
    ) -> Result<ResolvedModelTarget, String> {
        let cfg = self.read_models_config()?;
        let mut target_provider = requested_provider.map(str::to_string);
        let mut target_model_id = requested_model_id.map(str::to_string);

        if target_provider.is_none() || target_model_id.is_none() {
            let (models, default_model, _) = self.resolve_models_and_providers()?;
            if let Some(req_p) = target_provider.as_deref() {
                if let Some(m) = models
                    .iter()
                    .find(|m| m.get("provider").and_then(|v| v.as_str()) == Some(req_p))
                {
                    target_model_id = m.get("id").and_then(|v| v.as_str()).map(str::to_string);
                }
            } else if let Some(def) = default_model {
                target_provider = Some(def.provider);
                target_model_id = Some(def.model_id);
            }
        }

        let Some(provider_id) = target_provider else {
            return Err(
                "No LLM provider configured yet. Open Settings -> Providers to add an Anthropic, OpenAI, Gemini, DeepSeek, or custom API key.".to_string(),
            );
        };
        let Some(model_id) = target_model_id else {
            return Err(format!("No model configured for provider \"{provider_id}\"."));
        };

        if let Some(provider) = cfg.providers.get(&provider_id) {
            let preset = find_preset(&provider_id);
            let auth_none = provider.auth.as_deref() == Some("none");
            let api_key = provider
                .api_key
                .as_deref()
                .map(str::trim)
                .filter(|k| !k.is_empty())
                .map(str::to_string)
                .or_else(|| env_key_for_provider(&provider_id));
            if !auth_none && api_key.is_none() {
                return Err(format!(
                    "Missing API key for provider \"{provider_id}\". Set it in Settings -> Providers."
                ));
            }
            let model_entry = provider
                .models
                .as_ref()
                .and_then(|ms| ms.iter().find(|m| m.id == model_id));
            let base_url = model_entry
                .and_then(|m| m.base_url.as_deref())
                .or(provider.base_url.as_deref())
                .or_else(|| preset.map(|p| p.base_url))
                .ok_or_else(|| format!("Provider \"{provider_id}\" is missing baseUrl"))?
                .trim_end_matches('/')
                .to_string();
            let api = model_entry
                .and_then(|m| m.api.as_deref())
                .or(provider.api.as_deref())
                .or_else(|| preset.map(|p| p.api))
                .unwrap_or("openai-completions")
                .to_string();
            let mut headers = provider.headers.clone().unwrap_or_default();
            if let Some(mh) = model_entry.and_then(|m| m.headers.as_ref()) {
                for (k, v) in mh {
                    headers.insert(k.clone(), v.clone());
                }
            }
            let max_tokens = model_entry.and_then(|m| m.max_tokens).unwrap_or(8192);
            let reasoning = model_entry.and_then(|m| m.reasoning).unwrap_or(false);
            return Ok(ResolvedModelTarget {
                provider: provider_id,
                model_id,
                api,
                base_url,
                api_key,
                auth_none,
                headers,
                max_tokens,
                reasoning,
            });
        }

        if let Some(preset) = find_preset(&provider_id) {
            if let Some(api_key) = env_key_for_provider(&provider_id) {
                let model_info = preset.models.iter().find(|m| m.id == model_id);
                return Ok(ResolvedModelTarget {
                    provider: provider_id,
                    model_id,
                    api: preset.api.to_string(),
                    base_url: preset.base_url.to_string(),
                    api_key: Some(api_key),
                    auth_none: false,
                    headers: BTreeMap::new(),
                    max_tokens: model_info.and_then(|m| m.max_tokens).unwrap_or(8192),
                    reasoning: model_info.and_then(|m| m.reasoning).unwrap_or(false),
                });
            }
        }

        Err(format!(
            "No credentials found for provider \"{provider_id}\". Configure it in Settings -> Providers."
        ))
    }

    pub fn read_omp_settings(&self) -> Result<Value, String> {
        self.read_config(self.omp_settings_path()).map(Value::Object)
    }

    pub fn write_omp_settings(&self, patch: &Value) -> Result<Value, String> {
        let patch = patch.as_object().ok_or("settings must be an object")?;
        let _guard = self.io_lock.lock().unwrap();
        let mut settings = self.read_omp_settings()?;
        for (key, value) in patch {
            settings[key] = value.clone();
        }
        let bytes = serde_json::to_vec_pretty(&settings).map_err(|e| format!("serialize settings: {e}"))?;
        self.write_private_file(&self.omp_settings_path(), &bytes)?;
        Ok(settings)
    }

    pub fn read_web_settings(&self) -> Result<Value, String> {
        let mut defaults = json!({
            "autoResumeSessions": false,
            "agentToolsEnabled": false,
            "githubWritesUnasked": false,
            "browserTransport": "sse",
            "uploadRetentionDays": null,
            "composerVisibleModels": null,
            "agentEnv": {},
        });
        let settings: serde_json::Map<String, Value> = self.read_config(self.web_settings_path())?;
        defaults.as_object_mut().unwrap().extend(settings);
        defaults["browserTransport"] = json!("sse");
        Ok(defaults)
    }

    pub fn write_web_settings(&self, patch: &Value) -> Result<Value, String> {
        let patch = patch.as_object().ok_or("settings must be an object")?;
        let _guard = self.io_lock.lock().unwrap();
        let mut current = self.read_web_settings()?;
        for (key, value) in patch {
            if key == "composerVisibleModels" && !value.is_null() {
                let error = "composerVisibleModels must be an array of model keys or null";
                let mut unique = HashSet::new();
                let mut keys = Vec::new();
                for item in value.as_array().ok_or(error)? {
                    let name = item.as_str().filter(|s| !s.trim().is_empty()).ok_or(error)?;
                    if unique.insert(name) {
                        keys.push(name);
                    }
                }
                current[key] = json!(keys);
            } else if key != "browserTransport" {
                current[key] = value.clone();
            }
        }
        let bytes = serde_json::to_vec_pretty(&current).map_err(|e| format!("serialize web settings: {e}"))?;
        self.write_private_file(&self.web_settings_path(), &bytes)?;
        Ok(current)
    }

    pub fn fox_memory(&self, content: Option<&str>) -> Result<Value, String> {
        let _guard = self.io_lock.lock().unwrap();
        let path = self.fox_cwd.join("MEMORY.md");
        if self.authorize_workspace_path(&path)? != path || path.is_symlink() {
            return Err("FOX memory must be a regular file in the FOX workspace".into());
        }
        if let Some(text) = content {
            if text.len() > FOX_MEMORY_LIMIT {
                return Err("FOX memory exceeds 64 KiB".into());
            }
            self.write_private_file(&path, text.as_bytes())?;
        }
        let file = match fs::File::open(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(json!({ "path": path, "content": "", "updatedAt": null }));
            }
            Err(e) => return Err(format!("read FOX memory: {e}")),
        };
        let modified = file.metadata().and_then(|m| m.modified()).map_err(|e| e.to_string())?;
        let mut text = String::new();
        file.take(FOX_MEMORY_LIMIT as u64 + 1).read_to_string(&mut text)
            .map_err(|e| format!("read FOX memory: {e}"))?;
        if text.len() > FOX_MEMORY_LIMIT {
            return Err("FOX memory exceeds 64 KiB".into());
        }
        Ok(json!({ "path": path, "content": text, "updatedAt": chrono::DateTime::<Utc>::from(modified).timestamp_millis() }))
    }

    pub fn read_fox_state(&self) -> Result<Value, String> {
        let mut state = match fs::read(self.fox_state_path()) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("parse FOX state: {e}"))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({
                "primary": {
                    "sessionId": null,
                    "hostId": "local",
                    "cwd": self.fox_cwd,
                    "epoch": 1,
                    "updatedAt": 0
                },
                "missions": [],
                "rules": [],
                "pendingApprovals": [],
                "recentApprovals": [],
                "agentToolsEnabled": false,
                "nonSandboxNotice": true
            }),
            Err(e) => return Err(format!("read FOX state: {e}")),
        };
        if !state["primary"].is_object() {
            return Err("Invalid FOX primary session".into());
        }
        state["workspaceDir"] = json!(self.fox_cwd);
        Ok(state)
    }

    pub fn patch_fox_primary(&self, patch: &Value) -> Result<Value, String> {
        let _guard = self.io_lock.lock().unwrap();
        let mut state = self.read_fox_state()?;
        if let Some(primary) = state.get_mut("primary").and_then(|v| v.as_object_mut()) {
            if let Some(sid) = patch.get("sessionId") {
                primary.insert("sessionId".to_string(), sid.clone());
            }
            if let Some(cwd) = patch.get("cwd") {
                primary.insert("cwd".to_string(), cwd.clone());
            }
            if patch.get("resetEpoch").and_then(|v| v.as_bool()) == Some(true) {
                let next = primary.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1) + 1;
                primary.insert("epoch".to_string(), json!(next));
            }
            primary.insert("updatedAt".to_string(), json!(now_epoch_ms()));
        }
        let bytes = serde_json::to_vec_pretty(&state).map_err(|e| format!("serialize fox state: {e}"))?;
        self.write_private_file(&self.fox_state_path(), &bytes)?;
        Ok(state.get("primary").cloned().unwrap_or(json!(null)))
    }

    fn session_dirs(&self) -> impl Iterator<Item = PathBuf> {
        fs::read_dir(&self.sessions_dir).into_iter().flatten().flatten()
            .filter(|d| d.file_type().is_ok_and(|t| t.is_dir()))
            .map(|d| d.path())
    }

    pub(super) fn session_files(&self) -> impl Iterator<Item = PathBuf> {
        self.session_dirs()
            .flat_map(|dir| fs::read_dir(dir).into_iter().flatten().flatten())
            .filter(|f| f.file_type().is_ok_and(|t| t.is_file()))
            .map(|file| file.path())
            .filter(|p| p.extension().is_some_and(|ext| ext == "jsonl"))
    }

    fn find_session_file(&self, session_id: &str) -> Option<PathBuf> {
        if !is_valid_session_id(session_id) {
            return None;
        }
        // Native files are named by ID. Check every workspace before opening
        // headers to find an imported OMP session with a timestamped filename.
        let name = format!("{session_id}.jsonl");
        self.session_dirs().map(|d| d.join(&name))
            .find(|p| p.symlink_metadata().is_ok_and(|m| m.is_file()))
            .or_else(|| self.session_files().find(|p| {
                read_jsonl_header(p).is_some_and(|header| header["id"] == session_id)
            }))
    }

    pub fn create_session(
        &self,
        cwd: &Path,
        provider: Option<&str>,
        model_id: Option<&str>,
        thinking_level: Option<&str>,
        name: Option<&str>,
        fork: Option<(&str, &[Value])>,
    ) -> Result<String, String> {
        let authorized_cwd = self.authorize_workspace_path(cwd)?;
        if !authorized_cwd.exists() {
            fs::create_dir_all(&authorized_cwd)
                .map_err(|e| format!("create session cwd: {e}"))?;
        }
        let session_id = Uuid::new_v4().to_string();
        let cwd_str = authorized_cwd.to_string_lossy().to_string();
        let bucket = self.sessions_dir.join(encode_cwd_dirname(&cwd_str));
        fs::create_dir_all(&bucket).map_err(|e| format!("create session dir: {e}"))?;
        let file_path = bucket.join(format!("{session_id}.jsonl"));

        let ts = now_iso8601();
        let mut header = json!({
            "type": "session",
            "version": 3,
            "id": session_id,
            "timestamp": ts,
            "cwd": cwd_str,
        });
        if let Some((parent, _)) = fork {
            header["parentSessionId"] = json!(parent);
        }
        if let Some(n) = name.map(str::trim).filter(|n| !n.is_empty()) {
            header["title"] = json!(n);
            header["titleSource"] = json!("user");
        }

        let mut body = serde_json::to_vec(&header).map_err(|e| e.to_string())?;
        body.push(b'\n');
        let mut parent_id: Option<String> = None;
        let mut push = |mut entry: Value| -> Result<(), String> {
            let id = short_entry_id();
            entry["id"] = json!(id);
            entry["parentId"] = json!(parent_id);
            entry["timestamp"] = json!(now_iso8601());
            serde_json::to_writer(&mut body, &entry).map_err(|e| e.to_string())?;
            body.push(b'\n');
            parent_id = Some(id);
            Ok(())
        };
        if let (Some(p), Some(m)) = (provider, model_id) {
            push(json!({
                "type": "model_change", "model": format!("{p}/{m}"),
                "provider": p, "modelId": m,
            }))?;
        }
        if let Some(level) = thinking_level.map(str::trim).filter(|l| !l.is_empty()) {
            push(json!({
                "type": "thinking_level_change", "thinkingLevel": level, "configured": level,
            }))?;
        }
        if let Some(n) = name.map(str::trim).filter(|n| !n.is_empty()) {
            push(json!({ "type": "session_info", "name": n }))?;
        }
        // A fork copies the selected transcript, never the source outbox or delivery ids.
        for message in fork.map_or(&[][..], |(_, history)| history) {
            let mut entry = json!({ "type": "message", "message": message, "copied": true });
            if let Some(msg) = entry["message"].as_object_mut() {
                msg.remove("clientMessageId");
            }
            push(entry)?;
        }
        let _guard = self.io_lock.lock().unwrap();
        self.write_private_file(&file_path, &body)?;
        Ok(session_id)
    }

    pub fn append_entry(&self, session_id: &str, mut entry: Value) -> Result<String, String> {
        let _guard = self.io_lock.lock().unwrap();
        let path = self
            .find_session_file(session_id)
            .ok_or_else(|| format!("Session not found: {session_id}"))?;
        let leaf_id = last_entry_id_in_file(&path).map_err(|e| format!("read session tail: {e}"))?;
        let id = entry
            .get("id")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .unwrap_or_else(short_entry_id);
        if let Some(obj) = entry.as_object_mut() {
            obj.insert("id".to_string(), json!(id));
            if !obj.contains_key("parentId") {
                obj.insert("parentId".to_string(), json!(leaf_id));
            }
            if !obj.contains_key("timestamp") {
                obj.insert("timestamp".to_string(), json!(now_iso8601()));
            }
        }
        let line = serde_json::to_string(&entry).map_err(|e| format!("serialize entry: {e}"))?;
        let mut f = OpenOptions::new()
            .append(true)
            .open(&path)
            .map_err(|e| format!("open session file: {e}"))?;
        writeln!(f, "{line}").map_err(|e| format!("append session file: {e}"))?;
        Ok(id)
    }

    pub fn rename_session(&self, session_id: &str, name: &str) -> Result<bool, String> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("name is required".to_string());
        }
        if self.find_session_file(session_id).is_none() {
            return Ok(false);
        }
        self.append_entry(
            session_id,
            json!({
                "type": "session_info",
                "name": trimmed,
            }),
        )?;
        Ok(true)
    }

    pub(super) fn notification_history(&self) -> Result<Vec<Value>, String> {
        self.read_config(self.web_dir.join("notification-history.json"))
    }

    pub(super) fn update_notifications(&self, edit: impl FnOnce(&mut Vec<Value>) -> bool) -> Result<(), String> {
        let _guard = self.io_lock.lock().unwrap();
        let mut entries = self.notification_history()?;
        if edit(&mut entries) {
            let bytes = serde_json::to_vec(&entries).map_err(|e| format!("serialize notifications: {e}"))?;
            self.write_private_file(&self.web_dir.join("notification-history.json"), &bytes)?;
        }
        Ok(())
    }

    pub(super) fn session_pins(&self) -> Result<Vec<String>, String> {
        let path = self.web_dir.join("session-pins.json");
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format!("read session pins: {e}")),
        };
        let registry: SessionPins =
            serde_json::from_slice(&bytes).map_err(|e| format!("parse session pins: {e}"))?;
        Ok(registry.pins)
    }

    fn write_session_pins(&self, pins: Vec<String>) -> Result<(), String> {
        let bytes = serde_json::to_vec(&SessionPins { pins }).map_err(|e| e.to_string())?;
        self.write_private_file(&self.web_dir.join("session-pins.json"), &bytes)
    }

    fn forget_pin(&self, mut pins: Vec<String>, id: &str) -> Result<(), String> {
        if let Some(pos) = pins.iter().position(|pin| pin == id) {
            pins.remove(pos);
            self.write_session_pins(pins)?;
        }
        Ok(())
    }

    pub(super) fn change_session_pin(
        &self,
        id: &str,
        change: PinChange<'_>,
    ) -> Result<PinResult, String> {
        let _guard = self.io_lock.lock().unwrap();
        let mut pins = self.session_pins()?;
        if matches!(change, PinChange::Unpin) {
            self.forget_pin(pins, id)?;
            return Ok(PinResult::Applied);
        }
        if self.find_session_file(id).is_none() {
            return Ok(PinResult::Missing);
        }
        if let Some(pos) = pins.iter().position(|pin| pin == id) {
            if matches!(change, PinChange::Pin) {
                return Ok(PinResult::Applied);
            }
            pins.remove(pos);
        }
        if pins.len() >= MAX_SESSION_PINS {
            let active: HashSet<_> = self.list_sessions().into_iter().map(|s| s.id).collect();
            pins.retain(|pin| active.contains(pin));
            if pins.len() >= MAX_SESSION_PINS {
                return Ok(PinResult::Full);
            }
        }
        let pos = match change {
            PinChange::PlaceBefore(Some(before)) => pins.iter().position(|pin| pin == before),
            _ => None,
        };
        pins.insert(pos.unwrap_or(pins.len()), id.to_owned());
        self.write_session_pins(pins)?;
        Ok(PinResult::Applied)
    }

    pub fn remove_session(&self, id: &str, archive: bool) -> Result<Option<PathBuf>, String> {
        let _guard = self.io_lock.lock().unwrap();
        let Some(path) = self.find_session_file(id) else {
            return Ok(None);
        };
        let pins = self.session_pins()?;
        let removed = if archive {
            let key = format!("{}-{}", now_epoch_ms(), Uuid::new_v4());
            let dest = self.archive_dir.join(format!("{key}.jsonl"));
            fs::rename(path, &dest).map_err(|e| format!("archive session: {e}"))?;
            dest
        } else {
            fs::remove_file(&path).map_err(|e| format!("delete session: {e}"))?;
            path
        };
        self.forget_pin(pins, id)?;
        Ok(Some(removed))
    }

    pub fn list_archives(&self) -> Result<Vec<Value>, String> {
        let mut archives = Vec::new();
        let files = fs::read_dir(&self.archive_dir).map_err(|e| format!("list archives: {e}"))?;
        for file in files {
            let file = file.map_err(|e| e.to_string())?;
            let path = file.path();
            if !file.file_type().map_err(|e| e.to_string())?.is_file() || path.extension().is_none_or(|ext| ext != "jsonl") {
                continue;
            }
            let key = path.file_stem().and_then(|k| k.to_str()).ok_or("Invalid archive key")?;
            let time = key.split_once('-').and_then(|(ms, _)| ms.parse().ok())
                .and_then(chrono::DateTime::<Utc>::from_timestamp_millis).ok_or("Invalid archive timestamp")?;
            let mut info = serde_json::to_value(parse_session_file(&path, None).ok_or("Invalid archived session")?.info)
                .map_err(|e| e.to_string())?;
            info["key"] = json!(key);
            info["archivedAt"] = json!(time.to_rfc3339_opts(SecondsFormat::Millis, true));
            info["size"] = json!(file.metadata().map_err(|e| e.to_string())?.len());
            archives.push(info);
        }
        archives.sort_by(|a, b| b["archivedAt"].as_str().cmp(&a["archivedAt"].as_str()));
        Ok(archives)
    }

    pub fn restore_archive(&self, key: &str) -> Result<Option<String>, String> {
        if !is_valid_session_id(key) { return Err("Invalid archive key".into()); }
        let _guard = self.io_lock.lock().unwrap();
        let path = self.archive_dir.join(format!("{key}.jsonl"));
        if !path.try_exists().map_err(|e| e.to_string())? { return Ok(None); }
        if path.is_symlink() { return Err("Invalid archive file".into()); }
        let header = read_jsonl_header(&path).ok_or("Cannot read archived session")?;
        let id = header["id"].as_str().filter(|id| is_valid_session_id(id)).ok_or("Invalid archived ID")?;
        if self.find_session_file(id).is_some() { return Err("Session is already active".into()); }
        let cwd = header["cwd"].as_str().ok_or("Missing archive workspace")?;
        let bucket = self.sessions_dir.join(encode_cwd_dirname(cwd));
        fs::create_dir_all(&bucket).map_err(|e| e.to_string())?;
        fs::rename(path, bucket.join(format!("{id}.jsonl"))).map_err(|e| format!("restore session: {e}"))?;
        Ok(Some(id.to_string()))
    }

    pub fn sessions(&self) -> impl Iterator<Item = LoadedSession> {
        self.session_files().filter_map(|p| parse_session_file(&p, None))
    }

    pub fn list_sessions(&self) -> Vec<SessionInfo> {
        // The project and session lists share this scan. Keep only summaries
        // of current files, never their messages or attachment payloads.
        let mut summaries = self.summaries.lock().unwrap();
        let mut previous = std::mem::take(&mut *summaries);
        summaries.reserve(previous.len());
        for path in self.session_files() {
            let Ok(metadata) = fs::metadata(&path) else { continue };
            let Ok(modified) = metadata.modified() else { continue };
            let size = metadata.len();
            let summary = match previous.remove(&path) {
                Some(cached) if cached.modified == modified && cached.size == size => cached,
                _ => {
                    let Some(session) = parse_session_file(&path, None) else { continue };
                    SessionSummary { modified, size, info: session.info }
                }
            };
            summaries.insert(path, summary);
        }
        let mut sessions: Vec<_> = summaries.values().map(|s| s.info.clone()).collect();
        drop(summaries);
        sessions.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.id.cmp(&b.id)));
        sessions
    }

    pub fn load_session(&self, session_id: &str) -> Option<LoadedSession> {
        self.load_session_at(session_id, None)
    }

    pub fn load_session_at(&self, session_id: &str, leaf: Option<&str>) -> Option<LoadedSession> {
        parse_session_file(&self.find_session_file(session_id)?, leaf)
    }
}

fn short_entry_id() -> String {
    Uuid::new_v4().simple().to_string()[..8].to_string()
}

fn env_key_for_provider(provider_id: &str) -> Option<String> {
    let preset = find_preset(provider_id)?;
    for var in preset.env_vars {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn read_jsonl_header(path: &Path) -> Option<Value> {
    let f = fs::File::open(path).ok()?;
    let mut reader = BufReader::new(f);
    let mut line = String::new();
    if reader.read_line(&mut line).ok()? == 0 {
        return None;
    }
    serde_json::from_str::<Value>(&line).ok()
}

// An ordinary append needs only the last record, not a JSON parse of the
// entire transcript for every token usage or queued message.
fn last_entry_id_in_file(path: &Path) -> std::io::Result<Option<String>> {
    let mut file = fs::File::open(path)?;
    let len = file.metadata()?.len();
    let mut window = 8192;
    loop {
        let start = len.saturating_sub(window);
        file.seek(SeekFrom::Start(start))?;
        let mut tail = Vec::new();
        file.read_to_end(&mut tail)?;
        let mut lines = tail.split(|&b| b == b'\n');
        if start != 0 {
            lines.next(); // The first line may start before the window.
        }
        for line in lines.rev().filter(|l| !l.is_empty()) {
            let Ok(entry) = serde_json::from_slice::<Value>(line) else { continue };
            if entry["type"] == "session" {
                return Ok(None);
            }
            if entry.get("activeLeafId").is_some() {
                return Ok(parse_session_file(path, None).and_then(|s| s.leaf_id));
            }
            if let Some(id) = entry["id"].as_str() {
                return Ok(Some(id.to_string()));
            }
        }
        if start == 0 {
            return Ok(None);
        }
        window *= 2;
    }
}

pub fn extract_message_plain_text(msg: &Value) -> String {
    if let Some(content) = msg.get("content") {
        if let Some(s) = content.as_str() {
            return s.to_string();
        }
        if let Some(arr) = content.as_array() {
            let parts: Vec<&str> = arr
                .iter()
                .filter_map(|block| {
                    if block.get("type").and_then(|t| t.as_str()) == Some("text") {
                        block.get("text").and_then(|t| t.as_str())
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

// Build navigation only on a detail request. The Web client understands
// compressedEntryIds, so a linear 10,000-message chat needs two nodes.
pub fn build_tree(entries: &[Value]) -> Vec<SessionTreeNode> {
    let mut children: HashMap<&str, Vec<usize>> = HashMap::new();
    let mut roots = Vec::new();
    let mut ids = HashSet::new();
    for (i, entry) in entries.iter().enumerate() {
        let Some(id) = entry["id"].as_str() else { continue };
        if !ids.insert(id) { continue; }
        match entry["parentId"].as_str() {
            Some(p) if p != id && ids.contains(p) => children.entry(p).or_default().push(i),
            _ => roots.push(i),
        }
    }

    fn node(entries: &[Value], children: &HashMap<&str, Vec<usize>>, mut i: usize, root: bool) -> SessionTreeNode {
        let mut compressed_entry_ids = Vec::new();
        let mut descendants = children.get(entries[i]["id"].as_str().unwrap());
        if !root {
            while let Some([next]) = descendants.map(Vec::as_slice) {
                compressed_entry_ids.push(entries[i]["id"].as_str().unwrap().to_string());
                i = *next;
                descendants = children.get(entries[i]["id"].as_str().unwrap());
            }
        }
        let mut entry = entries[i].clone();
        if entry["customType"] == "foxnio-queue" {
            entry.as_object_mut().unwrap().remove("data");
        }
        if let Some(parts) = entry.pointer_mut("/message/content").and_then(Value::as_array_mut) {
            parts.retain(|part| part["type"] == "text");
        }
        let children = descendants.into_iter().flatten()
            .map(|&child| node(entries, children, child, false)).collect();
        SessionTreeNode { entry, children, compressed_entry_ids }
    }
    roots.into_iter().map(|i| node(entries, &children, i, true)).collect()
}

fn active_leaf(entries: &[Value]) -> Option<&str> {
    let last = entries.last()?;
    match last.get("activeLeafId") {
        None => last["id"].as_str(),
        Some(Value::Null) => None,
        Some(id) if entries.iter().any(|e| e["id"] == *id) => id.as_str(),
        Some(_) => entries.iter().rev()
            .find(|e| e.get("activeLeafId").is_none_or(|id| *id == e["id"]))?["id"].as_str(),
    }
}

fn parse_session_file(path: &Path, requested_leaf: Option<&str>) -> Option<LoadedSession> {
    let f = fs::File::open(path).ok()?;
    let modified = f
        .metadata()
        .ok()
        .and_then(|m| m.modified().ok())
        .map(|st| {
            let dt: chrono::DateTime<Utc> = st.into();
            dt.to_rfc3339_opts(SecondsFormat::Millis, true)
        })
        .unwrap_or_else(now_iso8601);

    let reader = BufReader::new(f);
    let mut header: Option<Value> = None;
    let mut entries: Vec<Value> = Vec::new();
    for (idx, line) in reader.lines().map_while(Result::ok).enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if idx == 0 && val.get("type").and_then(|v| v.as_str()) == Some("session") {
            header = Some(val);
        } else {
            entries.push(val);
        }
    }
    let header = header?;
    let id = header.get("id")?.as_str()?.to_string();
    let cwd = header
        .get("cwd")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let created = header
        .get("timestamp")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| modified.clone());
    let mut name = header
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::to_string);

    let mut messages = Vec::new();
    let mut entry_ids = Vec::new();
    let mut model: Option<ModelRef> = None;
    let mut thinking_level = "off".to_string();
    let mut configured_thinking_level = "off".to_string();
    let mut first_message = String::new();
    let mut first_command = None;
    let mut last_message_at: Option<String> = None;
    let leaf_id = requested_leaf.or_else(|| active_leaf(&entries)).map(str::to_owned);
    // OMP appends parents before children. Follow the selected branch backwards
    // so a late background usage record cannot pull in another conversation.
    let mut lineage = Vec::new();
    let mut parent = leaf_id.as_deref();
    for (i, entry) in entries.iter().enumerate().rev() {
        if parent.is_none() { break; }
        if entry["id"].as_str() == parent {
            lineage.push(entry);
            parent = match entry.get("parentId") {
                Some(p) => p.as_str(),
                None => i.checked_sub(1).and_then(|j| entries[j]["id"].as_str()),
            };
        }
    }
    if requested_leaf.is_some() && lineage.is_empty() {
        return None;
    }
    for entry in lineage.into_iter().rev() {
        match entry.get("type").and_then(|v| v.as_str()) {
            Some("session_info") => {
                if let Some(n) = entry.get("name").and_then(|v| v.as_str()) {
                    name = Some(n.to_string());
                }
            }
            Some("model_change") => {
                if let (Some(p), Some(m)) = (
                    entry.get("provider").and_then(|v| v.as_str()),
                    entry.get("modelId").and_then(|v| v.as_str()),
                ) {
                    model = Some(ModelRef {
                        role_effort: None,
                        provider: p.to_string(),
                        model_id: m.to_string(),
                    });
                } else if let Some(combined) = entry.get("model").and_then(|v| v.as_str()) {
                    if let Some((p, m)) = combined.split_once('/') {
                        model = Some(ModelRef {
                            role_effort: None,
                            provider: p.to_string(),
                            model_id: m.to_string(),
                        });
                    }
                }
            }
            Some("thinking_level_change") => {
                if let Some(lvl) = entry.get("thinkingLevel").and_then(|v| v.as_str()) {
                    thinking_level = lvl.to_string();
                    configured_thinking_level = entry["configured"].as_str().unwrap_or(lvl).to_string();
                }
            }
            Some("message") => {
                if let (Some(eid), Some(msg)) = (
                    entry.get("id").and_then(|v| v.as_str()),
                    entry.get("message"),
                ) {
                    if let Some(ts) = entry.get("timestamp").and_then(|v| v.as_str()) {
                        last_message_at = Some(ts.to_string());
                    }
                    if first_command.is_none() && msg["role"] == "bashExecution" && msg["excludeFromContext"] != true {
                        first_command = msg["command"].as_str().map(|cmd| format!("!{cmd}").chars().take(120).collect());
                    }
                    if first_message.is_empty()
                        && msg.get("role").and_then(|r| r.as_str()) == Some("user")
                    {
                        let txt = extract_message_plain_text(msg).trim().to_string();
                        if !txt.is_empty() {
                            first_message = txt.chars().take(120).collect();
                        }
                    }
                    entry_ids.push(eid.to_string());
                    messages.push(msg.clone());
                }
            }
            _ => {}
        }
    }

    if first_message.is_empty() {
        first_message = first_command.unwrap_or_default();
    }
    let message_count = messages.len();
    let info = SessionInfo {
        path: path.to_string_lossy().to_string(),
        id,
        parent_session_id: header["parentSessionId"].as_str().map(str::to_owned),
        cwd,
        name,
        created,
        modified,
        last_message_at: last_message_at.clone(),
        message_count,
        first_message,
        host_id: "local".to_string(),
        model: model.clone(),
        thinking_level: Some(thinking_level.clone()),
        configured_thinking_level: configured_thinking_level.clone(),
    };
    let context = SessionContext {
        messages,
        entry_ids,
        thinking_level,
        configured_thinking_level,
        model,
        compaction_count: 0,
        todo_phases: Vec::new(),
        last_message_at,
    };

    Some(LoadedSession {
        info,
        leaf_id,
        context,
        raw_entries: entries,
    })
}

fn resolve_default_model_from_role(models: &[Value], selector: &str) -> Option<ModelRef> {
    for candidate in selector.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let (model, effort) = match candidate.rsplit_once(':') {
            Some((id, suffix)) if matches!(suffix.trim().to_ascii_lowercase().as_str(),
                "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
            ) => (id.trim(), Some(suffix.trim().to_ascii_lowercase())),
            _ => (candidate, None),
        };
        let matched = models.iter().filter_map(|m| {
            let provider = m["provider"].as_str()?;
            let id = m["id"].as_str()?;
            let full = format!("{provider}/{id}");
            let priority = if full == model { 0 }
                else if full.eq_ignore_ascii_case(model) { 1 }
                else if id == model { 2 }
                else if id.eq_ignore_ascii_case(model) { 3 }
                else { return None };
            Some((priority, provider, id, &m["thinkingLevels"]))
        }).min_by_key(|item| item.0);
        if let Some((_, provider, id, levels)) = matched {
            return Some(ModelRef {
                provider: provider.to_string(),
                model_id: id.to_string(),
                role_effort: effort.filter(|e| e == "auto" || levels.as_array().is_some_and(|l| l.iter().any(|v| v == e))),
            });
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_storage() -> (PathBuf, EmbeddedStorage) {
        let dir = std::env::temp_dir().join(format!("foxnio-storage-{}", Uuid::new_v4()));
        let storage = EmbeddedStorage::new(dir.clone()).unwrap();
        (dir, storage)
    }

    #[test]
    fn jsonl_session_lifecycle_and_sync_cursor_paging() {
        let (dir, storage) = temp_storage();
        let cwd = storage.default_cwd.clone();
        let sid = storage
            .create_session(
                &cwd,
                Some("openai"),
                Some("gpt-5"),
                Some("medium"),
                Some("Mobile Test"),
                None,
            )
            .unwrap();

        let e1 = storage
            .append_entry(
                &sid,
                json!({
                    "type": "message",
                    "message": {
                        "role": "user",
                        "content": [{ "type": "text", "text": "Hello OMP" }],
                        "timestamp": now_epoch_ms(),
                    }
                }),
            )
            .unwrap();

        let e2 = storage
            .append_entry(
                &sid,
                json!({
                    "type": "message",
                    "message": {
                        "role": "assistant",
                        "content": [{ "type": "text", "text": "Hi there!" }],
                        "provider": "openai",
                        "model": "gpt-5",
                        "timestamp": now_epoch_ms(),
                    }
                }),
            )
            .unwrap();

        let list = storage.list_sessions();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, sid);
        assert_eq!(list[0].name.as_deref(), Some("Mobile Test"));
        assert_eq!(list[0].first_message, "Hello OMP");
        assert_eq!(list[0].message_count, 2);

        let loaded = storage.load_session(&sid).unwrap();
        let cursor_at_e1 = SessionHistoryCursor {
            first_entry_id: Some(e1.clone()),
            last_entry_id: Some(e1.clone()),
        };
        let (mode, base, start, end, next_cursor, has_more) =
            select_history_range(&loaded.context.entry_ids, Some(&cursor_at_e1), 200);
        assert_eq!(mode, "append");
        assert_eq!(base.as_deref(), Some(e1.as_str()));
        assert_eq!(start, 1);
        assert_eq!(end, 2);
        assert!(!has_more);
        assert_eq!(next_cursor.last_entry_id.as_deref(), Some(e2.as_str()));

        assert!(storage.rename_session(&sid, "Renamed Session").unwrap());
        assert_eq!(
            storage.load_session(&sid).unwrap().info.name.as_deref(),
            Some("Renamed Session")
        );
        assert!(storage.remove_session(&sid, false).unwrap().is_some());
        assert!(storage.load_session(&sid).is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn models_config_masks_secrets_and_restores_on_unrelated_edit() {
        let (dir, storage) = temp_storage();
        storage
            .set_provider_api_key("openai", "sk-real-secret-value-9999")
            .unwrap();

        let stored = storage.read_models_config().unwrap();
        let masked = mask_models_config(&stored);
        let masked_json = serde_json::to_string(&masked).unwrap();
        assert!(!masked_json.contains("sk-real-secret-value-9999"));
        assert!(masked_json.contains(MASKED_API_KEY));

        // Simulate UI sending back the masked placeholder along with a baseUrl edit
        let mut edited = masked;
        edited.providers.get_mut("openai").unwrap().base_url =
            Some("https://custom.openai.proxy/v1".to_string());
        let restored = restore_masked_api_keys(edited, &storage.read_models_config().unwrap());
        storage.write_models_config(&restored).unwrap();

        let reloaded = storage.read_models_config().unwrap();
        let openai = reloaded.providers.get("openai").unwrap();
        assert_eq!(openai.api_key.as_deref(), Some("sk-real-secret-value-9999"));
        assert_eq!(
            openai.base_url.as_deref(),
            Some("https://custom.openai.proxy/v1")
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn workspace_authorization_blocks_traversal_and_escapes() {
        let (dir, storage) = temp_storage();
        let inside = storage.default_cwd.join("sub").join("file.txt");
        assert!(storage.authorize_workspace_path(&inside).is_ok());

        let escape = storage.default_cwd.join("..").join("..").join("etc").join("passwd");
        assert!(storage.authorize_workspace_path(&escape).is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
