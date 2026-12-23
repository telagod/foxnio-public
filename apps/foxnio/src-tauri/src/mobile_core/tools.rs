use crate::mobile_core::git;
use crate::mobile_core::shell;
use crate::mobile_core::storage::EmbeddedStorage;
use globset::GlobBuilder;
use ignore::WalkBuilder;
use regex::Regex;
use serde_json::{json, Value};
use similar::TextDiff;
use std::fs;
use std::path::Path;

const MAX_TOOL_TEXT_BYTES: usize = 50 * 1024;
const MAX_READ_LINES: usize = 2000;

#[derive(Debug, Clone)]
pub struct ToolSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub parameters: Value,
}

#[derive(Debug, Clone)]
pub struct ToolExecutionOutput {
    pub text: String,
    pub is_error: bool,
}

pub fn available_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "read",
            description: "Read the contents of a text file inside the workspace with optional 1-based offset and line limit.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "File path relative to cwd or inside workspace" },
                    "offset": { "type": "integer", "description": "Optional 1-based start line" },
                    "limit": { "type": "integer", "description": "Optional max lines to read" }
                },
                "required": ["path"]
            }),
        },
        ToolSpec {
            name: "write",
            description: "Create or overwrite a file inside the workspace, automatically creating parent directories.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Target file path" },
                    "content": { "type": "string", "description": "Full file content" }
                },
                "required": ["path", "content"]
            }),
        },
        ToolSpec {
            name: "edit",
            description: "Replace an exact text occurrence in a workspace file and return a unified diff.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "File path to edit" },
                    "oldText": { "type": "string", "description": "Exact existing text to replace" },
                    "newText": { "type": "string", "description": "Replacement text" }
                },
                "required": ["path", "oldText", "newText"]
            }),
        },
        ToolSpec {
            name: "glob",
            description: "Find files matching a glob pattern inside the workspace (respecting .gitignore).",
            parameters: json!({
                "type": "object",
                "properties": {
                    "pattern": { "type": "string", "description": "Glob pattern such as '**/*.rs' or 'src/*.ts'" },
                    "path": { "type": "string", "description": "Optional directory to search within" }
                },
                "required": ["pattern"]
            }),
        },
        ToolSpec {
            name: "grep",
            description: "Search file contents in the workspace using a regular expression.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "pattern": { "type": "string", "description": "Regular expression pattern" },
                    "path": { "type": "string", "description": "Optional file or directory to search" },
                    "glob": { "type": "string", "description": "Optional filename glob filter" },
                    "ignoreCase": { "type": "boolean", "description": "Case-insensitive search" },
                    "limit": { "type": "integer", "description": "Max matching lines (default 100)" }
                },
                "required": ["pattern"]
            }),
        },
        ToolSpec {
            name: "bash",
            description: "Run a command or sh script.sh [args...] in the workspace. Scripts use the same built-ins, pipelines, redirections, && and ||. Use grep and test with && to check results. No if/then, loops, external executables, Node.js, npm or Python.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "Shell command line to run" }
                },
                "required": ["command"]
            }),
        },
        ToolSpec {
            name: "git",
            description: "Run an in-process Git operation in the workspace (init, status, diff, add, commit, log, branch, checkout, rev-parse, clone).",
            parameters: json!({
                "type": "object",
                "properties": {
                    "args": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Git subcommand and arguments, e.g. ['status'] or ['commit', '-m', 'msg']"
                    }
                },
                "required": ["args"]
            }),
        },
        ToolSpec {
            name: "fetch",
            description: "Fetch an HTTP or HTTPS URL using the built-in TLS client.",
            parameters: json!({
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "HTTP/HTTPS URL" },
                    "method": { "type": "string", "description": "Optional HTTP method (default GET)" },
                    "headers": { "type": "object", "description": "Optional request headers" },
                    "body": { "type": "string", "description": "Optional request body" }
                },
                "required": ["url"]
            }),
        },
    ]
}

fn truncate_text(mut s: String) -> String {
    if s.len() > MAX_TOOL_TEXT_BYTES {
        let mut cut = MAX_TOOL_TEXT_BYTES;
        while !s.is_char_boundary(cut) && cut > 0 {
            cut -= 1;
        }
        s.truncate(cut);
        s.push_str("\n[truncated at 50 KB]");
    }
    s
}

#[derive(Debug, PartialEq)]
pub(super) enum Permission {
    Allow,
    Ask,
    Deny,
}

pub(super) fn permission(settings: &Value, name: &str, input: &Value) -> Permission {
    let tools = &settings["tools"];
    match tools["approval"][name].as_str() {
        Some("deny") => return Permission::Deny,
        Some("prompt") => return Permission::Ask,
        Some("allow") => return Permission::Allow,
        _ => {}
    }
    let mode = tools["approvalMode"].as_str().unwrap_or("yolo");
    if mode == "yolo" || matches!(name, "read" | "glob" | "grep") {
        return Permission::Allow;
    }
    if name == "git" {
        match input["args"][0].as_str() {
            Some("status" | "log" | "diff") => return Permission::Allow,
            Some("clone") => return Permission::Ask,
            _ => {}
        }
    }
    if mode == "write" && matches!(name, "write" | "edit" | "git") {
        Permission::Allow
    } else {
        Permission::Ask
    }
}

