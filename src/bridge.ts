/**
 * bridge.ts — in-page `window.gitwave` read-only agent bridge.
 *
 * Pure, zero-network, deterministic envelope `{ ok, data | error }`.
 * Works offline in standalone `gitwave.html` AND serves as the exact command
 * target for the local live companion server & MCP server.
 */

import {
  applyAgent,
  oscillators,
  ctx,
  currentGesturePose,
  getState,
  installDocument,
  requestRender,
  setAgent,
  setLiveWorkspace,
  setView,
  startGesture,
  stopGesture as haltGesture,
} from "./app.ts";
import type { LiveRepoSummary, LiveSyncState } from "./app.ts";
import { AGENT_ACTIVITIES, AGENT_FORMULAS, evaluateAgentSlice, normalizeAgentPatch } from "./core/agent.ts";
import type { AgentOscPatch } from "./core/agent.ts";
import { profileId } from "./core/profiles.ts";
import { stimulusFieldFromSlice, stimulusFieldFromSlots } from "./core/sonify.ts";
import type { AudioSettingsPatch } from "./core/sonify.ts";
import {
  auditionAgent,
  getAudioSettings,
  playAudioGlance,
  setAudioSettings,
} from "./audio/engine.js";
import {
  GESTURES,
  GESTURE_IDS,
  detectGesture,
  gestureDuration,
  normalizeGestureId,
} from "./core/gesture.ts";
import type { GestureId, ObservedRepo } from "./core/gesture.ts";
import { TOUR_CHAPTERS } from "./core/tour.ts";
import { buildModel, parseDoc } from "./core/model.ts";
import { THEME_IDS } from "./core/theme.ts";
import {
  commitDetailTool,
  compareRefsTool,
  listRefsTool,
  repoSummary,
  searchCommitsTool,
  tensionReportTool,
} from "./core/tools.ts";
import type { SpanKey, ThemeName } from "./core/types.ts";
import {
  defaultView,
  focusCommitView,
  focusFirstMatch,
  focusRefView,
  setSpan,
  validateView,
  viewAtWtPos,
} from "./core/view.ts";
import { startDepthScan } from "./render/depth.js";
import { setUiMode } from "./ui/controls.js";
import { closeDiffView, getFileViewMode, openDiffView, openFileView, openWorkingTreeDiff } from "./ui/diff.js";
import { receiveResolvedAsset, scrollToDocAnchor } from "./ui/doc-viewer.js";
import { goToTourStep, nextTourStep, prevTourStep, startTour, stopTour } from "./ui/tour.js";
import { announce } from "./ui/status.ts";

export interface BridgeEnvelope<T = unknown> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string };
}

// Legacy clients only provided a name. Give them their own profile too.
function externalAgent(patch: AgentOscPatch = {}): AgentOscPatch {
  const id = profileId(patch?.id) || profileId(patch?.name);
  return id ? { ...patch, id } : patch ?? {};
}

function ok<T>(data: T): BridgeEnvelope<T> {
  return { ok: true, data };
}

function fail(code: string, message: string): BridgeEnvelope<never> {
  return { ok: false, error: { code, message } };
}

const VALID_SPANS = new Set<string>(["7d", "30d", "90d", "all"]);
const VALID_THEMES = new Set<string>(THEME_IDS);
const VALID_MODES = new Set<string>(["rack", "stage", "browser", "calendar", "2d", "diff"]);

/** The snapshot shape the observed-gesture detector needs. */
const observedStatic = new WeakMap<object, Omit<ObservedRepo, "ahead" | "behind">>();

function observedRepo(): ObservedRepo | null {
  if (!ctx.model || !ctx.doc) return null;
  let base = observedStatic.get(ctx.doc);
  if (!base) {
    const doc = ctx.doc;
    base = {
      repoId: doc.repo.id,
      shas: doc.commits.map((commit) => commit.sha),
      mergeShas: doc.commits.filter((commit) => commit.merge).map((commit) => commit.sha),
      refNames: doc.refs.map((ref) => ref.name),
    };
    observedStatic.set(ctx.doc, base);
  }
  return {
    ...base,
    ahead: ctx.liveSync?.summary?.totalAhead ?? 0,
    behind: ctx.liveSync?.summary?.totalBehind ?? 0,
  };
}

