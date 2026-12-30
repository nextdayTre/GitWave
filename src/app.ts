/**
 * app.ts — the runtime context shared by every renderer.
 *
 * One document, one view, one derived frame. `setView` is the only mutation
 * point; it recomputes the frame and asks the shell to render. The document is
 * frozen at install.
 */

import demoDoc from "./data/demo.gitwave.json";
import { buildModel, freezeDoc, parseDoc } from "./core/model.ts";
import {
  SLOT_COUNT,
  buildSlots,
  effectiveCeiling,
  isoOf,
  refWave,
  windowFor,
} from "./core/samples.ts";
import type { Slot, WavePoint } from "./core/samples.ts";
import { openPrs, commitsSince } from "./core/refs.ts";
import type { PrView } from "./core/refs.ts";
import { searchCommits } from "./core/search.ts";
import type { SearchState } from "./core/search.ts";
import { depthSlices } from "./core/depth.ts";
import type { DepthSlice } from "./core/depth.ts";
import { defaultAgentConfig, normalizeAgentPatch } from "./core/agent.ts";
import { Oscillators } from "./state/oscillators.ts";
import type { AgentOscConfig, AgentOscPatch } from "./core/agent.ts";
import { gestureDef, gesturePose } from "./core/gesture.ts";
import type { GestureId, GesturePose } from "./core/gesture.ts";
import { initialTourState } from "./core/tour.ts";
import type { TourState } from "./core/tour.ts";
import type { MarkdownDocument } from "./core/markdown.ts";
import type { CommitFileChange, GitRef, Model, RepoDoc, View } from "./core/types.ts";

export interface LiveWorkingChange extends CommitFileChange {
  state?: string;
}

export interface LiveWorkingFile {
  code: string;
  state: string;
  path: string;
}

export interface LiveBranchSync {
  name: string;
  current: boolean;
  tip: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone?: boolean;
  localOnly: boolean;
}

export interface RepoTreeFolder {
  name: string;
  path: string;
  fileCount: number;
  dirtyCount: number;
  sampleFiles: string[];
}

export interface RepoTreeFile {
  name: string;
  path: string;
  dirty: boolean;
}

export interface RepoFileTree {
  totalFiles: number;
  folders: RepoTreeFolder[];
  rootFiles: RepoTreeFile[];
  allFiles?: string[];
}

export interface FilePreviewState {
  path: string;
  loading?: boolean;
  sizeBytes?: number;
  lineCount?: number;
  binary?: boolean;
  truncated?: boolean;
  content?: string;
  error?: string;
  /** True when opened outside any Git repo (e.g. CLI / Windows "Open With"). */
  standalone?: boolean;
  /** Allowed parent folder for sibling relative images in standalone mode. */
  standaloneDir?: string;
  /** Original absolute path when opened in standalone mode. */
  absPath?: string;
  /** Image preview metadata for direct binary image viewing. */
  isImage?: boolean;
  mime?: string;
  dataBase64?: string;
}

export interface DocAssetEntry {
  key: string;
  path: string;
  loading?: boolean;
  dataUrl?: string;
  mime?: string;
  sizeBytes?: number;
  error?: string;
}

export interface LiveSyncState {
  repoPath: string;
  repoName: string;
  headRef: string;
  remoteUrl: string | null;
  syncState: string;
  unborn?: boolean;
  tree?: RepoFileTree;
  workingTree: {
    clean: boolean;
    dirtyCount: number;
    staged: number;
    modified: number;
    untracked: number;
    conflicted: number;
    files: LiveWorkingFile[];
    changes?: LiveWorkingChange[];
  };
  branches: LiveBranchSync[];
  remoteOnlyBranches: string[];
  summary: {
    dirtyCount: number;
    totalAhead: number;
    totalBehind: number;
    unpushedBranches: number;
    remoteOnlyCount: number;
  };
}

