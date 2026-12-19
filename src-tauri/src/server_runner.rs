use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Component, Path};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const MAX_LOG_LINES: usize = 120;

#[derive(Clone, Debug)]
struct TargetSpec {
    id: String,
    label: String,
    kind: String, // "node" | "npm"
    program: String,
    script_rel: Option<String>,
    npm_script: Option<String>,
    default_args: Vec<String>,
    default_url: Option<String>,
    display_cmd: String,
    source: String, // "detected" | "package.json"
}

struct ManagedProcess {
    repo_path: String,
    repo_name: String,
    target_id: String,
    label: String,
    command: String,
    pid: u32,
    status: String, // "starting" | "running" | "stopped" | "error"
    url: Option<String>,
    default_url: Option<String>,
    port: Option<u16>,
    exit_code: Option<i32>,
    started_at: Instant,
    logs: VecDeque<String>,
    child: Option<Child>,
    manual_stop: bool,
}

impl ManagedProcess {
    fn push_log(&mut self, line: String) {
        let clean = strip_ansi(&line);
        let trimmed = clean.trim_end();
        if trimmed.is_empty() {
            return;
        }
        if let Some((found_url, found_port)) = extract_local_url(trimmed) {
            let preferred = match (&self.default_url, found_port) {
                (Some(def), Some(fp)) if url_is_root(&found_url) => {
                    if let Some((_, dp)) = extract_local_url(def) {
                        if dp == Some(fp) && !url_is_root(def) {
                            def.clone()
                        } else {
                            found_url
                        }
                    } else {
                        found_url
                    }
                }
                _ => found_url,
            };
            self.url = Some(preferred);
            if found_port.is_some() {
                self.port = found_port;
            }
            if self.status == "starting" {
                self.status = "running".to_string();
            }
        } else if self.status == "starting" {
            let lower = trimmed.to_lowercase();
            if lower.contains("listening")
                || lower.contains("serving")
                || lower.contains("ready in")
                || lower.contains("server started")
                || lower.contains("running at")
            {
                self.status = "running".to_string();
                if self.url.is_none() {
                    if let Some(def) = self.default_url.clone() {
                        if let Some((_, p)) = extract_local_url(&def) {
                            self.port = p;
                        }
                        self.url = Some(def);
                    }
                }
            }
        }
        self.logs.push_back(trimmed.to_string());
        while self.logs.len() > MAX_LOG_LINES {
            self.logs.pop_front();
        }
    }

    fn poll(&mut self) {
        if let Some(child) = self.child.as_mut() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    self.exit_code = status.code();
                    self.child = None;
                    if self.manual_stop || status.success() {
                        self.status = "stopped".to_string();
                    } else {
                        self.status = "error".to_string();
                    }
                }
                Ok(None) => {
                    if self.status == "starting"
                        && self.started_at.elapsed() >= Duration::from_millis(1200)
                    {
                        self.status = "running".to_string();
                        if self.url.is_none() {
                            if let Some(def) = self.default_url.clone() {
                                if let Some((_, p)) = extract_local_url(&def) {
                                    self.port = p;
                                }
                                self.url = Some(def);
                            }
                        }
                    }
                }
                Err(_) => {
                    self.child = None;
                    self.status = "error".to_string();
                }
            }
        }
    }

    fn to_json(&self) -> Value {
        let logs: Vec<String> = self.logs.iter().cloned().collect();
        json!({
            "repoPath": self.repo_path,
            "repoName": self.repo_name,
            "targetId": self.target_id,
            "label": self.label,
            "command": self.command,
            "pid": self.pid,
            "status": self.status,
            "url": self.url,
            "defaultUrl": self.default_url,
            "port": self.port,
            "exitCode": self.exit_code,
            "logs": logs,
        })
    }
}

pub struct ServerManager {
    procs: Mutex<HashMap<String, Arc<Mutex<ManagedProcess>>>>,
}

impl ServerManager {
    pub fn new() -> Self {
        Self {
            procs: Mutex::new(HashMap::new()),
        }
    }

    pub fn list_targets(&self, repo_path: &Path) -> Result<Vec<Value>, String> {
        if !repo_path.is_dir() {
            return Err("repository directory not found".to_string());
        }
        let specs = discover_target_specs(repo_path);
        Ok(specs.into_iter().map(|s| target_to_json(&s)).collect())
    }

