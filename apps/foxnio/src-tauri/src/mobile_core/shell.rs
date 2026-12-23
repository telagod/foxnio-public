use crate::mobile_core::git;
use crate::mobile_core::storage::EmbeddedStorage;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use globset::GlobBuilder;
use regex::Regex;
use sha1::{Digest as Sha1Digest, Sha1};
use sha2::Sha256;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

const MAX_SHELL_OUTPUT_BYTES: usize = 64 * 1024;
const SHELL_TIMEOUT_SECS: u64 = 30;
const MAX_SCRIPT_BYTES: usize = 256 * 1024;
const MAX_SCRIPT_DEPTH: u8 = 8;

#[derive(Debug, Clone)]
pub struct ShellResult {
    pub exit_code: i32,
    pub truncated: bool,
    pub output: String,
    pub cwd: PathBuf,
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Word(Word),
    Pipe,
    And,
    Or,
    Semi,
    RedirOut,
    RedirAppend,
    RedirIn,
}

// Byte offsets in the literal text preserve single quotes and escapes. Expanded
// values are never parsed as shell syntax.
#[derive(Debug, Clone, PartialEq, Default)]
struct Word {
    text: String,
    variables: Vec<(usize, String)>,
}

impl Word {
    fn expand(&self, ctx: &ShellCtx<'_>) -> String {
        let mut value = String::with_capacity(self.text.len());
        let mut start = 0;
        for (offset, name) in &self.variables {
            value.push_str(&self.text[start..*offset]);
            if name == "?" {
                value.push_str(&ctx.last_exit.to_string());
            } else if let Some(var) = ctx.env.get(name) {
                value.push_str(var);
            }
            start = *offset;
        }
        value.push_str(&self.text[start..]);
        value
    }
}

#[derive(Debug, Clone)]
struct SimpleCommand {
    argv: Vec<Word>,
    stdin_file: Option<Word>,
    stdout_file: Option<(Word, bool)>,
}

#[derive(Debug, Clone)]
struct Pipeline {
    commands: Vec<SimpleCommand>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum JoinOp {
    Seq,
    And,
    Or,
}

#[derive(Clone)]
struct ShellCtx<'a> {
    root: &'a Path,
    cwd: PathBuf,
    env: HashMap<String, String>,
    last_exit: i32,
    script_depth: u8,
    http_client: &'a reqwest::Client,
}

pub async fn exec_shell(
    root: &Path,
    initial_cwd: &Path,
    command: &str,
    http_client: &reqwest::Client,
) -> ShellResult {
    let canonical_root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let canonical_cwd = fs::canonicalize(initial_cwd).unwrap_or_else(|_| canonical_root.clone());
    let start_cwd = if canonical_cwd.starts_with(&canonical_root) {
        canonical_cwd
    } else {
        canonical_root.clone()
    };

    let mut env = HashMap::new();
    env.insert("HOME".to_string(), canonical_root.to_string_lossy().to_string());
    env.insert("PWD".to_string(), start_cwd.to_string_lossy().to_string());
    env.insert("PATH".to_string(), "/usr/local/bin:/usr/bin:/bin".to_string());
    env.insert("SHELL".to_string(), "/bin/foxnio-sh".to_string());

    let mut ctx = ShellCtx {
        root: &canonical_root,
        cwd: start_cwd,
        env,
        last_exit: 0,
        script_depth: 0,
        http_client,
    };

    let fut = run_script(&mut ctx, command);
    match tokio::time::timeout(Duration::from_secs(SHELL_TIMEOUT_SECS), fut).await {
        Ok((code, mut output)) => {
            let truncated = output.len() > MAX_SHELL_OUTPUT_BYTES;
            if truncated {
                let mut cut = MAX_SHELL_OUTPUT_BYTES;
                while !output.is_char_boundary(cut) && cut > 0 {
                    cut -= 1;
                }
                output.truncate(cut);
                output.push_str("\n[output truncated at 64 KB]");
            }
            ShellResult {
                exit_code: code,
                truncated,
                output,
                cwd: ctx.cwd,
            }
        }
        Err(_) => ShellResult {
            exit_code: 124,
            truncated: false,
            output: "Command timed out after 30s".to_string(),
            cwd: ctx.cwd,
        },
    }
}

async fn run_script(ctx: &mut ShellCtx<'_>, script: &str) -> (i32, String) {
    let Ok(tokens) = tokenize(script) else {
        return (2, "Syntax error: unterminated quote".to_string());
    };
    let chains = match parse_chains(&tokens) {
        Ok(c) => c,
        Err(err) => return (2, err),
    };

    let mut combined = String::new();
    for (op, pipeline) in chains {
        let should_run = match op {
            JoinOp::Seq => true,
            JoinOp::And => ctx.last_exit == 0,
            JoinOp::Or => ctx.last_exit != 0,
        };
        if !should_run {
            continue;
        }
        // Give cancellation and the outer shell timeout a turn between commands.
        tokio::task::yield_now().await;
        let (code, out) = run_pipeline(ctx, &pipeline).await;
        ctx.last_exit = code;
        if !out.is_empty() {
            if !combined.is_empty() && !combined.ends_with('\n') {
                combined.push('\n');
            }
            combined.push_str(&out);
        }
    }

    (ctx.last_exit, combined)
}

async fn run_pipeline(ctx: &mut ShellCtx<'_>, pipeline: &Pipeline) -> (i32, String) {
    let mut pipe_data = Vec::new();
    let mut last_code = 0i32;
    let total = pipeline.commands.len();

    for (idx, cmd) in pipeline.commands.iter().enumerate() {
        let mut stdin_bytes = if let Some(file) = &cmd.stdin_file {
            let in_file = file.expand(ctx);
            match resolve_safe_path(ctx.root, &ctx.cwd, &in_file, false) {
                Ok(p) => match fs::read(&p) {
                    Ok(b) => b,
                    Err(e) => return (1, format!("{in_file}: {e}")),
                },
                Err(e) => return (1, e),
            }
        } else if idx == 0 {
            Vec::new()
        } else {
            pipe_data
        };

        let argv: Vec<_> = cmd.argv.iter().map(|word| word.expand(ctx)).collect();
        let redirect = cmd
            .stdout_file
            .as_ref()
            .map(|(file, append)| (file.expand(ctx), *append));
        let (code, stdout, stderr) = exec_simple_command(ctx, &argv, &mut stdin_bytes).await;
        last_code = code;

        if let Some((ref out_file, append)) = redirect {
            match resolve_safe_path(ctx.root, &ctx.cwd, out_file, true) {
                Ok(p) => {
                    if let Some(parent) = p.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    let write_res = if append {
                        let mut prev = fs::read(&p).unwrap_or_default();
                        prev.extend_from_slice(&stdout);
                        fs::write(&p, prev)
                    } else {
                        fs::write(&p, &stdout)
                    };
                    if let Err(e) = write_res {
                        return (1, format!("{out_file}: {e}"));
                    }
                    pipe_data = stderr;
                }
                Err(e) => return (1, e),
            }
        } else if idx + 1 < total {
            pipe_data = stdout;
            if !stderr.is_empty() {
                // Keep pipeline clean on intermediate stdout unless failure
            }
        } else {
            let mut merged = stdout;
            if !stderr.is_empty() {
                if !merged.is_empty() && !merged.ends_with(b"\n") {
                    merged.push(b'\n');
                }
                merged.extend_from_slice(&stderr);
            }
            pipe_data = merged;
        }
    }

    (last_code, String::from_utf8_lossy(&pipe_data).to_string())
}