export interface LiveRepoSummary {
  repoPath: string;
  repoName: string;
  headRef: string;
  syncState: string;
  unborn?: boolean;
  summary: {
    dirtyCount: number;
    totalAhead: number;
    totalBehind: number;
    unpushedBranches: number;
    remoteOnlyCount: number;
  };
}

export interface LivePagesState {
  repoPath: string;
  loading?: boolean;
  available?: boolean;
  enabled?: boolean;
  owner?: string;
  repo?: string;
  htmlUrl?: string | null;
  cname?: string | null;
  buildType?: string;
  branch?: string | null;
  path?: string | null;
  status?: string | null;
  updatedAt?: string | null;
  reason?: string;
  error?: string;
}

export interface SyncPanelState {
  open: boolean;
  busy: boolean;
  lastOk: boolean | null;
  lastMessage: string;
  lastRepoPath: string;
}

export interface ServerTarget {
  id: string;
  label: string;
  kind: "node" | "npm" | string;
  program: string;
  defaultArgs: string[];
  defaultUrl: string | null;
  displayCmd: string;
  source: string;
}

export interface ServerStatus {
  repoPath: string;
  repoName: string;
  targetId: string;
  label: string;
  command: string;
  pid: number;
  status: "starting" | "running" | "stopped" | "error" | string;
  url: string | null;
  defaultUrl: string | null;
  port: number | null;
  exitCode: number | null;
  logs: string[];
}

export interface ServerPanelState {
  open: boolean;
  busy: boolean;
  loading: boolean;
  repoPath: string;
  selectedTargetId: string;
  lastError: string;
}

export interface Wave {
  ref: GitRef;
  points: WavePoint[];
}

export interface Palette {
  bg: string;
  stageGlow: string;
  panel: string;
  panelHi: string;
  panelHover: string;
  line: string;
  lineSoft: string;
  lineHi: string;
  text: string;
  dim: string;
  dimmer: string;
  handle: string;
  ok: string;
  okHi: string;
  okLow: string;
  open: string;
  risk: string;
  agent: string;
  review: string;
  depth: string;
  identity: string[];
}

export interface Metric {
  label: string;
  color: string;
  shas: Set<string> | null;
  ceiling: number;
  ref: GitRef | null;
}

export interface OscParams {
  /** null = follow live ambient sweep; 0..1 = manual WT POS knob */
  pos: number | null;
  /** 0..1 = 3D depth spread / tilt */
  depth: number;
  /** 0..1 = harmonic sculpt smoothness */
  smooth: number;
}

export interface CameraState {
  yaw: number;
  pitch: number;
  targetYaw: number;
  targetPitch: number;
}

/**
 * Deterministic front-facing Stage pose used for Cover Jacket renders and the
 * Cover Art preview glide: dead-center symmetrical yaw, classic elevation, full
 * depth & smooth sculpt, playhead anchored at HEAD (wtPos = 1).
 */
export const CANONICAL_COVER_POSE = Object.freeze({
  yaw: 0,
  pitch: 0.56,
  depth: 1,
  smooth: 1,
  wtPos: 1,
  breathPhase: 0,
});

/**
 * One live gesture on the stage. The clock lives here, not in the renderer, so
 * a capture can pin `frozenT` and the same frame reproduces exactly.
 */
export interface GestureRun {
  id: GestureId;
  /** `performance.now()` at ignition; ignored when `frozenT` is set. */
  startedAt: number;
  /** Plain-text subject for the chyron. */
  detail: string;
  /** Pinned normalized time for static captures and reduced motion. */
  frozenT: number | null;
}