    pub fn list_statuses(&self) -> Vec<Value> {
        let items: Vec<Arc<Mutex<ManagedProcess>>> = match self.procs.lock() {
            Ok(guard) => guard.values().cloned().collect(),
            Err(_) => return Vec::new(),
        };
        let mut out = Vec::with_capacity(items.len());
        for arc in items {
            if let Ok(mut p) = arc.lock() {
                p.poll();
                out.push(p.to_json());
            }
        }
        out
    }

    pub fn start(
        &self,
        repo_path: &Path,
        target_id: &str,
        extra_args: Option<&str>,
    ) -> Result<Value, String> {
        if !repo_path.is_dir() {
            return Err("repository directory not found".to_string());
        }
        let key = repo_key(repo_path);
        let specs = discover_target_specs(repo_path);
        let spec = specs
            .into_iter()
            .find(|s| s.id == target_id)
            .ok_or_else(|| format!("server target not found: {target_id}"))?;

        // Stop any existing server for this repository before starting a new one.
        let _ = self.stop(repo_path);

        let user_args = extra_args
            .map(split_args_safe)
            .unwrap_or_default();

        let (program, full_args, display_cmd, inferred_url) =
            build_command(repo_path, &spec, &user_args)?;

        let mut cmd = Command::new(&program);
        cmd.args(&full_args)
            .current_dir(repo_path)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                format!("'{program}' was not found on PATH — install Node.js and restart GitWave")
            } else {
                format!("failed to start '{display_cmd}': {e}")
            }
        })?;

        let pid = child.id();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let repo_name = repo_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("repo")
            .to_string();
        let norm_repo = crate::git_engine::normalize_path_str(repo_path);

        let initial_port = inferred_url
            .as_deref()
            .and_then(extract_local_url)
            .and_then(|(_, p)| p);

        let proc_arc = Arc::new(Mutex::new(ManagedProcess {
            repo_path: norm_repo,
            repo_name,
            target_id: spec.id.clone(),
            label: spec.label.clone(),
            command: display_cmd,
            pid,
            status: "starting".to_string(),
            url: None,
            default_url: inferred_url,
            port: initial_port,
            exit_code: None,
            started_at: Instant::now(),
            logs: VecDeque::new(),
            child: Some(child),
            manual_stop: false,
        }));

        if let Some(out) = stdout {
            let arc = Arc::clone(&proc_arc);
            std::thread::spawn(move || {
                let reader = BufReader::new(out);
                for line in reader.lines().map_while(Result::ok) {
                    if let Ok(mut p) = arc.lock() {
                        p.push_log(line);
                    }
                }
            });
        }

        if let Some(err) = stderr {
            let arc = Arc::clone(&proc_arc);
            std::thread::spawn(move || {
                let reader = BufReader::new(err);
                for line in reader.lines().map_while(Result::ok) {
                    if let Ok(mut p) = arc.lock() {
                        p.push_log(line);
                    }
                }
            });
        }

        if let Ok(mut guard) = self.procs.lock() {
            guard.insert(key, Arc::clone(&proc_arc));
        }

        let snap = proc_arc
            .lock()
            .map(|p| p.to_json())
            .map_err(|_| "failed to read server state".to_string())?;
        Ok(snap)
    }

    pub fn stop(&self, repo_path: &Path) -> Result<Option<Value>, String> {
        let key = repo_key(repo_path);
        let proc_arc = {
            let guard = self
                .procs
                .lock()
                .map_err(|_| "server state lock poisoned".to_string())?;
            guard.get(&key).cloned()
        };
        let Some(arc) = proc_arc else {
            return Ok(None);
        };
        let mut p = arc
            .lock()
            .map_err(|_| "process lock poisoned".to_string())?;
        p.manual_stop = true;
        if let Some(mut child) = p.child.take() {
            kill_process_tree(child.id(), &mut child);
            let _ = child.wait();
        }
        p.status = "stopped".to_string();
        p.push_log("[gitwave] server stopped".to_string());
        Ok(Some(p.to_json()))
    }

    pub fn stop_all(&self) {
        let arcs: Vec<Arc<Mutex<ManagedProcess>>> = match self.procs.lock() {
            Ok(guard) => guard.values().cloned().collect(),
            Err(_) => return,
        };
        for arc in arcs {
            if let Ok(mut p) = arc.lock() {
                p.manual_stop = true;
                if let Some(mut child) = p.child.take() {
                    kill_process_tree(child.id(), &mut child);
                    let _ = child.wait();
                }
                p.status = "stopped".to_string();
            }
        }
    }
}