fn tokenize(input: &str) -> Result<Vec<Token>, String> {
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0usize;
    let mut tokens = Vec::new();
    let mut cur = Word::default();
    let mut has_word = false;

    let flush = |tokens: &mut Vec<Token>, cur: &mut Word, has_word: &mut bool| {
        if *has_word {
            tokens.push(Token::Word(std::mem::take(cur)));
            *has_word = false;
        }
    };

    while i < chars.len() {
        let ch = chars[i];
        match ch {
            ' ' | '\t' | '\r' => {
                flush(&mut tokens, &mut cur, &mut has_word);
                i += 1;
            }
            '\n' | ';' => {
                flush(&mut tokens, &mut cur, &mut has_word);
                if tokens.last() != Some(&Token::Semi) {
                    tokens.push(Token::Semi);
                }
                i += 1;
            }
            '#' if !has_word => {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1;
                }
            }
            '|' => {
                flush(&mut tokens, &mut cur, &mut has_word);
                if chars.get(i + 1) == Some(&'|') {
                    tokens.push(Token::Or);
                    i += 2;
                } else {
                    tokens.push(Token::Pipe);
                    i += 1;
                }
            }
            '&' if chars.get(i + 1) == Some(&'&') => {
                flush(&mut tokens, &mut cur, &mut has_word);
                tokens.push(Token::And);
                i += 2;
            }
            '>' => {
                flush(&mut tokens, &mut cur, &mut has_word);
                if chars.get(i + 1) == Some(&'>') {
                    tokens.push(Token::RedirAppend);
                    i += 2;
                } else {
                    tokens.push(Token::RedirOut);
                    i += 1;
                }
            }
            '<' => {
                flush(&mut tokens, &mut cur, &mut has_word);
                tokens.push(Token::RedirIn);
                i += 1;
            }
            '\'' => {
                has_word = true;
                i += 1;
                let mut closed = false;
                while i < chars.len() {
                    if chars[i] == '\'' {
                        closed = true;
                        i += 1;
                        break;
                    }
                    cur.text.push(chars[i]);
                    i += 1;
                }
                if !closed {
                    return Err("Unterminated single quote".to_string());
                }
            }
            '"' => {
                has_word = true;
                i += 1;
                let mut closed = false;
                while i < chars.len() {
                    let c = chars[i];
                    if c == '"' {
                        closed = true;
                        i += 1;
                        break;
                    } else if c == '\\' {
                        if let Some(&next) = chars.get(i + 1) {
                            match next {
                                'n' => cur.text.push('\n'),
                                't' => cur.text.push('\t'),
                                '\\' | '"' | '$' => cur.text.push(next),
                                other => {
                                    cur.text.push('\\');
                                    cur.text.push(other);
                                }
                            }
                            i += 2;
                        } else {
                            return Err("Trailing backslash".to_string());
                        }
                    } else if c == '$' {
                        i += 1;
                        read_var_ref(&chars, &mut i, &mut cur);
                    } else {
                        cur.text.push(c);
                        i += 1;
                    }
                }
                if !closed {
                    return Err("Unterminated double quote".to_string());
                }
            }
            '\\' => {
                has_word = true;
                if let Some(&next) = chars.get(i + 1) {
                    cur.text.push(next);
                    i += 2;
                } else {
                    i += 1;
                }
            }
            '$' => {
                has_word = true;
                i += 1;
                read_var_ref(&chars, &mut i, &mut cur);
            }
            other => {
                has_word = true;
                cur.text.push(other);
                i += 1;
            }
        }
    }
    flush(&mut tokens, &mut cur, &mut has_word);
    Ok(tokens)
}

fn read_var_ref(chars: &[char], i: &mut usize, word: &mut Word) {
    let name = if chars.get(*i) == Some(&'?') {
        *i += 1;
        "?".to_string()
    } else if chars.get(*i) == Some(&'{') {
        *i += 1;
        let mut name = String::new();
        while *i < chars.len() && chars[*i] != '}' {
            name.push(chars[*i]);
            *i += 1;
        }
        if chars.get(*i) == Some(&'}') {
            *i += 1;
        }
        name
    } else {
        let start = *i;
        while *i < chars.len() && (chars[*i].is_ascii_alphanumeric() || chars[*i] == '_') {
            *i += 1;
        }
        if start == *i {
            word.text.push('$');
            return;
        }
        chars[start..*i].iter().collect()
    };
    word.variables.push((word.text.len(), name));
}

fn parse_chains(tokens: &[Token]) -> Result<Vec<(JoinOp, Pipeline)>, String> {
    let mut chains = Vec::new();
    let mut next_op = JoinOp::Seq;
    let mut cmds: Vec<SimpleCommand> = Vec::new();
    let mut cur_cmd = SimpleCommand {
        argv: Vec::new(),
        stdin_file: None,
        stdout_file: None,
    };

    let mut idx = 0usize;
    while idx < tokens.len() {
        match &tokens[idx] {
            Token::Word(w) => {
                cur_cmd.argv.push(w.clone());
                idx += 1;
            }
            Token::RedirIn => {
                let Some(Token::Word(file)) = tokens.get(idx + 1) else {
                    return Err("Syntax error near '<'".to_string());
                };
                cur_cmd.stdin_file = Some(file.clone());
                idx += 2;
            }
            Token::RedirOut | Token::RedirAppend => {
                let append = tokens[idx] == Token::RedirAppend;
                let Some(Token::Word(file)) = tokens.get(idx + 1) else {
                    return Err("Syntax error near '>'".to_string());
                };
                cur_cmd.stdout_file = Some((file.clone(), append));
                idx += 2;
            }
            Token::Pipe => {
                if cur_cmd.argv.is_empty() {
                    return Err("Syntax error near '|'".to_string());
                }
                cmds.push(cur_cmd);
                cur_cmd = SimpleCommand {
                    argv: Vec::new(),
                    stdin_file: None,
                    stdout_file: None,
                };
                idx += 1;
            }
            Token::And | Token::Or | Token::Semi => {
                if !cur_cmd.argv.is_empty() {
                    cmds.push(cur_cmd);
                    cur_cmd = SimpleCommand {
                        argv: Vec::new(),
                        stdin_file: None,
                        stdout_file: None,
                    };
                }
                if !cmds.is_empty() {
                    chains.push((next_op, Pipeline { commands: cmds }));
                    cmds = Vec::new();
                }
                next_op = match tokens[idx] {
                    Token::And => JoinOp::And,
                    Token::Or => JoinOp::Or,
                    Token::Semi => JoinOp::Seq,
                    _ => unreachable!(),
                };
                idx += 1;
            }
        }
    }

    if !cur_cmd.argv.is_empty() {
        cmds.push(cur_cmd);
    }
    if !cmds.is_empty() {
        chains.push((next_op, Pipeline { commands: cmds }));
    }
    Ok(chains)
}

pub fn resolve_safe_path(
    root: &Path,
    cwd: &Path,
    raw: &str,
    allow_nonexistent: bool,
) -> Result<PathBuf, String> {
    if raw.contains('\0') {
        return Err("Access denied: invalid path".to_string());
    }
    let canonical_root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let req = Path::new(raw);
    let candidate = if req.is_absolute() {
        req.to_path_buf()
    } else {
        cwd.join(req)
    };
    let resolved = if candidate.exists() {
        fs::canonicalize(&candidate).map_err(|e| format!("Access denied: {e}"))?
    } else if allow_nonexistent {
        let mut cur = candidate.clone();
        let mut tail = Vec::new();
        while !cur.exists() {
            let Some(name) = cur.file_name() else {
                break;
            };
            if name == ".." {
                return Err("Access denied: path escapes workspace".to_string());
            }
            tail.push(name.to_os_string());
            if !cur.pop() {
                break;
            }
        }
        let base = if cur.exists() {
            fs::canonicalize(&cur).map_err(|e| format!("Access denied: {e}"))?
        } else {
            EmbeddedStorage::normalize_lexical(&candidate)
        };
        let mut combined = base;
        for seg in tail.into_iter().rev() {
            combined.push(seg);
        }
        combined
    } else {
        // Still detect traversal escapes cleanly
        let norm = EmbeddedStorage::normalize_lexical(&candidate);
        if !norm.starts_with(&canonical_root) {
            return Err("Access denied: path escapes workspace".to_string());
        }
        return Err(format!("{raw}: No such file or directory"));
    };

    if resolved.starts_with(&canonical_root) {
        Ok(resolved)
    } else {
        Err("Access denied: path escapes workspace".to_string())
    }
}