export interface AppContext {
  doc: RepoDoc | null;
  model: Model | null;
  view: View | null;
  window: ReturnType<typeof windowFor> | null;
  slots: Slot[];
  metric: Metric | null;
  depthSlices: DepthSlice[];
  depthPhase: number;
  lfoDir: number;
  depthScan: number;
  /** Timestamp (`performance.now()`) of the Cover PNG export scanner sweep (-1 when idle). */
  coverScan: number;
  /** Ambient render clock (seconds) for the fluid 3D surfaces. */
  morph: number;
  /** Smoothly damped WT POS [0..1] for fluid visual glide without adding latency. */
  smoothWtPos: number | null;
  /** True during high-frequency LFO transport ticks to skip rebuilding static panels. */
  isTransportTick: boolean;
  /** Whether all Rack oscillators scrub WT POS in lockstep with the repo read head. */
  rackSync: boolean;
  /** UI sub-mode when in 3D: 'rack' | 'stage' | 'browser', or '2d' when depth=false. */
  browserOpen: boolean;
  register: boolean;
  /** Full Commit/Diff inspector overlay replacing the Rack/Stage wavetable view. */
  diffOpen: boolean;
  /** Whether the inspector is viewing a committed slice, live Burn Tray, or File/Folder preview. */
  diffTarget: "commit" | "working-tree" | "file";
  /** Currently selected file or folder path inside the Diff / File inspector. */
  diffFile: string | null;
  /** Read-only file preview payload loaded via live companion (null when none). */
  filePreview: FilePreviewState | null;
  /** Parsed AST/outline of the active rendered Markdown document (null when none). */
  docParsed: MarkdownDocument | null;
  /** Pending heading anchor to scroll & focus after opening a Markdown document. */
  docAnchor: string | null;
  /** Whether the collapsible Document Outline rail is expanded. */
  docOutlineOpen: boolean;
  /** Session cache of resolved local image assets keyed by scope+path. */
  docAssetCache: Map<string, DocAssetEntry>;
  /** Kilohearts left Git tree sidebar visibility. */
  treeOpen: boolean;
  /** Active category in the Kilohearts tree / browser grid. */
  treeCategory: "all" | "contents" | "favorites" | "presets" | "branches" | "authors";
  /** Favorited filter queries (Kilohearts heart icons). */
  favorites: Set<string>;
  /** Interactive 3D camera angles for the Hero Stage. */
  camera: CameraState;
  /** Per-oscillator rotary knob parameters keyed by module query. */
  oscParams: Map<string, OscParams>;
  /** Hero stage rotary knob parameters. */
  stageParams: OscParams;
  /** Hovered browser thumbnail query for silky hover-scan feedback. */
  browserHoverQuery: string | null;
  /** Cached active slice telemetry (WT POS 0=oldest..1=now). */
  activeWtPos: number;
  activeSliceCount: number;
  activeSliceChurn: number;
  activeSliceDate: string;
  search: SearchState;
  matchIndex: number;
  waves: Wave[];
  prs: PrView[];
  prsByRef: Map<string, PrView>;
  focusCommit: import("./core/types.ts").Commit | null;
  focusRef: GitRef | null;
  palette: Palette | null;
  paletteTheme: string;
  hoverSlot: number;
  prFilter: { x: number; y: number; r: number } | null;
  reducedMotion: boolean;
  seenSnapshotMs: number;
  newCount: number;
  errors: number;
  /** Floating Agent Oscillator ("Agent Synth Avatar") configuration & live task state. */
  agent: AgentOscConfig;
  /** Live Local ↔ GitHub sync radar state (populated by live companion or bridge). */
  liveSync: LiveSyncState | null;
  /** Live GitHub Pages deployment status for the active repo (desktop only). */
  livePages: LivePagesState | null;
  /** Quick Sync popover UI state (desktop only). */
  syncPanel: SyncPanelState;
  /** Detected local server targets for the active repo (desktop only). */
  serverTargets: ServerTarget[];
  /** Live managed server statuses keyed by normalized lowercase repoPath (desktop only). */
  serverStatuses: Record<string, ServerStatus>;
  /** Local Server Runner popover UI state (desktop only). */
  serverPanel: ServerPanelState;
  /** Discovered local Git repositories ("Cartridge Shelf"). */
  liveRepos: LiveRepoSummary[];
  /** Path of a repository currently being switched to (for subtle visual pending state). */
  loadingRepo: string | null;
  /** Callback registered only by localhost live-bridge.js to request repo loads/refreshes. */
  onLiveAction: ((action: { method: string; params?: Record<string, unknown> }) => void) | null;
  /** Choreographed Welcome Walkthrough state. */
  tour: TourState;
  /** The Git verb currently playing on the stage, if any. */
  gesture: GestureRun | null;
  render: () => void;
}

