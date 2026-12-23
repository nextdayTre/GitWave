#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent_bridge;
mod git_engine;
mod server_runner;

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, RunEvent, State};
use tauri_plugin_dialog::DialogExt;

struct DesktopState {
    root_path: Mutex<PathBuf>,
    cache: Mutex<HashMap<String, (String, Value)>>,
    servers: server_runner::ServerManager,
    startup_target: Mutex<Option<git_engine::StartupTarget>>,
    standalone_dir: Mutex<Option<PathBuf>>,
}

#[tauri::command]
fn discover_repos(root_path: Option<String>, state: State<'_, DesktopState>) -> Result<Vec<Value>, String> {
    let target = if let Some(raw) = root_path {
        let p = PathBuf::from(raw);
        if let Ok(mut guard) = state.root_path.lock() {
            *guard = p.clone();
        }
        p
    } else {
        state
            .root_path
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| git_engine::default_workspace_root())
    };
    Ok(git_engine::discover_repos(&target))
}

#[tauri::command]
fn load_repo_snapshot(
    repo_path: String,
    force: Option<bool>,
    state: State<'_, DesktopState>,
) -> Result<Value, String> {
    let path = PathBuf::from(&repo_path);
    let key = git_engine::normalize_path_str(&path).to_lowercase();
    let fp = git_engine::repo_fingerprint(&path);

    if !force.unwrap_or(false) && !fp.is_empty() {
        if let Ok(cache) = state.cache.lock() {
            if let Some((cached_fp, cached_val)) = cache.get(&key) {
                if cached_fp == &fp {
                    return Ok(cached_val.clone());
                }
            }
        }
    }

    let snapshot = git_engine::load_repo_snapshot(&path)?;
    let next_fp = git_engine::repo_fingerprint(&path);
    if let Ok(mut cache) = state.cache.lock() {
        if cache.len() >= 16 {
            if let Some(first_key) = cache.keys().next().cloned() {
                cache.remove(&first_key);
            }
        }
        cache.insert(key, (next_fp, snapshot.clone()));
    }
    Ok(snapshot)
}

#[tauri::command]
fn read_repo_file(repo_path: String, rel_path: String) -> Result<Value, String> {
    git_engine::read_repo_file_safe(&PathBuf::from(repo_path), &rel_path)
}

#[tauri::command]
fn read_repo_asset(repo_path: String, rel_path: String) -> Result<Value, String> {
    git_engine::read_asset_under_root(&PathBuf::from(repo_path), &rel_path)
}

#[tauri::command]
fn read_standalone_file(rel_path: String, state: State<'_, DesktopState>) -> Result<Value, String> {
    let dir = state
        .standalone_dir
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| "no standalone document folder active".to_string())?;
    let mut val = git_engine::read_file_under_root(&dir, &rel_path)?;
    val["standalone"] = json!(true);
    val["standaloneDir"] = json!(git_engine::normalize_path_str(&dir));
    Ok(val)
}

#[tauri::command]
fn read_standalone_asset(rel_path: String, state: State<'_, DesktopState>) -> Result<Value, String> {
    let dir = state
        .standalone_dir
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| "no standalone document folder active".to_string())?;
    let mut val = git_engine::read_asset_under_root(&dir, &rel_path)?;
    val["standaloneDir"] = json!(git_engine::normalize_path_str(&dir));
    Ok(val)
}

#[tauri::command]
async fn git_sync_action(
    repo_path: String,
    mode: String,
    message: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_engine::git_sync_action(&PathBuf::from(repo_path), &mode, message.as_deref())
    })
    .await
    .map_err(|e| format!("sync task failed: {e}"))?
}

#[tauri::command]
async fn get_pages_status(repo_path: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_engine::get_pages_status(&PathBuf::from(repo_path))
    })
    .await
    .map_err(|e| format!("pages check failed: {e}"))
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    git_engine::open_external_url(&url)
}

#[tauri::command]
fn list_server_targets(repo_path: String, state: State<'_, DesktopState>) -> Result<Vec<Value>, String> {
    state.servers.list_targets(&PathBuf::from(repo_path))
}

#[tauri::command]
fn start_repo_server(
    repo_path: String,
    target_id: String,
    extra_args: Option<String>,
    state: State<'_, DesktopState>,
) -> Result<Value, String> {
    state
        .servers
        .start(&PathBuf::from(repo_path), &target_id, extra_args.as_deref())
}