function signatureOf(repo: ObservedRepo): string {
  const first = repo.shas.length ? repo.shas[0] : "";
  const last = repo.shas.length ? repo.shas[repo.shas.length - 1] : "";
  return [
    repo.repoId,
    repo.shas.length,
    first,
    last,
    repo.mergeShas.length,
    repo.refNames.length,
    repo.ahead,
    repo.behind,
  ].join("|");
}

function stageIsVisible(): boolean {
  const view = ctx.view;
  return Boolean(view && view.depth && !view.rack && !ctx.browserOpen && !ctx.diffOpen);
}

/**
 * Narrate a verb Git already performed. This is the read-only half of the
 * gesture system: it never runs a Git command, it only names the delta the
 * live snapshot watcher just saw.
 *
 * `liveAttached` suppresses the first attach of the live companion — connecting
 * to a repo is a connection, not a clone, and the demo shell is not a previous
 * repository.
 */
function observe(before: ObservedRepo | null, liveAttached: boolean): GestureId | null {
  if (!before || !liveAttached || !stageIsVisible()) return null;
  const next = observedRepo();
  if (!next || signatureOf(before) === signatureOf(next)) return null;
  const signal = detectGesture(before, next);
  if (!signal) return null;
  startGesture(signal.id, { detail: signal.detail });
  return signal.id;
}