fn decode_c_escapes(s: &str) -> String {
    let mut out = String::new();
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

async fn exec_simple_command(
    ctx: &mut ShellCtx<'_>,
    argv: &[String],
    stdin: &mut Vec<u8>,
) -> (i32, Vec<u8>, Vec<u8>) {
    let name = argv[0].as_str();
    let args = &argv[1..];

    let ok = |s: String| (0, s.into_bytes(), Vec::new());
    let err = |s: String| (1, Vec::new(), s.into_bytes());

    match name {
        "sh" => {
            let Some(file) = args.first().filter(|s| !s.starts_with('-')) else {
                return err("usage: sh script [args...]\n".into());
            };
            if ctx.script_depth >= MAX_SCRIPT_DEPTH {
                return err("sh: script nesting limit reached\n".into());
            }
            let path = match resolve_safe_path(ctx.root, &ctx.cwd, file, false) {
                Ok(p) => p,
                Err(e) => return err(format!("sh: {e}\n")),
            };
            let mut script = String::new();
            if let Err(e) = fs::File::open(path)
                .and_then(|f| f.take(MAX_SCRIPT_BYTES as u64 + 1).read_to_string(&mut script))
            {
                return err(format!("sh: {file}: {e}\n"));
            }
            if script.len() > MAX_SCRIPT_BYTES {
                return err(format!("sh: {file}: script exceeds 256 KiB\n"));
            }
            // Subshells inherit the workspace but cannot change the caller's cwd or parameters.
            let mut child = ShellCtx {
                script_depth: ctx.script_depth + 1,
                last_exit: 0,
                ..ctx.clone()
            };
            child.env.retain(|name, _| !name.bytes().all(|b| b.is_ascii_digit()));
            for (i, arg) in args.iter().enumerate() {
                child.env.insert(i.to_string(), arg.clone());
            }
            let (code, output) = Box::pin(run_script(&mut child, &script)).await;
            if code == 0 {
                ok(output)
            } else {
                (code, Vec::new(), output.into_bytes())
            }
        }
        "true" => (0, Vec::new(), Vec::new()),
        "false" => (1, Vec::new(), Vec::new()),
        "pwd" => ok(format!("{}\n", ctx.cwd.display())),
        "cd" => {
            let target = args.first().map(String::as_str).unwrap_or(".");
            match resolve_safe_path(ctx.root, &ctx.cwd, target, false) {
                Ok(p) if p.is_dir() => {
                    ctx.cwd = p.clone();
                    ctx.env
                        .insert("PWD".to_string(), p.to_string_lossy().to_string());
                    (0, Vec::new(), Vec::new())
                }
                Ok(_) => err(format!("cd: {target}: Not a directory\n")),
                Err(e) => err(format!("cd: {e}\n")),
            }
        }
        "echo" => {
            let mut newline = true;
            let mut interpret_escapes = true;
            let mut start = 0;
            while start < args.len() && args[start].starts_with('-') {
                match args[start].as_str() {
                    "-n" => newline = false,
                    "-e" => interpret_escapes = true,
                    "-E" => interpret_escapes = false,
                    "-ne" | "-en" => {
                        newline = false;
                        interpret_escapes = true;
                    }
                    _ => break,
                }
                start += 1;
            }
            let joined = args[start..].join(" ");
            let body = if interpret_escapes {
                decode_c_escapes(&joined)
            } else {
                joined
            };
            ok(if newline {
                format!("{body}\n")
            } else {
                body
            })
        }
        "printf" => {
            let body = args.iter().map(|s| decode_c_escapes(s)).collect::<Vec<_>>().join("");
            ok(body)
        }
        "env" => {
            let mut pairs: Vec<_> = ctx.env.iter().map(|(k, v)| format!("{k}={v}")).collect();
            pairs.sort();
            ok(format!("{}\n", pairs.join("\n")))
        }
        "export" => {
            for a in args {
                if let Some((k, v)) = a.split_once('=') {
                    ctx.env.insert(k.to_string(), v.to_string());
                }
            }
            (0, Vec::new(), Vec::new())
        }
        "uname" => {
            if args.iter().any(|a| a == "-a") {
                ok(format!("Foxnio {} in-process-posix-shell\n", std::env::consts::OS))
            } else {
                ok(format!("{}\n", std::env::consts::OS))
            }
        }
        "which" => {
            let target = args.first().map(String::as_str).unwrap_or("");
            if matches!(
                target,
                "pwd"
                    | "cd"
                    | "ls"
                    | "tree"
                    | "find"
                    | "stat"
                    | "realpath"
                    | "basename"
                    | "dirname"
                    | "cat"
                    | "head"
                    | "tail"
                    | "wc"
                    | "grep"
                    | "sort"
                    | "uniq"
                    | "cut"
                    | "tr"
                    | "sed"
                    | "echo"
                    | "printf"
                    | "mkdir"
                    | "touch"
                    | "cp"
                    | "mv"
                    | "rm"
                    | "tee"
                    | "base64"
                    | "sha1sum"
                    | "sha256sum"
                    | "curl"
                    | "git"
                    | "sh"
            ) {
                ok(format!("/bin/{target}\n"))
            } else {
                err(format!("{target} not found\n"))
            }
        }
        "basename" => {
            let p = args.first().map(String::as_str).unwrap_or("");
            let base = Path::new(p).file_name().and_then(|s| s.to_str()).unwrap_or("");
            ok(format!("{base}\n"))
        }
        "dirname" => {
            let p = args.first().map(String::as_str).unwrap_or("");
            let dir = Path::new(p).parent().and_then(|s| s.to_str()).unwrap_or(".");
            ok(format!("{}\n", if dir.is_empty() { "." } else { dir }))
        }
        "realpath" => {
            let target = args.first().map(String::as_str).unwrap_or(".");
            match resolve_safe_path(ctx.root, &ctx.cwd, target, false) {
                Ok(p) => ok(format!("{}\n", p.display())),
                Err(e) => err(format!("{e}\n")),
            }
        }
        "test" | "[" => {
            let slice: &[String] = if name == "[" && args.last().is_some_and(|s| s == "]") {
                &args[..args.len() - 1]
            } else {
                args
            };
            let pass = eval_test(ctx.root, &ctx.cwd, slice);
            (if pass { 0 } else { 1 }, Vec::new(), Vec::new())
        }
        "ls" => cmd_ls(ctx.root, &ctx.cwd, args),
        "tree" => cmd_tree(ctx.root, &ctx.cwd, args),
        "find" => cmd_find(ctx.root, &ctx.cwd, args),
        "stat" => cmd_stat(ctx.root, &ctx.cwd, args),
        "cat" => cmd_cat(ctx.root, &ctx.cwd, args, stdin),
        "head" => cmd_head_tail(ctx.root, &ctx.cwd, args, stdin, true),
        "tail" => cmd_head_tail(ctx.root, &ctx.cwd, args, stdin, false),
        "wc" => cmd_wc(ctx.root, &ctx.cwd, args, stdin),
        "grep" => cmd_grep(ctx.root, &ctx.cwd, args, stdin),
        "sort" => cmd_sort(ctx.root, &ctx.cwd, args, stdin),
        "uniq" => cmd_uniq(ctx.root, &ctx.cwd, args, stdin),
        "cut" => cmd_cut(args, stdin),
        "tr" => cmd_tr(args, stdin),
        "sed" => cmd_sed(ctx.root, &ctx.cwd, args, stdin),
        "mkdir" => cmd_mkdir(ctx.root, &ctx.cwd, args),
        "touch" => cmd_touch(ctx.root, &ctx.cwd, args),
        "cp" => cmd_cp(ctx.root, &ctx.cwd, args),
        "mv" => cmd_mv(ctx.root, &ctx.cwd, args),
        "rm" => cmd_rm(ctx.root, &ctx.cwd, args),
        "tee" => cmd_tee(ctx.root, &ctx.cwd, args, stdin),
        "base64" => cmd_base64(args, stdin),
        "sha1sum" => cmd_checksum(ctx.root, &ctx.cwd, args, stdin, false),
        "sha256sum" => cmd_checksum(ctx.root, &ctx.cwd, args, stdin, true),
        "curl" => cmd_curl(ctx.root, &ctx.cwd, args, ctx.http_client).await,
        "git" => match git::run_git_cli(&ctx.cwd, args, ctx.http_client).await {
            Ok(out) => ok(if out.is_empty() || out.ends_with('\n') {
                out
            } else {
                format!("{out}\n")
            }),
            Err(e) => err(format!("{e}\n")),
        },
        other => (
            127,
            Vec::new(),
            format!("foxnio-sh: {other}: command not available in embedded mobile sandbox\n")
                .into_bytes(),
        ),
    }
}

fn eval_test(root: &Path, cwd: &Path, args: &[String]) -> bool {
    match args {
        [op, val] => match op.as_str() {
            "-z" => val.is_empty(),
            "-n" => !val.is_empty(),
            "-e" => resolve_safe_path(root, cwd, val, false).is_ok(),
            "-f" => resolve_safe_path(root, cwd, val, false).is_ok_and(|p| p.is_file()),
            "-d" => resolve_safe_path(root, cwd, val, false).is_ok_and(|p| p.is_dir()),
            _ => false,
        },
        [a, op, b] => match op.as_str() {
            "=" | "==" => a == b,
            "!=" => a != b,
            _ => false,
        },
        [single] => !single.is_empty(),
        _ => false,
    }
}

fn cmd_ls(root: &Path, cwd: &Path, args: &[String]) -> (i32, Vec<u8>, Vec<u8>) {
    let mut show_all = false;
    let mut long = false;
    let mut targets = Vec::new();
    for a in args {
        if a.starts_with('-') {
            if a.contains('a') {
                show_all = true;
            }
            if a.contains('l') {
                long = true;
            }
        } else {
            targets.push(a.as_str());
        }
    }
    if targets.is_empty() {
        targets.push(".");
    }
    let mut out = String::new();
    for t in targets {
        let p = match resolve_safe_path(root, cwd, t, false) {
            Ok(p) => p,
            Err(e) => return (1, Vec::new(), format!("ls: {e}\n").into_bytes()),
        };
        if p.is_file() {
            let size = p.metadata().map(|m| m.len()).unwrap_or(0);
            if long {
                out.push_str(&format!("-rw-r--r-- {:>8} {t}\n", size));
            } else {
                out.push_str(&format!("{t}\n"));
            }
            continue;
        }
        let Ok(rd) = fs::read_dir(&p) else {
            return (1, Vec::new(), format!("ls: cannot read {t}\n").into_bytes());
        };
        let mut entries: Vec<_> = rd.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let name = e.file_name().to_string_lossy().to_string();
            if !show_all && name.starts_with('.') {
                continue;
            }
            let is_dir = e.path().is_dir();
            if long {
                let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                let kind_ch = if is_dir { 'd' } else { '-' };
                out.push_str(&format!("{kind_ch}rwxr-xr-x {:>8} {name}\n", size));
            } else {
                out.push_str(&format!("{name}{}\n", if is_dir { "/" } else { "" }));
            }
        }
    }
    (0, out.into_bytes(), Vec::new())
}

