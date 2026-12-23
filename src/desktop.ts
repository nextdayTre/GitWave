/**
 * desktop.ts — zero-network Tauri 2 native desktop bridge adapter.
 *
 * When running inside standalone `gitwave.html` in a regular browser,
 * `window.__TAURI__` is undefined and this module is a clean no-op (zero
 * network calls, zero URLs, 100% offline compliant).
 *
 * When running inside the cross-platform Tauri 2 desktop app (Windows / macOS /
 * Linux), it binds GitWave directly to native Rust IPC commands (`discover_repos`,
 * `load_repo_snapshot`, `read_repo_file`, `pick_workspace_folder`) and listens
 * for live Agent Bridge events emitted by Tauri's built-in local bridge.
 */

import { ctx, requestRender, setAgent, startGesture } from "./app.ts";
import { normalizeGestureId } from "./core/gesture.ts";

interface TauriCore {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

interface TauriEventApi {
  listen: <T = unknown>(
    event: string,
    handler: (ev: { payload: T }) => void
  ) => Promise<() => void>;
}

interface GlobalTauri {
  core?: TauriCore;
  event?: TauriEventApi;
}

function getTauri(): GlobalTauri | null {
  if (typeof window === "undefined") return null;
  const t = (window as unknown as { __TAURI__?: GlobalTauri }).__TAURI__;
  return t && t.core && typeof t.core.invoke === "function" ? t : null;
}

export function isDesktopRuntime(): boolean {
  return getTauri() !== null;
}

export interface DesktopBundleResponse {
  repoName: string;
  headRef: string;
  headSha: string;
  totalTracked: number;
  skippedCount: number;
  truncated: boolean;
  totalBytes: number;
  files: Array<{ path: string; content: string; sizeBytes: number }>;
}

export async function readDesktopRepoBundle(opts: {
  repoPath?: string;
  pathFilter?: string | null;
  maxFiles?: number;
  maxTotalBytes?: number;
} = {}): Promise<DesktopBundleResponse | null> {
  const tauri = getTauri();
  if (!tauri?.core) return null;
  const repoPath = opts.repoPath || ctx.liveSync?.repoPath || "";
  if (!repoPath) return null;
  return tauri.core.invoke<DesktopBundleResponse>("read_repo_bundle_files", {
    repoPath,
    pathFilter: opts.pathFilter || null,
    maxFiles: opts.maxFiles ?? 32,
    maxTotalBytes: opts.maxTotalBytes ?? 160 * 1024,
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export async function saveDesktopWavFile(
  defaultName: string,
  wavBytes: Uint8Array
): Promise<string | null> {
  const tauri = getTauri();
  if (!tauri?.core) return null;
  const dataBase64 = bytesToBase64(wavBytes);
  return tauri.core.invoke<string | null>("save_wav_file", {
    defaultName,
    dataBase64,
  });
}

export async function saveDesktopPngFile(
  defaultName: string,
  pngBytes: Uint8Array
): Promise<string | null> {
  const tauri = getTauri();
  if (!tauri?.core) return null;
  const dataBase64 = bytesToBase64(pngBytes);
  return tauri.core.invoke<string | null>("save_png_file", {
    defaultName,
    dataBase64,
  });
}

export async function getDesktopDefaultExportDir(): Promise<string | null> {
  const tauri = getTauri();
  if (!tauri?.core) return null;
  return tauri.core.invoke<string>("get_default_export_dir");
}

export async function pickDesktopExportDir(): Promise<string | null> {
  const tauri = getTauri();
  if (!tauri?.core) return null;
  return tauri.core.invoke<string | null>("pick_workspace_folder");
}

export async function writeDesktopExportFile(
  dirPath: string,
  filename: string,
  bytes: Uint8Array
): Promise<string | null> {
  const tauri = getTauri();
  if (!tauri?.core) return null;
  const dataBase64 = bytesToBase64(bytes);
  return tauri.core.invoke<string>("write_export_file", {
    dirPath,
    filename,
    dataBase64,
  });
}

export async function openDesktopExportFolder(dirPath: string): Promise<void> {
  const tauri = getTauri();
  if (!tauri?.core || !dirPath) return;
  await tauri.core.invoke("open_export_folder", { dirPath });
}

export async function unpackDesktopCartridgeFiles(
  repoName: string,
  files: Array<{ path: string; content: string }>
): Promise<{ targetDir: string; writtenCount: number } | null> {
  const tauri = getTauri();
  if (!tauri?.core) return null;
  return tauri.core.invoke<{ targetDir: string; writtenCount: number } | null>(
    "unpack_cartridge_files",
    { repoName, files }
  );
}

export function initDesktopBridge(): void {
  const tauri = getTauri();
  if (!tauri || !tauri.core) return;
  const invoke = tauri.core.invoke;
  const gw = (window as unknown as { gitwave?: Record<string, (...args: unknown[]) => unknown> }).gitwave;
  if (!gw) return;

  let loadSeq = 0;
  let activeRepoPath = "";
  let cachedRepos: unknown[] = [];
  let activeSync: unknown = null;
  let serverPollTimer: ReturnType<typeof setInterval> | 0 = 0;

  function toRepoKey(p: string): string {
    return String(p || "").toLowerCase();
  }

  function hasLiveServer(): boolean {
    const vals = Object.values(ctx.serverStatuses ?? {});
    return vals.some((s) => s && (s.status === "running" || s.status === "starting"));
  }

  function syncServerPollLoop(): void {
    const shouldPoll = ctx.serverPanel.open || hasLiveServer();
    if (shouldPoll && !serverPollTimer) {
      serverPollTimer = setInterval(() => {
        if (!ctx.serverPanel.open && !hasLiveServer()) {
          clearInterval(serverPollTimer);
          serverPollTimer = 0;
          return;
        }
        void pollServerStatuses();
      }, 750);
    } else if (!shouldPoll && serverPollTimer) {
      clearInterval(serverPollTimer);
      serverPollTimer = 0;
    }
  }

  async function pollServerStatuses(): Promise<void> {
    try {
      const list = await invoke<Array<Record<string, unknown>>>("get_repo_server_statuses");
      const next: Record<string, unknown> = {};
      if (Array.isArray(list)) {
        for (const item of list) {
          const rp = typeof item.repoPath === "string" ? item.repoPath : "";
          if (rp) next[toRepoKey(rp)] = item;
        }
      }
      ctx.serverStatuses = next as typeof ctx.serverStatuses;
      syncServerPollLoop();
      requestRender();
    } catch {
      /* non-fatal */
    }
  }

  async function loadServerTargetsFor(target: string): Promise<void> {
    if (!target) return;
    ctx.serverPanel.loading = true;
    ctx.serverPanel.repoPath = target;
    requestRender();
    try {
      const targets = await invoke<Array<Record<string, unknown>>>("list_server_targets", {
        repoPath: target,
      });
      if (target !== activeRepoPath) return;
      ctx.serverTargets = Array.isArray(targets)
        ? (targets as unknown as typeof ctx.serverTargets)
        : [];
      const curId = ctx.serverPanel.selectedTargetId;
      if (!curId || !ctx.serverTargets.some((t) => t.id === curId)) {
        ctx.serverPanel.selectedTargetId = ctx.serverTargets[0]?.id ?? "";
      }
      ctx.serverPanel.loading = false;
      requestRender();
    } catch (err) {
      if (target !== activeRepoPath) return;
      ctx.serverTargets = [];
      ctx.serverPanel.loading = false;
      ctx.serverPanel.lastError = err instanceof Error ? err.message : String(err);
      requestRender();
    }
  }

  async function handleAction(action: { method?: string; params?: Record<string, unknown> }) {
    if (!action || typeof action.method !== "string") return;
    const params = action.params ?? {};

    if (action.method === "readFile") {
      const relPath = typeof params.path === "string" ? params.path : "";
      try {
        const file = await invoke<Record<string, unknown>>("read_repo_file", {
          repoPath: activeRepoPath,
          relPath,
        });
        gw.setFilePreview?.(file);
      } catch (err) {
        gw.setFilePreview?.({
          path: relPath,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (action.method === "readStandaloneFile") {
      const relPath = typeof params.path === "string" ? params.path : "";
      const standaloneDir = typeof params.standaloneDir === "string" ? params.standaloneDir : "";
      try {
        const file = await invoke<Record<string, unknown>>("read_standalone_file", {
          relPath,
        });
        gw.setFilePreview?.({ ...file, standalone: true, standaloneDir });
      } catch (err) {
        gw.setFilePreview?.({
          path: relPath,
          standalone: true,
          standaloneDir,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (action.method === "readAsset") {
      const relPath = typeof params.path === "string" ? params.path : "";
      const key = typeof params.key === "string" ? params.key : undefined;
      const standaloneDir = typeof params.standaloneDir === "string" ? params.standaloneDir : "";
      try {
        const asset = standaloneDir
          ? await invoke<Record<string, unknown>>("read_standalone_asset", { relPath })
          : await invoke<Record<string, unknown>>("read_repo_asset", {
              repoPath: activeRepoPath,
              relPath,
            });
        gw.setAssetPreview?.({ ...asset, key, standaloneDir: standaloneDir || undefined });
      } catch (err) {
        gw.setAssetPreview?.({
          key,
          path: relPath,
          standaloneDir: standaloneDir || undefined,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (action.method === "pickFolder") {
      try {
        const picked = await invoke<string | null>("pick_workspace_folder");
        if (!picked) return;
        const repos = await invoke<unknown[]>("discover_repos", { rootPath: picked });
        cachedRepos = Array.isArray(repos) ? repos : [];
        const firstReal = (cachedRepos as Array<{ repoPath?: string; unborn?: boolean }>).find(
          (r) => r.repoPath && !r.unborn
        );
        if (firstReal?.repoPath) {
          await handleAction({ method: "loadRepo", params: { path: firstReal.repoPath } });
        } else {
          gw.applyLiveState?.({
            repos: cachedRepos,
            onAction: handleAction,
            announceText: `mounted ${picked} (${cachedRepos.length} repos)`,
          });
        }
      } catch (err) {
        gw.applyLiveState?.({
          announceText: `could not open folder: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      return;
    }

    if (action.method === "listServerTargets") {
      await loadServerTargetsFor(activeRepoPath);
      syncServerPollLoop();
      return;
    }

    if (action.method === "pollServerStatuses") {
      await pollServerStatuses();
      return;
    }

    if (action.method === "startServer" || action.method === "restartServer") {
      const target = activeRepoPath;
      if (!target || ctx.serverPanel.busy) return;
      const targetId = typeof params.targetId === "string" ? params.targetId : "";
      const extraArgs = typeof params.extraArgs === "string" ? params.extraArgs : "";
      if (!targetId) return;
      ctx.serverPanel.busy = true;
      ctx.serverPanel.lastError = "";
      requestRender();
      try {
        const res = await invoke<Record<string, unknown>>("start_repo_server", {
          repoPath: target,
          targetId,
          extraArgs,
        });
        const rp = typeof res.repoPath === "string" ? res.repoPath : target;
        ctx.serverStatuses = {
          ...ctx.serverStatuses,
          [toRepoKey(rp)]: res as unknown as (typeof ctx.serverStatuses)[string],
        };
        ctx.serverPanel.busy = false;
        syncServerPollLoop();
        requestRender();
      } catch (err) {
        ctx.serverPanel.busy = false;
        ctx.serverPanel.lastError = err instanceof Error ? err.message : String(err);
        syncServerPollLoop();
        requestRender();
      }
      return;
    }

    if (action.method === "stopServer") {
      const target = activeRepoPath;
      if (!target || ctx.serverPanel.busy) return;
      ctx.serverPanel.busy = true;
      ctx.serverPanel.lastError = "";
      requestRender();
      try {
        const res = await invoke<Record<string, unknown> | null>("stop_repo_server", {
          repoPath: target,
        });
        if (res && typeof res.repoPath === "string") {
          ctx.serverStatuses = {
            ...ctx.serverStatuses,
            [toRepoKey(res.repoPath)]: res as unknown as (typeof ctx.serverStatuses)[string],
          };
        }
        ctx.serverPanel.busy = false;
        syncServerPollLoop();
        requestRender();
      } catch (err) {
        ctx.serverPanel.busy = false;
        ctx.serverPanel.lastError = err instanceof Error ? err.message : String(err);
        requestRender();
      }
      return;
    }

    if (action.method === "openExternal") {
      const url = typeof params.url === "string" ? params.url : "";
      if (!url) return;
      try {
        await invoke("open_external_url", { url });
      } catch (err) {
        ctx.syncPanel.lastOk = false;
        ctx.syncPanel.lastMessage = err instanceof Error ? err.message : String(err);
        requestRender();
      }
      return;
    }

    if (action.method === "getPagesStatus") {
      const target = activeRepoPath;
      if (!target) return;
      ctx.livePages = { repoPath: target, loading: true };
      requestRender();
      try {
        const res = await invoke<Record<string, unknown>>("get_pages_status", {
          repoPath: target,
        });
        if (target !== activeRepoPath) return;
        ctx.livePages = {
          ...(res as Record<string, unknown>),
          repoPath: target,
          loading: false,
        };
        requestRender();
      } catch (err) {
        if (target !== activeRepoPath) return;
        ctx.livePages = {
          repoPath: target,
          loading: false,
          available: false,
          reason: "error",
          error: err instanceof Error ? err.message : String(err),
        };
        requestRender();
      }
      return;
    }

    if (action.method === "syncAction") {
      const target = activeRepoPath;
      if (!target || ctx.syncPanel.busy) return;
      const mode = typeof params.mode === "string" ? params.mode : "fetch";
      const message = typeof params.message === "string" ? params.message : null;
      const repoName = ctx.liveSync?.repoName ?? "repo";

      ctx.syncPanel.busy = true;
      ctx.syncPanel.lastOk = null;
      ctx.syncPanel.lastMessage =
        mode === "commit-push"
          ? "Staging, committing & pushing…"
          : mode === "push"
            ? "Pushing to origin…"
            : mode === "pull"
              ? "Pulling from origin…"
              : "Fetching origin…";
      ctx.syncPanel.lastRepoPath = target;
      setAgent({
        activity: mode === "push" || mode === "commit-push" ? "pushing" : "syncing",
        task: `${mode} ${repoName}`,
      });
      requestRender();

      try {
        const res = await invoke<{
          ok?: boolean;
          pushed?: boolean;
          branch?: string;
          gesture?: string;
          message?: string;
        }>("git_sync_action", {
          repoPath: target,
          mode,
          message,
        });

        const gestureId = normalizeGestureId(res.gesture ?? null);
        if (gestureId) {
          startGesture(gestureId, { detail: res.message || `${repoName} (${res.branch ?? ""})` });
        }

        ctx.syncPanel.busy = false;
        ctx.syncPanel.lastOk = Boolean(res.ok);
        ctx.syncPanel.lastMessage = res.message ?? (res.ok ? "Synced" : "Sync failed");
        ctx.syncPanel.lastRepoPath = target;
        setAgent({
          activity: "idle",
          task: ctx.syncPanel.lastMessage,
        });

        /* Refresh repository list LEDs and active snapshot in parallel */
        try {
          const repos = await invoke<unknown[]>("discover_repos", {});
          if (Array.isArray(repos)) cachedRepos = repos;
        } catch {
          /* non-fatal */
        }
        await handleAction({ method: "refresh" });

        /* Re-check GitHub Pages status after pushing */
        if (res.pushed && target === activeRepoPath) {
          void handleAction({ method: "getPagesStatus" });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.syncPanel.busy = false;
        ctx.syncPanel.lastOk = false;
        ctx.syncPanel.lastMessage = msg;
        ctx.syncPanel.lastRepoPath = target;
        startGesture("conflict", { detail: msg });
        setAgent({ activity: "idle", task: "Sync error" });
        requestRender();
      }
      return;
    }

    if (action.method === "loadRepo" || action.method === "refresh") {
      const mySeq = ++loadSeq;
      const target =
        action.method === "loadRepo" && typeof params.path === "string"
          ? params.path
          : activeRepoPath;
      if (!target) return;
      if (action.method === "loadRepo" && target !== activeRepoPath) {
        ctx.livePages = null;
        ctx.serverTargets = [];
        ctx.serverPanel.selectedTargetId = "";
        ctx.serverPanel.lastError = "";
        if (ctx.syncPanel.lastRepoPath !== target) {
          ctx.syncPanel.lastOk = null;
          ctx.syncPanel.lastMessage = "";
        }
      }
      try {
        const res = await invoke<{
          unborn?: boolean;
          doc?: unknown;
          sync?: { repoPath?: string; repoName?: string; workingTree?: { dirtyCount?: number } };
        }>("load_repo_snapshot", {
          repoPath: target,
          force: action.method === "refresh",
        });
        if (mySeq !== loadSeq) return;
        if (res.unborn || !res.doc) {
          gw.applyLiveState?.({
            repos: cachedRepos,
            onAction: handleAction,
            announceText: `${res.sync?.repoName ?? "repo"} has no commits yet`,
          });
          return;
        }
        activeRepoPath = res.sync?.repoPath ?? target;
        activeSync = res.sync ?? null;
        gw.applyLiveState?.({
          doc: res.doc,
          sync: activeSync,
          repos: cachedRepos,
          onAction: handleAction,
          preserveMode: true,
          announceText: `loaded ${res.sync?.repoName ?? "repo"}`,
        });
        if (action.method === "loadRepo") {
          void loadServerTargetsFor(activeRepoPath);
          void pollServerStatuses();
        }
      } catch (err) {
        if (mySeq !== loadSeq) return;
        gw.applyLiveState?.({
          announceText: `repo load failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  }

  /* Subscribe to native Agent Bridge commands (MCP / CLI -> desktop app) */
  if (tauri.event && typeof tauri.event.listen === "function") {
    void tauri.event.listen<{ method?: string; params?: Record<string, unknown> }>(
      "gitwave://command",
      (ev) => {
        const cmd = ev.payload;
        if (!cmd || typeof cmd.method !== "string") return;
        if (cmd.method === "loadRepo" || cmd.method === "refresh" || cmd.method === "readFile") {
          void handleAction(cmd);
        } else {
          gw.dispatch?.(cmd);
        }
      }
    );
  }

  /* Initial desktop workspace bootstrap */
  void (async () => {
    try {
      const boot = await invoke<{
        rootPath: string;
        activeRepo: string | null;
        repos: unknown[];
        snapshot?: { unborn?: boolean; doc?: unknown; sync?: { repoPath?: string; repoName?: string } } | null;
        startupFile?: {
          mode?: "repo" | "standalone";
          path?: string;
          absPath?: string;
          standaloneDir?: string;
          file?: Record<string, unknown> | null;
        } | null;
      }>("bootstrap_workspace");
      cachedRepos = Array.isArray(boot.repos) ? boot.repos : [];
      if (boot.snapshot && !boot.snapshot.unborn && boot.snapshot.doc) {
        activeRepoPath = boot.snapshot.sync?.repoPath ?? boot.activeRepo ?? "";
        activeSync = boot.snapshot.sync ?? null;
        gw.applyLiveState?.({
          doc: boot.snapshot.doc,
          sync: activeSync,
          repos: cachedRepos,
          onAction: handleAction,
          preserveMode: true,
          agent: {
            liveConnected: true,
            visible: true,
            repo: boot.snapshot.sync?.repoName ?? "",
            task: "Desktop native bridge active",
          },
          announceText: `desktop: ${boot.snapshot.sync?.repoName ?? "ready"} (${cachedRepos.length} repos)`,
        });
        void loadServerTargetsFor(activeRepoPath);
        void pollServerStatuses();
      } else {
        gw.applyLiveState?.({
          repos: cachedRepos,
          onAction: handleAction,
          agent: { liveConnected: true, visible: true, task: "Desktop ready — pick a repository" },
        });
      }

      /* If launched with a file argument (e.g. Windows "Open With" .md), open it straight in Rendered Preview */
      if (boot.startupFile?.path) {
        if (boot.startupFile.mode === "standalone") {
          gw.openFilePreview?.(boot.startupFile.path, {
            standalone: true,
            standaloneDir: boot.startupFile.standaloneDir,
            absPath: boot.startupFile.absPath,
            preloaded: boot.startupFile.file ?? undefined,
          });
        } else {
          gw.openFilePreview?.(boot.startupFile.path);
        }
      }
    } catch {
      /* keep bundled demo loaded cleanly */
    }
  })();
}
