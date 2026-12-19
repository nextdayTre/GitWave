/**
 * server.js — Local Server Launcher popover (Desktop runtime only).
 *
 * Keeps standalone `gitwave.html` 100% offline, zero-network, and zero-process:
 * the `srv` button in `01 // SOURCES` stays hidden unless running inside the
 * Tauri desktop app with an active local repository.
 *
 * Server targets are auto-detected per repository (e.g. `node review/serve.mjs`
 * or `package.json` dev/serve/start scripts) and only launched on explicit user
 * click after previewing the exact command line.
 */

import { ctx, requestRender } from "../app.ts";
import { isDesktopRuntime } from "../desktop.ts";
import { clear, el } from "./dom.js";

let lastPopoverSig = "";
const draftArgs = new Map();

function repoKey(path) {
  return String(path || "").toLowerCase();
}

function activeStatusFor(repoPath) {
  if (!repoPath) return null;
  return ctx.serverStatuses?.[repoKey(repoPath)] ?? null;
}

function isLiveStatus(st) {
  return st === "running" || st === "starting";
}

function btnTone(status) {
  if (!status) return "idle";
  if (status.status === "running") return "ok";
  if (status.status === "starting") return "warn";
  if (status.status === "error") return "risk";
  return "idle";
}

function statusPillText(status) {
  if (!status) return "stopped";
  if (status.status === "running") {
    return status.port ? `live :${status.port}` : "running";
  }
  if (status.status === "starting") return "starting…";
  if (status.status === "error") {
    return status.exitCode !== null && status.exitCode !== undefined
      ? `err (${status.exitCode})`
      : "error";
  }
  return "stopped";
}

function argDraftKey(repoPath, targetId) {
  return `${repoKey(repoPath)}::${targetId}`;
}

function selectedTarget(targets, repoPath) {
  if (!targets.length) return null;
  const saved = ctx.serverPanel.selectedTargetId;
  const active = activeStatusFor(repoPath);
  if (saved) {
    const match = targets.find((t) => t.id === saved);
    if (match) return match;
  }
  if (active?.targetId) {
    const match = targets.find((t) => t.id === active.targetId);
    if (match) return match;
  }
  return targets[0];
}

function previewCommand(target, argsText) {
  if (!target) return "";
  const trimmed = String(argsText || "").trim();
  if (target.kind === "node") {
    return trimmed ? `node ${target.label} ${trimmed}` : `node ${target.label}`;
  }
  if (target.kind === "npm") {
    return trimmed ? `${target.label} -- ${trimmed}` : target.label;
  }
  return target.displayCmd || target.label;
}

function popoverSignature() {
  const sp = ctx.serverPanel;
  const repoPath = ctx.liveSync?.repoPath ?? "";
  const st = activeStatusFor(repoPath);
  const targetsSig = (ctx.serverTargets ?? []).map((t) => `${t.id}:${t.displayCmd}`).join(",");
  const logsLen = st?.logs?.length ?? 0;
  const lastLog = logsLen > 0 ? st.logs[logsLen - 1] : "";
  return [
    sp.open ? 1 : 0,
    sp.busy ? 1 : 0,
    sp.loading ? 1 : 0,
    sp.selectedTargetId,
    sp.lastError,
    repoPath,
    targetsSig,
    st?.status ?? "",
    st?.targetId ?? "",
    st?.port ?? "",
    st?.url ?? "",
    st?.exitCode ?? "",
    logsLen,
    lastLog,
  ].join("|");
}

export function closeServerPopover() {
  if (!ctx.serverPanel.open) return;
  ctx.serverPanel.open = false;
  lastPopoverSig = "";
  renderServerPopover();
}

export function initServerPopover() {
  const btn = document.getElementById("treeServerBtn");
  const pop = document.getElementById("serverPopover");
  if (!btn || !pop) return;

  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!isDesktopRuntime() || !ctx.liveSync) return;
    if (!ctx.serverPanel.open && ctx.syncPanel.open) {
      ctx.syncPanel.open = false;
    }
    ctx.serverPanel.open = !ctx.serverPanel.open;
    if (ctx.serverPanel.open) {
      ctx.onLiveAction?.({ method: "listServerTargets" });
      ctx.onLiveAction?.({ method: "pollServerStatuses" });
    }
    lastPopoverSig = "";
    requestRender();
  });

  document.addEventListener("pointerdown", (event) => {
    if (!ctx.serverPanel.open) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (pop.contains(target) || btn.contains(target)) return;
    closeServerPopover();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && ctx.serverPanel.open) {
      event.stopPropagation();
      closeServerPopover();
    }
  });
}

