use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::UNIX_EPOCH;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn run_git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd
        .output()
        .map_err(|e| format!("failed to run git: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(stderr.trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn try_git(cwd: &Path, args: &[&str]) -> String {
    run_git(cwd, args).unwrap_or_default()
}

pub fn normalize_path_str(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
    }
    #[cfg(not(target_os = "windows"))]
    {
        s
    }
}

pub fn default_workspace_root() -> PathBuf {
    if let Ok(env_root) = std::env::var("GITWAVE_ROOT") {
        let p = PathBuf::from(env_root);
        if p.exists() {
            return p;
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        // If launched inside a repo folder (e.g. Documents/GitWave), mount its parent
        // when the parent holds sibling repositories.
        if cwd.join(".git").exists() {
            if let Some(parent) = cwd.parent() {
                if parent.exists() {
                    return parent.to_path_buf();
                }
            }
            return cwd;
        }
        // When launched from src-tauri during `tauri dev`
        if cwd.file_name().and_then(|n| n.to_str()) == Some("src-tauri") {
            if let Some(repo) = cwd.parent() {
                if let Some(parent) = repo.parent() {
                    if parent.exists() {
                        return parent.to_path_buf();
                    }
                }
                return repo.to_path_buf();
            }
        }
    }
    #[cfg(target_os = "windows")]
    let home = std::env::var_os("USERPROFILE").map(PathBuf::from);
    #[cfg(not(target_os = "windows"))]
    let home = std::env::var_os("HOME").map(PathBuf::from);

    if let Some(h) = home {
        let docs = h.join("Documents");
        if docs.exists() {
            return docs;
        }
        return h;
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

pub fn repo_fingerprint(repo_path: &Path) -> String {
    let git_dir = repo_path.join(".git");
    let head = fs::read_to_string(git_dir.join("HEAD"))
        .unwrap_or_default()
        .trim()
        .to_string();
    let tip = if let Some(rel) = head.strip_prefix("ref: ") {
        fs::read_to_string(git_dir.join(rel.trim()))
            .unwrap_or_default()
            .trim()
            .to_string()
    } else {
        head.clone()
    };
    let idx_mtime = fs::metadata(git_dir.join("index"))
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{head}|{tip}|{idx_mtime}")
}

fn read_origin_url_fast(repo_path: &Path) -> Option<String> {
    let cfg = fs::read_to_string(repo_path.join(".git").join("config")).ok()?;
    let mut in_origin = false;
    for line in cfg.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_origin = trimmed.eq_ignore_ascii_case("[remote \"origin\"]");
            continue;
        }
        if in_origin {
            if let Some(rest) = trimmed.strip_prefix("url") {
                if let Some(eq) = rest.find('=') {
                    let raw = rest[eq + 1..].trim();
                    if !raw.is_empty() {
                        // Strip embedded credentials if any
                        let cleaned = if let Some(scheme_pos) = raw.find("://") {
                            let after = &raw[scheme_pos + 3..];
                            if let Some(at_pos) = after.find('@') {
                                let slash_pos = after.find('/').unwrap_or(after.len());
                                if at_pos < slash_pos {
                                    format!("{}://{}", &raw[..scheme_pos], &after[at_pos + 1..])
                                } else {
                                    raw.to_string()
                                }
                            } else {
                                raw.to_string()
                            }
                        } else {
                            raw.to_string()
                        };
                        return Some(cleaned);
                    }
                }
            }
        }
    }
    None
}

fn quick_repo_summary(dir: &Path) -> Option<Value> {
    let out = run_git(dir, &["status", "--porcelain=v2", "--branch"]).ok()?;
    let mut head_ref = "(detached)".to_string();
    let mut unborn = false;
    let mut upstream: Option<String> = None;
    let mut ahead: u64 = 0;
    let mut behind: u64 = 0;
    let mut dirty_count: u64 = 0;
    let mut conflicted: u64 = 0;

    for line in out.lines() {
        if line.starts_with("# branch.oid (initial)") {
            unborn = true;
        } else if let Some(h) = line.strip_prefix("# branch.head ") {
            let trimmed = h.trim();
            if !trimmed.is_empty() {
                head_ref = trimmed.to_string();
            }
        } else if let Some(u) = line.strip_prefix("# branch.upstream ") {
            let trimmed = u.trim();
            if !trimmed.is_empty() {
                upstream = Some(trimmed.to_string());
            }
        } else if let Some(ab) = line.strip_prefix("# branch.ab ") {
            for part in ab.split_whitespace() {
                if let Some(a) = part.strip_prefix('+') {
                    ahead = a.parse().unwrap_or(0);
                } else if let Some(b) = part.strip_prefix('-') {
                    behind = b.parse().unwrap_or(0);
                }
            }
        } else if line.starts_with("u ") {
            conflicted += 1;
            dirty_count += 1;
        } else if line.starts_with("1 ") || line.starts_with("2 ") || line.starts_with("? ") {
            dirty_count += 1;
        }
    }

    let sync_state = if unborn {
        "empty"
    } else if conflicted > 0 {
        "conflict"
    } else if dirty_count > 0 && (ahead > 0 || behind > 0) {
        "dirty+diverged"
    } else if dirty_count > 0 {
        "dirty"
    } else if ahead > 0 && behind > 0 {
        "diverged"
    } else if ahead > 0 {
        "ahead"
    } else if behind > 0 {
        "behind"
    } else if upstream.is_none() {
        "local-only"
    } else {
        "synced"
    };

    let repo_name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("repo")
        .to_string();

    Some(json!({
        "repoPath": normalize_path_str(dir),
        "repoName": repo_name,
        "headRef": head_ref,
        "syncState": sync_state,
        "unborn": unborn,
        "summary": {
            "dirtyCount": dirty_count,
            "totalAhead": ahead,
            "totalBehind": behind,
            "unpushedBranches": if upstream.is_none() || ahead > 0 { 1 } else { 0 },
            "remoteOnlyCount": 0
        }
    }))
}

pub fn discover_repos(root_path: &Path) -> Vec<Value> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    let mut add_if_repo = |p: PathBuf| {
        if !p.join(".git").exists() {
            return;
        }
        let abs = fs::canonicalize(&p).unwrap_or(p);
        let key = normalize_path_str(&abs).to_lowercase();
        if seen.insert(key) {
            candidates.push(abs);
        }
    };

    add_if_repo(root_path.to_path_buf());
    if let Ok(entries) = fs::read_dir(root_path) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.starts_with('.') || name == "node_modules" || name == "target" {
                    continue;
                }
            }
            add_if_repo(path);
        }
    }

    let mut repos: Vec<Value> = std::thread::scope(|s| {
        let handles: Vec<_> = candidates
            .iter()
            .map(|dir| s.spawn(move || quick_repo_summary(dir)))
            .collect();
        handles
            .into_iter()
            .filter_map(|h| h.join().ok().flatten())
            .collect()
    });

    repos.sort_by(|a, b| {
        let an = a["repoName"].as_str().unwrap_or("").to_lowercase();
        let bn = b["repoName"].as_str().unwrap_or("").to_lowercase();
        an.cmp(&bn)
    });
    repos
}

fn parse_patch_by_file(raw: &str) -> HashMap<String, (String, String)> {
    let mut map = HashMap::new();
    if raw.is_empty() {
        return map;
    }
    let normalized = raw.replace("\r\n", "\n");
    let mut chunks = normalized.split("\ndiff --git ");
    let first = chunks.next().unwrap_or("");
    let mut all_chunks: Vec<String> = Vec::new();
    if let Some(rest) = first.strip_prefix("diff --git ") {
        all_chunks.push(rest.to_string());
    }
    for c in chunks {
        all_chunks.push(c.to_string());
    }

    for chunk in all_chunks {
        let first_line = chunk.lines().next().unwrap_or("");
        let path = if let Some(pos) = first_line.find(" b/") {
            first_line[pos + 3..].trim().to_string()
        } else {
            first_line.trim().to_string()
        };
        let full = format!("diff --git {}", chunk.trim_end());
        let status = if full.contains("\nnew file mode ") {
            "added"
        } else if full.contains("\ndeleted file mode ") {
            "deleted"
        } else if full.contains("\nrename from ") {
            "renamed"
        } else {
            "modified"
        };
        let truncated: String = full.chars().take(32768).collect();
        map.insert(path, (status.to_string(), truncated));
    }
    map
}

