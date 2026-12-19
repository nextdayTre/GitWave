/**
 * sync.js — Quick Sync & GitHub Pages preview popover (Desktop runtime only).
 *
 * Keeps standalone `gitwave.html` 100% read-only, offline, and zero-network:
 * the `sync` button in `01 // SOURCES` stays hidden unless running inside the
 * Tauri desktop app with an active local repository.
 *
 * Every Git write action (stage, commit, pull, push) is explicitly previewed
 * and triggered only on user click, feeding real results back into the 3D
 * Stage Gestures and Floating Agent Oscillator.
 */

import { ctx, requestRender } from "../app.ts";
import { isDesktopRuntime } from "../desktop.ts";
import { clear, el } from "./dom.js";

let lastPopoverSig = "";
const draftMessages = new Map();
const customEdited = new Set();

function defaultCommitMessage(sync) {
  const files = sync?.workingTree?.files ?? [];
  if (!files.length) return "chore: quick sync";
  if (files.length === 1) {
    const f = files[0];
    const verb = f.state === "untracked" ? "Add" : f.state === "deleted" ? "Remove" : "Update";
    return `${verb} ${f.path}`;
  }
  const topDirs = new Set(
    files.map((f) => {
      const idx = f.path.indexOf("/");
      return idx > 0 ? f.path.slice(0, idx) : "";
    })
  );
  if (topDirs.size === 1) {
    const only = [...topDirs][0];
    if (only) return `Update ${only}/ (${files.length} files)`;
  }
  return `Update ${files.length} files`;
}

function syncTone(sync) {
  if (!sync) return "ok";
  if (sync.workingTree?.conflicted > 0 || sync.syncState === "conflict") return "risk";
  if (
    !sync.workingTree?.clean ||
    sync.summary?.totalAhead > 0 ||
    sync.summary?.totalBehind > 0 ||
    sync.syncState === "local-only"
  ) {
    return "warn";
  }
  return "ok";
}

function statusPillText(sync) {
  if (!sync) return "";
  const wt = sync.workingTree;
  if (wt?.conflicted > 0) return `${wt.conflicted} conflict`;
  if (wt && !wt.clean) return `${wt.dirtyCount} dirty`;
  if (sync.summary?.totalAhead > 0 && sync.summary?.totalBehind > 0) {
    return `↑${sync.summary.totalAhead} ↓${sync.summary.totalBehind}`;
  }
  if (sync.summary?.totalAhead > 0) return `↑${sync.summary.totalAhead} ahead`;
  if (sync.summary?.totalBehind > 0) return `↓${sync.summary.totalBehind} behind`;
  if (sync.syncState === "local-only") return "local-only";
  return "synced";
}

function primaryActionFor(sync) {
  const wt = sync?.workingTree;
  if (wt && !wt.clean) {
    return { mode: "commit-push", label: "Commit & Push", tone: "primary" };
  }
  if (sync?.summary?.totalAhead > 0 || sync?.syncState === "local-only") {
    return { mode: "push", label: "Push to origin", tone: "primary" };
  }
  if (sync?.summary?.totalBehind > 0) {
    return { mode: "pull", label: "Pull from origin", tone: "primary" };
  }
  return { mode: "fetch", label: "Fetch & Refresh", tone: "neutral" };
}

function pagesDisplay(pages) {
  if (!pages) return { pill: "—", tone: "dim", hint: "" };
  if (pages.loading) return { pill: "checking…", tone: "dim", hint: "" };
  if (pages.available && pages.enabled) {
    const st = String(pages.status || "built").toLowerCase();
    if (st === "built") return { pill: "live", tone: "ok", hint: pages.cname || pages.htmlUrl || "" };
    if (st === "building" || st === "queued") {
      return { pill: `${st}…`, tone: "warn", hint: pages.cname || pages.htmlUrl || "" };
    }
    if (st === "errored") return { pill: "errored", tone: "risk", hint: pages.cname || pages.htmlUrl || "" };
    return { pill: st, tone: "ok", hint: pages.cname || pages.htmlUrl || "" };
  }
  if (pages.available && !pages.enabled) {
    return { pill: "not enabled", tone: "dim", hint: "" };
  }
  if (pages.reason === "gh-missing") {
    return { pill: "gh CLI needed", tone: "dim", hint: "Install gh CLI for Pages status" };
  }
  if (pages.reason === "gh-unauthenticated") {
    return { pill: "gh login", tone: "dim", hint: "Run gh auth login for Pages status" };
  }
  if (pages.reason === "no-remote" || pages.reason === "not-github") {
    return { pill: "no GitHub remote", tone: "dim", hint: "" };
  }
  return { pill: "unavailable", tone: "dim", hint: pages.error || "" };
}