fn cmd_tree(root: &Path, cwd: &Path, args: &[String]) -> (i32, Vec<u8>, Vec<u8>) {
    let target = args.first().map(String::as_str).unwrap_or(".");
    let p = match resolve_safe_path(root, cwd, target, false) {
        Ok(p) => p,
        Err(e) => return (1, Vec::new(), format!("tree: {e}\n").into_bytes()),
    };
    let mut out = format!("{}\n", target);
    fn walk_tree(dir: &Path, prefix: &str, out: &mut String, depth: usize) {
        if depth > 6 {
            return;
        }
        let Ok(rd) = fs::read_dir(dir) else {
            return;
        };
        let mut items: Vec<_> = rd
            .flatten()
            .filter(|e| e.file_name() != ".git" && e.file_name() != "node_modules")
            .collect();
        items.sort_by_key(|e| e.file_name());
        let len = items.len();
        for (i, item) in items.into_iter().enumerate() {
            let last = i + 1 == len;
            let branch = if last { "└── " } else { "├── " };
            let name = item.file_name().to_string_lossy().to_string();
            out.push_str(&format!("{prefix}{branch}{name}\n"));
            if item.path().is_dir() {
                let child_prefix = format!("{prefix}{}", if last { "    " } else { "│   " });
                walk_tree(&item.path(), &child_prefix, out, depth + 1);
            }
        }
    }
    walk_tree(&p, "", &mut out, 0);
    (0, out.into_bytes(), Vec::new())
}

fn cmd_find(root: &Path, cwd: &Path, args: &[String]) -> (i32, Vec<u8>, Vec<u8>) {
    let mut start = ".";
    let mut name_pat: Option<&str> = None;
    let mut type_filter: Option<&str> = None;
    let mut max_depth: Option<usize> = None;
    let mut i = 0;
    if let Some(first) = args.first() {
        if !first.starts_with('-') {
            start = first.as_str();
            i = 1;
        }
    }
    while i < args.len() {
        match args[i].as_str() {
            "-name" => {
                if i + 1 < args.len() {
                    name_pat = Some(args[i + 1].as_str());
                    i += 2;
                    continue;
                }
            }
            "-type" => {
                if i + 1 < args.len() {
                    type_filter = Some(args[i + 1].as_str());
                    i += 2;
                    continue;
                }
            }
            "-maxdepth" => {
                if i + 1 < args.len() {
                    max_depth = args[i + 1].parse().ok();
                    i += 2;
                    continue;
                }
            }
            _ => {}
        }
        i += 1;
    }

    let base = match resolve_safe_path(root, cwd, start, false) {
        Ok(p) => p,
        Err(e) => return (1, Vec::new(), format!("find: {e}\n").into_bytes()),
    };
    let matcher = name_pat
        .and_then(|pat| GlobBuilder::new(pat).build().ok())
        .map(|g| g.compile_matcher());

    let mut out = Vec::new();
    let mut builder = ignore::WalkBuilder::new(&base);
    builder.hidden(false).git_ignore(false).max_depth(max_depth);
    for entry in builder.build().flatten() {
        let p = entry.path();
        let is_dir = p.is_dir();
        if let Some(tf) = type_filter {
            if (tf == "f" && is_dir) || (tf == "d" && !is_dir) {
                continue;
            }
        }
        if let Some(ref m) = matcher {
            let fname = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if !m.is_match(fname) {
                continue;
            }
        }
        let disp = p
            .strip_prefix(cwd)
            .map(|rel| {
                let s = rel.to_string_lossy();
                if s.is_empty() { ".".to_string() } else { format!("./{s}") }
            })
            .unwrap_or_else(|_| p.to_string_lossy().to_string());
        out.push(disp);
    }
    out.sort();
    (0, format!("{}\n", out.join("\n")).into_bytes(), Vec::new())
}