fn parse_numstat(raw: &str) -> HashMap<String, (u64, u64)> {
    let mut map = HashMap::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.split('\t').collect();
        if parts.len() < 3 {
            continue;
        }
        let ins: u64 = parts[0].parse().unwrap_or(0);
        let del: u64 = parts[1].parse().unwrap_or(0);
        let path = parts[2..].join("\t");
        let entry = map.entry(path).or_insert((0, 0));
        entry.0 += ins;
        entry.1 += del;
    }
    map
}

fn untracked_preview(repo_path: &Path, rel_path: &str) -> (u64, String) {
    let full = repo_path.join(rel_path);
    let Ok(meta) = fs::metadata(&full) else {
        return (0, String::new());
    };
    if !meta.is_file() {
        return (0, String::new());
    }
    if meta.len() > 40_000 {
        return (
            0,
            format!(
                "diff --git a/{rel_path} b/{rel_path}\nnew file (untracked · {:.1} KB — preview skipped)",
                meta.len() as f64 / 1024.0
            ),
        );
    }
    let Ok(buf) = fs::read(&full) else {
        return (0, String::new());
    };
    if buf.iter().take(4096).any(|&b| b == 0) {
        return (
            0,
            format!(
                "diff --git a/{rel_path} b/{rel_path}\nnew binary file (untracked · {:.1} KB)",
                meta.len() as f64 / 1024.0
            ),
        );
    }
    let text = String::from_utf8_lossy(&buf).replace("\r\n", "\n");
    let lines: Vec<&str> = text.split('\n').collect();
    let shown: Vec<String> = lines.iter().take(260).map(|l| format!("+{l}")).collect();
    let patch = format!(
        "diff --git a/{rel_path} b/{rel_path}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel_path}\n@@ -0,0 +1,{} @@\n{}",
        shown.len(),
        shown.join("\n")
    );
    (lines.len() as u64, patch.chars().take(32768).collect())
}

fn build_repo_tree(tracked: &[String], dirty_paths: &HashSet<String>) -> Value {
    let mut all_paths: BTreeSet<String> = BTreeSet::new();
    for p in tracked {
        let clean = p.replace('\\', "/").trim().to_string();
        if !clean.is_empty() {
            all_paths.insert(clean);
        }
    }
    for p in dirty_paths {
        if !p.is_empty() {
            all_paths.insert(p.clone());
        }
    }

    let mut folder_map: BTreeMap<String, (usize, usize, Vec<String>)> = BTreeMap::new();
    let mut root_files: Vec<Value> = Vec::new();
    let mut all_list: Vec<String> = Vec::new();

    for p in &all_paths {
        all_list.push(p.clone());
        let is_dirty = dirty_paths.contains(p);
        if let Some(slash) = p.find('/') {
            let dir = format!("{}/", &p[..slash]);
            let rec = folder_map.entry(dir).or_insert((0, 0, Vec::new()));
            rec.0 += 1;
            if is_dirty {
                rec.1 += 1;
            }
            if rec.2.len() < 6 {
                rec.2.push(p.clone());
            }
        } else if root_files.len() < 48 {
            root_files.push(json!({
                "name": p,
                "path": p,
                "dirty": is_dirty
            }));
        }
    }

    let mut folders: Vec<(String, usize, usize, Vec<String>)> = folder_map
        .into_iter()
        .map(|(name, (fc, dc, samples))| (name, fc, dc, samples))
        .collect();
    folders.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let folders_json: Vec<Value> = folders
        .into_iter()
        .take(32)
        .map(|(name, fc, dc, samples)| {
            json!({
                "name": name,
                "path": name,
                "fileCount": fc,
                "dirtyCount": dc,
                "sampleFiles": samples
            })
        })
        .collect();

    json!({
        "totalFiles": all_paths.len(),
        "folders": folders_json,
        "rootFiles": root_files,
        "allFiles": all_list.into_iter().take(600).collect::<Vec<_>>()
    })
}

fn to_utc_iso_basic(iso: &str) -> String {
    // Git `--date=iso-strict` produces e.g. `2026-11-24T19:33:00-05:00` or `...Z`.
    // Keep valid ISO-8601 strict strings directly (JS Date.parse handles offsets cleanly).
    let trimmed = iso.trim();
    if trimmed.is_empty() {
        "2026-01-01T00:00:00Z".to_string()
    } else {
        trimmed.to_string()
    }
}

fn is_agent_author(name: &str) -> bool {
    let lower = name.to_lowercase();
    ["bot", "agent", "claude", "gemini", "copilot", "codex", "antigravity"]
        .iter()
        .any(|kw| lower.contains(kw))
}

struct DirtyItem {
    code: String,
    state: String,
    path: String,
}

struct BranchMeta {
    name: String,
    tip: String,
    date: String,
}

struct CommitRec {
    sha: String,
    parents: Vec<String>,
    time: String,
    author_name: String,
    is_agent: bool,
    subject: String,
    insertions: u64,
    deletions: u64,
    files: u64,
    refs: Vec<String>,
    merge: bool,
    file_stats: Vec<(String, u64, u64)>,
    changes: Option<Vec<Value>>,
}