export const ctx: AppContext = {
  doc: null,
  model: null,
  view: null,
  window: null,
  slots: [],
  metric: null,
  depthSlices: [],
  depthPhase: 0,
  lfoDir: 1,
  depthScan: -1,
  coverScan: -1,
  morph: 0,
  smoothWtPos: null,
  isTransportTick: false,
  rackSync: true,
  browserOpen: false,
  register: false,
  diffOpen: false,
  diffTarget: "commit",
  diffFile: null,
  filePreview: null,
  docParsed: null,
  docAnchor: null,
  docOutlineOpen: true,
  docAssetCache: new Map(),
  treeOpen: true,
  treeCategory: "all",
  favorites: new Set(["merged", "ref:agent/refactor-store", "author:maya"]),
  camera: { yaw: 0.44, pitch: 0.56, targetYaw: 0.44, targetPitch: 0.56 },
  oscParams: new Map(),
  stageParams: { pos: null, depth: 0.68, smooth: 0.52 },
  browserHoverQuery: null,
  activeWtPos: 1,
  activeSliceCount: 0,
  activeSliceChurn: 0,
  activeSliceDate: "",
  search: { query: "", tokens: [], shas: null, matches: [], count: 0, error: null },
  matchIndex: -1,
  waves: [],
  prs: [],
  prsByRef: new Map(),
  focusCommit: null,
  focusRef: null,
  palette: null,
  paletteTheme: "",
  hoverSlot: -1,
  prFilter: null,
  reducedMotion: false,
  seenSnapshotMs: Number.NaN,
  newCount: 0,
  errors: 0,
  agent: defaultAgentConfig(),
  liveSync: null,
  livePages: null,
  syncPanel: { open: false, busy: false, lastOk: null, lastMessage: "", lastRepoPath: "" },
  serverTargets: [],
  serverStatuses: {},
  serverPanel: { open: false, busy: false, loading: false, repoPath: "", selectedTargetId: "", lastError: "" },
  liveRepos: [],
  loadingRepo: null,
  onLiveAction: null,
  tour: initialTourState(),
  gesture: null,
  render: () => {},
};

export const oscillators = new Oscillators();

export function signatureColor(profile: Pick<AgentOscConfig, "customColor" | "colorToken">): string {
  const p = ctx.palette;
  if (!p) return "currentColor";
  if (profile.customColor) return profile.customColor;
  const token = profile.colorToken;
  return token.startsWith("id") ? p.identity[Number(token.slice(2))] ?? p.agent
    : p[token as "agent" | "ok" | "open" | "risk" | "review"];
}

export function applyAgent(patch: AgentOscPatch): AgentOscConfig {
  return ctx.tour.active
    ? normalizeAgentPatch(ctx.agent, patch)
    : oscillators.apply(ctx.agent, patch);
}

export function setAgent(patch: AgentOscPatch): AgentOscConfig {
  const prev = ctx.agent;
  ctx.agent = applyAgent(patch);
  audioHooks.onAgentChange?.(prev, ctx.agent);
  requestRender();
  return ctx.agent;
}

interface AudioHooks {
  onAgentChange?: (prev: AgentOscConfig, next: AgentOscConfig) => void;
  onGestureStart?: (id: GestureId, detail: string) => void;
  getAudio?: () => { mode: string; gain: number; subFeel: boolean; speech: boolean; active: boolean };
}

