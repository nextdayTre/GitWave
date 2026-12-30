/**
 * main.js — boot, render loop, transport and the hidden state mirrors.
 *
 * The document is loaded once (demo fixture), the view comes from a link, an
 * autosave or the defaults, and every gesture after that is a view change.
 */

import {
  ctx,
  getState,
  installDocument,
  oscillators,
  loadDemoDocument,
  recompute,
  registerAudioHooks,
  registerRender,
  setAgent,
  setView,
  startGesture,
} from "./app.ts";
import {
  getAudioSettings,
  notifyAgentChange,
  playGestureCue,
  playSlotGrain,
} from "./audio/engine.js";
import { initAudioUi } from "./ui/audio-ui.js";
import { installBridge } from "./bridge.ts";
import { initDesktopBridge, isDesktopRuntime } from "./desktop.ts";
import { normalizeGestureId } from "./core/gesture.ts";
import { normalizeAgentPatch } from "./core/agent.ts";
import { profileId, recallAgent } from "./core/profiles.ts";
import { buildModel } from "./core/model.ts";
import { decodeView, readFragment, shareFragment } from "./core/share.ts";
import {
  decodeSignature,
  readSignatureFragment,
  signatureFragment,
} from "./core/signature.ts";
import { shouldAutoTour } from "./core/tour.ts";
import { defaultView, focusFirstMatch, transportStep, validateView } from "./core/view.ts";
import {
  loadAutosave,
  loadSeenSnapshot,
  loadTheme,
  saveTheme,
  saveAutosave,
  saveSeenSnapshot,
} from "./state/autosave.ts";
import { drawWave } from "./render/canvas.js";
import { initCalendar, renderCalendar } from "./render/calendar.js";
import { prepareViewTransition } from "./ui/view-transition.js";
import {
  drawDepth,
  initDepthOrbit,
  initScope2d,
  invalidateCanvasSizes,
  stepSmoothWtPos,
} from "./render/depth.js";
import { drawRackFrames, initRackBar, renderRack } from "./render/rack.js";
import { initCanvasPointer, initStrip, renderStrip } from "./render/strip.js";
import { drawTension, initTension } from "./render/tension.js";
import { initReadout, renderReadout } from "./render/readout.js";
import { renderLegend } from "./ui/legend.js";
import { initTray, openTray, focusPr, renderTray } from "./ui/tray.js";
import { initHelp, openHelp } from "./ui/help.js";
import { initControls, syncControls, syncStageKnobsLive } from "./ui/controls.js";
import { drawBrowserFrames, renderBrowserGrid, renderTree } from "./ui/browser.js";
import { renderDiffView } from "./ui/diff.js";
import { initSyncPopover, renderSyncPopover } from "./ui/sync.js";
import { initServerPopover, renderServerPopover } from "./ui/server.js";
import { initCartridgeModal, openCartridgeModal, syncCartridgeDeck } from "./ui/cartridge.js";
import {
  initAgentPod,
  invalidateAgentPodSize,
  renderAgentPod,
  resolveAgentColor,
  stepAgentPodClock,
} from "./ui/agent-pod.js";
import { renderTourCard, startTour } from "./ui/tour.js";
import { initKeyboard } from "./ui/keyboard.js";
import { announce } from "./ui/status.ts";

const params = new URLSearchParams(location.search);
const fresh = params.has("fresh");
const staticMode = params.has("static");
const phaseParam = Math.max(0, Math.min(100, Number(params.get("phase")) || 0));
const selftest = params.has("selftest");
const bootGesture = normalizeGestureId(params.get("gesture"));
const gestureAtParam = params.has("at")
  ? Math.max(0, Math.min(1, Number(params.get("at"))))
  : null;

const TOUR_SEEN_KEY = "gitwave:tour-seen";
const TOUR_GRACE_MS = 1400;