pub fn load_repo_snapshot(repo_path: &Path) -> Result<Value, String> {
    let top_level = if repo_path.join(".git").exists() {
        fs::canonicalize(repo_path).unwrap_or_else(|_| repo_path.to_path_buf())
    } else {
        let top = run_git(repo_path, &["rev-parse", "--show-toplevel"])?;
        let p = PathBuf::from(top.trim());
        fs::canonicalize(&p).unwrap_or(p)
    };

    let repo_name = top_level
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("local-repo")
        .to_string();
    let repo_id: String = repo_name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_string();
    let repo_id = if repo_id.is_empty() { "local-repo".to_string() } else { repo_id };
    let remote_url = read_origin_url_fast(&top_level);

    /* Phase 1: 3 parallel git commands */
    let (status_out, refs_out, ls_files_out) = std::thread::scope(|s| {
        let h1 = s.spawn(|| try_git(&top_level, &["status", "--porcelain=v2", "--branch"]));
        let h2 = s.spawn(|| {
            try_git(
                &top_level,
                &[
                    "for-each-ref",
                    "--format=%(refname)\t%(refname:short)\t%(objectname)\t%(*objectname)\t%(committerdate:iso-strict)\t%(creatordate:iso-strict)\t%(upstream:short)\t%(upstream:track,nobracket)",
                    "refs/heads",
                    "refs/remotes/origin",
                    "refs/tags",
                ],
            )
        });
        let h3 = s.spawn(|| try_git(&top_level, &["ls-files"]));
        (
            h1.join().unwrap_or_default(),
            h2.join().unwrap_or_default(),
            h3.join().unwrap_or_default(),
        )
    });

    let mut head_ref = "(detached)".to_string();
    let mut staged: u64 = 0;
    let mut modified: u64 = 0;
    let mut untracked: u64 = 0;
    let mut conflicted: u64 = 0;
    let mut dirty_items: Vec<DirtyItem> = Vec::new();

    for line in status_out.lines() {
        if let Some(h) = line.strip_prefix("# branch.head ") {
            if !h.trim().is_empty() {
                head_ref = h.trim().to_string();
            }
        } else if let Some(path) = line.strip_prefix("? ") {
            untracked += 1;
            dirty_items.push(DirtyItem {
                code: "?".to_string(),
                state: "untracked".to_string(),
                path: path.trim().replace('\\', "/"),
            });
        } else if line.starts_with("u ") {
            conflicted += 1;
            let parts: Vec<&str> = line.split(' ').collect();
            let path = if parts.len() > 10 { parts[10..].join(" ") } else { String::new() };
            dirty_items.push(DirtyItem {
                code: "!".to_string(),
                state: "conflicted".to_string(),
                path: path.replace('\\', "/"),
            });
        } else if line.starts_with("1 ") || line.starts_with("2 ") {
            let parts: Vec<&str> = line.split(' ').collect();
            let xy = parts.get(1).copied().unwrap_or("..");
            let bytes = xy.as_bytes();
            let x = bytes.first().copied().unwrap_or(b'.') as char;
            let y = bytes.get(1).copied().unwrap_or(b'.') as char;
            let x_dirty = x != '.' && x != ' ';
            let y_dirty = y != '.' && y != ' ';
            if x_dirty {
                staged += 1;
            }
            if y_dirty {
                modified += 1;
            }
            let file_path = if line.starts_with("2 ") {
                let first_tab = line.split('\t').next().unwrap_or("");
                let cols: Vec<&str> = first_tab.split(' ').collect();
                if cols.len() > 9 { cols[9..].join(" ") } else { String::new() }
            } else if parts.len() > 8 {
                parts[8..].join(" ")
            } else {
                String::new()
            };
            let code = format!(
                "{}{}",
                if x_dirty { x.to_string() } else { String::new() },
                if y_dirty { y.to_string() } else { String::new() }
            );
            let state = if x_dirty && y_dirty {
                "staged+modified"
            } else if x_dirty {
                "staged"
            } else {
                "modified"
            };
            dirty_items.push(DirtyItem {
                code: if code.is_empty() { "M".to_string() } else { code },
                state: state.to_string(),
                path: file_path.replace('\\', "/"),
            });
        }
    }

    let mut branch_entries: Vec<BranchMeta> = Vec::new();
    let mut sync_branches: Vec<Value> = Vec::new();
    let mut local_names: HashSet<String> = HashSet::new();
    let mut remote_names: Vec<String> = Vec::new();
    let mut raw_tags: Vec<(String, String, String)> = Vec::new();
    let mut total_ahead: u64 = 0;
    let mut total_behind: u64 = 0;
    let mut unpushed_branches: u64 = 0;

    for line in refs_out.lines() {
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 6 {
            continue;
        }
        let full_ref = cols[0];
        let short_ref = cols[1];
        let obj_sha = cols[2];
        let deref_sha = cols[3];
        let commit_date = cols[4];
        let creator_date = cols[5];
        let upstream = cols.get(6).copied().unwrap_or("");
        let track = cols.get(7).copied().unwrap_or("");

        if full_ref.starts_with("refs/heads/") {
            local_names.insert(short_ref.to_string());
            if branch_entries.len() < 32 {
                branch_entries.push(BranchMeta {
                    name: short_ref.to_string(),
                    tip: obj_sha.to_string(),
                    date: commit_date.to_string(),
                });
            }
            let mut ahead: u64 = 0;
            let mut behind: u64 = 0;
            for part in track.split(',') {
                let pt = part.trim();
                if let Some(a) = pt.strip_prefix("ahead ") {
                    ahead = a.trim().parse().unwrap_or(0);
                } else if let Some(b) = pt.strip_prefix("behind ") {
                    behind = b.trim().parse().unwrap_or(0);
                }
            }
            let gone = track.contains("gone");
            let local_only = upstream.is_empty() || gone;
            total_ahead += ahead;
            total_behind += behind;
            if local_only || ahead > 0 {
                unpushed_branches += 1;
            }
            sync_branches.push(json!({
                "name": short_ref,
                "current": short_ref == head_ref,
                "tip": obj_sha,
                "upstream": if upstream.is_empty() { Value::Null } else { json!(upstream) },
                "ahead": ahead,
                "behind": behind,
                "gone": gone,
                "localOnly": local_only
            }));
        } else if full_ref.starts_with("refs/remotes/origin/")
            && short_ref != "origin/HEAD"
            && short_ref != "origin"
        {
            if let Some(stripped) = short_ref.strip_prefix("origin/") {
                remote_names.push(stripped.to_string());
            }
        } else if full_ref.starts_with("refs/tags/") {
            let target_sha = if !deref_sha.is_empty() { deref_sha } else { obj_sha };
            raw_tags.push((
                short_ref.to_string(),
                target_sha.to_string(),
                creator_date.to_string(),
            ));
        }
    }

    let remote_only: Vec<String> = remote_names
        .into_iter()
        .filter(|r| !local_names.contains(r))
        .collect();
    let tracked_list: Vec<String> = ls_files_out
        .lines()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let dirty_path_set: HashSet<String> = dirty_items.iter().map(|d| d.path.clone()).collect();
    let tree = build_repo_tree(&tracked_list, &dirty_path_set);
    let dirty_count = dirty_items.len() as u64;

    let sync_state = if branch_entries.is_empty() {
        "empty"
    } else if conflicted > 0 {
        "conflict"
    } else if dirty_count > 0 && (total_ahead > 0 || total_behind > 0) {
        "dirty+diverged"
    } else if dirty_count > 0 {
        "dirty"
    } else if total_ahead > 0 && total_behind > 0 {
        "diverged"
    } else if total_ahead > 0 {
        "ahead"
    } else if total_behind > 0 {
        "behind"
    } else if remote_url.is_none() {
        "local-only"
    } else {
        "synced"
    };

    let files_json: Vec<Value> = dirty_items
        .iter()
        .take(80)
        .map(|f| json!({ "code": f.code, "state": f.state, "path": f.path }))
        .collect();

    if branch_entries.is_empty() {
        return Ok(json!({
            "unborn": true,
            "doc": Value::Null,
            "sync": {
                "repoPath": normalize_path_str(&top_level),
                "repoName": repo_name,
                "headRef": head_ref,
                "remoteUrl": remote_url,
                "syncState": sync_state,
                "unborn": true,
                "tree": tree,
                "workingTree": {
                    "clean": dirty_count == 0,
                    "dirtyCount": dirty_count,
                    "staged": staged,
                    "modified": modified,
                    "untracked": untracked,
                    "conflicted": conflicted,
                    "files": files_json
                },
                "branches": [],
                "remoteOnlyBranches": remote_only,
                "summary": {
                    "dirtyCount": dirty_count,
                    "totalAhead": 0,
                    "totalBehind": 0,
                    "unpushedBranches": 0,
                    "remoteOnlyCount": remote_only.len()
                }
            }
        }));
    }

    let trunk_idx = branch_entries
        .iter()
        .position(|b| b.name == "main")
        .or_else(|| branch_entries.iter().position(|b| b.name == "master"))
        .or_else(|| branch_entries.iter().position(|b| b.name == head_ref))
        .unwrap_or(0);
    let trunk_name = branch_entries[trunk_idx].name.clone();
    let trunk_tip = branch_entries[trunk_idx].tip.clone();

    /* Phase 2: Parallel git log across branches + working-tree diffs ONLY if dirty */
    let (log_outputs, wt_diffs) = std::thread::scope(|s| {
        let log_handles: Vec<_> = branch_entries
            .iter()
            .map(|b| {
                let bname = b.name.clone();
                let tl = top_level.clone();
                s.spawn(move || {
                    let out = try_git(
                        &tl,
                        &[
                            "log",
                            &bname,
                            "-n",
                            "200",
                            "--date=iso-strict",
                            "--numstat",
                            "--format=COMMIT\x1f%H\x1f%P\x1f%aI\x1f%an\x1f%s",
                        ],
                    );
                    (bname, out)
                })
            })
            .collect();

        let wt_handle = if dirty_count > 0 {
            let tl = top_level.clone();
            Some(s.spawn(move || {
                std::thread::scope(|inner| {
                    let h1 = inner.spawn(|| try_git(&tl, &["diff", "--unified=3", "--no-color"]));
                    let h2 = inner.spawn(|| try_git(&tl, &["diff", "--cached", "--unified=3", "--no-color"]));
                    let h3 = inner.spawn(|| try_git(&tl, &["diff", "--numstat"]));
                    let h4 = inner.spawn(|| try_git(&tl, &["diff", "--cached", "--numstat"]));
                    (
                        h1.join().unwrap_or_default(),
                        h2.join().unwrap_or_default(),
                        h3.join().unwrap_or_default(),
                        h4.join().unwrap_or_default(),
                    )
                })
            }))
        } else {
            None
        };

        let logs: Vec<(String, String)> = log_handles
            .into_iter()
            .filter_map(|h| h.join().ok())
            .collect();
        let wt = wt_handle.and_then(|h| h.join().ok());
        (logs, wt)
    });

    let mut commit_map: HashMap<String, CommitRec> = HashMap::new();
    let mut ref_shas: HashMap<String, Vec<String>> = HashMap::new();

    for (branch_name, out) in log_outputs {
        let mut shas_here: Vec<String> = Vec::new();
        for block in out.split("COMMIT\x1f").skip(1) {
            let mut lines = block.lines();
            let Some(header) = lines.next() else { continue };
            let cols: Vec<&str> = header.split('\x1f').collect();
            if cols.len() < 5 {
                continue;
            }
            let sha = cols[0].trim();
            if sha.len() != 40 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
                continue;
            }
            let sha_lower = sha.to_lowercase();
            shas_here.push(sha_lower.clone());

            if let Some(existing) = commit_map.get_mut(&sha_lower) {
                if !existing.refs.contains(&branch_name) {
                    existing.refs.push(branch_name.clone());
                }
                continue;
            }

            let parents: Vec<String> = cols[1]
                .split_whitespace()
                .map(|p| p.to_lowercase())
                .collect();
            let iso_time = to_utc_iso_basic(cols[2]);
            let author_name = if cols[3].trim().is_empty() {
                "Unknown".to_string()
            } else {
                cols[3].trim().to_string()
            };
            let subject = if cols[4].trim().is_empty() {
                "(no subject)".to_string()
            } else {
                cols[4].trim().to_string()
            };

            let mut ins_total: u64 = 0;
            let mut del_total: u64 = 0;
            let mut files_count: u64 = 0;
            let mut file_stats: Vec<(String, u64, u64)> = Vec::new();

            for l in lines {
                let lt = l.trim();
                if lt.is_empty() {
                    continue;
                }
                let parts: Vec<&str> = lt.split('\t').collect();
                if parts.len() < 3 {
                    continue;
                }
                let ins: u64 = parts[0].parse().unwrap_or(0);
                let del: u64 = parts[1].parse().unwrap_or(0);
                let fpath = parts[2..].join("\t").replace('\\', "/");
                ins_total += ins;
                del_total += del;
                files_count += 1;
                file_stats.push((fpath, ins, del));
            }

            let merge = parents.len() > 1;
            let is_agent = is_agent_author(&author_name);
            commit_map.insert(
                sha_lower.clone(),
                CommitRec {
                    sha: sha_lower,
                    parents,
                    time: iso_time,
                    author_name,
                    is_agent,
                    subject,
                    insertions: ins_total,
                    deletions: del_total,
                    files: files_count,
                    refs: vec![branch_name.clone()],
                    merge,
                    file_stats,
                    changes: None,
                },
            );
        }
        ref_shas.insert(branch_name, shas_here);
    }

    let valid_shas: HashSet<String> = commit_map.keys().cloned().collect();
    let mut commits: Vec<CommitRec> = commit_map.into_values().collect();
    commits.sort_by(|a, b| a.time.cmp(&b.time).then_with(|| a.sha.cmp(&b.sha)));

    for c in &mut commits {
        c.parents.retain(|p| valid_shas.contains(p));
    }

    /* Phase 3: Batched patches for newest 16 non-merge commits + merge-base checks */
    let patch_shas: Vec<String> = commits
        .iter()
        .filter(|c| !c.merge && !c.file_stats.is_empty())
        .rev()
        .take(16)
        .map(|c| c.sha.clone())
        .collect();

    let (raw_patches, merged_branches) = std::thread::scope(|s| {
        let patch_h = if !patch_shas.is_empty() {
            let tl = top_level.clone();
            let shas = patch_shas.clone();
            Some(s.spawn(move || {
                let mut args: Vec<&str> = vec![
                    "show",
                    "--format=PATCHSHA\x1f%H",
                    "--patch",
                    "--unified=3",
                    "--no-color",
                ];
                for sha in &shas {
                    args.push(sha.as_str());
                }
                try_git(&tl, &args)
            }))
        } else {
            None
        };

        let anc_handles: Vec<_> = branch_entries
            .iter()
            .filter(|b| b.name != trunk_name && b.tip != trunk_tip && valid_shas.contains(&b.tip))
            .map(|b| {
                let tl = top_level.clone();
                let bname = b.name.clone();
                let btip = b.tip.clone();
                let ttip = trunk_tip.clone();
                s.spawn(move || {
                    let ok = run_git(&tl, &["merge-base", "--is-ancestor", &btip, &ttip]).is_ok();
                    (bname, ok)
                })
            })
            .collect();

        let patches = patch_h.and_then(|h| h.join().ok()).unwrap_or_default();
        let merged: HashSet<String> = anc_handles
            .into_iter()
            .filter_map(|h| h.join().ok())
            .filter(|(_, ok)| *ok)
            .map(|(n, _)| n)
            .collect();
        (patches, merged)
    });

    if !raw_patches.is_empty() {
        let mut by_sha: HashMap<String, HashMap<String, (String, String)>> = HashMap::new();
        for sec in raw_patches.split("PATCHSHA\x1f").skip(1) {
            if let Some(nl) = sec.find('\n') {
                let sha = sec[..nl].trim().to_lowercase();
                let body = &sec[nl + 1..];
                if !sha.is_empty() {
                    by_sha.insert(sha, parse_patch_by_file(body));
                }
            }
        }
        for c in &mut commits {
            if let Some(pmap) = by_sha.get(&c.sha) {
                let ch: Vec<Value> = c
                    .file_stats
                    .iter()
                    .take(60)
                    .map(|(fpath, ins, del)| {
                        if let Some((st, patch)) = pmap.get(fpath) {
                            json!({
                                "path": fpath,
                                "status": st,
                                "insertions": ins,
                                "deletions": del,
                                "patch": patch
                            })
                        } else {
                            json!({
                                "path": fpath,
                                "status": "modified",
                                "insertions": ins,
                                "deletions": del
                            })
                        }
                    })
                    .collect();
                c.changes = Some(ch);
            }
        }
    }

    let time_by_sha: HashMap<String, String> = commits
        .iter()
        .map(|c| (c.sha.clone(), c.time.clone()))
        .collect();

    let mut refs_json: Vec<Value> = Vec::new();
    let mut color_idx: usize = 0;
    for b in &branch_entries {
        let Some(shas) = ref_shas.get(&b.name) else { continue };
        if shas.is_empty() || !valid_shas.contains(&b.tip) {
            continue;
        }
        let is_trunk = b.name == trunk_name;
        let created_at = shas
            .last()
            .and_then(|s| time_by_sha.get(s))
            .cloned()
            .unwrap_or_else(|| to_utc_iso_basic(&b.date));
        let pr = if !is_trunk && !merged_branches.contains(&b.name) && b.tip != trunk_tip {
            let lower = b.name.to_lowercase();
            let is_draft =
                lower.starts_with("wip/") || lower.starts_with("draft/") || lower.starts_with("agent/");
            json!({
                "number": refs_json.len() + 1,
                "title": format!("{} (local unmerged branch)", b.name),
                "state": if is_draft { "draft" } else { "open" },
                "review": "none",
                "checks": "none",
                "conflicts": false,
                "draft": is_draft,
                "mergedAt": Value::Null
            })
        } else {
            Value::Null
        };
        let color_key = if is_trunk {
            0
        } else {
            let k = (color_idx % 5) + 1;
            color_idx += 1;
            k
        };
        refs_json.push(json!({
            "id": b.name,
            "name": b.name,
            "kind": if is_trunk { "trunk" } else { "branch" },
            "base": if is_trunk { Value::Null } else { json!(trunk_name) },
            "tip": b.tip,
            "createdAt": created_at,
            "mergedAt": Value::Null,
            "colorKey": color_key,
            "pr": pr
        }));
    }

    let mut tags_json: Vec<Value> = Vec::new();
    for (tname, tsha, tdate) in raw_tags {
        let tsha_low = tsha.to_lowercase();
        if tname.is_empty() || !valid_shas.contains(&tsha_low) {
            continue;
        }
        let ttime = if !tdate.is_empty() {
            to_utc_iso_basic(&tdate)
        } else {
            time_by_sha
                .get(&tsha_low)
                .cloned()
                .unwrap_or_else(|| "2026-01-01T00:00:00Z".to_string())
        };
        tags_json.push(json!({
            "name": tname,
            "sha": tsha_low,
            "time": ttime
        }));
    }

    let mut churns: Vec<u64> = commits.iter().map(|c| c.insertions + c.deletions).collect();
    churns.sort_unstable();
    let p90 = if churns.is_empty() {
        250
    } else {
        churns[((churns.len() - 1) * 9) / 10]
    };
    let churn_ceiling = std::cmp::max(100, p90.saturating_mul(2));
    let from_iso = commits
        .first()
        .map(|c| c.time.clone())
        .unwrap_or_else(|| "2026-01-01T00:00:00Z".to_string());
    let to_iso = commits
        .last()
        .map(|c| c.time.clone())
        .unwrap_or_else(|| from_iso.clone());

    let commits_json: Vec<Value> = commits
        .into_iter()
        .map(|c| {
            let paths: Vec<String> = c.file_stats.iter().take(100).map(|(p, _, _)| p.clone()).collect();
            let mut obj = json!({
                "sha": c.sha,
                "parents": c.parents,
                "time": c.time,
                "author": {
                    "name": c.author_name,
                    "kind": if c.is_agent { "agent" } else { "human" }
                },
                "agent": if c.is_agent {
                    json!({ "runtime": "git", "model": c.author_name })
                } else {
                    Value::Null
                },
                "subject": c.subject,
                "insertions": c.insertions,
                "deletions": c.deletions,
                "files": c.files,
                "refs": c.refs,
                "merge": c.merge
            });
            if !paths.is_empty() {
                obj["paths"] = json!(paths);
            }
            if let Some(ch) = c.changes {
                obj["changes"] = json!(ch);
            }
            obj
        })
        .collect();

    let working_changes: Option<Vec<Value>> = wt_diffs.map(|(u_diff_raw, s_diff_raw, u_stat_raw, s_stat_raw)| {
        let u_diff = parse_patch_by_file(&u_diff_raw);
        let s_diff = parse_patch_by_file(&s_diff_raw);
        let u_stat = parse_numstat(&u_stat_raw);
        let s_stat = parse_numstat(&s_stat_raw);

        dirty_items
            .iter()
            .take(60)
            .map(|f| {
                if f.state == "untracked" {
                    let (ins, patch) = untracked_preview(&top_level, &f.path);
                    let mut v = json!({
                        "path": f.path,
                        "status": "added",
                        "state": f.state,
                        "insertions": ins,
                        "deletions": 0
                    });
                    if !patch.is_empty() {
                        v["patch"] = json!(patch);
                    }
                    return v;
                }
                let (ui, ud) = u_stat.get(&f.path).copied().unwrap_or((0, 0));
                let (si, sd) = s_stat.get(&f.path).copied().unwrap_or((0, 0));
                let uh = u_diff.get(&f.path);
                let sh = s_diff.get(&f.path);
                let patch = match (sh, uh) {
                    (Some((_, sp)), Some((_, up))) => {
                        format!("# --- STAGED ---\n{sp}\n\n# --- UNSTAGED WORKING TREE ---\n{up}")
                    }
                    (None, Some((_, up))) => up.clone(),
                    (Some((_, sp)), None) => sp.clone(),
                    (None, None) => String::new(),
                };
                let status = uh
                    .map(|(s, _)| s.as_str())
                    .or_else(|| sh.map(|(s, _)| s.as_str()))
                    .unwrap_or_else(|| {
                        if f.code.contains('D') {
                            "deleted"
                        } else if f.code.contains('A') {
                            "added"
                        } else if f.code.contains('R') {
                            "renamed"
                        } else {
                            "modified"
                        }
                    });
                let mut v = json!({
                    "path": f.path,
                    "status": status,
                    "state": f.state,
                    "insertions": ui + si,
                    "deletions": ud + sd
                });
                if !patch.is_empty() {
                    v["patch"] = json!(patch.chars().take(32768).collect::<String>());
                }
                v
            })
            .collect()
    });

    let mut wt_obj = json!({
        "clean": dirty_count == 0,
        "dirtyCount": dirty_count,
        "staged": staged,
        "modified": modified,
        "untracked": untracked,
        "conflicted": conflicted,
        "files": files_json
    });
    if let Some(wc) = working_changes {
        wt_obj["changes"] = json!(wc);
    }

    Ok(json!({
        "unborn": false,
        "doc": {
            "schemaVersion": 1,
            "tool": "gitwave",
            "generatedBy": "gitwave-desktop",
            "repo": {
                "id": repo_id,
                "name": repo_name,
                "defaultRef": trunk_name,
                "snapshotAt": to_iso,
                "span": { "from": from_iso, "to": to_iso }
            },
            "refs": refs_json,
            "commits": commits_json,
            "tags": tags_json,
            "scale": {
                "churnCeiling": churn_ceiling,
                "levels": 16
            }
        },
        "sync": {
            "repoPath": normalize_path_str(&top_level),
            "repoName": repo_name,
            "headRef": head_ref,
            "remoteUrl": remote_url,
            "syncState": sync_state,
            "unborn": false,
            "tree": tree,
            "workingTree": wt_obj,
            "branches": sync_branches,
            "remoteOnlyBranches": remote_only,
            "summary": {
                "dirtyCount": dirty_count,
                "totalAhead": total_ahead,
                "totalBehind": total_behind,
                "unpushedBranches": unpushed_branches,
                "remoteOnlyCount": remote_only.len()
            }
        }
    }))
}