let audioHooks: AudioHooks = {};

export function registerAudioHooks(hooks: AudioHooks): void {
  audioHooks = hooks;
}

let gestureTimer: ReturnType<typeof setTimeout> | 0 = 0;

/**
 * Ignite a Git verb on the stage. Attended gestures animate for their full
 * duration; `at` pins one frame (captures, tests, reduced motion), in which
 * case the gesture stays until it is explicitly stopped.
 */
export function startGesture(
  id: GestureId,
  opts: { detail?: string; at?: number | null; frozen?: boolean } = {}
): GestureRun {
  const def = gestureDef(id);
  const at =
    typeof opts.at === "number" && Number.isFinite(opts.at)
      ? Math.max(0, Math.min(1, opts.at))
      : null;
  clearTimeout(gestureTimer);
  const run: GestureRun = {
    id,
    startedAt: typeof performance !== "undefined" ? performance.now() : 0,
    detail: String(opts.detail ?? "").slice(0, 72),
    frozenT: at ?? (opts.frozen || ctx.reducedMotion ? 0.55 : null),
  };
  ctx.gesture = run;
  if (at === null) {
    audioHooks.onGestureStart?.(id, run.detail);
  }
  /* A capture pinned with `at` stays until stopped; every timed gesture clears. */
  if (at === null) {
    gestureTimer = setTimeout(() => {
      if (ctx.gesture === run) {
        ctx.gesture = null;
        requestRender();
      }
    }, def.durationMs + 80);
  }
  requestRender();
  return run;
}

export function stopGesture(): void {
  clearTimeout(gestureTimer);
  if (!ctx.gesture) return;
  ctx.gesture = null;
  requestRender();
}

/** The pose for the current instant; null when the stage is at rest. */
export function currentGesturePose(): GesturePose | null {
  const run = ctx.gesture;
  if (!run) return null;
  const def = gestureDef(run.id);
  const elapsed =
    run.frozenT !== null ? run.frozenT * def.durationMs : performance.now() - run.startedAt;
  return gesturePose(run.id, elapsed, run.detail);
}

export function setLiveWorkspace(patch: {
  sync?: LiveSyncState | null;
  repos?: LiveRepoSummary[];
  onAction?: ((action: { method: string; params?: Record<string, unknown> }) => void) | null;
}): void {
  if ("sync" in patch) ctx.liveSync = patch.sync ?? null;
  if (Array.isArray(patch.repos)) ctx.liveRepos = patch.repos;
  if ("onAction" in patch) ctx.onLiveAction = patch.onAction ?? null;
  requestRender();
}

export function getOscParams(query: string): OscParams {
  let params = ctx.oscParams.get(query);
  if (!params) {
    params = { pos: null, depth: 0.65, smooth: 0.52 };
    ctx.oscParams.set(query, params);
  }
  return params;
}

export function registerRender(fn: () => void): void {
  ctx.render = fn;
}

export function requestRender(): void {
  ctx.render();
}

export function loadDemoDocument(): RepoDoc {
  const parsed = parseDoc(demoDoc);
  if (!parsed.ok) {
    throw new Error(`the bundled demo is invalid: ${parsed.errors.join("; ")}`);
  }
  return parsed.doc;
}

export function installDocument(doc: RepoDoc, view: View): void {
  oscillators.openRepo(doc.repo.id);
  ctx.doc = freezeDoc(doc);
  ctx.model = buildModel(ctx.doc);
  ctx.view = view;
  ctx.hoverSlot = -1;
  ctx.prFilter = null;
  ctx.smoothWtPos = null;
  document.documentElement.dataset.theme = view.theme;
  ctx.palette = readPalette();
  ctx.paletteTheme = view.theme;
  recompute();
}

let cachedPrsModel: Model | null = null;
let cachedPrsList: PrView[] = [];
let cachedPrsMap: Map<string, PrView> = new Map();