function hasSeenWelcomeTour() {
  try {
    return globalThis.localStorage?.getItem(TOUR_SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

function markWelcomeTourSeen() {
  try {
    globalThis.localStorage?.setItem(TOUR_SEEN_KEY, "1");
  } catch {
    /* storage is optional */
  }
}

/**
 * First-visit welcome on the clean web build only. A short grace period lets
 * the page settle; any interaction, a shared link, a directed query, or a
 * non-browser runtime cancels it. The pod is made visible first so the tour
 * button stays discoverable after the tour restores the visitor's agent.
 */
function scheduleWelcomeTour() {
  const auto = shouldAutoTour({
    fresh,
    staticMode,
    selftest,
    paramCount: [...params.keys()].length,
    hashLength: location.hash.length,
    hidden: document.hidden,
    desktop: isDesktopRuntime(),
    seen: hasSeenWelcomeTour(),
  });
  if (!auto) return;

  let timer = 0;
  const cleanup = () => {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    window.removeEventListener("pointerdown", cancel, true);
    window.removeEventListener("keydown", cancel, true);
    window.removeEventListener("wheel", cancel, true);
    document.removeEventListener("visibilitychange", onVisibility);
  };
  const cancel = () => {
    cleanup();
    markWelcomeTourSeen();
  };
  const onVisibility = () => {
    if (document.hidden) cancel();
  };
  const begin = () => {
    cleanup();
    if (!ctx.model || !ctx.view) return;
    markWelcomeTourSeen();
    setAgent({ visible: true });
    startTour({ autoplay: true });
  };

  window.addEventListener("pointerdown", cancel, true);
  window.addEventListener("keydown", cancel, true);
  window.addEventListener("wheel", cancel, { capture: true, passive: true });
  document.addEventListener("visibilitychange", onVisibility);
  timer = window.setTimeout(begin, TOUR_GRACE_MS);
}

let frameLoopRunning = false;
let frameStart = 0;
let frameLast = 0;
let browserLast = 0;
let mirrorLast = 0;
let lfoAcc = 0;
let lfoDir = 1;
let wasPlaying = false;
let saveTimer = 0;
let hashTimer = 0;
let resizeTimer = 0;

window.addEventListener("error", () => {
  ctx.errors += 1;
});
window.addEventListener("unhandledrejection", () => {
  ctx.errors += 1;
});

function previewSignature(decoded) {
  // A link may come from anyone. Never use its name as authority to edit a saved profile.
  const same = signatureFragment(ctx.agent, resolveAgentColor()) ===
    signatureFragment(decoded, decoded.customColor);
  if (!same) ctx.agent = { ...decoded, id: "", liveConnected: ctx.agent.liveConnected };
  ctx.agent = { ...ctx.agent, visible: true, repo: ctx.doc.repo.name };
}

function boot() {
  ctx.register = params.get("register") === "1";
  if (ctx.register) document.getElementById("mode2d").textContent = "2D";
  let storage = null;
  try { if (!fresh) storage = globalThis.localStorage; } catch { /* memory only */ }
  ctx.agent = oscillators.restore(storage);
  const doc = loadDemoDocument();
  const model = buildModel(doc);
  let view = defaultView(model);
  let usedLink = false;

  const hash = readFragment(location.hash);
  if (hash) {
    const decoded = decodeView(hash, model);
    if (decoded) {
      view = decoded;
      usedLink = true;
    } else {
      announce("that link could not be read — showing the default view");
    }
  }
  if (!usedLink && !fresh) {
    const saved = loadAutosave(model);
    if (saved) view = saved;
    view.theme = loadTheme() ?? view.theme;
  }

  const override = {};
  if (params.get("theme")) override.theme = params.get("theme");
  if (params.get("span")) override.span = params.get("span");
  if (params.get("end")) override.end = params.get("end");
  if (params.has("tray")) override.tray = params.get("tray") !== "0";
  if (params.has("agents")) override.lens = { ...view.lens, agents: true };
  if (params.has("depth")) override.depth = params.get("depth") !== "0";
  if (params.has("calendar") || ctx.register) override.depth = false;
  if (params.has("rack")) override.rack = params.get("rack") !== "0";
  /* A requested gesture is a stage event, so it opens the stage. */
  if (bootGesture) {
    override.depth = true;
    if (!params.has("rack")) override.rack = false;
  }
  if (params.get("query")) override.query = params.get("query");
  if (params.has("browser")) {
    ctx.browserOpen = params.get("browser") !== "0";
    if (ctx.browserOpen) override.depth = true;
  }
  if (params.has("tree")) {
    ctx.treeOpen = params.get("tree") !== "0";
  }
  if (params.has("diff")) {
    ctx.diffOpen = params.get("diff") !== "0";
  }
  if (params.has("focus")) {
    const ref = model.refsById.get(params.get("focus"));
    if (ref) {
      override.focusRef = ref.id;
      override.focusSha = ref.tip;
    }
  }
  const spawns = params.getAll("spawn");
  if (spawns.length) {
    const names = params.getAll("name");
    const modules = spawns.slice(0, 8).map((query, index) => ({
      name: (names[index] || query || "All commits").slice(0, 40),
      query: query.slice(0, 120),
      colorKey: index % 6,
    }));
    override.depth = true;
    override.rack = true;
    override.query = modules[0].query;
    override.modules = modules;
    ctx.browserOpen = false;
  }
  if (Object.keys(override).length) {
    view = validateView({ ...view, ...override }, model).view;
  }

  let bootMatch = -1;
  if (view.query) {
    const focused = focusFirstMatch(model, view, view.query);
    view = focused.view;
    bootMatch = focused.index;
  }
  if (staticMode) ctx.morph = 4.2 + phaseParam;
  if (params.has("agent") || params.has("agentId")) {
    const id = profileId(params.get("agentId"));
    const profile = oscillators.profiles.get(id);
    if (profile) ctx.agent = recallAgent(ctx.agent, profile);
    const preview = params.has("agentName") || params.has("agentFormula") || params.has("agentColor");
    ctx.agent = normalizeAgentPatch(ctx.agent, {
      visible: params.get("agent") !== "0",
      name: params.get("agentName") || undefined,
      formula: params.get("agentFormula") || undefined,
      color: params.get("agentColor") || undefined,
      activity: params.get("agentActivity") || undefined,
      task: params.get("agentTask") || undefined,
      repo: doc.repo.name,
    });
    if (preview) ctx.agent.id = "";
  } else {
    ctx.agent = { ...ctx.agent, repo: doc.repo.name };
  }
  installDocument(doc, view);

  const signature = readSignatureFragment(location.hash);
  if (signature) {
    const decoded = decodeSignature(signature);
    if (decoded) {
      previewSignature(decoded);
      announce("agent signature applied");
    } else {
      announce("that agent signature could not be read");
    }
  }
  ctx.reducedMotion =
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (fresh) {
    ctx.seenSnapshotMs = Number.NaN;
  } else {
    ctx.seenSnapshotMs = loadSeenSnapshot(model);
  }
  recompute();
  ctx.matchIndex = bootMatch;
  if (!fresh) saveSeenSnapshot(model);
}

function advanceTransport() {
  if (!ctx.view || !ctx.model) return;
  const step = transportStep(ctx.model, ctx.view, lfoDir);
  lfoDir = step.direction;
  ctx.lfoDir = lfoDir;
  ctx.isTransportTick = true;
  try {
    setView(step.view);
    if (getAudioSettings().mode !== "off" && ctx.slots.length) {
      const lastSlot = ctx.slots[ctx.slots.length - 1];
      if (lastSlot) playSlotGrain(lastSlot, ctx.slots.length - 1, ctx.slots.length);
    }
  } finally {
    ctx.isTransportTick = false;
  }
}

function needsFrameLoop() {
  const playing = Boolean(ctx.view?.motion.playing);
  if (playing) return true;
  if (staticMode || ctx.reducedMotion) return false;
  if (ctx.gesture && ctx.gesture.frozenT === null && ctx.view?.depth) return true;
  const agentActive = ctx.agent.visible && !ctx.agent.minimized;
  return Boolean(ctx.view?.depth || agentActive);
}

function ensureFrameLoop() {
  if (!needsFrameLoop()) {
    frameLoopRunning = false;
    wasPlaying = false;
    ctx.depthPhase = 0;
    return;
  }
  if (frameLoopRunning) return;
  frameLoopRunning = true;
  const now = performance.now();
  if (!frameStart) frameStart = now;
  frameLast = now;
  browserLast = 0;
  lfoAcc = 0;
  wasPlaying = Boolean(ctx.view?.motion.playing);
  requestAnimationFrame(frameTick);
}

function frameTick(now) {
  if (!needsFrameLoop()) {
    frameLoopRunning = false;
    wasPlaying = false;
    ctx.depthPhase = 0;
    return;
  }

  const dtMs = Math.min(100, Math.max(0, now - frameLast));
  const dtSec = Math.min(0.05, Math.max(0.001, dtMs / 1000));
  frameLast = now;

  /* 1. Unified LFO transport step (phase-locked with canvas rendering — zero double-rAF) */
  const playing = Boolean(ctx.view?.motion.playing);
  if (playing) {
    if (!wasPlaying) {
      lfoAcc = 0;
      wasPlaying = true;
    }
    const rate = ctx.reducedMotion ? 1 : ctx.view.motion.rate;
    const interval = 1000 / rate;
    lfoAcc += dtMs;
    let guard = 0;
    while (lfoAcc >= interval && guard++ < 6) {
      lfoAcc -= interval;
      advanceTransport();
      if (!ctx.view?.motion.playing) break;
    }
    ctx.depthPhase = ctx.view?.motion.playing ? Math.max(0, Math.min(1, lfoAcc / interval)) : 0;
  } else if (wasPlaying) {
    wasPlaying = false;
    lfoAcc = 0;
    ctx.depthPhase = 0;
  }

  /* 2. Smoothly damped visual WT POS + ambient morph clock */
  stepSmoothWtPos(dtSec, staticMode || ctx.reducedMotion);
  if (!staticMode && !ctx.reducedMotion) {
    ctx.morph = (now - frameStart) / 1000 + phaseParam;
  }
  if (ctx.depthScan >= 0 && now - ctx.depthScan >= 750) ctx.depthScan = -1;

  /* 3. Floating Agent Oscillator (native 60fps, continuous Z scan) */
  if (!staticMode && !ctx.reducedMotion && ctx.agent.visible && !ctx.agent.minimized) {
    stepAgentPodClock(ctx.morph);
  }

  /* 4. Primary 3D wavetable viewport (native 60fps — no 25ms Rack throttle!) */
  if (!ctx.view?.depth || ctx.diffOpen) {
    /* Pause 3D stage canvas redraws while in 2D or reading commits/diffs */
  } else if (ctx.browserOpen) {
    if (ctx.browserHoverQuery !== null && now - browserLast >= 24) {
      drawBrowserFrames();
      browserLast = now;
    }
  } else if (ctx.view.rack) {
    drawRackFrames();
  } else {
    drawDepth();
    syncStageKnobsLive();
  }

  requestAnimationFrame(frameTick);
}

function schedulePersist() {
  if (fresh || !ctx.view) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (ctx.view) saveAutosave(ctx.view);
  }, 350);
}

function scheduleHash() {
  if (fresh || !ctx.view) return;
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    if (!ctx.view) return;
    try {
      const signature = signatureFragment(ctx.agent, resolveAgentColor());
      history.replaceState(null, "", `#${shareFragment(ctx.view, signature)}`);
    } catch {
      /* file:// in a locked-down browser — links still work when copied */
    }
  }, 200);
}