fn cmd_stat(root: &Path, cwd: &Path, args: &[String]) -> (i32, Vec<u8>, Vec<u8>) {
    let mut out = String::new();
    for a in args {
        if a.starts_with('-') {
            continue;
        }
        match resolve_safe_path(root, cwd, a, false) {
            Ok(p) => {
                let meta = fs::metadata(&p);
                let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                let kind = if p.is_dir() { "directory" } else { "regular file" };
                out.push_str(&format!("  File: {a}\n  Size: {size}\tType: {kind}\n"));
            }
            Err(e) => return (1, Vec::new(), format!("stat: {e}\n").into_bytes()),
        }
    }
    (0, out.into_bytes(), Vec::new())
}

fn read_input_sources(
    root: &Path,
    cwd: &Path,
    files: &[&str],
    stdin: &[u8],
) -> Result<Vec<u8>, String> {
    if files.is_empty() {
        return Ok(stdin.to_vec());
    }
    let mut acc = Vec::new();
    for f in files {
        if *f == "-" {
            acc.extend_from_slice(stdin);
        } else {
            let p = resolve_safe_path(root, cwd, f, false)?;
            let bytes = fs::read(&p).map_err(|e| format!("{f}: {e}"))?;
            acc.extend_from_slice(&bytes);
        }
    }
    Ok(acc)
}

fn cmd_cat(root: &Path, cwd: &Path, args: &[String], stdin: &[u8]) -> (i32, Vec<u8>, Vec<u8>) {
    let files: Vec<&str> = args.iter().filter(|a| !a.starts_with('-') || *a == "-").map(String::as_str).collect();
    match read_input_sources(root, cwd, &files, stdin) {
        Ok(b) => (0, b, Vec::new()),
        Err(e) => (1, Vec::new(), format!("cat: {e}\n").into_bytes()),
    }
}

fn cmd_head_tail(
    root: &Path,
    cwd: &Path,
    args: &[String],
    stdin: &[u8],
    is_head: bool,
) -> (i32, Vec<u8>, Vec<u8>) {
    let mut n = 10usize;
    let mut files = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i] == "-n" && i + 1 < args.len() {
            n = args[i + 1].parse().unwrap_or(10);
            i += 2;
        } else if let Some(num) = args[i].strip_prefix('-') {
            if let Ok(parsed) = num.parse::<usize>() {
                n = parsed;
            }
            i += 1;
        } else {
            files.push(args[i].as_str());
            i += 1;
        }
    }
    let data = match read_input_sources(root, cwd, &files, stdin) {
        Ok(d) => d,
        Err(e) => return (1, Vec::new(), format!("{e}\n").into_bytes()),
    };
    let text = String::from_utf8_lossy(&data);
    let lines: Vec<&str> = text.lines().collect();
    let slice = if is_head {
        &lines[..n.min(lines.len())]
    } else {
        let start = lines.len().saturating_sub(n);
        &lines[start..]
    };
    let out = if slice.is_empty() {
        String::new()
    } else {
        format!("{}\n", slice.join("\n"))
    };
    (0, out.into_bytes(), Vec::new())
}

fn cmd_wc(root: &Path, cwd: &Path, args: &[String], stdin: &[u8]) -> (i32, Vec<u8>, Vec<u8>) {
    let mut lines_only = false;
    let mut words_only = false;
    let mut bytes_only = false;
    let mut files = Vec::new();
    for a in args {
        if a.starts_with('-') {
            if a.contains('l') { lines_only = true; }
            if a.contains('w') { words_only = true; }
            if a.contains('c') { bytes_only = true; }
        } else {
            files.push(a.as_str());
        }
    }
    let data = match read_input_sources(root, cwd, &files, stdin) {
        Ok(d) => d,
        Err(e) => return (1, Vec::new(), format!("wc: {e}\n").into_bytes()),
    };
    let text = String::from_utf8_lossy(&data);
    let l = data.iter().filter(|&&b| b == b'\n').count();
    let w = text.split_whitespace().count();
    let c = data.len();
    let msg = if lines_only && !words_only && !bytes_only {
        format!("{l}\n")
    } else if words_only && !lines_only && !bytes_only {
        format!("{w}\n")
    } else if bytes_only && !lines_only && !words_only {
        format!("{c}\n")
    } else {
        format!("{l} {w} {c}\n")
    };
    (0, msg.into_bytes(), Vec::new())
}

fn cmd_grep(root: &Path, cwd: &Path, args: &[String], stdin: &[u8]) -> (i32, Vec<u8>, Vec<u8>) {
    let mut case_insensitive = false;
    let mut line_numbers = false;
    let mut invert = false;
    let mut count_only = false;
    let mut files_only = false;
    let mut recursive = false;
    let mut positional = Vec::new();
    for a in args {
        if a.starts_with('-') && a.len() > 1 {
            for ch in a[1..].chars() {
                match ch {
                    'i' => case_insensitive = true,
                    'n' => line_numbers = true,
                    'v' => invert = true,
                    'c' => count_only = true,
                    'l' => files_only = true,
                    'r' | 'R' => recursive = true,
                    'E' | 'F' => {}
                    _ => {}
                }
            }
        } else {
            positional.push(a.as_str());
        }
    }
    let Some(pattern) = positional.first() else {
        return (2, Vec::new(), b"grep: pattern required\n".to_vec());
    };
    let re_str = if case_insensitive {
        format!("(?i){pattern}")
    } else {
        (*pattern).to_string()
    };
    let re = match Regex::new(&re_str) {
        Ok(r) => r,
        Err(e) => return (2, Vec::new(), format!("grep: invalid regex: {e}\n").into_bytes()),
    };

    let targets = &positional[1..];
    if targets.is_empty() && !recursive {
        let text = String::from_utf8_lossy(stdin);
        let mut out = Vec::new();
        let mut hits = 0usize;
        for (idx, line) in text.lines().enumerate() {
            let matched = re.is_match(line) ^ invert;
            if matched {
                hits += 1;
                if line_numbers {
                    out.push(format!("{}:{line}", idx + 1));
                } else {
                    out.push(line.to_string());
                }
            }
        }
        let body = if count_only {
            format!("{hits}\n")
        } else if out.is_empty() {
            String::new()
        } else {
            format!("{}\n", out.join("\n"))
        };
        return (if hits > 0 { 0 } else { 1 }, body.into_bytes(), Vec::new());
    }

    let mut file_list = Vec::new();
    let search_targets = if targets.is_empty() { &["."][..] } else { targets };
    for t in search_targets {
        let p = match resolve_safe_path(root, cwd, t, false) {
            Ok(p) => p,
            Err(e) => return (1, Vec::new(), format!("grep: {e}\n").into_bytes()),
        };
        if p.is_dir() && recursive {
            for e in ignore::WalkBuilder::new(&p).build().flatten() {
                if e.path().is_file() {
                    file_list.push(e.path().to_path_buf());
                }
            }
        } else if p.is_file() {
            file_list.push(p);
        }
    }

    let multi = file_list.len() > 1 || recursive;
    let mut out = Vec::new();
    let mut total_hits = 0usize;
    for fp in file_list {
        let Ok(bytes) = fs::read(&fp) else { continue; };
        if bytes.contains(&0) {
            continue;
        }
        let disp = fp.strip_prefix(cwd).unwrap_or(&fp).to_string_lossy().to_string();
        let text = String::from_utf8_lossy(&bytes);
        let mut file_hits = 0usize;
        for (idx, line) in text.lines().enumerate() {
            if re.is_match(line) ^ invert {
                file_hits += 1;
                total_hits += 1;
                if files_only {
                    out.push(disp.clone());
                    break;
                } else if !count_only {
                    let prefix = match (multi, line_numbers) {
                        (true, true) => format!("{disp}:{}:", idx + 1),
                        (true, false) => format!("{disp}:"),
                        (false, true) => format!("{}:", idx + 1),
                        (false, false) => String::new(),
                    };
                    out.push(format!("{prefix}{line}"));
                }
            }
        }
        if count_only && !files_only && file_hits > 0 {
            out.push(if multi { format!("{disp}:{file_hits}") } else { format!("{file_hits}") });
        }
    }
    let body = if out.is_empty() {
        String::new()
    } else {
        format!("{}\n", out.join("\n"))
    };
    (if total_hits > 0 { 0 } else { 1 }, body.into_bytes(), Vec::new())
}