pub fn read_repo_file_safe(repo_path: &Path, rel_path: &str) -> Result<Value, String> {
    let clean = rel_path
        .replace('\\', "/")
        .trim_start_matches('/')
        .trim()
        .to_string();
    if clean.is_empty()
        || clean.contains("..")
        || clean == ".git"
        || clean.starts_with(".git/")
    {
        return Err("invalid or restricted file path".to_string());
    }

    let root = fs::canonicalize(repo_path).map_err(|e| format!("invalid repo root: {e}"))?;
    let candidate = root.join(&clean);
    let full = fs::canonicalize(&candidate).map_err(|_| format!("file not found: {clean}"))?;

    if !full.starts_with(&root) {
        return Err("path escapes repository root".to_string());
    }
    let meta = fs::metadata(&full).map_err(|e| format!("stat failed: {e}"))?;
    if !meta.is_file() {
        return Err(format!("not a regular file: {clean}"));
    }

    let buf = fs::read(&full).map_err(|e| format!("read failed: {e}"))?;
    let binary = buf.iter().take(4096).any(|&b| b == 0);
    if binary {
        return Ok(json!({
            "path": clean,
            "sizeBytes": meta.len(),
            "lineCount": 0,
            "binary": true,
            "truncated": false,
            "content": ""
        }));
    }

    const MAX_BYTES: usize = 128 * 1024;
    let truncated = buf.len() > MAX_BYTES;
    let slice = if truncated { &buf[..MAX_BYTES] } else { &buf[..] };
    let text = String::from_utf8_lossy(slice).replace("\r\n", "\n");
    let line_count = if text.is_empty() { 0 } else { text.split('\n').count() };

    Ok(json!({
        "path": clean,
        "sizeBytes": meta.len(),
        "lineCount": line_count,
        "binary": false,
        "truncated": truncated,
        "content": text
    }))
}

pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    let mut i = 0;
    while i < input.len() {
        let b0 = input[i] as u32;
        let b1 = if i + 1 < input.len() { input[i + 1] as u32 } else { 0 };
        let b2 = if i + 2 < input.len() { input[i + 2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if i + 1 < input.len() {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < input.len() {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

pub fn image_mime_for_path(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "ico" => Some("image/x-icon"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

pub fn read_asset_under_root(root_dir: &Path, rel_path: &str) -> Result<Value, String> {
    let clean = rel_path
        .replace('\\', "/")
        .trim_start_matches('/')
        .trim()
        .to_string();
    if clean.is_empty()
        || clean.contains("..")
        || clean == ".git"
        || clean.starts_with(".git/")
    {
        return Err("invalid or restricted asset path".to_string());
    }

    let root = fs::canonicalize(root_dir).map_err(|e| format!("invalid root: {e}"))?;
    let candidate = root.join(&clean);
    let full = fs::canonicalize(&candidate).map_err(|_| format!("image not found: {clean}"))?;

    if !full.starts_with(&root) {
        return Err("asset path escapes allowed root".to_string());
    }
    let meta = fs::metadata(&full).map_err(|e| format!("stat failed: {e}"))?;
    if !meta.is_file() {
        return Err(format!("not a regular file: {clean}"));
    }
    let mime = image_mime_for_path(&full)
        .ok_or_else(|| format!("unsupported image format: {clean}"))?;

    const MAX_ASSET_BYTES: u64 = 12 * 1024 * 1024;
    if meta.len() > MAX_ASSET_BYTES {
        return Err("image exceeds 12 MB preview limit".to_string());
    }

    let buf = fs::read(&full).map_err(|e| format!("read failed: {e}"))?;
    let data_base64 = encode_base64(&buf);
    Ok(json!({
        "path": clean,
        "mime": mime,
        "sizeBytes": meta.len(),
        "dataBase64": data_base64
    }))
}

pub fn read_file_under_root(root_dir: &Path, rel_path: &str) -> Result<Value, String> {
    let clean = rel_path
        .replace('\\', "/")
        .trim_start_matches('/')
        .trim()
        .to_string();
    if clean.is_empty() || clean.contains("..") {
        return Err("invalid file path".to_string());
    }
    let root = fs::canonicalize(root_dir).map_err(|e| format!("invalid folder: {e}"))?;
    let candidate = root.join(&clean);
    let full = fs::canonicalize(&candidate).map_err(|_| format!("file not found: {clean}"))?;
    if !full.starts_with(&root) {
        return Err("path escapes document folder".to_string());
    }
    if let Some(mime) = image_mime_for_path(&full) {
        let meta = fs::metadata(&full).map_err(|e| format!("stat failed: {e}"))?;
        if meta.len() > 12 * 1024 * 1024 {
            return Err("image exceeds 12 MB preview limit".to_string());
        }
        let buf = fs::read(&full).map_err(|e| format!("read failed: {e}"))?;
        return Ok(json!({
            "path": clean,
            "absPath": normalize_path_str(&full),
            "sizeBytes": meta.len(),
            "lineCount": 0,
            "binary": true,
            "isImage": true,
            "mime": mime,
            "dataBase64": encode_base64(&buf),
            "truncated": false,
            "content": ""
        }));
    }
    let mut res = read_repo_file_safe(&root, &clean)?;
    res["absPath"] = json!(normalize_path_str(&full));
    Ok(res)
}

#[derive(Clone, Debug)]
pub enum StartupTarget {
    RepoFile {
        repo_path: PathBuf,
        rel_path: String,
    },
    StandaloneFile {
        dir_path: PathBuf,
        file_name: String,
        abs_path: PathBuf,
    },
}

pub fn resolve_startup_file(arg: &Path) -> Option<StartupTarget> {
    let full = fs::canonicalize(arg).ok()?;
    let meta = fs::metadata(&full).ok()?;
    if !meta.is_file() {
        return None;
    }
    let parent = full.parent()?;
    let mut cur = Some(parent);
    while let Some(dir) = cur {
        if dir.join(".git").exists() {
            if let Ok(rel) = full.strip_prefix(dir) {
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                if !rel_str.is_empty() && !rel_str.starts_with(".git/") {
                    return Some(StartupTarget::RepoFile {
                        repo_path: dir.to_path_buf(),
                        rel_path: rel_str,
                    });
                }
            }
            break;
        }
        cur = dir.parent();
    }

    let file_name = full.file_name()?.to_string_lossy().to_string();
    Some(StartupTarget::StandaloneFile {
        dir_path: parent.to_path_buf(),
        file_name,
        abs_path: full,
    })
}

fn run_gh(cwd: &Path, args: &[&str]) -> Result<String, (bool, String)> {
    let mut cmd = Command::new("gh");
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = match cmd.output() {
        Ok(o) => o,
        Err(e) => return Err((true, format!("gh unavailable: {e}"))),
    };
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        return Err((false, msg));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

pub fn parse_github_owner_repo(remote_url: &str) -> Option<(String, String)> {
    let trimmed = remote_url.trim().trim_end_matches('/');
    let path_part = if let Some(rest) = trimmed.strip_prefix("git@github.com:") {
        rest
    } else if let Some(idx) = trimmed.find("github.com/") {
        &trimmed[idx + "github.com/".len()..]
    } else {
        return None;
    };
    let clean = path_part.strip_suffix(".git").unwrap_or(path_part);
    let mut parts = clean.split('/');
    let owner = parts.next()?.trim();
    let repo = parts.next()?.trim();
    if owner.is_empty() || repo.is_empty() {
        return None;
    }
    Some((owner.to_string(), repo.to_string()))
}

pub fn get_pages_status(repo_path: &Path) -> Value {
    let Some(remote_url) = read_origin_url_fast(repo_path) else {
        return json!({ "available": false, "reason": "no-remote" });
    };
    let Some((owner, repo)) = parse_github_owner_repo(&remote_url) else {
        return json!({ "available": false, "reason": "not-github" });
    };

    let endpoint = format!("repos/{owner}/{repo}/pages");
    match run_gh(repo_path, &["api", &endpoint]) {
        Ok(raw) => {
            let parsed: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!({}));
            let html_url = parsed["html_url"].as_str().map(|s| s.to_string());
            let cname = parsed["cname"].as_str().map(|s| s.to_string());
            let build_type = parsed["build_type"].as_str().unwrap_or("legacy").to_string();
            let branch = parsed["source"]["branch"].as_str().map(|s| s.to_string());
            let path = parsed["source"]["path"].as_str().map(|s| s.to_string());
            let mut status = parsed["status"].as_str().map(|s| s.to_string());
            let mut updated_at: Option<String> = None;

            // Check latest build for fresher status/timestamp when available
            let builds_ep = format!("repos/{owner}/{repo}/pages/builds/latest");
            if let Ok(build_raw) = run_gh(repo_path, &["api", &builds_ep]) {
                if let Ok(build_json) = serde_json::from_str::<Value>(&build_raw) {
                    if let Some(st) = build_json["status"].as_str() {
                        if !st.is_empty() {
                            status = Some(st.to_string());
                        }
                    }
                    if let Some(ts) = build_json["updated_at"].as_str() {
                        updated_at = Some(ts.to_string());
                    }
                }
            }

            let effective_status = status.unwrap_or_else(|| {
                if html_url.is_some() {
                    "built".to_string()
                } else {
                    "unknown".to_string()
                }
            });

            json!({
                "available": true,
                "enabled": true,
                "owner": owner,
                "repo": repo,
                "htmlUrl": html_url,
                "cname": cname,
                "buildType": build_type,
                "branch": branch,
                "path": path,
                "status": effective_status,
                "updatedAt": updated_at
            })
        }
        Err((missing_bin, err_msg)) => {
            if missing_bin {
                return json!({
                    "available": false,
                    "reason": "gh-missing",
                    "owner": owner,
                    "repo": repo
                });
            }
            let lower = err_msg.to_lowercase();
            if lower.contains("404") || lower.contains("not found") {
                return json!({
                    "available": true,
                    "enabled": false,
                    "owner": owner,
                    "repo": repo
                });
            }
            if lower.contains("auth") || lower.contains("401") || lower.contains("logged") {
                return json!({
                    "available": false,
                    "reason": "gh-unauthenticated",
                    "owner": owner,
                    "repo": repo
                });
            }
            json!({
                "available": false,
                "reason": "error",
                "error": err_msg,
                "owner": owner,
                "repo": repo
            })
        }
    }
}

pub fn git_sync_action(repo_path: &Path, mode: &str, message: Option<&str>) -> Result<Value, String> {
    if !repo_path.join(".git").exists() {
        return Err("not a git repository".to_string());
    }

    let status_out = run_git(repo_path, &["status", "--porcelain=v2", "--branch"])?;
    let mut head_ref = "(detached)".to_string();
    let mut upstream: Option<String> = None;
    let mut dirty_count: u64 = 0;
    let mut conflicted: u64 = 0;

    for line in status_out.lines() {
        if let Some(h) = line.strip_prefix("# branch.head ") {
            let t = h.trim();
            if !t.is_empty() {
                head_ref = t.to_string();
            }
        } else if let Some(u) = line.strip_prefix("# branch.upstream ") {
            let t = u.trim();
            if !t.is_empty() {
                upstream = Some(t.to_string());
            }
        } else if line.starts_with("u ") {
            conflicted += 1;
            dirty_count += 1;
        } else if line.starts_with("1 ") || line.starts_with("2 ") || line.starts_with("? ") {
            dirty_count += 1;
        }
    }

    if conflicted > 0 && mode != "fetch" {
        return Ok(json!({
            "ok": false,
            "conflict": true,
            "action": mode,
            "branch": head_ref,
            "gesture": "conflict",
            "message": "Resolve merge conflicts before syncing."
        }));
    }

    match mode {
        "fetch" => {
            run_git(repo_path, &["fetch", "--prune"])?;
            Ok(json!({
                "ok": true,
                "action": "fetch",
                "branch": head_ref,
                "gesture": "fetch",
                "message": "Fetched latest remote state"
            }))
        }
        "pull" => {
            if head_ref == "(detached)" {
                return Err("HEAD is detached — checkout a branch first.".to_string());
            }
            match run_git(repo_path, &["pull", "--ff-only"]) {
                Ok(_) => Ok(json!({
                    "ok": true,
                    "action": "pull",
                    "branch": head_ref,
                    "gesture": "pull",
                    "message": format!("Pulled latest {head_ref}")
                })),
                Err(e) => Ok(json!({
                    "ok": false,
                    "action": "pull",
                    "branch": head_ref,
                    "gesture": "conflict",
                    "message": format!("Fast-forward pull failed: {e}")
                })),
            }
        }
        "push" => {
            if head_ref == "(detached)" {
                return Err("HEAD is detached — checkout a branch first.".to_string());
            }
            if read_origin_url_fast(repo_path).is_none() {
                return Err("No origin remote configured.".to_string());
            }
            let push_res = if upstream.is_some() {
                run_git(repo_path, &["push"])
            } else {
                run_git(repo_path, &["push", "-u", "origin", &head_ref])
            };
            match push_res {
                Ok(_) => Ok(json!({
                    "ok": true,
                    "action": "push",
                    "pushed": true,
                    "branch": head_ref,
                    "gesture": "push",
                    "message": format!("Pushed {head_ref} to origin")
                })),
                Err(e) => {
                    let _ = try_git(repo_path, &["fetch", "--prune"]);
                    Ok(json!({
                        "ok": false,
                        "action": "push",
                        "pushed": false,
                        "branch": head_ref,
                        "gesture": "conflict",
                        "message": format!("Push failed: {e}")
                    }))
                }
            }
        }
        "commit-push" => {
            if head_ref == "(detached)" {
                return Err("HEAD is detached — checkout a branch first.".to_string());
            }
            let mut committed = false;
            let mut commit_sha = String::new();

            if dirty_count > 0 {
                run_git(repo_path, &["add", "-A"])?;
                let commit_msg = message
                    .map(|m| m.trim())
                    .filter(|m| !m.is_empty())
                    .unwrap_or("chore: quick sync");
                run_git(repo_path, &["commit", "-m", commit_msg])?;
                committed = true;
                commit_sha = try_git(repo_path, &["rev-parse", "--short", "HEAD"])
                    .trim()
                    .to_string();
            }

            if read_origin_url_fast(repo_path).is_none() {
                return Ok(json!({
                    "ok": true,
                    "action": "commit-push",
                    "committed": committed,
                    "commitSha": commit_sha,
                    "pushed": false,
                    "branch": head_ref,
                    "gesture": "commit",
                    "message": if committed {
                        format!("Committed {commit_sha} locally (no origin remote)")
                    } else {
                        "Working tree clean (no origin remote)".to_string()
                    }
                }));
            }

            let push_res = if upstream.is_some() {
                run_git(repo_path, &["push"])
            } else {
                run_git(repo_path, &["push", "-u", "origin", &head_ref])
            };

            match push_res {
                Ok(_) => {
                    let summary = if committed {
                        format!("Committed {commit_sha} & pushed {head_ref}")
                    } else {
                        format!("Pushed {head_ref} to origin")
                    };
                    Ok(json!({
                        "ok": true,
                        "action": "commit-push",
                        "committed": committed,
                        "commitSha": commit_sha,
                        "pushed": true,
                        "branch": head_ref,
                        "gesture": "push",
                        "message": summary
                    }))
                }
                Err(e) => {
                    let _ = try_git(repo_path, &["fetch", "--prune"]);
                    let prefix = if committed {
                        format!("Committed {commit_sha}, but push rejected: ")
                    } else {
                        "Push rejected: ".to_string()
                    };
                    Ok(json!({
                        "ok": false,
                        "action": "commit-push",
                        "committed": committed,
                        "commitSha": commit_sha,
                        "pushed": false,
                        "branch": head_ref,
                        "gesture": "conflict",
                        "message": format!("{prefix}{e}")
                    }))
                }
            }
        }
        other => Err(format!("unknown sync mode: {other}")),
    }
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("only http(s) URLs can be opened".to_string());
    }
    if trimmed.chars().any(|c| c.is_whitespace() || matches!(c, '"' | '\'' | '&' | '|' | ';' | '<' | '>' | '`')) {
        return Err("URL contains unsupported characters".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", trimmed])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        cmd.spawn().map_err(|e| format!("failed to open browser: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(trimmed)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("failed to open browser: {e}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(trimmed)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("failed to open browser: {e}"))?;
        return Ok(());
    }
}

fn should_skip_bundle_path(rel_path: &str) -> bool {
    let lower = rel_path.to_lowercase();
    let skip_names = [
        "package-lock.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "cargo.lock",
        "gitwave.html",
        "bitwave-v2.html",
    ];
    if let Some(fname) = lower.rsplit('/').next() {
        if skip_names.contains(&fname) {
            return true;
        }
        if fname.ends_with(".min.js") || fname.ends_with(".min.css") || fname.ends_with(".map") {
            return true;
        }
    }
    if lower.starts_with("dist/")
        || lower.starts_with("node_modules/")
        || lower.starts_with("target/")
        || lower.starts_with("docs/screenshots/")
        || lower.contains("/target/")
        || lower.contains("/node_modules/")
    {
        return true;
    }
    let binary_exts = [
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".icns", ".bmp", ".svgz",
        ".wav", ".mp3", ".flac", ".ogg", ".m4a", ".mp4", ".mov", ".webm",
        ".pdf", ".zip", ".tar", ".gz", ".7z", ".exe", ".dll", ".so", ".dylib",
        ".woff", ".woff2", ".ttf", ".otf", ".eot", ".bin", ".wasm",
    ];
    binary_exts.iter().any(|ext| lower.ends_with(ext))
}

pub fn read_repo_bundle_files(
    repo_path: &Path,
    path_filter: Option<&str>,
    max_files: usize,
    max_total_bytes: usize,
) -> Result<Value, String> {
    if !repo_path.join(".git").exists() {
        return Err("not a git repository".to_string());
    }
    let root = fs::canonicalize(repo_path).map_err(|e| format!("invalid repo root: {e}"))?;
    let head_ref = try_git(repo_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .trim()
        .to_string();
    let head_sha = try_git(repo_path, &["rev-parse", "HEAD"])
        .trim()
        .to_string();
    let repo_name = repo_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("repo")
        .to_string();

    let ls_out = run_git(repo_path, &["ls-files"])?;
    let mut tracked: Vec<String> = ls_out
        .lines()
        .map(|l| l.trim().replace('\\', "/"))
        .filter(|l| !l.is_empty())
        .collect();
    tracked.sort();

    let filter_norm = path_filter
        .map(|s| s.trim().replace('\\', "/").trim_start_matches('/').to_string())
        .filter(|s| !s.is_empty());

    let mut files: Vec<Value> = Vec::new();
    let mut total_bytes: usize = 0;
    let mut skipped_count: usize = 0;
    let mut truncated_bundle = false;

    for rel in &tracked {
        if let Some(ref f) = filter_norm {
            if f.ends_with('/') {
                if !rel.starts_with(f.as_str()) {
                    continue;
                }
            } else if rel != f && !rel.starts_with(&format!("{f}/")) {
                continue;
            }
        } else if should_skip_bundle_path(rel) {
            skipped_count += 1;
            continue;
        }

        if files.len() >= max_files || total_bytes >= max_total_bytes {
            truncated_bundle = true;
            break;
        }

        let candidate = root.join(rel);
        let Ok(full) = fs::canonicalize(&candidate) else {
            skipped_count += 1;
            continue;
        };
        if !full.starts_with(&root) {
            skipped_count += 1;
            continue;
        }
        let Ok(buf) = fs::read(&full) else {
            skipped_count += 1;
            continue;
        };
        if buf.is_empty() || buf.iter().take(4096).any(|&b| b == 0) {
            skipped_count += 1;
            continue;
        }
        // Skip oversized generated text files (> 48 KB per file) unless explicitly targeted
        if filter_norm.is_none() && buf.len() > 48 * 1024 {
            skipped_count += 1;
            continue;
        }
        let cap = (max_total_bytes - total_bytes).min(48 * 1024);
        let slice = if buf.len() > cap { &buf[..cap] } else { &buf[..] };
        let content = String::from_utf8_lossy(slice).replace("\r\n", "\n");
        total_bytes += slice.len();
        files.push(json!({
            "path": rel,
            "content": content,
            "sizeBytes": slice.len()
        }));
    }

    Ok(json!({
        "repoName": repo_name,
        "headRef": if head_ref.is_empty() { "main" } else { &head_ref },
        "headSha": head_sha,
        "totalTracked": tracked.len(),
        "skippedCount": skipped_count,
        "truncated": truncated_bundle,
        "totalBytes": total_bytes,
        "files": files
    }))
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    fn val(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    let mut quad = [0u8; 4];
    let mut qlen = 0usize;
    let mut pad = 0usize;

    for &b in bytes {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            quad[qlen] = 0;
            qlen += 1;
            pad += 1;
        } else if let Some(v) = val(b) {
            if pad > 0 {
                return Err("invalid base64 padding".to_string());
            }
            quad[qlen] = v;
            qlen += 1;
        } else {
            return Err("invalid base64 character".to_string());
        }
        if qlen == 4 {
            let n = ((quad[0] as u32) << 18)
                | ((quad[1] as u32) << 12)
                | ((quad[2] as u32) << 6)
                | (quad[3] as u32);
            out.push(((n >> 16) & 0xff) as u8);
            if pad < 2 {
                out.push(((n >> 8) & 0xff) as u8);
            }
            if pad < 1 {
                out.push((n & 0xff) as u8);
            }
            qlen = 0;
            pad = 0;
        }
    }
    if qlen != 0 {
        return Err("truncated base64 input".to_string());
    }
    Ok(out)
}

pub fn default_export_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .map(|h| {
            let docs = h.join("Documents");
            if docs.exists() { docs } else { h }
        });
    #[cfg(not(target_os = "windows"))]
    let base = std::env::var_os("HOME")
        .map(PathBuf::from)
        .map(|h| {
            let docs = h.join("Documents");
            if docs.exists() { docs } else { h }
        });

    base.unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
        .join("GitWave Exports")
}

pub fn sanitize_export_filename(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err("invalid export filename".to_string());
    }
    Ok(trimmed.to_string())
}

fn unique_export_path(dir: &Path, filename: &str) -> PathBuf {
    let first = dir.join(filename);
    if !first.exists() {
        return first;
    }
    let path = Path::new(filename);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or(filename);
    let ext = path.extension().and_then(|e| e.to_str());
    for n in 2..=9999 {
        let candidate = match ext {
            Some(e) if !e.is_empty() => dir.join(format!("{stem}-{n}.{e}")),
            _ => dir.join(format!("{stem}-{n}")),
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    first
}

pub fn write_export_file(dir: &Path, filename: &str, bytes: &[u8]) -> Result<String, String> {
    let clean = sanitize_export_filename(filename)?;
    fs::create_dir_all(dir).map_err(|e| format!("failed to create export folder: {e}"))?;
    let target = unique_export_path(dir, &clean);
    let target_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&clean);
    fs::write(&target, bytes).map_err(|e| format!("failed to write {}: {e}", target_name))?;
    Ok(normalize_path_str(&target))
}

pub fn open_folder_in_explorer(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("failed to prepare folder: {e}"))?;
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("failed to open Explorer: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("failed to open Finder: {e}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("failed to open file manager: {e}"))?;
        return Ok(());
    }
}

pub fn unpack_cartridge_files(
    parent_dir: &Path,
    repo_name: &str,
    files: &[(String, String)],
) -> Result<Value, String> {
    let slug: String = repo_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_matches('-')
        .to_string();
    let base_name = if slug.is_empty() {
        "gitwave-restored".to_string()
    } else {
        format!("{slug}-restored")
    };

    fs::create_dir_all(parent_dir).map_err(|e| format!("failed to prepare destination: {e}"))?;
    let mut target_dir = parent_dir.join(&base_name);
    let mut suffix = 2u32;
    while target_dir.exists() {
        target_dir = parent_dir.join(format!("{base_name}-{suffix}"));
        suffix += 1;
    }
    fs::create_dir_all(&target_dir).map_err(|e| format!("failed to create folder: {e}"))?;
    let canon_root = fs::canonicalize(&target_dir).unwrap_or_else(|_| target_dir.clone());

    let mut written: usize = 0;
    for (rel_raw, content) in files {
        let rel = rel_raw.replace('\\', "/").trim_start_matches('/').trim().to_string();
        if rel.is_empty()
            || rel.contains("..")
            || rel.contains(':')
            || rel == ".git"
            || rel.starts_with(".git/")
            || rel.contains("/.git/")
        {
            continue;
        }
        let dest = canon_root.join(&rel);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("failed to create dir for {rel}: {e}"))?;
        }
        let canon_parent = dest
            .parent()
            .and_then(|p| fs::canonicalize(p).ok())
            .unwrap_or_else(|| canon_root.clone());
        if !canon_parent.starts_with(&canon_root) {
            continue;
        }
        fs::write(&dest, content.as_bytes()).map_err(|e| format!("failed to write {rel}: {e}"))?;
        written += 1;
    }

    let _ = open_folder_in_explorer(&canon_root);

    Ok(json!({
        "targetDir": normalize_path_str(&canon_root),
        "writtenCount": written
    }))
}