function updateMirrors() {
  const state = getState();
  const node = document.getElementById("gitwave-state");
  if (node && state) node.textContent = JSON.stringify(state);
}

// Reproject the live table into a sheet without changing the saved Stage camera.
function hingeCalendar(stage, entering, height) {
  const canvas = document.createElement("canvas");
  canvas.className = entering ? "calendar-hinge" : "calendar-hinge returning";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.height = height + "px";
  stage.append(canvas);
  const start = performance.now();
  const expansion = stage.clientHeight / height - 1;
  // Background tabs can suspend animation frames halfway through a transition.
  const cleanup = setTimeout(() => canvas.remove(), 600);
  function frame(now) {
    if (!canvas.isConnected) {
      clearTimeout(cleanup);
      return;
    }
    const t = Math.min(1, Math.max(0, (now - start) / 520));
    const phase = entering ? t : 1 - t;
    const tilt = phase * phase * (3 - 2 * phase);
    canvas.style.opacity = String(Math.min(1, (1 - phase) * 2.25));
    drawDepth(false, { canvas, tilt });
    canvas.style.transform = `scaleY(${1 + expansion * tilt})`;
    if (t < 1) requestAnimationFrame(frame);
    else {
      clearTimeout(cleanup);
      canvas.remove();
    }
  }
  frame(start);
}