pub async fn execute_tool(
    storage: &EmbeddedStorage,
    cwd: &Path,
    http_client: &reqwest::Client,
    tool_name: &str,
    input: &Value,
) -> ToolExecutionOutput {
    let res = match tool_name {
        "read" => tool_read(storage, cwd, input),
        "write" => tool_write(storage, cwd, input),
        "edit" => tool_edit(storage, cwd, input),
        "glob" => tool_glob(storage, cwd, input),
        "grep" => tool_grep(storage, cwd, input),
        "bash" => {
            let cmd = input.get("command").and_then(|v| v.as_str()).unwrap_or("");
            if cmd.trim().is_empty() {
                Err("command is required".to_string())
            } else {
                let res = shell::exec_shell(cwd, cwd, cmd, http_client).await;
                if res.exit_code == 0 {
                    Ok(if res.output.is_empty() {
                        "(no output)".to_string()
                    } else {
                        res.output
                    })
                } else {
                    Err(format!(
                        "Exit code {}: {}",
                        res.exit_code,
                        res.output.trim()
                    ))
                }
            }
        }
        "git" => {
            let args: Vec<String> = input
                .get("args")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            if args.is_empty() {
                Err("args array is required".to_string())
            } else {
                git::run_git_cli(cwd, &args, http_client).await
            }
        }
        "fetch" => tool_fetch(http_client, input).await,
        other => Err(format!("Unknown tool: {other}")),
    };

    match res {
        Ok(text) => ToolExecutionOutput {
            text: truncate_text(text),
            is_error: false,
        },
        Err(err) => ToolExecutionOutput {
            text: truncate_text(err),
            is_error: true,
        },
    }
}

fn tool_read(storage: &EmbeddedStorage, cwd: &Path, input: &Value) -> Result<String, String> {
    let raw = input
        .get("path")
        .and_then(|v| v.as_str())
        .ok_or("path is required")?;
    let path = storage.authorize_session_path(cwd, raw, false)?;
    if path.is_dir() {
        return Err("Path is a directory".to_string());
    }
    let bytes = fs::read(&path).map_err(|e| format!("read {raw}: {e}"))?;
    if bytes.contains(&0) {
        return Err("Cannot read binary file as text".to_string());
    }
    let text = String::from_utf8_lossy(&bytes);
    let offset = input
        .get("offset")
        .and_then(|v| v.as_u64())
        .unwrap_or(1)
        .max(1) as usize;
    let limit = input
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(MAX_READ_LINES as u64)
        .min(MAX_READ_LINES as u64) as usize;

    let lines: Vec<&str> = text.lines().collect();
    if offset > lines.len() && !lines.is_empty() {
        return Ok(format!(
            "(offset {offset} is past end of file with {} lines)",
            lines.len()
        ));
    }
    let start_idx = offset.saturating_sub(1);
    let end_idx = (start_idx + limit).min(lines.len());
    let mut out = Vec::with_capacity(end_idx - start_idx);
    for (idx, line) in lines[start_idx..end_idx].iter().enumerate() {
        out.push(format!("{}: {line}", start_idx + idx + 1));
    }
    Ok(out.join("\n"))
}

fn tool_write(storage: &EmbeddedStorage, cwd: &Path, input: &Value) -> Result<String, String> {
    let raw = input
        .get("path")
        .and_then(|v| v.as_str())
        .ok_or("path is required")?;
    let content = input
        .get("content")
        .and_then(|v| v.as_str())
        .ok_or("content is required")?;
    let path = storage.authorize_session_path(cwd, raw, true)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create parent dirs: {e}"))?;
    }
    fs::write(&path, content.as_bytes()).map_err(|e| format!("write {raw}: {e}"))?;
    Ok(format!(
        "Wrote {} bytes to {}",
        content.len(),
        path.strip_prefix(cwd).unwrap_or(&path).display()
    ))
}

fn tool_edit(storage: &EmbeddedStorage, cwd: &Path, input: &Value) -> Result<String, String> {
    let raw = input
        .get("path")
        .and_then(|v| v.as_str())
        .ok_or("path is required")?;
    let old_text = input
        .get("oldText")
        .or_else(|| input.get("old_text"))
        .and_then(|v| v.as_str())
        .ok_or("oldText is required")?;
    let new_text = input
        .get("newText")
        .or_else(|| input.get("new_text"))
        .and_then(|v| v.as_str())
        .ok_or("newText is required")?;
    if old_text.is_empty() {
        return Err("oldText must not be empty".to_string());
    }

    let path = storage.authorize_session_path(cwd, raw, false)?;
    let orig = fs::read_to_string(&path).map_err(|e| format!("read {raw}: {e}"))?;
    let count = orig.matches(old_text).count();
    if count == 0 {
        return Err(format!("oldText not found in {raw}"));
    }
    if count > 1 {
        return Err(format!(
            "oldText matched {count} locations in {raw}; provide more surrounding context"
        ));
    }
    let updated = orig.replacen(old_text, new_text, 1);
    fs::write(&path, updated.as_bytes()).map_err(|e| format!("write {raw}: {e}"))?;

    let diff = TextDiff::from_lines(&orig, &updated);
    let patch = diff
        .unified_diff()
        .context_radius(3)
        .header(&format!("a/{raw}"), &format!("b/{raw}"))
        .to_string();
    Ok(patch)
}