export function createBridge() {
  const api = {
    schemaVersion: 1,
    tool: "gitwave",
    capabilities: [
      "read",
      "search",
      "compare",
      "steer",
      "loadDocument",
      "agentOscillator",
      "gesture",
      "audio",
      "stimulusField",
      "documentViewer",
    ] as const,

    getState(): BridgeEnvelope {
      const st = getState();
      if (!st) return fail("NOT_READY", "no repository document loaded");
      return ok(st);
    },

    repoSummary(): BridgeEnvelope {
      if (!ctx.model) return fail("NOT_READY", "no repository loaded");
      return ok(repoSummary(ctx.model));
    },

    listRefs(): BridgeEnvelope {
      if (!ctx.model) return fail("NOT_READY", "no repository loaded");
      return ok(listRefsTool(ctx.model));
    },

    searchCommits(query = "", limit = 25): BridgeEnvelope {
      if (!ctx.model) return fail("NOT_READY", "no repository loaded");
      return ok(searchCommitsTool(ctx.model, String(query ?? ""), Number(limit) || 25));
    },

    commitDetail(sha: string): BridgeEnvelope {
      if (!ctx.model) return fail("NOT_READY", "no repository loaded");
      const detail = commitDetailTool(ctx.model, String(sha ?? ""));
      if (!detail) return fail("NOT_FOUND", `commit "${sha}" not found`);
      return ok(detail);
    },

    tensionReport(): BridgeEnvelope {
      if (!ctx.model) return fail("NOT_READY", "no repository loaded");
      return ok(tensionReportTool(ctx.model));
    },

    compareRefs(baseId: string, headId: string): BridgeEnvelope {
      if (!ctx.model) return fail("NOT_READY", "no repository loaded");
      const cmp = compareRefsTool(ctx.model, String(baseId ?? ""), String(headId ?? ""));
      if (!cmp) return fail("NOT_FOUND", `could not compare "${baseId}" and "${headId}"`);
      return ok(cmp);
    },

    /* ---- View steering (strictly read-only UI transitions) ---------------- */

    setMode(mode: string): BridgeEnvelope {
      if (!ctx.model || !ctx.view) return fail("NOT_READY", "no repository loaded");
      const m = String(mode ?? "").toLowerCase();
      if (!VALID_MODES.has(m)) {
        return fail("INVALID_MODE", `mode must be one of: rack, stage, browser, calendar, 2d, diff`);
      }
      if (m === "diff") {
        openDiffView(ctx.focusCommit ?? null);
      } else {
        closeDiffView();
        setUiMode(m);
      }
      return ok(getState());
    },

    setTheme(theme: string): BridgeEnvelope {
      if (!ctx.view) return fail("NOT_READY", "no repository loaded");
      if (!VALID_THEMES.has(theme)) {
        return fail("INVALID_THEME", `unknown theme "${theme}"`);
      }
      setView({ ...ctx.view, theme: theme as ThemeName });
      return ok({ theme });
    },

    setSpan(span: string): BridgeEnvelope {
      if (!ctx.model || !ctx.view) return fail("NOT_READY", "no repository loaded");
      if (!VALID_SPANS.has(span)) {
        return fail("INVALID_SPAN", `span must be one of: 7d, 30d, 90d, all`);
      }
      setView(setSpan(ctx.model, ctx.view, span as SpanKey));
      return ok(getState());
    },

    setQuery(query: string): BridgeEnvelope {
      if (!ctx.model || !ctx.view) return fail("NOT_READY", "no repository loaded");
      const q = String(query ?? "").trim();
      if (!q) {
        ctx.matchIndex = -1;
        setView({ ...ctx.view, query: "" });
      } else {
        const focused = focusFirstMatch(ctx.model, { ...ctx.view, query: q }, q);
        ctx.matchIndex = focused.index;
        setView(focused.view);
      }
      startDepthScan();
      return ok({ query: q, matches: ctx.search.count, matchIndex: ctx.matchIndex });
    },

    focusRef(refId: string): BridgeEnvelope {
      if (!ctx.model || !ctx.view) return fail("NOT_READY", "no repository loaded");
      const ref =
        ctx.model.refsById.get(refId) ??
        ctx.model.doc.refs.find((r) => r.name === refId || r.id.includes(refId));
      if (!ref) return fail("NOT_FOUND", `ref "${refId}" not found`);
      closeDiffView();
      setView(focusRefView(ctx.model, ctx.view, ref));
      return ok({ ref: ref.id, tip: ref.tip });
    },

    focusCommit(sha: string, opts?: { openDiff?: boolean }): BridgeEnvelope {
      if (!ctx.model || !ctx.view) return fail("NOT_READY", "no repository loaded");
      const detail = commitDetailTool(ctx.model, String(sha ?? ""));
      if (!detail) return fail("NOT_FOUND", `commit "${sha}" not found`);
      const commit = ctx.model.commitBySha.get(detail.sha);
      if (!commit) return fail("NOT_FOUND", `commit "${sha}" not found`);
      if (opts?.openDiff) {
        openDiffView(commit);
      } else {
        setView(focusCommitView(ctx.model, ctx.view, commit));
      }
      return ok({ sha: commit.sha, subject: commit.subject, diffOpen: ctx.diffOpen });
    },

    spawnRack(modules: Array<{ name?: string; query: string; colorKey?: number }>): BridgeEnvelope {
      if (!ctx.model || !ctx.view) return fail("NOT_READY", "no repository loaded");
      if (!Array.isArray(modules) || modules.length === 0) {
        return fail("INVALID_MODULES", "provide at least one module with a query");
      }
      const nextModules = modules.slice(0, 8).map((m, idx) => ({
        name: String(m.name || m.query || "All Commits").slice(0, 40),
        query: String(m.query ?? "").slice(0, 120),
        colorKey: typeof m.colorKey === "number" ? Math.abs(Math.round(m.colorKey)) % 6 : idx % 6,
      }));
      closeDiffView();
      ctx.browserOpen = false;
      const base = ctx.view.span === "all" ? setSpan(ctx.model, ctx.view, "90d") : ctx.view;
      const next = validateView(
        {
          ...base,
          depth: true,
          rack: true,
          query: nextModules[0].query,
          modules: nextModules,
        },
        ctx.model
      ).view;
      const focused = nextModules[0].query
        ? focusFirstMatch(ctx.model, next, nextModules[0].query)
        : { view: next, index: -1 };
      ctx.matchIndex = focused.index;
      setView(focused.view);
      startDepthScan();
      return ok({ modules: nextModules, state: getState() });
    },

    setWtPos(pos: number): BridgeEnvelope {
      if (!ctx.model || !ctx.view) return fail("NOT_READY", "no repository loaded");
      const n = Number(pos);
      if (!Number.isFinite(n)) return fail("INVALID_POS", "pos must be a number between 0 and 1");
      const clamped = Math.max(0, Math.min(1, n));
      const base = ctx.view.span === "all" ? setSpan(ctx.model, ctx.view, "90d") : ctx.view;
      setView(viewAtWtPos(ctx.model, base, clamped, ctx.search.shas, true));
      return ok({ wtPos: clamped, end: ctx.view?.end });
    },

    loadDocument(
      rawDoc: unknown,
      opts?: { preserveTheme?: boolean; leaveBrowser?: boolean; announceText?: string }
    ): BridgeEnvelope {
      const parsed = parseDoc(rawDoc);
      if (!parsed.ok) {
        return fail("INVALID_DOCUMENT", parsed.errors.join("; "));
      }
      const prevTheme = ctx.view?.theme;
      const prevDepth = ctx.view?.depth;
      const prevRack = ctx.view?.rack;
      const model = buildModel(parsed.doc);
      let nextView = defaultView(model);
      if (opts?.preserveTheme !== false && prevTheme) {
        nextView = {
          ...nextView,
          theme: prevTheme,
          depth: typeof prevDepth === "boolean" ? prevDepth : nextView.depth,
          rack: typeof prevRack === "boolean" ? prevRack : nextView.rack,
        };
      }
      nextView = validateView(nextView, model).view;
      if (opts?.leaveBrowser !== false) {
        ctx.browserOpen = false;
        closeDiffView();
      }
      installDocument(parsed.doc, nextView);
      ctx.seenSnapshotMs = Number.NaN;
      setAgent({ repo: parsed.doc.repo.name });
      requestRender();
      announce(
        opts?.announceText ??
          `loaded ${parsed.doc.repo.name} — ${parsed.doc.commits.length} commits`
      );
      return ok(repoSummary(model));
    },

    /* ---- Floating Agent Oscillator API ----------------------------------- */

    getAgent(): BridgeEnvelope {
      return ok({ ...ctx.agent, params: { ...ctx.agent.params } });
    },

    setAgent(patch: AgentOscPatch): BridgeEnvelope {
      const updated = setAgent(externalAgent(patch));
      return ok({ ...updated, params: { ...updated.params } });
    },

    listAgentProfiles(): BridgeEnvelope {
      return ok([...oscillators.profiles.values()].map(p => ({ ...p, params: { ...p.params } })));
    },

    listAgentFormulas(): BridgeEnvelope {
      return ok(AGENT_FORMULAS);
    },

    listAgentActivities(): BridgeEnvelope {
      return ok(AGENT_ACTIVITIES);
    },

    /* ---- Stage gesture API (the Git verb vocabulary) ---------------------- */

    listGestures(): BridgeEnvelope {
      return ok(
        GESTURES.map((gesture) => ({
          id: gesture.id,
          label: gesture.label,
          verb: gesture.verb,
          outcome: gesture.outcome,
          physics: gesture.physics,
          tone: gesture.tone,
          durationMs: gesture.durationMs,
          phases: gesture.phases.map((phase) => phase.id),
        }))
      );
    },

    playGesture(id: string, opts?: { detail?: string; at?: number | null }): BridgeEnvelope {
      if (!ctx.view || !ctx.model) return fail("NOT_READY", "no repository loaded");
      const gestureId = normalizeGestureId(id);
      if (!gestureId) {
        return fail("INVALID_GESTURE", `gesture must be one of: ${GESTURE_IDS.join(", ")}`);
      }
      if (!stageIsVisible()) setUiMode("stage");
      const at = typeof opts?.at === "number" && Number.isFinite(opts.at) ? opts.at : null;
      const run = startGesture(gestureId, {
        detail: typeof opts?.detail === "string" ? opts.detail : "",
        at,
      });
      return ok({
        gesture: run.id,
        detail: run.detail,
        durationMs: gestureDuration(gestureId),
        frozen: run.frozenT !== null,
      });
    },

    getGesture(): BridgeEnvelope {
      const pose = currentGesturePose();
      if (!pose) return ok(null);
      return ok({
        id: pose.id,
        phase: pose.phase,
        verb: pose.verb,
        detail: pose.detail,
        progress: Number(pose.progress.toFixed(3)),
        tone: pose.tone,
        done: pose.done,
      });
    },

    stopGesture(): BridgeEnvelope {
      haltGesture();
      return ok({ gesture: null });
    },

    /* ---- Live Acoustic & Sparse Tactile Stimulus API ---------------------- */

    getAudio(): BridgeEnvelope {
      return ok(getAudioSettings());
    },

    setAudio(patch: AudioSettingsPatch): BridgeEnvelope {
      return ok(setAudioSettings(patch ?? {}));
    },

    playAudioGlance(opts?: { durationSec?: number; speak?: boolean }): BridgeEnvelope {
      if (!ctx.doc || !ctx.window) return fail("NOT_READY", "no repository loaded");
      const res = playAudioGlance({
        autoEnable: true,
        durationSec: opts?.durationSec,
        speak: opts?.speak,
      });
      return ok(res ?? { events: 0 });
    },

    auditionAgent(): BridgeEnvelope {
      auditionAgent(ctx.agent, { autoEnable: true, announce: true });
      return ok({ agent: ctx.agent.name, formula: ctx.agent.formula, activity: ctx.agent.activity });
    },

    /**
     * Sparse `[0..1]` tactile stimulus projection: `0` = flat resting surface,
     * `> 0` = active green information emerging into 3D.
     */
    getStimulusField(opts?: { cols?: number }): BridgeEnvelope {
      if (!ctx.slots?.length) return fail("NOT_READY", "no repository loaded");
      const cols = typeof opts?.cols === "number" ? opts.cols : 32;
      const repoField = Array.from(stimulusFieldFromSlots(ctx.slots), (v) => Number(v.toFixed(4)));
      const agentSlice = evaluateAgentSlice(ctx.agent, 0.25, ctx.morph || 0, 64);
      const agentField = Array.from(stimulusFieldFromSlice(agentSlice, cols), (v) => Number(v.toFixed(4)));
      return ok({
        cols: repoField.length,
        repo: repoField,
        agent: agentField,
        agentActivity: ctx.agent.activity,
        openPrs: ctx.prs.length,
      });
    },

    /* ---- Live Workspace (Burn Tray + Cartridge Shelf) & Welcome Tour ----- */

    /**
     * Atomic single-render live update: applies doc, sync radar, repo shelf,
     * and agent state in ONE pass so switching repos produces zero stutter.
     */
    applyLiveState(payload: {
      doc?: unknown;
      sync?: LiveSyncState | null;
      repos?: LiveRepoSummary[];
      agent?: AgentOscPatch;
      onAction?: ((action: { method: string; params?: Record<string, unknown> }) => void) | null;
      preserveMode?: boolean;
      announceText?: string;
    }): BridgeEnvelope {
      const p = payload ?? {};
      const before = observedRepo();
      const liveAttached = ctx.liveSync !== null;
      if ("sync" in p) ctx.liveSync = p.sync ?? null;
      if (Array.isArray(p.repos)) ctx.liveRepos = p.repos;
      if ("onAction" in p) ctx.onLiveAction = p.onAction ?? null;
      ctx.loadingRepo = null;

      if (p.doc) {
        const parsed = parseDoc(p.doc);
        if (!parsed.ok) {
          requestRender();
          return fail("INVALID_DOCUMENT", parsed.errors.join("; "));
        }
        const prevTheme = ctx.view?.theme;
        const prevDepth = ctx.view?.depth;
        const prevRack = ctx.view?.rack;
        const prevRepoId = ctx.doc?.repo.id;
        const switchedRepo = prevRepoId !== parsed.doc.repo.id;
        const model = buildModel(parsed.doc);
        let nextView = defaultView(model);
        if (prevTheme) {
          nextView = {
            ...nextView,
            theme: prevTheme,
            depth: typeof prevDepth === "boolean" ? prevDepth : nextView.depth,
            rack: typeof prevRack === "boolean" ? prevRack : nextView.rack,
          };
        }
        nextView = validateView(nextView, model).view;
        if (switchedRepo) {
          ctx.diffOpen = false;
          ctx.diffTarget = "commit";
          ctx.diffFile = null;
          ctx.docParsed = null;
          ctx.docAnchor = null;
          ctx.docAssetCache.clear();
          if (p.preserveMode === false) ctx.browserOpen = false;
        }
        installDocument(parsed.doc, nextView);
        ctx.seenSnapshotMs = Number.NaN;
        ctx.agent = normalizeAgentPatch(ctx.agent, { repo: parsed.doc.repo.name });
      }

      if (p.agent) {
        ctx.agent = applyAgent(externalAgent(p.agent));
      }

      const observed = observe(before, liveAttached);
      requestRender();
      if (p.announceText) announce(p.announceText);
      return ok({
        repo: ctx.doc?.repo.name ?? null,
        syncState: ctx.liveSync?.syncState ?? null,
        repoCount: ctx.liveRepos.length,
        observedGesture: observed,
      });
    },

    setLiveWorkspace(patch: {
      sync?: LiveSyncState | null;
      repos?: LiveRepoSummary[];
      onAction?: ((action: { method: string; params?: Record<string, unknown> }) => void) | null;
    }): BridgeEnvelope {
      const before = observedRepo();
      const liveAttached = ctx.liveSync !== null;
      setLiveWorkspace(patch ?? {});
      const observed = observe(before, liveAttached);
      return ok({
        repo: ctx.liveSync?.repoName ?? null,
        syncState: ctx.liveSync?.syncState ?? null,
        dirtyCount: ctx.liveSync?.workingTree?.dirtyCount ?? 0,
        repoCount: ctx.liveRepos.length,
        observedGesture: observed,
      });
    },

    openWorkingTreeDiff(filePath?: string): BridgeEnvelope {
      if (!ctx.model || !ctx.view) return fail("NOT_READY", "no repository loaded");
      openWorkingTreeDiff(filePath ?? null);
      return ok({ diffOpen: true, diffTarget: "working-tree", file: filePath ?? null });
    },

    openFilePreview(
      filePath: string,
      opts?: {
        anchor?: string;
        viewMode?: "rendered" | "raw";
        standalone?: boolean;
        standaloneDir?: string;
        absPath?: string;
        preloaded?: Record<string, unknown>;
      }
    ): BridgeEnvelope {
      if (!ctx.model || !ctx.view) return fail("NOT_READY", "no repository loaded");
      openFileView(String(filePath ?? ""), opts ?? {});
      return ok({
        diffOpen: true,
        diffTarget: "file",
        path: filePath,
        anchor: opts?.anchor ?? null,
      });
    },

    setFilePreview(data: {
      path: string;
      sizeBytes?: number;
      lineCount?: number;
      binary?: boolean;
      truncated?: boolean;
      content?: string;
      error?: string;
      standalone?: boolean;
      standaloneDir?: string;
      absPath?: string;
      isImage?: boolean;
      mime?: string;
      dataBase64?: string;
    }): BridgeEnvelope {
      if (!data || typeof data.path !== "string") {
        return fail("INVALID_FILE", "file preview requires a path");
      }
      if (ctx.diffTarget === "file" && ctx.diffFile === data.path) {
        ctx.filePreview = { ...data, loading: false };
        requestRender();
      }
      return ok({ path: data.path, loaded: !data.error });
    },

    setAssetPreview(data: {
      key?: string;
      path: string;
      mime?: string;
      sizeBytes?: number;
      dataBase64?: string;
      standaloneDir?: string;
      error?: string;
    }): BridgeEnvelope {
      if (!data || typeof data.path !== "string") {
        return fail("INVALID_ASSET", "asset preview requires a path");
      }
      receiveResolvedAsset(data);
      return ok({ path: data.path, loaded: !data.error });
    },

    getDocumentOutline(): BridgeEnvelope {
      if (!ctx.diffOpen || ctx.diffTarget !== "file" || !ctx.diffFile) {
        return ok(null);
      }
      const parsed = ctx.docParsed;
      if (!parsed) {
        return ok({
          path: ctx.diffFile,
          mode: getFileViewMode(),
          title: ctx.diffFile,
          headings: [],
          figures: [],
          links: [],
          wordCount: 0,
          plainSummary: "",
        });
      }
      return ok({
        path: ctx.diffFile,
        mode: getFileViewMode(),
        title: parsed.title,
        headings: parsed.headings,
        figures: parsed.figures,
        links: parsed.links,
        wordCount: parsed.wordCount,
        readingMinutes: parsed.readingMinutes,
        plainSummary: parsed.plainSummary,
      });
    },

    scrollToHeading(anchorId: string): BridgeEnvelope {
      const found = scrollToDocAnchor(String(anchorId ?? ""));
      if (!found) return fail("NOT_FOUND", `heading or figure "${anchorId}" not found`);
      return ok({ anchor: anchorId, scrolled: true });
    },

    startTour(opts?: { index?: number; autoplay?: boolean }): BridgeEnvelope {
      if (!ctx.model || !ctx.view) return fail("NOT_READY", "no repository loaded");
      startTour(opts ?? {});
      return ok({ ...ctx.tour, chapters: TOUR_CHAPTERS.length });
    },

    stopTour(opts?: { restore?: boolean }): BridgeEnvelope {
      stopTour(opts ?? {});
      return ok({ ...ctx.tour });
    },

    goToTourStep(index: number): BridgeEnvelope {
      if (!ctx.model || !ctx.view) return fail("NOT_READY", "no repository loaded");
      goToTourStep(index);
      return ok({ ...ctx.tour });
    },

    /* ---- Unified JSON command dispatcher (for live bridge / MCP) --------- */

    dispatch(cmd: { method?: string; params?: Record<string, unknown> }): BridgeEnvelope {
      if (!cmd || typeof cmd !== "object" || typeof cmd.method !== "string") {
        return fail("INVALID_COMMAND", "command requires a method string");
      }
      const p = cmd.params ?? {};
      switch (cmd.method) {
        case "getState":
          return api.getState();
        case "repoSummary":
          return api.repoSummary();
        case "listRefs":
          return api.listRefs();
        case "searchCommits":
          return api.searchCommits(String(p.query ?? ""), Number(p.limit) || 25);
        case "commitDetail":
          return api.commitDetail(String(p.sha ?? ""));
        case "tensionReport":
          return api.tensionReport();
        case "compareRefs":
          return api.compareRefs(String(p.base ?? ""), String(p.head ?? ""));
        case "setMode":
          return api.setMode(String(p.mode ?? ""));
        case "setTheme":
          return api.setTheme(String(p.theme ?? ""));
        case "setSpan":
          return api.setSpan(String(p.span ?? ""));
        case "setQuery":
          return api.setQuery(String(p.query ?? ""));
        case "focusRef":
          return api.focusRef(String(p.ref ?? ""));
        case "focusCommit":
          return api.focusCommit(String(p.sha ?? ""), { openDiff: Boolean(p.openDiff) });
        case "spawnRack":
          return api.spawnRack(Array.isArray(p.modules) ? (p.modules as Array<{ name?: string; query: string; colorKey?: number }>) : []);
        case "setWtPos":
          return api.setWtPos(Number(p.pos));
        case "loadDocument":
          return api.loadDocument(p.doc, {
            preserveTheme: p.preserveTheme !== false,
            announceText: typeof p.announce === "string" ? p.announce : undefined,
          });
        case "setAgent":
          return api.setAgent(p as AgentOscPatch);
        case "getAgent":
          return api.getAgent();
        case "listAgentProfiles":
          return api.listAgentProfiles();
        case "listGestures":
          return api.listGestures();
        case "playGesture":
          return api.playGesture(String(p.gesture ?? p.id ?? ""), {
            detail: typeof p.detail === "string" ? p.detail : "",
            at: typeof p.at === "number" ? p.at : null,
          });
        case "getGesture":
          return api.getGesture();
        case "stopGesture":
          return api.stopGesture();
        case "getAudio":
          return api.getAudio();
        case "setAudio":
          return api.setAudio(p as AudioSettingsPatch);
        case "playAudioGlance":
          return api.playAudioGlance({
            durationSec: typeof p.durationSec === "number" ? p.durationSec : undefined,
            speak: typeof p.speak === "boolean" ? p.speak : undefined,
          });
        case "auditionAgent":
          return api.auditionAgent();
        case "getStimulusField":
          return api.getStimulusField({
            cols: typeof p.cols === "number" ? p.cols : undefined,
          });
        case "openWorkingTreeDiff":
          return api.openWorkingTreeDiff(typeof p.file === "string" ? p.file : undefined);
        case "openFilePreview":
          return api.openFilePreview(
            typeof p.path === "string"
              ? p.path
              : typeof p.filePath === "string"
                ? p.filePath
                : "",
            {
              anchor: typeof p.anchor === "string" ? p.anchor : undefined,
              viewMode: p.viewMode === "raw" || p.viewMode === "rendered" ? p.viewMode : undefined,
            }
          );
        case "getDocumentOutline":
          return api.getDocumentOutline();
        case "scrollToHeading":
          return api.scrollToHeading(String(p.anchor ?? p.id ?? ""));
        case "startTour":
          return api.startTour({
            index: typeof p.index === "number" ? p.index : 0,
            autoplay: p.autoplay !== false,
          });
        case "stopTour":
          return api.stopTour({ restore: p.restore !== false });
        case "nextTourStep":
          nextTourStep();
          return ok({ ...ctx.tour });
        case "prevTourStep":
          prevTourStep();
          return ok({ ...ctx.tour });
        case "goToTourStep":
          return api.goToTourStep(Number(p.index) || 0);
        default:
          return fail("UNKNOWN_METHOD", `unknown gitwave method "${cmd.method}"`);
      }
    },
  };

  return api;
}

export function installBridge() {
  const bridge = createBridge();
  (window as unknown as { gitwave?: ReturnType<typeof createBridge> }).gitwave = bridge;
  return bridge;
}