let previousTheme;
function renderAll() {
  if (!fresh && previousTheme && previousTheme !== ctx.view.theme && !ctx.tour.active) {
    saveTheme(ctx.view.theme);
  }
  previousTheme = ctx.view.theme;
  const transportTick = ctx.isTransportTick;
  const mode = ctx.diffOpen
    ? "diff"
    : !ctx.view?.depth
      ? ctx.register ? "wave" : "calendar"
      : ctx.browserOpen
        ? "browser"
        : ctx.view.rack
          ? "rack"
          : "depth";

  /* Fast path for high-frequency LFO transport steps: skip rebuilding static DOM panels */
  if (transportTick) {
    if (mode === "wave") drawWave();
    if (mode === "calendar") renderCalendar();
    renderStrip();
    renderReadout();
    syncControls(true);
    const now = performance.now();
    if (now - mirrorLast >= 250) {
      mirrorLast = now;
      updateMirrors();
    }
    ensureFrameLoop();
    return;
  }

  invalidateCanvasSizes();
  invalidateAgentPodSize();
  if (staticMode || ctx.reducedMotion) {
    stepSmoothWtPos(0.0167, true);
  }

  const workspace = document.getElementById("workspace");
  const tree = document.getElementById("gitTree");
  if (tree) tree.hidden = !ctx.treeOpen;
  if (workspace) workspace.dataset.tree = ctx.treeOpen ? "open" : "closed";

  const stage = document.getElementById("stage");
  const previous = stage.dataset.mode;
  const changing = previous !== mode;
  if (changing) stage.querySelector(".calendar-hinge")?.remove();
  const startTransition = changing && prepareViewTransition(
    stage, previous, mode, ctx.view.query, !staticMode && !ctx.reducedMotion
  );
  const oldHeight = previous === "depth" && mode === "calendar" ? document.getElementById("stageViewport").offsetHeight : 0;
  if (stage) stage.dataset.mode = mode;

  const viewport = document.getElementById("stageViewport");
  const scope2dWrap = document.getElementById("scope2dWrap");
  const stageKnobs = document.getElementById("stageKnobs");
  const rackBar = document.getElementById("rackBar");
  const rack = document.getElementById("rack");
  const browser = document.getElementById("browser");
  const diffView = document.getElementById("diffView");

  if (viewport) viewport.hidden = mode !== "wave" && mode !== "depth";
  document.getElementById("calendar").hidden = mode !== "calendar";
  if (scope2dWrap) scope2dWrap.hidden = mode !== "depth";
  if (stageKnobs) stageKnobs.hidden = mode !== "depth";
  if (rackBar) rackBar.hidden = mode !== "rack";
  if (rack) rack.hidden = mode !== "rack";
  if (browser) browser.hidden = mode !== "browser";
  if (diffView) diffView.hidden = mode !== "diff";

  if (ctx.treeOpen) renderTree();
  renderSyncPopover();
  renderServerPopover();
  syncCartridgeDeck();

  const expanded = mode === "depth";
  for (const id of ["backBtn", "splitAuthor", "splitRef"]) {
    const node = document.getElementById(id);
    if (node) node.hidden = !expanded;
  }
  const hint = document.getElementById("hint");
  if (hint) {
    hint.hidden = mode === "diff" || mode === "calendar";
    hint.textContent =
      mode === "rack"
        ? "click an oscillator to solo · drag to scrub · double-click to expand into Stage"
        : mode === "browser"
          ? "click a wavetable to load · double-click to open 3D stage · heart to favorite"
          : mode === "depth"
            ? "drag 3D to orbit · click slot or 2D peak to inspect · double-click slot for full diff"
            : "wheel to travel · click a commit · double-click a slot for full diff";
  }

  renderStrip();
  drawTension();
  renderReadout();
  if (mode === "wave") renderLegend();
  renderTray();
  renderAgentPod();
  renderTourCard();
  if (staticMode && ctx.agent.visible && !ctx.agent.minimized) {
    stepAgentPodClock(ctx.morph);
  }

  /* Draw last. The chrome above sets the stage's final height (the strip and
   * the dock are flex siblings), and the canvas must be measured against the
   * settled layout — otherwise the first paint happens at the wrong size and
   * a later ResizeObserver corrects it. */
  if (mode === "diff") renderDiffView();
  else if (mode === "rack") renderRack();
  else if (mode === "browser") renderBrowserGrid();
  else if (mode === "depth") drawDepth(true);
  else if (mode === "calendar") renderCalendar();
  else drawWave();
  if (changing) {
    startTransition?.();
    if (!staticMode && !ctx.reducedMotion && (oldHeight || viewport.offsetHeight) &&
        ((previous === "depth" && mode === "calendar") || (previous === "calendar" && mode === "depth"))) {
      hingeCalendar(stage, mode === "calendar", oldHeight || viewport.offsetHeight);
    }
  }

  syncControls(false);
  updateMirrors();
  ensureFrameLoop();
  schedulePersist();
  scheduleHash();
}