fn tool_glob(storage: &EmbeddedStorage, cwd: &Path, input: &Value) -> Result<String, String> {
    let pattern = input
        .get("pattern")
        .and_then(|v| v.as_str())
        .ok_or("pattern is required")?;
    let base = match input.get("path").and_then(|v| v.as_str()) {
        Some(p) if !p.trim().is_empty() => storage.authorize_session_path(cwd, p, false)?,
        _ => fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf()),
    };
    let matcher = GlobBuilder::new(pattern)
        .literal_separator(false)
        .build()
        .map_err(|e| format!("Invalid glob '{pattern}': {e}"))?
        .compile_matcher();

    let mut matches = Vec::new();
    let walker = WalkBuilder::new(&base)
        .hidden(false)
        .filter_entry(|e| e.file_name() != ".git" && e.file_name() != "node_modules")
        .build();
    for entry in walker.flatten() {
        let p = entry.path();
        if p == base {
            continue;
        }
        let rel = p
            .strip_prefix(&base)
            .unwrap_or(p)
            .to_string_lossy()
            .replace('\\', "/");
        if matcher.is_match(&rel) {
            matches.push(rel);
            if matches.len() >= 1000 {
                break;
            }
        }
    }
    matches.sort();
    if matches.is_empty() {
        Ok("No matching files found".to_string())
    } else {
        Ok(matches.join("\n"))
    }
}

fn tool_grep(storage: &EmbeddedStorage, cwd: &Path, input: &Value) -> Result<String, String> {
    let pattern = input
        .get("pattern")
        .and_then(|v| v.as_str())
        .ok_or("pattern is required")?;
    let ignore_case = input
        .get("ignoreCase")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let limit = input
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(100)
        .min(500) as usize;
    let re_src = if ignore_case {
        format!("(?i){pattern}")
    } else {
        pattern.to_string()
    };
    let re = Regex::new(&re_src).map_err(|e| format!("Invalid regex: {e}"))?;

    let target = match input.get("path").and_then(|v| v.as_str()) {
        Some(p) if !p.trim().is_empty() => storage.authorize_session_path(cwd, p, false)?,
        _ => fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf()),
    };
    let glob_matcher = match input.get("glob").and_then(|v| v.as_str()) {
        Some(g) if !g.trim().is_empty() => Some(
            GlobBuilder::new(g)
                .build()
                .map_err(|e| format!("Invalid glob: {e}"))?
                .compile_matcher(),
        ),
        _ => None,
    };

    let mut results = Vec::new();
    let walker = WalkBuilder::new(&target)
        .hidden(false)
        .filter_entry(|e| e.file_name() != ".git" && e.file_name() != "node_modules")
        .build();
    for entry in walker.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let rel = p
            .strip_prefix(cwd)
            .unwrap_or(p)
            .to_string_lossy()
            .replace('\\', "/");
        if let Some(ref gm) = glob_matcher {
            let fname = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if !gm.is_match(fname) && !gm.is_match(&rel) {
                continue;
            }
        }
        let Ok(bytes) = fs::read(p) else {
            continue;
        };
        if bytes.contains(&0) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        for (idx, line) in text.lines().enumerate() {
            if re.is_match(line) {
                results.push(format!("{rel}:{}:{line}", idx + 1));
                if results.len() >= limit {
                    return Ok(results.join("\n"));
                }
            }
        }
    }

    if results.is_empty() {
        Ok("No matches found".to_string())
    } else {
        Ok(results.join("\n"))
    }
}

async fn tool_fetch(http_client: &reqwest::Client, input: &Value) -> Result<String, String> {
    let url = input
        .get("url")
        .and_then(|v| v.as_str())
        .ok_or("url is required")?;
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("Only http:// and https:// URLs are supported".to_string());
    }
    let method_str = input
        .get("method")
        .and_then(|v| v.as_str())
        .unwrap_or("GET");
    let method = reqwest::Method::from_bytes(method_str.as_bytes())
        .map_err(|e| format!("Invalid HTTP method: {e}"))?;

    let mut req = http_client.request(method, url);
    if let Some(headers) = input.get("headers").and_then(|v| v.as_object()) {
        for (k, v) in headers {
            if let Some(vs) = v.as_str() {
                req = req.header(k, vs);
            }
        }
    }
    if let Some(body) = input.get("body").and_then(|v| v.as_str()) {
        req = req.body(body.to_string());
    }

    let resp = req.send().await.map_err(|e| format!("fetch error: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("read body: {e}"))?;
    Ok(format!("HTTP {status}\n\n{text}"))
}