fn cmd_sort(root: &Path, cwd: &Path, args: &[String], stdin: &[u8]) -> (i32, Vec<u8>, Vec<u8>) {
    let mut rev = false;
    let mut numeric = false;
    let mut unique = false;
    let mut files = Vec::new();
    for a in args {
        if a.starts_with('-') {
            if a.contains('r') { rev = true; }
            if a.contains('n') { numeric = true; }
            if a.contains('u') { unique = true; }
        } else {
            files.push(a.as_str());
        }
    }
    let data = match read_input_sources(root, cwd, &files, stdin) {
        Ok(d) => d,
        Err(e) => return (1, Vec::new(), format!("sort: {e}\n").into_bytes()),
    };
    let text = String::from_utf8_lossy(&data);
    let mut lines: Vec<&str> = text.lines().collect();
    if numeric {
        lines.sort_by(|a, b| {
            let na: f64 = a.trim().split_whitespace().next().and_then(|s| s.parse().ok()).unwrap_or(0.0);
            let nb: f64 = b.trim().split_whitespace().next().and_then(|s| s.parse().ok()).unwrap_or(0.0);
            na.partial_cmp(&nb).unwrap_or(std::cmp::Ordering::Equal).then(a.cmp(b))
        });
    } else {
        lines.sort();
    }
    if rev {
        lines.reverse();
    }
    if unique {
        lines.dedup();
    }
    let body = if lines.is_empty() { String::new() } else { format!("{}\n", lines.join("\n")) };
    (0, body.into_bytes(), Vec::new())
}

fn cmd_uniq(root: &Path, cwd: &Path, args: &[String], stdin: &[u8]) -> (i32, Vec<u8>, Vec<u8>) {
    let count = args.iter().any(|a| a == "-c");
    let files: Vec<&str> = args.iter().filter(|a| !a.starts_with('-')).map(String::as_str).collect();
    let data = match read_input_sources(root, cwd, &files, stdin) {
        Ok(d) => d,
        Err(e) => return (1, Vec::new(), format!("uniq: {e}\n").into_bytes()),
    };
    let text = String::from_utf8_lossy(&data);
    let mut out: Vec<String> = Vec::new();
    let mut prev: Option<&str> = None;
    let mut run = 0usize;
    for line in text.lines() {
        if prev == Some(line) {
            run += 1;
        } else {
            if let Some(p) = prev {
                out.push(if count { format!("{run:>4} {p}") } else { p.to_string() });
            }
            prev = Some(line);
            run = 1;
        }
    }
    if let Some(p) = prev {
        out.push(if count { format!("{run:>4} {p}") } else { p.to_string() });
    }
    let body = if out.is_empty() { String::new() } else { format!("{}\n", out.join("\n")) };
    (0, body.into_bytes(), Vec::new())
}

fn cmd_cut(args: &[String], stdin: &[u8]) -> (i32, Vec<u8>, Vec<u8>) {
    let mut delim = '\t';
    let mut fields: Vec<usize> = vec![1];
    let mut i = 0;
    while i < args.len() {
        if args[i] == "-d" && i + 1 < args.len() {
            delim = args[i + 1].chars().next().unwrap_or('\t');
            i += 2;
        } else if let Some(d) = args[i].strip_prefix("-d") {
            delim = d.chars().next().unwrap_or('\t');
            i += 1;
        } else if args[i] == "-f" && i + 1 < args.len() {
            fields = args[i + 1].split(',').filter_map(|s| s.parse().ok()).collect();
            i += 2;
        } else if let Some(f) = args[i].strip_prefix("-f") {
            fields = f.split(',').filter_map(|s| s.parse().ok()).collect();
            i += 1;
        } else {
            i += 1;
        }
    }
    let text = String::from_utf8_lossy(stdin);
    let mut out = Vec::new();
    for line in text.lines() {
        let cols: Vec<&str> = line.split(delim).collect();
        let selected: Vec<&str> = fields
            .iter()
            .filter_map(|&f| if f > 0 { cols.get(f - 1).copied() } else { None })
            .collect();
        out.push(selected.join(&delim.to_string()));
    }
    let body = if out.is_empty() { String::new() } else { format!("{}\n", out.join("\n")) };
    (0, body.into_bytes(), Vec::new())
}

fn cmd_tr(args: &[String], stdin: &[u8]) -> (i32, Vec<u8>, Vec<u8>) {
    if args.len() < 2 {
        return (1, Vec::new(), b"tr: missing operands\n".to_vec());
    }
    let from: Vec<char> = args[0].chars().collect();
    let to: Vec<char> = args[1].chars().collect();
    if to.is_empty() {
        return (0, stdin.to_vec(), Vec::new());
    }
    let text = String::from_utf8_lossy(stdin);
    let mapped: String = text
        .chars()
        .map(|c| {
            if let Some(pos) = from.iter().position(|&fc| fc == c) {
                to[pos.min(to.len() - 1)]
            } else {
                c
            }
        })
        .collect();
    (0, mapped.into_bytes(), Vec::new())
}

fn cmd_sed(root: &Path, cwd: &Path, args: &[String], stdin: &[u8]) -> (i32, Vec<u8>, Vec<u8>) {
    let mut expr = None;
    let mut files = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i] == "-e" && i + 1 < args.len() {
            expr = Some(args[i + 1].as_str());
            i += 2;
        } else if !args[i].starts_with('-') {
            if expr.is_none() {
                expr = Some(args[i].as_str());
            } else {
                files.push(args[i].as_str());
            }
            i += 1;
        } else {
            i += 1;
        }
    }
    let Some(script) = expr else {
        return (1, Vec::new(), b"sed: expression required\n".to_vec());
    };
    let data = match read_input_sources(root, cwd, &files, stdin) {
        Ok(d) => d,
        Err(e) => return (1, Vec::new(), format!("sed: {e}\n").into_bytes()),
    };
    if let Some(rest) = script.strip_prefix('s') {
        let Some(delim) = rest.chars().next() else {
            return (1, Vec::new(), b"sed: invalid substitution\n".to_vec());
        };
        let parts: Vec<&str> = rest[delim.len_utf8()..].split(delim).collect();
        if parts.len() >= 2 {
            let pat = parts[0];
            let rep = parts[1];
            let global = parts.get(2).is_some_and(|f| f.contains('g'));
            let Ok(re) = Regex::new(pat) else {
                return (1, Vec::new(), b"sed: invalid regex\n".to_vec());
            };
            let text = String::from_utf8_lossy(&data);
            let out: Vec<String> = text
                .lines()
                .map(|line| {
                    if global {
                        re.replace_all(line, rep).to_string()
                    } else {
                        re.replace(line, rep).to_string()
                    }
                })
                .collect();
            let body = if out.is_empty() { String::new() } else { format!("{}\n", out.join("\n")) };
            return (0, body.into_bytes(), Vec::new());
        }
    }
    (0, data, Vec::new())
}