function runSelftest() {
  setTimeout(() => {
    const canvas = document.getElementById("wave");
    const stage = document.getElementById("stage");
    const cells = Array.from(document.querySelectorAll(".slot"));
    if (!canvas || !stage) return;
    const rawRect = canvas.getBoundingClientRect();
    const cRect = rawRect.width > 0 ? rawRect : stage.getBoundingClientRect();
    let maxDelta = 0;
    let worst = null;
    for (const cell of cells) {
      const rect = cell.getBoundingClientRect();
      const expected = Number(cell.dataset.x);
      const actual = rect.left + rect.width / 2 - cRect.left;
      const delta = Math.abs(expected - actual);
      if (delta > maxDelta) {
        maxDelta = delta;
        worst = { k: cell.dataset.k, expected, actual };
      }
    }
    const result = {
      ok: document.body.dataset.ready === "true" && maxDelta <= 0.5 && ctx.errors === 0,
      ready: document.body.dataset.ready === "true",
      errors: ctx.errors,
      slotCount: cells.length,
      maxDelta: Number(maxDelta.toFixed(3)),
      worst,
      canvasWidth: Number(cRect.width.toFixed(2)),
      layout: ["version", "versionOut", "wave", "slots"].reduce((acc, id) => {
        const node = document.getElementById(id);
        if (!node) return acc;
        const rect = node.getBoundingClientRect();
        acc[id] = [Math.round(rect.left), Math.round(rect.right), Math.round(rect.width)];
        return acc;
      }, {}),
      state: getState(),
    };
    const node = document.getElementById("gitwave-selftest");
    if (node) node.textContent = JSON.stringify(result);
  }, 40);
}