#[tauri::command]
fn stop_repo_server(
    repo_path: String,
    state: State<'_, DesktopState>,
) -> Result<Option<Value>, String> {
    state.servers.stop(&PathBuf::from(repo_path))
}

#[tauri::command]
fn get_repo_server_statuses(state: State<'_, DesktopState>) -> Vec<Value> {
    state.servers.list_statuses()
}

#[tauri::command]
async fn read_repo_bundle_files(
    repo_path: String,
    path_filter: Option<String>,
    max_files: Option<usize>,
    max_total_bytes: Option<usize>,
) -> Result<Value, String> {
    let mf = max_files.unwrap_or(32).clamp(1, 200);
    let mb = max_total_bytes.unwrap_or(160 * 1024).clamp(4096, 1024 * 1024);
    tauri::async_runtime::spawn_blocking(move || {
        git_engine::read_repo_bundle_files(&PathBuf::from(repo_path), path_filter.as_deref(), mf, mb)
    })
    .await
    .map_err(|e| format!("bundle read failed: {e}"))?
}

#[tauri::command]
async fn save_wav_file(
    app: AppHandle,
    default_name: String,
    data_base64: String,
) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter("WAV Audio Cartridge", &["wav"])
        .save_file(move |picked| {
            let out = picked.and_then(|f| f.into_path().ok());
            let _ = tx.send(out);
        });
    let Some(path) = rx.recv().map_err(|_| "save dialog cancelled".to_string())? else {
        return Ok(None);
    };
    let bytes = tauri::async_runtime::spawn_blocking(move || git_engine::decode_base64(&data_base64))
        .await
        .map_err(|e| format!("decode failed: {e}"))??;
    std::fs::write(&path, &bytes).map_err(|e| format!("failed to write wav: {e}"))?;
    Ok(Some(git_engine::normalize_path_str(&path)))
}

#[tauri::command]
async fn save_png_file(
    app: AppHandle,
    default_name: String,
    data_base64: String,
) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter("GitWave Cover Jacket", &["png"])
        .save_file(move |picked| {
            let out = picked.and_then(|f| f.into_path().ok());
            let _ = tx.send(out);
        });
    let Some(path) = rx.recv().map_err(|_| "save dialog cancelled".to_string())? else {
        return Ok(None);
    };
    let bytes = tauri::async_runtime::spawn_blocking(move || git_engine::decode_base64(&data_base64))
        .await
        .map_err(|e| format!("decode failed: {e}"))??;
    std::fs::write(&path, &bytes).map_err(|e| format!("failed to write png: {e}"))?;
    Ok(Some(git_engine::normalize_path_str(&path)))
}

#[tauri::command]
fn get_default_export_dir() -> String {
    git_engine::normalize_path_str(&git_engine::default_export_dir())
}

#[tauri::command]
async fn write_export_file(
    dir_path: String,
    filename: String,
    data_base64: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = git_engine::decode_base64(&data_base64)?;
        git_engine::write_export_file(&PathBuf::from(dir_path), &filename, &bytes)
    })
    .await
    .map_err(|e| format!("export write failed: {e}"))?
}

#[tauri::command]
fn open_export_folder(dir_path: String) -> Result<(), String> {
    git_engine::open_folder_in_explorer(&PathBuf::from(dir_path))
}

#[derive(serde::Deserialize)]
struct UnpackFileEntry {
    path: String,
    content: String,
}

#[tauri::command]
async fn unpack_cartridge_files(
    app: AppHandle,
    repo_name: String,
    files: Vec<UnpackFileEntry>,
) -> Result<Option<Value>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |folder| {
        let out = folder.and_then(|f| f.into_path().ok());
        let _ = tx.send(out);
    });
    let Some(parent_dir) = rx.recv().map_err(|_| "folder picker cancelled".to_string())? else {
        return Ok(None);
    };
    let pairs: Vec<(String, String)> = files.into_iter().map(|f| (f.path, f.content)).collect();
    let res = tauri::async_runtime::spawn_blocking(move || {
        git_engine::unpack_cartridge_files(&parent_dir, &repo_name, &pairs)
    })
    .await
    .map_err(|e| format!("unpack task failed: {e}"))??;
    Ok(Some(res))
}

#[tauri::command]
async fn pick_workspace_folder(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |folder| {
        let out = folder.and_then(|f| f.into_path().ok()).map(|p| git_engine::normalize_path_str(&p));
        let _ = tx.send(out);
    });
    rx.recv()
        .map_err(|_| "folder picker cancelled".to_string())
}