export function setView(next: View): void {
  if (!ctx.view) return;
  if (next === ctx.view) return;
  const themeChanged = next.theme !== ctx.view.theme;
  ctx.view = next;
  if (themeChanged) {
    document.documentElement.dataset.theme = next.theme;
    ctx.palette = readPalette();
    ctx.paletteTheme = next.theme;
  }
  recompute();
  requestRender();
}

export function recompute(): void {
  if (!ctx.model || !ctx.view) return;
  const model = ctx.model;
  const view = ctx.view;
  const window = windowFor(model, view.end, view.span);
  const previousQuery = ctx.search.query;
  const search = searchCommits(model, view.query);
  const filterShas = search.shas;
  const ceiling = effectiveCeiling(model, window, filterShas);
  const slots = buildSlots(model, window, filterShas, ceiling);
  if (cachedPrsModel !== model) {
    cachedPrsModel = model;
    cachedPrsList = openPrs(model);
    cachedPrsMap = new Map(cachedPrsList.map((pr) => [pr.ref.id, pr]));
  }
  const prs = cachedPrsList;
  const focusRef = model.refsById.get(view.focusRef) ?? null;
  const active = view.modules.find((module) => module.query === view.query) ?? null;

  const metricShas = search.shas;
  const metricCeiling = ceiling;
  const metricColor = active
    ? ctx.palette?.identity[active.colorKey] ?? ctx.palette?.ok ?? "#34d399"
    : ctx.palette?.ok ?? "#34d399";
  const metricLabel = active
    ? active.name
    : search.query
      ? `search “${search.query}”`
      : "all commits";

  const waves: Wave[] = [];
  if (!view.depth && ctx.register) {
    for (const id of view.refs) {
      const ref = model.refsById.get(id);
      if (!ref) continue;
      waves.push({ ref, points: refWave(model, ref, window, slots) });
    }
    // Branches first, trunk last: the trunk is the spine and stays readable.
    waves.sort((a, b) => (a.ref.kind === "trunk" ? 1 : 0) - (b.ref.kind === "trunk" ? 1 : 0));
  }

  ctx.window = window;
  ctx.slots = slots;
  ctx.search = search;
  ctx.metric = {
    label: metricLabel,
    color: metricColor,
    shas: metricShas,
    ceiling: metricCeiling,
    ref: null,
  };
  ctx.depthSlices = depthSlices(model, view);
  if (previousQuery !== search.query) ctx.matchIndex = -1;
  if (!search.count) ctx.matchIndex = -1;
  else ctx.matchIndex = Math.min(ctx.matchIndex, search.count - 1);
  ctx.prs = prs;
  ctx.prsByRef = cachedPrsMap;
  ctx.waves = waves;
  ctx.focusCommit = view.focusSha ? model.commitBySha.get(view.focusSha) ?? null : null;
  ctx.focusRef = focusRef;
  ctx.newCount = Number.isFinite(ctx.seenSnapshotMs)
    ? commitsSince(model, ctx.seenSnapshotMs).length
    : 0;
}

export function readPalette(): Palette {
  const cs = getComputedStyle(document.documentElement);
  const get = (name: string): string => cs.getPropertyValue(name).trim();
  return {
    bg: get("--bg"),
    stageGlow: get("--stage-glow"),
    panel: get("--panel"),
    panelHi: get("--panel-hi"),
    panelHover: get("--panel-hover"),
    line: get("--line"),
    lineSoft: get("--line-soft"),
    lineHi: get("--line-hi"),
    text: get("--text"),
    dim: get("--dim"),
    dimmer: get("--dimmer"),
    handle: get("--handle-hi"),
    ok: get("--ok"),
    okHi: get("--ok-hi"),
    okLow: get("--ok-low"),
    open: get("--open"),
    risk: get("--risk"),
    agent: get("--agent"),
    review: get("--review"),
    depth: get("--depth"),
    identity: [get("--id0"), get("--id1"), get("--id2"), get("--id3"), get("--id4"), get("--id5")],
  };
}