try {
  boot();
  initStrip();
  initCalendar(params.get("calendar") === "month");
  initCanvasPointer();
  initDepthOrbit();
  initScope2d();
  initRackBar();
  initTension({
    open: () => {
      ctx.prFilter = null;
      openTray();
    },
    focus: (pr) => {
      ctx.prFilter = null;
      focusPr(pr);
    },
  });
  initReadout();
  initTray();
  initHelp();
  initControls();
  initSyncPopover();
  initServerPopover();
  initCartridgeModal();
  initAgentPod();
  initAudioUi();
  registerAudioHooks({
    onAgentChange: notifyAgentChange,
    onGestureStart: playGestureCue,
    getAudio: getAudioSettings,
  });
  initKeyboard();
  installBridge();
  registerRender(renderAll);
  renderAll();
  if (bootGesture) {
    startGesture(bootGesture, {
      detail: params.get("detail") ?? "",
      at: gestureAtParam,
      frozen: staticMode || ctx.reducedMotion,
    });
  }
  initDesktopBridge();
  document.body.dataset.ready = "true";
  if (params.has("help")) openHelp();
  if (params.has("cover")) openCartridgeModal("cover", { instant: staticMode });
  if (params.has("menu")) document.getElementById("themeBtn")?.click();
  if (params.has("tour") && params.get("tour") !== "0") {
    const idx = Number(params.get("chapter")) || 0;
    setAgent({ visible: true });
    startTour({ index: idx, autoplay: !staticMode });
    markWelcomeTourSeen();
  } else {
    scheduleWelcomeTour();
  }
  if (selftest) runSelftest();

  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => renderAll(), 90);
  });
  if (typeof ResizeObserver === "function") {
    const stage = document.getElementById("stage");
    if (stage) {
      const observer = new ResizeObserver(() => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => renderAll(), 90);
      });
      observer.observe(stage);
    }
  }
  window.addEventListener("hashchange", () => {
    if (!ctx.model) return;
    const hash = readFragment(location.hash);
    if (hash) {
      const decoded = decodeView(hash, ctx.model);
      if (decoded) setView(decoded);
    }
    const signature = readSignatureFragment(location.hash);
    if (!signature) return;
    const decodedAgent = decodeSignature(signature);
    if (decodedAgent) {
      previewSignature(decodedAgent);
      renderAll();
      announce("agent signature applied");
    } else {
      announce("that agent signature could not be read");
    }
  });
} catch (error) {
  const message = document.createElement("pre");
  message.style.padding = "24px";
  message.style.color = "#fb7185";
  message.style.font = "12px ui-monospace, monospace";
  message.textContent = `GitWave failed to start\n\n${String(error?.stack ?? error)}`;
  document.body.replaceChildren(message);
  ctx.errors += 1;
}