#[tauri::command]
fn bootstrap_workspace(state: State<'_, DesktopState>) -> Result<Value, String> {
    let root = state
        .root_path
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| git_engine::default_workspace_root());
    let startup = state.startup_target.lock().ok().and_then(|mut g| g.take());
    let repos = git_engine::discover_repos(&root);

    let preferred_repo = match &startup {
        Some(git_engine::StartupTarget::RepoFile { repo_path, .. }) => {
            Some(git_engine::normalize_path_str(repo_path))
        }
        _ => None,
    };

    // Prefer the CLI-launched file's repo, then GitWave itself, else first non-empty repo
    let chosen_path: Option<String> = preferred_repo.or_else(|| {
        repos
            .iter()
            .find(|r| {
                r["repoName"]
                    .as_str()
                    .map(|n| n.eq_ignore_ascii_case("GitWave"))
                    .unwrap_or(false)
                    && !r["unborn"].as_bool().unwrap_or(false)
            })
            .or_else(|| repos.iter().find(|r| !r["unborn"].as_bool().unwrap_or(false)))
            .and_then(|r| r["repoPath"].as_str().map(|s| s.to_string()))
    });

    let (active_repo, snapshot) = if let Some(rp) = chosen_path {
        match load_repo_snapshot(rp.clone(), Some(false), state) {
            Ok(snap) => (Some(rp), Some(snap)),
            Err(_) => (None, None),
        }
    } else {
        (None, None)
    };

    let startup_file = match startup {
        Some(git_engine::StartupTarget::RepoFile { rel_path, .. }) => json!({
            "mode": "repo",
            "path": rel_path
        }),
        Some(git_engine::StartupTarget::StandaloneFile {
            dir_path,
            file_name,
            abs_path,
        }) => {
            let preloaded = git_engine::read_file_under_root(&dir_path, &file_name)
                .ok()
                .map(|mut f| {
                    f["standalone"] = json!(true);
                    f["standaloneDir"] = json!(git_engine::normalize_path_str(&dir_path));
                    f
                });
            json!({
                "mode": "standalone",
                "path": file_name,
                "absPath": git_engine::normalize_path_str(&abs_path),
                "standaloneDir": git_engine::normalize_path_str(&dir_path),
                "file": preloaded
            })
        }
        None => Value::Null,
    };

    Ok(json!({
        "rootPath": git_engine::normalize_path_str(&root),
        "activeRepo": active_repo,
        "repos": repos,
        "snapshot": snapshot,
        "startupFile": startup_file
    }))
}

fn main() {
    let startup_target = std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .find(|p| {
            let s = p.to_string_lossy();
            !s.starts_with('-') && p.is_file()
        })
        .and_then(|p| git_engine::resolve_startup_file(&p));

    let standalone_dir = match &startup_target {
        Some(git_engine::StartupTarget::StandaloneFile { dir_path, .. }) => Some(dir_path.clone()),
        _ => None,
    };

    let initial_root = match &startup_target {
        Some(git_engine::StartupTarget::RepoFile { repo_path, .. }) => repo_path
            .parent()
            .filter(|p| p.exists())
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| repo_path.clone()),
        _ => git_engine::default_workspace_root(),
    };

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(DesktopState {
            root_path: Mutex::new(initial_root),
            cache: Mutex::new(HashMap::new()),
            servers: server_runner::ServerManager::new(),
            startup_target: Mutex::new(startup_target),
            standalone_dir: Mutex::new(standalone_dir),
        })
        .setup(|app| {
            agent_bridge::spawn_agent_bridge(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap_workspace,
            discover_repos,
            load_repo_snapshot,
            read_repo_file,
            read_repo_asset,
            read_standalone_file,
            read_standalone_asset,
            pick_workspace_folder,
            git_sync_action,
            get_pages_status,
            open_external_url,
            list_server_targets,
            start_repo_server,
            stop_repo_server,
            get_repo_server_statuses,
            read_repo_bundle_files,
            save_wav_file,
            save_png_file,
            get_default_export_dir,
            write_export_file,
            open_export_folder,
            unpack_cartridge_files
        ])
        .build(tauri::generate_context!())
        .expect("error while building GitWave Desktop");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit) {
            let state = app_handle.state::<DesktopState>();
            state.servers.stop_all();
        }
    });
}