function popoverSignature() {
  const s = ctx.liveSync;
  const p = ctx.livePages;
  const sp = ctx.syncPanel;
  const wt = s?.workingTree;
  const filesSig = (wt?.files ?? [])
    .slice(0, 6)
    .map((f) => `${f.code}:${f.path}`)
    .join(",");
  return [
    sp.open ? 1 : 0,
    sp.busy ? 1 : 0,
    sp.lastOk,
    sp.lastMessage,
    s?.repoPath ?? "",
    s?.headRef ?? "",
    s?.syncState ?? "",
    wt?.dirtyCount ?? 0,
    wt?.conflicted ?? 0,
    s?.summary?.totalAhead ?? 0,
    s?.summary?.totalBehind ?? 0,
    filesSig,
    p?.loading ? 1 : 0,
    p?.available ? 1 : 0,
    p?.enabled ? 1 : 0,
    p?.status ?? "",
    p?.htmlUrl ?? "",
    p?.reason ?? "",
  ].join("|");
}

function closePopover() {
  if (!ctx.syncPanel.open) return;
  ctx.syncPanel.open = false;
  lastPopoverSig = "";
  renderSyncPopover();
}

export function initSyncPopover() {
  const btn = document.getElementById("treeSyncBtn");
  const pop = document.getElementById("syncPopover");
  if (!btn || !pop) return;

  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!isDesktopRuntime() || !ctx.liveSync) return;
    if (!ctx.syncPanel.open && ctx.serverPanel.open) {
      ctx.serverPanel.open = false;
    }
    ctx.syncPanel.open = !ctx.syncPanel.open;
    if (ctx.syncPanel.open) {
      const repoPath = ctx.liveSync.repoPath;
      if (!ctx.livePages || ctx.livePages.repoPath !== repoPath) {
        ctx.onLiveAction?.({ method: "getPagesStatus" });
      }
    }
    lastPopoverSig = "";
    renderSyncPopover();
  });

  document.addEventListener("pointerdown", (event) => {
    if (!ctx.syncPanel.open) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (pop.contains(target) || btn.contains(target)) return;
    closePopover();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && ctx.syncPanel.open) {
      event.stopPropagation();
      closePopover();
    }
  });
}