export function renderServerPopover() {
  const btn = document.getElementById("treeServerBtn");
  const pop = document.getElementById("serverPopover");
  if (!btn || !pop) return;

  const available = isDesktopRuntime() && Boolean(ctx.liveSync);
  btn.hidden = !available;
  if (!available) {
    pop.hidden = true;
    return;
  }

  const repoPath = ctx.liveSync.repoPath;
  const repoName = ctx.liveSync.repoName;
  const status = activeStatusFor(repoPath);
  const tone = btnTone(status);
  const running = isLiveStatus(status?.status);
  btn.dataset.tone = tone;
  btn.classList.toggle("is-busy", ctx.serverPanel.busy || status?.status === "starting");
  btn.setAttribute("aria-expanded", ctx.serverPanel.open ? "true" : "false");
  btn.title = running
    ? `Local Server running${status?.port ? ` on :${status.port}` : ""} — click to manage or open`
    : "Local Server — start, stop, or open this repo's Node.js server";

  pop.hidden = !ctx.serverPanel.open;
  if (!ctx.serverPanel.open) return;

  const sig = popoverSignature();
  if (sig === lastPopoverSig && pop.childElementCount > 0) return;
  lastPopoverSig = sig;

  const activeElId = document.activeElement?.id ?? "";
  const prevLogEl = pop.querySelector(".srv-pop-logs");
  const stickBottom = prevLogEl
    ? prevLogEl.scrollHeight - prevLogEl.scrollTop - prevLogEl.clientHeight < 24
    : true;
  clear(pop);

  const busy = ctx.serverPanel.busy;
  const targets = Array.isArray(ctx.serverTargets) ? ctx.serverTargets : [];
  const target = selectedTarget(targets, repoPath);

  /* 1. Header */
  const head = el("div", "sync-pop-head");
  const titleWrap = el("div", "sync-pop-title");
  titleWrap.appendChild(el("span", "sync-pop-repo", repoName));
  titleWrap.appendChild(el("span", "sync-pop-branch", "local server"));
  head.appendChild(titleWrap);
  const pillClass =
    tone === "ok"
      ? "sync-pop-pill is-ok"
      : tone === "warn"
        ? "sync-pop-pill is-warn"
        : tone === "risk"
          ? "sync-pop-pill is-risk"
          : "sync-pop-pill";
  head.appendChild(el("span", pillClass, statusPillText(status)));
  pop.appendChild(head);

  /* 2. Body */
  const body = el("div", "sync-pop-body");

  if (ctx.serverPanel.loading && targets.length === 0) {
    body.appendChild(el("div", "sync-pop-clean", "Scanning repository for server scripts…"));
  } else if (targets.length === 0) {
    body.appendChild(
      el(
        "div",
        "sync-pop-clean",
        "No Node server script or dev/serve/start npm script detected in this repo."
      )
    );
  } else {
    const draftKey = argDraftKey(repoPath, target.id);
    if (!draftArgs.has(draftKey)) {
      draftArgs.set(draftKey, (target.defaultArgs ?? []).join(" "));
    }
    const currentArgs = draftArgs.get(draftKey) ?? "";

    /* Target picker (only dropdown when multiple targets exist) */
    if (targets.length > 1) {
      const selWrap = el("div", "srv-pop-field");
      selWrap.appendChild(el("label", "srv-pop-label", "TARGET"));
      const select = document.createElement("select");
      select.id = "srvTargetSelect";
      select.className = "sync-pop-input srv-pop-select";
      select.setAttribute("aria-label", "Server target");
      select.disabled = busy || running;
      for (const t of targets) {
        const opt = document.createElement("option");
        opt.value = t.id;
        opt.textContent = `${t.label} (${t.source === "package.json" ? "npm" : "node"})`;
        opt.selected = t.id === target.id;
        select.appendChild(opt);
      }
      select.addEventListener("change", () => {
        ctx.serverPanel.selectedTargetId = select.value;
        lastPopoverSig = "";
        renderServerPopover();
      });
      selWrap.appendChild(select);
      body.appendChild(selWrap);
    }

    /* Optional args input (e.g. port 4173) */
    const argsWrap = el("div", "srv-pop-field");
    argsWrap.appendChild(el("label", "srv-pop-label", "ARGS"));
    const input = document.createElement("input");
    input.id = "srvArgsInput";
    input.type = "text";
    input.className = "sync-pop-input";
    input.placeholder = target.kind === "node" ? "e.g. 4173" : "optional extra args…";
    input.setAttribute("aria-label", "Server arguments");
    input.disabled = busy || running;
    input.value = currentArgs;
    input.addEventListener("input", () => {
      draftArgs.set(draftKey, input.value);
      const prev = pop.querySelector(".srv-pop-cmd");
      if (prev) prev.textContent = previewCommand(target, input.value);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !busy && !running) {
        event.preventDefault();
        triggerStart(target.id, input.value);
      }
    });
    argsWrap.appendChild(input);
    body.appendChild(argsWrap);

    /* Exact command preview */
    const cmdLine = el(
      "div",
      "srv-pop-cmd",
      running && status?.command ? status.command : previewCommand(target, currentArgs)
    );
    cmdLine.title = "Command executed directly without shell interpolation";
    body.appendChild(cmdLine);

    /* Primary + Secondary actions */
    const actions = el("div", "sync-pop-actions");
    const primaryBtn = document.createElement("button");
    primaryBtn.type = "button";
    primaryBtn.className = running ? "sync-pop-btn is-stop" : "sync-pop-btn is-primary";
    primaryBtn.disabled = busy;
    primaryBtn.textContent = busy
      ? running
        ? "Stopping…"
        : "Starting…"
      : running
        ? "Stop Server"
        : "Start Server";
    primaryBtn.addEventListener("click", () => {
      if (running) {
        ctx.onLiveAction?.({ method: "stopServer" });
      } else {
        triggerStart(target.id, draftArgs.get(draftKey) ?? "");
      }
    });
    actions.appendChild(primaryBtn);

    const subRow = el("div", "sync-pop-subactions");
    if (running) {
      const restartBtn = document.createElement("button");
      restartBtn.type = "button";
      restartBtn.className = "sync-pop-mini";
      restartBtn.disabled = busy;
      restartBtn.textContent = "Restart";
      restartBtn.addEventListener("click", () => {
        ctx.onLiveAction?.({
          method: "restartServer",
          params: {
            targetId: status?.targetId || target.id,
            extraArgs: draftArgs.get(draftKey) ?? "",
          },
        });
      });
      subRow.appendChild(restartBtn);
    }

    const rescanBtn = document.createElement("button");
    rescanBtn.type = "button";
    rescanBtn.className = "sync-pop-mini";
    rescanBtn.disabled = busy || ctx.serverPanel.loading;
    rescanBtn.textContent = "Rescan";
    rescanBtn.title = "Re-scan repository for server scripts";
    rescanBtn.addEventListener("click", () => {
      ctx.onLiveAction?.({ method: "listServerTargets" });
    });
    subRow.appendChild(rescanBtn);
    actions.appendChild(subRow);
    body.appendChild(actions);
  }

  /* Inline error */
  if (ctx.serverPanel.lastError) {
    body.appendChild(el("div", "sync-pop-feedback is-risk", ctx.serverPanel.lastError));
  }

  /* Log tail */
  if (status?.logs && status.logs.length > 0) {
    const logWrap = el("div", "srv-pop-logs");
    for (const line of status.logs.slice(-60)) {
      logWrap.appendChild(el("div", "srv-pop-log-line", line));
    }
    body.appendChild(logWrap);
    if (stickBottom) {
      queueMicrotask(() => {
        logWrap.scrollTop = logWrap.scrollHeight;
      });
    }
  }

  pop.appendChild(body);

  /* 3. Footer bar: detected URL + Open ↗ */
  const openUrl = status?.url || (running ? target?.defaultUrl : null);
  const foot = el("div", "sync-pop-pages");
  const fLeft = el("div", "sync-pop-pages-left");
  fLeft.appendChild(el("span", "sync-pop-pages-label", "URL"));
  const urlText = openUrl
    ? openUrl.replace(/^[a-z]+:\/\//i, "")
    : target?.defaultUrl
      ? `${target.defaultUrl.replace(/^[a-z]+:\/\//i, "")} (idle)`
      : "—";
  const urlSpan = el("span", openUrl ? "srv-pop-url is-live" : "srv-pop-url", urlText);
  if (openUrl) urlSpan.title = openUrl;
  fLeft.appendChild(urlSpan);
  foot.appendChild(fLeft);

  const fRight = el("div", "sync-pop-pages-right");
  if (openUrl) {
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "sync-pop-link";
    openBtn.textContent = "Open ↗";
    openBtn.title = openUrl;
    openBtn.addEventListener("click", () => {
      ctx.onLiveAction?.({ method: "openExternal", params: { url: openUrl } });
    });
    fRight.appendChild(openBtn);
  }
  foot.appendChild(fRight);
  pop.appendChild(foot);

  if (activeElId === "srvArgsInput") {
    const nextInput = document.getElementById("srvArgsInput");
    if (nextInput && !nextInput.disabled) nextInput.focus();
  }
}

function triggerStart(targetId, extraArgs) {
  ctx.serverPanel.lastError = "";
  ctx.onLiveAction?.({
    method: "startServer",
    params: { targetId, extraArgs },
  });
  requestRender();
}