fn repo_key(repo_path: &Path) -> String {
    crate::git_engine::normalize_path_str(repo_path).to_lowercase()
}

fn kill_process_tree(pid: u32, child: &mut Child) {
    #[cfg(target_os = "windows")]
    {
        let mut killer = Command::new("taskkill");
        killer
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let _ = killer.status();
        let _ = child.kill();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = pid;
        let _ = child.kill();
    }
}

fn npm_program() -> String {
    #[cfg(target_os = "windows")]
    {
        "npm.cmd".to_string()
    }
    #[cfg(not(target_os = "windows"))]
    {
        "npm".to_string()
    }
}

fn target_to_json(s: &TargetSpec) -> Value {
    json!({
        "id": s.id,
        "label": s.label,
        "kind": s.kind,
        "program": s.program,
        "defaultArgs": s.default_args,
        "defaultUrl": s.default_url,
        "displayCmd": s.display_cmd,
        "source": s.source,
    })
}

fn build_command(
    repo_path: &Path,
    spec: &TargetSpec,
    user_args: &[String],
) -> Result<(String, Vec<String>, String, Option<String>), String> {
    let mut inferred_url = spec.default_url.clone();

    if spec.kind == "node" {
        let rel = spec
            .script_rel
            .as_deref()
            .ok_or_else(|| "missing node script path".to_string())?;
        if !is_safe_rel_path(rel) {
            return Err("invalid script path".to_string());
        }
        let abs = repo_path.join(rel);
        if !abs.is_file() {
            return Err(format!("script file not found: {rel}"));
        }

        let mut args = Vec::with_capacity(1 + user_args.len().max(spec.default_args.len()));
        args.push(rel.to_string());
        if !user_args.is_empty() {
            args.extend(user_args.iter().cloned());
        } else {
            args.extend(spec.default_args.iter().cloned());
        }

        // If user passed an explicit numeric port (e.g. "4173"), reflect it in default URL hint.
        if let Some(port) = args.iter().skip(1).find_map(|a| a.parse::<u16>().ok()) {
            if port >= 80 {
                inferred_url = Some(replace_url_port(inferred_url.as_deref(), port));
            }
        }

        let display = format!("node {}", args.join(" "));
        Ok(("node".to_string(), args, display, inferred_url))
    } else if spec.kind == "npm" {
        let script = spec
            .npm_script
            .as_deref()
            .ok_or_else(|| "missing npm script name".to_string())?;
        let mut args = vec!["run".to_string(), script.to_string()];
        if !user_args.is_empty() {
            args.push("--".to_string());
            args.extend(user_args.iter().cloned());
        }
        let prog = npm_program();
        let display = if user_args.is_empty() {
            format!("npm run {script}")
        } else {
            format!("npm run {script} -- {}", user_args.join(" "))
        };
        Ok((prog, args, display, inferred_url))
    } else {
        Err(format!("unsupported server target kind: {}", spec.kind))
    }
}

fn replace_url_port(existing: Option<&str>, new_port: u16) -> String {
    if let Some(url) = existing {
        if let Some(pos) = url.find("://") {
            let after_scheme = &url[pos + 3..];
            let path_idx = after_scheme.find('/').unwrap_or(after_scheme.len());
            let path = &after_scheme[path_idx..];
            let scheme = &url[..pos];
            return format!("{scheme}://127.0.0.1:{new_port}{path}");
        }
    }
    format!("http://127.0.0.1:{new_port}/")
}