export function renderSyncPopover() {
  const btn = document.getElementById("treeSyncBtn");
  const pop = document.getElementById("syncPopover");
  if (!btn || !pop) return;

  const available = isDesktopRuntime() && Boolean(ctx.liveSync);
  btn.hidden = !available;
  if (!available) {
    pop.hidden = true;
    return;
  }

  const sync = ctx.liveSync;
  const tone = syncTone(sync);
  btn.dataset.tone = tone;
  btn.setAttribute("aria-expanded", ctx.syncPanel.open ? "true" : "false");
  btn.classList.toggle("is-busy", ctx.syncPanel.busy);

  pop.hidden = !ctx.syncPanel.open;
  if (!ctx.syncPanel.open) return;

  const sig = popoverSignature();
  if (sig === lastPopoverSig && pop.childElementCount > 0) return;
  lastPopoverSig = sig;

  /* Preserve focus if user is currently editing the commit message input */
  const activeWasInput = document.activeElement?.id === "syncCommitMsg";
  clear(pop);

  const repoPath = sync.repoPath;
  const wt = sync.workingTree;
  const busy = ctx.syncPanel.busy;

  /* 1. Header: repo name, branch, status badge */
  const head = el("div", "sync-pop-head");
  const titleWrap = el("div", "sync-pop-title");
  titleWrap.appendChild(el("span", "sync-pop-repo", sync.repoName));
  titleWrap.appendChild(el("span", "sync-pop-branch", sync.headRef));
  head.appendChild(titleWrap);
  head.appendChild(el("span", `sync-pop-pill is-${tone}`, statusPillText(sync)));
  pop.appendChild(head);

  /* 2. Working tree preview */
  const body = el("div", "sync-pop-body");
  if (wt && !wt.clean && wt.files.length > 0) {
    const fileList = el("div", "sync-pop-files");
    for (const f of wt.files.slice(0, 5)) {
      const row = el("div", "sync-pop-file");
      row.appendChild(el("span", "sync-pop-code", f.code));
      row.appendChild(el("span", "sync-pop-path", f.path));
      fileList.appendChild(row);
    }
    if (wt.files.length > 5) {
      fileList.appendChild(
        el("div", "sync-pop-more", `+${wt.files.length - 5} more changed files`)
      );
    }
    body.appendChild(fileList);

    /* Editable commit message (auto-filled when not custom-edited) */
    if (!customEdited.has(repoPath) || !draftMessages.has(repoPath)) {
      draftMessages.set(repoPath, defaultCommitMessage(sync));
    }
    const msgWrap = el("div", "sync-pop-msg-wrap");
    const input = document.createElement("input");
    input.id = "syncCommitMsg";
    input.type = "text";
    input.className = "sync-pop-input";
    input.placeholder = "Commit message…";
    input.setAttribute("aria-label", "Commit message");
    input.disabled = busy;
    input.value = draftMessages.get(repoPath) ?? "";
    input.addEventListener("input", () => {
      customEdited.add(repoPath);
      draftMessages.set(repoPath, input.value);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !busy) {
        event.preventDefault();
        triggerSync("commit-push", input.value);
      }
    });
    msgWrap.appendChild(input);
    body.appendChild(msgWrap);
  } else {
    customEdited.delete(repoPath);
    draftMessages.delete(repoPath);
    body.appendChild(
      el(
        "div",
        "sync-pop-clean",
        wt?.conflicted > 0
          ? "Resolve merge conflicts before committing or pushing."
          : "Working tree clean — ready to sync."
      )
    );
  }

  /* 3. Primary + Secondary actions */
  const primary = primaryActionFor(sync);
  const actions = el("div", "sync-pop-actions");

  const primaryBtn = document.createElement("button");
  primaryBtn.type = "button";
  primaryBtn.className =
    primary.tone === "primary" ? "sync-pop-btn is-primary" : "sync-pop-btn";
  primaryBtn.disabled = busy || wt?.conflicted > 0;
  primaryBtn.textContent = busy ? "Syncing…" : primary.label;
  primaryBtn.addEventListener("click", () => {
    const msg =
      primary.mode === "commit-push"
        ? (draftMessages.get(repoPath) ?? defaultCommitMessage(sync))
        : undefined;
    triggerSync(primary.mode, msg);
  });
  actions.appendChild(primaryBtn);

  const subRow = el("div", "sync-pop-subactions");
  const fetchBtn = document.createElement("button");
  fetchBtn.type = "button";
  fetchBtn.className = "sync-pop-mini";
  fetchBtn.disabled = busy;
  fetchBtn.textContent = "Fetch";
  fetchBtn.title = "git fetch --prune";
  fetchBtn.addEventListener("click", () => triggerSync("fetch"));
  subRow.appendChild(fetchBtn);

  const pullBtn = document.createElement("button");
  pullBtn.type = "button";
  pullBtn.className = "sync-pop-mini";
  pullBtn.disabled = busy || wt?.conflicted > 0;
  pullBtn.textContent = "Pull";
  pullBtn.title = "git pull --ff-only";
  pullBtn.addEventListener("click", () => triggerSync("pull"));
  subRow.appendChild(pullBtn);

  if (primary.mode !== "push" && (sync.summary?.totalAhead > 0 || sync.syncState === "local-only")) {
    const pushBtn = document.createElement("button");
    pushBtn.type = "button";
    pushBtn.className = "sync-pop-mini";
    pushBtn.disabled = busy || wt?.conflicted > 0;
    pushBtn.textContent = "Push";
    pushBtn.title = "git push";
    pushBtn.addEventListener("click", () => triggerSync("push"));
    subRow.appendChild(pushBtn);
  }
  actions.appendChild(subRow);
  body.appendChild(actions);

  /* 4. Inline feedback line */
  if (ctx.syncPanel.lastMessage && ctx.syncPanel.lastRepoPath === repoPath) {
    const fbClass =
      ctx.syncPanel.lastOk === true
        ? "sync-pop-feedback is-ok"
        : ctx.syncPanel.lastOk === false
          ? "sync-pop-feedback is-risk"
          : "sync-pop-feedback";
    body.appendChild(el("div", fbClass, ctx.syncPanel.lastMessage));
  }

  pop.appendChild(body);

  /* 5. GitHub Pages bar */
  const pages = ctx.livePages && ctx.livePages.repoPath === repoPath ? ctx.livePages : null;
  const pInfo = pagesDisplay(pages);
  const foot = el("div", "sync-pop-pages");

  const pLeft = el("div", "sync-pop-pages-left");
  pLeft.appendChild(el("span", "sync-pop-pages-label", "PAGES"));
  pLeft.appendChild(el("span", `sync-pop-pill is-${pInfo.tone}`, pInfo.pill));
  foot.appendChild(pLeft);

  const pRight = el("div", "sync-pop-pages-right");
  if (pages?.enabled && pages?.htmlUrl) {
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "sync-pop-link";
    openBtn.textContent = "Open ↗";
    openBtn.title = pages.htmlUrl;
    openBtn.addEventListener("click", () => {
      ctx.onLiveAction?.({ method: "openExternal", params: { url: pages.htmlUrl } });
    });
    pRight.appendChild(openBtn);
  }

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "sync-pop-refresh";
  refreshBtn.textContent = "↻";
  refreshBtn.title = "Refresh GitHub Pages build status";
  refreshBtn.setAttribute("aria-label", "Refresh GitHub Pages status");
  refreshBtn.disabled = Boolean(pages?.loading);
  refreshBtn.addEventListener("click", () => {
    ctx.onLiveAction?.({ method: "getPagesStatus" });
  });
  pRight.appendChild(refreshBtn);
  foot.appendChild(pRight);
  pop.appendChild(foot);

  if (pInfo.hint && !pages?.enabled) {
    pop.appendChild(el("div", "sync-pop-hint", pInfo.hint));
  }

  if (activeWasInput) {
    const nextInput = document.getElementById("syncCommitMsg");
    if (nextInput) nextInput.focus();
  }
}

function triggerSync(mode, message) {
  const repoPath = ctx.liveSync?.repoPath;
  if (mode === "commit-push" && repoPath) {
    customEdited.delete(repoPath);
    draftMessages.delete(repoPath);
  }
  ctx.onLiveAction?.({
    method: "syncAction",
    params: { mode, message },
  });
  requestRender();
}