export function identityOf(ref: GitRef): string {
  const palette = ctx.palette;
  if (!palette) return "#94a3b8";
  if (ref.kind === "trunk") return palette.ok;
  return palette.identity[ref.colorKey] ?? palette.identity[palette.identity.length - 1];
}

export function refSlot(refId: string, k: number) {
  return ctx.slots[k]?.byRef.get(refId) ?? null;
}

export function getState() {
  if (!ctx.doc || !ctx.model || !ctx.view || !ctx.window) return null;
  const view = ctx.view;
  const pose = currentGesturePose();
  return {
    schemaVersion: 1,
    tool: "gitwave",
    version: "0.6.0",
    repo: {
      id: ctx.doc.repo.id,
      name: ctx.doc.repo.name,
      commits: ctx.doc.commits.length,
      refs: ctx.doc.refs.length,
      tags: ctx.doc.tags.map((tag) => tag.name),
      snapshotAt: ctx.doc.repo.snapshotAt,
    },
    window: {
      start: isoOf(ctx.window.startMs),
      end: isoOf(ctx.window.endMs),
      span: view.span,
      slots: SLOT_COUNT,
    },
    refs: view.refs.map((id) => {
      const ref = ctx.model?.refsById.get(id);
      return {
        id,
        kind: ref?.kind ?? "branch",
        pr: ref?.pr
          ? { number: ref.pr.number, state: ref.pr.state, review: ref.pr.review, checks: ref.pr.checks }
          : null,
      };
    }),
    focus: { ref: view.focusRef, sha: view.focusSha },
    theme: view.theme,
    lens: view.lens,
    motion: view.motion,
    depth: view.depth,
    query: view.query,
    rack: view.rack,
    camera: {
      yaw: Number(ctx.camera.yaw.toFixed(4)),
      pitch: Number(ctx.camera.pitch.toFixed(4)),
      targetYaw: Number(ctx.camera.targetYaw.toFixed(4)),
      targetPitch: Number(ctx.camera.targetPitch.toFixed(4)),
    },
    stage: {
      pos: ctx.stageParams.pos,
      depth: Number(ctx.stageParams.depth.toFixed(3)),
      smooth: Number(ctx.stageParams.smooth.toFixed(3)),
    },
    modules: view.modules.map((module) => ({
      name: module.name,
      query: module.query,
      colorKey: module.colorKey,
    })),
    search: { count: ctx.search.count, matchIndex: ctx.matchIndex },
    metric: ctx.metric
      ? {
          label: ctx.metric.label,
          color: ctx.metric.color,
          ceiling: ctx.metric.ceiling,
          slices: ctx.depthSlices.length,
        }
      : null,
    tension: {
      open: ctx.prs.length,
      stale: ctx.prs.filter((pr) => pr.stale).length,
      max: ctx.prs.reduce((max, pr) => Math.max(max, pr.tension), 0),
    },
    agent: {
      id: ctx.agent.id,
      name: ctx.agent.name,
      role: ctx.agent.role,
      formula: ctx.agent.formula,
      color: ctx.agent.customColor ?? ctx.agent.colorToken,
      activity: ctx.agent.activity,
      task: ctx.agent.task,
      visible: ctx.agent.visible,
      liveConnected: ctx.agent.liveConnected,
    },
    gesture: pose
      ? {
          id: pose.id,
          phase: pose.phase,
          progress: Number(pose.progress.toFixed(3)),
          tone: pose.tone,
          detail: pose.detail,
          done: pose.done,
        }
      : null,
    audio: audioHooks.getAudio
      ? audioHooks.getAudio()
      : { mode: "off", gain: 0.72, subFeel: false, speech: false, active: false },
    hash: typeof location !== "undefined" ? location.hash : "",
  };
}