fn is_safe_rel_path(rel: &str) -> bool {
    let p = Path::new(rel);
    if p.is_absolute() {
        return false;
    }
    p.components()
        .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

fn split_args_safe(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut in_token = false;

    for ch in raw.chars() {
        match quote {
            Some(q) if ch == q => {
                quote = None;
            }
            Some(_) => {
                cur.push(ch);
                in_token = true;
            }
            None if ch == '"' || ch == '\'' => {
                quote = Some(ch);
                in_token = true;
            }
            None if ch.is_whitespace() => {
                if in_token {
                    out.push(std::mem::take(&mut cur));
                    in_token = false;
                }
            }
            None => {
                cur.push(ch);
                in_token = true;
            }
        }
    }
    if in_token {
        out.push(cur);
    }
    out
}

fn should_skip_dir(name: &str) -> bool {
    matches!(
        name,
        ".git" | "node_modules" | "dist" | "target" | "_site" | "build" | ".next" | "coverage"
    )
}

fn is_server_script_name(file_name: &str) -> bool {
    let lower = file_name.to_lowercase();
    let is_js = lower.ends_with(".mjs") || lower.ends_with(".js") || lower.ends_with(".cjs");
    if !is_js {
        return false;
    }
    matches!(
        lower.as_str(),
        "serve.mjs"
            | "serve.js"
            | "serve.cjs"
            | "server.mjs"
            | "server.js"
            | "server.cjs"
            | "live-server.mjs"
            | "live-server.js"
            | "dev-server.mjs"
            | "dev-server.js"
            | "preview.mjs"
            | "preview.js"
    )
}

fn discover_target_specs(repo_path: &Path) -> Vec<TargetSpec> {
    let mut out = Vec::new();
    let mut seen_scripts: HashMap<String, bool> = HashMap::new();

    // 1. Scan well-known standalone Node server entrypoints (up to depth 2).
    let mut candidates: Vec<String> = Vec::new();
    scan_server_scripts(repo_path, repo_path, 0, 2, &mut candidates);

    // Put review/serve.* and tools/live-server.* first, then alphabetical.
    candidates.sort_by_key(|rel| {
        let lower = rel.to_lowercase();
        let rank = if lower == "review/serve.mjs" || lower == "review/serve.js" {
            0
        } else if lower == "tools/live-server.mjs" {
            1
        } else if lower.starts_with("review/") {
            2
        } else if lower.starts_with("tools/") || lower.starts_with("scripts/") {
            3
        } else {
            4
        };
        (rank, lower)
    });

    for rel in candidates {
        if seen_scripts.contains_key(&rel) {
            continue;
        }
        seen_scripts.insert(rel.clone(), true);
        let (default_args, default_url) = inspect_server_script(&repo_path.join(&rel));
        let display_cmd = if default_args.is_empty() {
            format!("node {rel}")
        } else {
            format!("node {rel} {}", default_args.join(" "))
        };
        out.push(TargetSpec {
            id: format!("node:{rel}"),
            label: rel.clone(),
            kind: "node".to_string(),
            program: "node".to_string(),
            script_rel: Some(rel),
            npm_script: None,
            default_args,
            default_url,
            display_cmd,
            source: "detected".to_string(),
        });
    }

    // 2. Read package.json server/dev scripts.
    let pkg_path = repo_path.join("package.json");
    if let Ok(raw) = fs::read_to_string(&pkg_path) {
        if let Ok(pkg) = serde_json::from_str::<Value>(&raw) {
            if let Some(scripts) = pkg.get("scripts").and_then(|v| v.as_object()) {
                let priority = ["dev", "start", "serve", "preview", "studio", "server", "live"];
                let mut picked: Vec<(usize, String, String)> = Vec::new();
                for (name, val) in scripts {
                    let Some(cmd_str) = val.as_str() else {
                        continue;
                    };
                    let lower_name = name.to_lowercase();
                    let lower_cmd = cmd_str.to_lowercase();
                    if let Some(idx) = priority.iter().position(|p| *p == lower_name.as_str()) {
                        picked.push((idx, name.clone(), cmd_str.to_string()));
                    } else if lower_name.contains("serve")
                        || lower_name.contains("dev")
                        || lower_name.contains("preview")
                        || lower_name.contains("studio")
                        || lower_cmd.contains("vite")
                        || lower_cmd.contains("serve.mjs")
                        || lower_cmd.contains("server.mjs")
                    {
                        picked.push((priority.len() + 1, name.clone(), cmd_str.to_string()));
                    }
                }
                picked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
                for (_, name, cmd_str) in picked.into_iter().take(8) {
                    let default_url = extract_local_url(&cmd_str).map(|(u, _)| u);
                    out.push(TargetSpec {
                        id: format!("npm:{name}"),
                        label: format!("npm run {name}"),
                        kind: "npm".to_string(),
                        program: npm_program(),
                        script_rel: None,
                        npm_script: Some(name.clone()),
                        default_args: Vec::new(),
                        default_url,
                        display_cmd: format!("npm run {name}  ({cmd_str})"),
                        source: "package.json".to_string(),
                    });
                }
            }
        }
    }

    out
}

fn scan_server_scripts(
    root: &Path,
    dir: &Path,
    depth: usize,
    max_depth: usize,
    out: &mut Vec<String>,
) {
    if out.len() >= 12 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if depth < max_depth && !should_skip_dir(&file_name) {
                scan_server_scripts(root, &path, depth + 1, max_depth, out);
            }
        } else if path.is_file() && is_server_script_name(&file_name) {
            if let Ok(rel) = path.strip_prefix(root) {
                let norm = rel.to_string_lossy().replace('\\', "/");
                out.push(norm);
            }
        }
    }
}