fn cmd_mkdir(root: &Path, cwd: &Path, args: &[String]) -> (i32, Vec<u8>, Vec<u8>) {
    let parents = args.iter().any(|a| a == "-p");
    for a in args.iter().filter(|a| !a.starts_with('-')) {
        match resolve_safe_path(root, cwd, a, true) {
            Ok(p) => {
                let res = if parents { fs::create_dir_all(&p) } else { fs::create_dir(&p) };
                if let Err(e) = res {
                    return (1, Vec::new(), format!("mkdir: {a}: {e}\n").into_bytes());
                }
            }
            Err(e) => return (1, Vec::new(), format!("mkdir: {e}\n").into_bytes()),
        }
    }
    (0, Vec::new(), Vec::new())
}

fn cmd_touch(root: &Path, cwd: &Path, args: &[String]) -> (i32, Vec<u8>, Vec<u8>) {
    for a in args.iter().filter(|a| !a.starts_with('-')) {
        match resolve_safe_path(root, cwd, a, true) {
            Ok(p) => {
                if !p.exists() {
                    if let Err(e) = fs::write(&p, b"") {
                        return (1, Vec::new(), format!("touch: {a}: {e}\n").into_bytes());
                    }
                }
            }
            Err(e) => return (1, Vec::new(), format!("touch: {e}\n").into_bytes()),
        }
    }
    (0, Vec::new(), Vec::new())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
        let sp = entry.path();
        let dp = dst.join(entry.file_name());
        if sp.is_dir() {
            copy_dir_recursive(&sp, &dp)?;
        } else {
            fs::copy(&sp, &dp).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn cmd_cp(root: &Path, cwd: &Path, args: &[String]) -> (i32, Vec<u8>, Vec<u8>) {
    let rec = args.iter().any(|a| a == "-r" || a == "-R" || a == "-a");
    let pos: Vec<&String> = args.iter().filter(|a| !a.starts_with('-')).collect();
    if pos.len() < 2 {
        return (1, Vec::new(), b"cp: source and destination required\n".to_vec());
    }
    let src = match resolve_safe_path(root, cwd, pos[0], false) {
        Ok(p) => p,
        Err(e) => return (1, Vec::new(), format!("cp: {e}\n").into_bytes()),
    };
    let dst = match resolve_safe_path(root, cwd, pos[1], true) {
        Ok(p) => p,
        Err(e) => return (1, Vec::new(), format!("cp: {e}\n").into_bytes()),
    };
    let final_dst = if dst.is_dir() {
        dst.join(src.file_name().unwrap_or_default())
    } else {
        dst
    };
    let res = if src.is_dir() {
        if !rec {
            Err("-r required to copy directories".to_string())
        } else {
            copy_dir_recursive(&src, &final_dst)
        }
    } else {
        fs::copy(&src, &final_dst).map(|_| ()).map_err(|e| e.to_string())
    };
    match res {
        Ok(()) => (0, Vec::new(), Vec::new()),
        Err(e) => (1, Vec::new(), format!("cp: {e}\n").into_bytes()),
    }
}

fn cmd_mv(root: &Path, cwd: &Path, args: &[String]) -> (i32, Vec<u8>, Vec<u8>) {
    let pos: Vec<&String> = args.iter().filter(|a| !a.starts_with('-')).collect();
    if pos.len() < 2 {
        return (1, Vec::new(), b"mv: source and destination required\n".to_vec());
    }
    let src = match resolve_safe_path(root, cwd, pos[0], false) {
        Ok(p) => p,
        Err(e) => return (1, Vec::new(), format!("mv: {e}\n").into_bytes()),
    };
    let dst = match resolve_safe_path(root, cwd, pos[1], true) {
        Ok(p) => p,
        Err(e) => return (1, Vec::new(), format!("mv: {e}\n").into_bytes()),
    };
    let final_dst = if dst.is_dir() {
        dst.join(src.file_name().unwrap_or_default())
    } else {
        dst
    };
    match fs::rename(&src, &final_dst) {
        Ok(()) => (0, Vec::new(), Vec::new()),
        Err(e) => (1, Vec::new(), format!("mv: {e}\n").into_bytes()),
    }
}

fn cmd_rm(root: &Path, cwd: &Path, args: &[String]) -> (i32, Vec<u8>, Vec<u8>) {
    let rec = args.iter().any(|a| a.starts_with('-') && (a.contains('r') || a.contains('R')));
    let force = args.iter().any(|a| a.starts_with('-') && a.contains('f'));
    for a in args.iter().filter(|a| !a.starts_with('-')) {
        let p = match resolve_safe_path(root, cwd, a, false) {
            Ok(p) => p,
            Err(e) => {
                if force { continue; }
                return (1, Vec::new(), format!("rm: {e}\n").into_bytes());
            }
        };
        if p == *root {
            return (1, Vec::new(), b"rm: refusing to remove workspace root\n".to_vec());
        }
        let res = if p.is_dir() {
            if rec { fs::remove_dir_all(&p) } else { fs::remove_dir(&p) }
        } else {
            fs::remove_file(&p)
        };
        if let Err(e) = res {
            if !force {
                return (1, Vec::new(), format!("rm: {a}: {e}\n").into_bytes());
            }
        }
    }
    (0, Vec::new(), Vec::new())
}

fn cmd_tee(root: &Path, cwd: &Path, args: &[String], stdin: &[u8]) -> (i32, Vec<u8>, Vec<u8>) {
    let append = args.iter().any(|a| a == "-a");
    for a in args.iter().filter(|a| !a.starts_with('-')) {
        match resolve_safe_path(root, cwd, a, true) {
            Ok(p) => {
                let mut data = if append { fs::read(&p).unwrap_or_default() } else { Vec::new() };
                data.extend_from_slice(stdin);
                if let Err(e) = fs::write(&p, data) {
                    return (1, Vec::new(), format!("tee: {e}\n").into_bytes());
                }
            }
            Err(e) => return (1, Vec::new(), format!("tee: {e}\n").into_bytes()),
        }
    }
    (0, stdin.to_vec(), Vec::new())
}

fn cmd_base64(args: &[String], stdin: &[u8]) -> (i32, Vec<u8>, Vec<u8>) {
    let decode = args.iter().any(|a| a == "-d" || a == "--decode");
    if decode {
        let clean: String = String::from_utf8_lossy(stdin)
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        match BASE64.decode(clean.as_bytes()) {
            Ok(b) => (0, b, Vec::new()),
            Err(e) => (1, Vec::new(), format!("base64: {e}\n").into_bytes()),
        }
    } else {
        (0, format!("{}\n", BASE64.encode(stdin)).into_bytes(), Vec::new())
    }
}

fn cmd_checksum(
    root: &Path,
    cwd: &Path,
    args: &[String],
    stdin: &[u8],
    use_sha256: bool,
) -> (i32, Vec<u8>, Vec<u8>) {
    let files: Vec<&str> = args.iter().filter(|a| !a.starts_with('-')).map(String::as_str).collect();
    let hash_bytes = |bytes: &[u8]| -> String {
        if use_sha256 {
            let mut h = Sha256::new();
            h.update(bytes);
            h.finalize().iter().map(|b| format!("{b:02x}")).collect()
        } else {
            let mut h = Sha1::new();
            h.update(bytes);
            h.finalize().iter().map(|b| format!("{b:02x}")).collect()
        }
    };
    if files.is_empty() {
        return (0, format!("{}  -\n", hash_bytes(stdin)).into_bytes(), Vec::new());
    }
    let mut out = String::new();
    for f in files {
        match resolve_safe_path(root, cwd, f, false).and_then(|p| fs::read(p).map_err(|e| e.to_string())) {
            Ok(b) => out.push_str(&format!("{}  {f}\n", hash_bytes(&b))),
            Err(e) => return (1, Vec::new(), format!("{e}\n").into_bytes()),
        }
    }
    (0, out.into_bytes(), Vec::new())
}

async fn cmd_curl(
    root: &Path,
    cwd: &Path,
    args: &[String],
    http_client: &reqwest::Client,
) -> (i32, Vec<u8>, Vec<u8>) {
    let mut method = "GET";
    let mut headers: Vec<(&str, &str)> = Vec::new();
    let mut data: Option<String> = None;
    let mut out_file: Option<&str> = None;
    let mut url: Option<&str> = None;
    let mut include_headers = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-X" | "--request" if i + 1 < args.len() => {
                method = args[i + 1].as_str();
                if data.is_none() && method.eq_ignore_ascii_case("POST") {
                    method = "POST";
                }
                i += 2;
            }
            "-H" | "--header" if i + 1 < args.len() => {
                if let Some((k, v)) = args[i + 1].split_once(':') {
                    headers.push((k.trim(), v.trim()));
                }
                i += 2;
            }
            "-d" | "--data" | "--data-raw" if i + 1 < args.len() => {
                data = Some(args[i + 1].clone());
                if method == "GET" {
                    method = "POST";
                }
                i += 2;
            }
            "-o" | "--output" if i + 1 < args.len() => {
                out_file = Some(args[i + 1].as_str());
                i += 2;
            }
            "-i" | "--include" => {
                include_headers = true;
                i += 1;
            }
            "-s" | "-S" | "-L" | "-f" => i += 1,
            arg if !arg.starts_with('-') => {
                url = Some(arg);
                i += 1;
            }
            _ => i += 1,
        }
    }
    let Some(target) = url else {
        return (1, Vec::new(), b"curl: URL required\n".to_vec());
    };
    if !target.starts_with("http://") && !target.starts_with("https://") {
        return (1, Vec::new(), b"curl: only http:// and https:// URLs are allowed\n".to_vec());
    }
    let Ok(m) = reqwest::Method::from_bytes(method.as_bytes()) else {
        return (1, Vec::new(), b"curl: invalid method\n".to_vec());
    };
    let mut req = http_client.request(m, target);
    for (k, v) in headers {
        req = req.header(k, v);
    }
    if let Some(body) = data {
        req = req.body(body);
    }
    match req.send().await {
        Ok(resp) => {
            let status = resp.status();
            let mut prefix = String::new();
            if include_headers {
                prefix.push_str(&format!("HTTP {}\n", status));
                for (k, v) in resp.headers() {
                    if let Ok(vs) = v.to_str() {
                        prefix.push_str(&format!("{k}: {vs}\n"));
                    }
                }
                prefix.push('\n');
            }
            let bytes = resp.bytes().await.unwrap_or_default().to_vec();
            let mut out = prefix.into_bytes();
            out.extend_from_slice(&bytes);
            if let Some(dest) = out_file {
                match resolve_safe_path(root, cwd, dest, true) {
                    Ok(p) => {
                        if let Err(e) = fs::write(&p, &out) {
                            return (1, Vec::new(), format!("curl: {e}\n").into_bytes());
                        }
                        return (0, Vec::new(), Vec::new());
                    }
                    Err(e) => return (1, Vec::new(), format!("curl: {e}\n").into_bytes()),
                }
            }
            (0, out, Vec::new())
        }
        Err(e) => (1, Vec::new(), format!("curl: {e}\n").into_bytes()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[tokio::test]
    async fn pipeline_redirection_cd_sed_grep_wc_and_git_work_in_process() {
        let dir = std::env::temp_dir().join(format!("foxnio-shell-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let client = reqwest::Client::new();

        let res = exec_shell(
            &dir,
            &dir,
            r#"mkdir -p sub && cd sub && echo -e "alpha\nbeta\ngamma" > list.txt && cat list.txt | grep beta | wc -l && sed 's/beta/BETA/g' list.txt | grep BETA"#,
            &client,
        )
        .await;
        assert_eq!(res.exit_code, 0, "output: {}", res.output);
        assert!(res.output.contains("1\nBETA\n"), "got: {}", res.output);

        let git_res = exec_shell(
            &dir,
            &dir,
            "git init && git add . && git commit -m 'init' && git status",
            &client,
        )
        .await;
        assert_eq!(git_res.exit_code, 0, "git output: {}", git_res.output);
        assert!(git_res.output.contains("nothing to commit"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn variables_expand_when_the_pipeline_runs() {
        let dir = std::env::temp_dir().join(format!("foxnio-vars-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("status.sh"), "false\necho 失败=$?\nfalse\n").unwrap();
        let client = reqwest::Client::new();
        let result = exec_shell(
            &dir,
            &dir,
            r#"echo sent | grep other; echo missing=$?; false; echo "fail=${?}"
false && echo skipped || echo "$?$?" '$?' \$?
sh status.sh; echo script=$?
export name='file one' && echo 'literal $?' > "$name" && cat < "$name"
mkdir sub && cd sub && echo "$PWD""#,
            &client,
        )
        .await;
        assert_eq!(result.exit_code, 0, "{}", result.output);
        assert_eq!(
            result.output,
            format!(
                "missing=1\nfail=1\n11 $? $?\n失败=1\nscript=1\nliteral $?\n{}\n",
                result.cwd.display()
            )
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn saved_scripts_use_the_session_root_and_an_isolated_working_directory() {
        let dir = std::env::temp_dir().join(format!("foxnio-script-{}", Uuid::new_v4()));
        fs::create_dir_all(dir.join("sub")).unwrap();
        let client = reqwest::Client::new();
        fs::write(dir.join("sub/build.sh"), "#!/bin/sh\ncd .. && echo \"$1\" > result\n").unwrap();
        let res = exec_shell(
            &dir,
            &dir,
            "cd sub && sh build.sh 'from a file' && cat ../result",
            &client,
        )
        .await;
        assert_eq!(res.exit_code, 0, "{}", res.output);
        assert_eq!(res.output, "from a file\n");
        assert_eq!(res.cwd, fs::canonicalize(dir.join("sub")).unwrap());

        fs::write(dir.join("loop.sh"), "sh loop.sh").unwrap();
        fs::write(dir.join("large.sh"), " ".repeat(MAX_SCRIPT_BYTES + 1)).unwrap();
        for (command, message) in [
            ("sh ../outside.sh", "Access denied"),
            ("sh loop.sh", "nesting limit"),
            ("sh large.sh", "exceeds"),
            ("sh -c true", "usage:"),
        ] {
            let result = exec_shell(&dir, &dir, command, &client).await;
            assert_ne!(result.exit_code, 0);
            assert!(result.output.contains(message), "{}", result.output);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn blocks_workspace_escape_and_redirection_outside_root() {
        let dir = std::env::temp_dir().join(format!("foxnio-shell-sec-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let client = reqwest::Client::new();

        let read_esc = exec_shell(&dir, &dir, "cat ../../etc/passwd", &client).await;
        assert_ne!(read_esc.exit_code, 0);
        assert!(read_esc.output.contains("Access denied"));

        let write_esc = exec_shell(&dir, &dir, "echo pwn > ../escape.txt", &client).await;
        assert_ne!(write_esc.exit_code, 0);
        assert!(!dir.parent().unwrap().join("escape.txt").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