/// Peek at the first ~8 KB of a Node server script to infer default port & route hint.
fn inspect_server_script(path: &Path) -> (Vec<String>, Option<String>) {
    let Ok(bytes) = fs::read(path) else {
        return (Vec::new(), None);
    };
    let slice = if bytes.len() > 8192 {
        &bytes[..8192]
    } else {
        &bytes[..]
    };
    let text = String::from_utf8_lossy(slice);
    let mut default_args = Vec::new();
    let mut detected_port: Option<u16> = None;

    let mut url_hint: Option<String> = None;
    if let Some((url, port)) = extract_local_url(&text) {
        if let Some(p) = port {
            detected_port = Some(p);
        }
        url_hint = Some(url);
    }

    // Look for common port fallback literals like `PORT || 4173`, `argv[2] ?? 4173`, `|| 3000`.
    if detected_port.is_none() {
        let known_ports = [4173u16, 5173, 3000, 8080, 8000, 4000, 4321, 5000, 8787];
        for p in known_ports {
            let needle = p.to_string();
            if text.contains(&needle) {
                detected_port = Some(p);
                break;
            }
        }
    }

    // If the script references process.argv[2] and we found a port, pass it explicitly as default.
    if text.contains("argv[2]") {
        if let Some(p) = detected_port {
            default_args.push(p.to_string());
        }
    }

    // Look for a route hint like "/studio/" in the script.
    let route = if text.contains("/studio/") {
        "/studio/"
    } else if text.contains("/studio") {
        "/studio"
    } else {
        "/"
    };

    let url = match url_hint {
        Some(u) if !url_is_root(&u) || route == "/" => Some(u),
        Some(_) | None => detected_port.map(|p| format!("http://127.0.0.1:{p}{route}")),
    };
    (default_args, url)
}

fn url_is_root(url: &str) -> bool {
    if let Some(pos) = url.find("://") {
        let after = &url[pos + 3..];
        return match after.find('/') {
            None => true,
            Some(i) => after[i..] == *"/",
        };
    }
    true
}

fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() {
                        break;
                    }
                }
                continue;
            }
        }
        out.push(ch);
    }
    out
}

fn extract_local_url(text: &str) -> Option<(String, Option<u16>)> {
    let prefixes = [
        "http://127.0.0.1:",
        "http://localhost:",
        "http://0.0.0.0:",
        "http://[::1]:",
    ];
    for prefix in prefixes {
        if let Some(idx) = text.find(prefix) {
            let start = idx;
            let end = text[start..]
                .find(|c: char| {
                    c.is_whitespace()
                        || matches!(c, '"' | '\'' | ',' | ')' | '>' | ']' | '`' | '}' | ';')
                })
                .map(|off| start + off)
                .unwrap_or(text.len());
            let raw = text[start..end].trim_end_matches('.');
            let normalized = if raw.starts_with("http://0.0.0.0:") {
                raw.replacen("http://0.0.0.0:", "http://127.0.0.1:", 1)
            } else {
                raw.to_string()
            };
            let after_prefix = &raw[prefix.len()..];
            let port_digits: String = after_prefix
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect();
            let port = port_digits.parse::<u16>().ok();
            if port.is_some() {
                return Some((normalized, port));
            }
        }
    }
    None
}
