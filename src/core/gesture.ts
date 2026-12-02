/**
 * gesture.ts — the deterministic choreography of a Git operation on the stage.
 *
 * GitWave never writes to a repository, so a "gesture" is not a progress bar
 * invented for an action it performs. It is the stage's kinetic reading of a
 * verb: nine operations, each with its own physics on the same 3D wavetable
 * (unwind, reach, absorb, cast, converge, replay, split, hold, strike).
 *
 * The same vocabulary serves three honest sources:
 *   - attended  — a person or agent asks the stage to rehearse a verb;
 *   - observed  — the live snapshot diff says a verb just happened (read-only);
 *   - performed — a future, explicitly guarded action slice (not shipped).
 *
 * Determinism: `gesturePose(id, elapsedMs)` is a pure function of the id and
 * the elapsed time. It reads no wall clock and no randomness; the caller owns
 * the clock, so a capture can freeze any frame.
 * Every channel is bounded, and every gesture lands exactly on the neutral
 * pose at t = 1 so the surface always recovers.
 */

import { clamp } from "./samples.ts";

export type GestureId =
  | "clone"
  | "fetch"
  | "pull"
  | "push"
  | "merge"
  | "rebase"
  | "branch"
  | "conflict"
  | "commit";

/** The stage's reserved semantic tones; never a new hue. */
export type GestureTone = "ok" | "open" | "risk" | "agent" | "review";

export interface GesturePhase {
  /** Phase id, stable for tests and the state mirror. */
  id: string;
  /** Normalized start time in [0, 1); the last phase starts before 1. */
  start: number;
  /** Short present-participle label, e.g. "receiving objects". */
  label: string;
}

export interface GestureDef {
  id: GestureId;
  /** Uppercase noun for menus and captions. */
  label: string;
  /** Lowercase gerund used in the chyron: "cloning". */
  verb: string;
  /** The verb's outcome in three to five words. */
  outcome: string;
  /** One line of physical intuition, for the docs and the help panel. */
  physics: string;
  tone: GestureTone;
  durationMs: number;
  phases: readonly GesturePhase[];
}

/**
 * The catalogue. Ordered from "the whole history arrives" to "one sample
 * lands", because that is also the emotional scale of the instrument.
 */
export const GESTURES: readonly GestureDef[] = [
  {
    id: "clone",
    label: "CLONE",
    verb: "cloning",
    outcome: "history unwound into place",
    physics: "the stack materialises back-to-front while a shear draws it in",
    tone: "ok",
    durationMs: 3600,
    phases: [
      { id: "contact", start: 0, label: "contacting origin" },
      { id: "unwind", start: 0.1, label: "receiving objects" },
      { id: "resolve", start: 0.66, label: "resolving deltas" },
      { id: "settle", start: 0.88, label: "checking out" },
    ],
  },
  {
    id: "fetch",
    label: "FETCH",
    verb: "fetching",
    outcome: "remote refs updated",
    physics: "a ghost surface reaches in, stops short and withdraws",
    tone: "open",
    durationMs: 2600,
    phases: [
      { id: "reach", start: 0, label: "negotiating refs" },
      { id: "hold", start: 0.55, label: "counting objects" },
      { id: "recede", start: 0.78, label: "updating remote refs" },
    ],
  },
  {
    id: "pull",
    label: "PULL",
    verb: "pulling",
    outcome: "incoming history absorbed",
    physics: "the ghost passes through the sheet and the back layers compress",
    tone: "ok",
    durationMs: 3000,
    phases: [
      { id: "reach", start: 0, label: "fetching" },
      { id: "absorb", start: 0.34, label: "fast-forwarding" },
      { id: "settle", start: 0.72, label: "read head advanced" },
    ],
  },
  {
    id: "push",
    label: "PUSH",
    verb: "pushing",
    outcome: "commits cast to the remote",
    physics: "the front slice lifts, drives forward and releases a departing copy",
    tone: "ok",
    durationMs: 2600,
    phases: [
      { id: "gather", start: 0, label: "enumerating objects" },
      { id: "cast", start: 0.28, label: "writing objects" },
      { id: "settle", start: 0.62, label: "remote head updated" },
    ],
  },
  {
    id: "merge",
    label: "MERGE",
    verb: "merging",
    outcome: "one history, two parents",
    physics: "the sheet tears into two halves that interleave and lock",
    tone: "ok",
    durationMs: 3400,
    phases: [
      { id: "separate", start: 0, label: "reading both parents" },
      { id: "interleave", start: 0.3, label: "three-way merge" },
      { id: "lock", start: 0.72, label: "merge commit written" },
    ],
  },
  {
    id: "rebase",
    label: "REBASE",
    verb: "rebasing",
    outcome: "commits replayed on a new base",
    physics: "the sheet lifts, slides back through time and re-lands",
    tone: "review",
    durationMs: 3400,
    phases: [
      { id: "lift", start: 0, label: "detaching head" },
      { id: "replay", start: 0.28, label: "replaying commits" },
      { id: "land", start: 0.8, label: "re-attaching head" },
    ],
  },
  {
    id: "branch",
    label: "BRANCH",
    verb: "branching",
    outcome: "a new ref peels away",
    physics: "a seam opens along the newest edge and one half swings out",
    tone: "agent",
    durationMs: 2600,
    phases: [
      { id: "seam", start: 0, label: "opening a seam" },
      { id: "split", start: 0.3, label: "creating ref" },
      { id: "hold", start: 0.75, label: "ref published" },
    ],
  },
  {
    id: "conflict",
    label: "CONFLICT",
    verb: "conflicting",
    outcome: "two histories hold apart",
    physics: "the halves collide, stop at a gap and shimmer in place",
    tone: "risk",
    durationMs: 3200,
    phases: [
      { id: "collide", start: 0, label: "comparing index" },
      { id: "hold", start: 0.35, label: "conflict held" },
      { id: "release", start: 0.86, label: "handed back to the shell" },
    ],
  },
  {
    id: "commit",
    label: "COMMIT",
    verb: "committing",
    outcome: "one sample lands at the head",
    physics: "a single sample strikes the read head and rings outward",
    tone: "open",
    durationMs: 1400,
    phases: [
      { id: "strike", start: 0, label: "writing tree" },
      { id: "ring", start: 0.42, label: "commit recorded" },
    ],
  },
];

export const GESTURE_IDS: readonly GestureId[] = GESTURES.map((gesture) => gesture.id);

const GESTURE_MAP = new Map<GestureId, GestureDef>(GESTURES.map((gesture) => [gesture.id, gesture]));

export function gestureDef(id: GestureId): GestureDef {
  return GESTURE_MAP.get(id) ?? GESTURES[0];
}

export function gestureDuration(id: GestureId): number {
  return gestureDef(id).durationMs;
}

/** Accepts a loose string from a URL, a bridge call or a document. */
export function normalizeGestureId(value: unknown): GestureId | null {
  if (typeof value !== "string") return null;
  const id = value.trim().toLowerCase();
  return (GESTURE_MAP.has(id as GestureId) ? id : null) as GestureId | null;
}

/**
 * Every channel a gesture may drive on the stage. The renderer reads these;
 * nothing else needs to know a gesture exists.
 *
 * Neutral values: all offsets 0, `spread`/`breath`/`glow` 1, `unwind` 1.
 */
export interface GesturePose {
  id: GestureId;
  /** Normalized time [0, 1]. */
  t: number;
  /** Concrete phase id for the current t. */
  phase: string;
  phaseLabel: string;
  progress: number;
  done: boolean;
  tone: GestureTone;
  /** Lowercase gerund for the chyron. */
  verb: string;
  /** A caller-supplied subject (branch, count, path), already plain text. */
  detail: string;
  /** How much of the depth stack is materialised: 0 = none, 1 = all. */
  unwind: number;
  /** Lateral offset of each layer, in surface units, applied per depth. */
  shear: number;
  /** Per-layer twist about the vertical axis, radians. */
  roll: number;
  /** Compression of the back layers toward zero (positive = flatter). */
  fold: number;
  /** Whole-surface vertical offset, surface units. */
  lift: number;
  /** Depth-spread multiplier around 1. */
  spread: number;
  /** Ambient breath multiplier around 1. */
  breath: number;
  /** Stage glow multiplier around 1. */
  glow: number;
  /** Lateral seam opening: 0 = one sheet, 1 = fully parted. */
  split: number;
  /** Opacity of the travelling ghost surface. */
  ghost: number;
  /** Ghost depth offset beyond the front (positive = toward the viewer). */
  ghostGap: number;
  /** Highlight strength on `beaconSlot`. */
  beacon: number;
  /** Slot index the beacon marks, -1 for none. */
  beaconSlot: number;
  /** Nudge to the wavetable position, in [0, 1] units. */
  drive: number;
}

/** The pose every gesture starts from and lands on. */
export const NEUTRAL_POSE: GesturePose = {
  id: "commit",
  t: 0,
  phase: "idle",
  phaseLabel: "idle",
  progress: 0,
  done: true,
  tone: "open",
  verb: "idle",
  detail: "",
  unwind: 1,
  shear: 0,
  roll: 0,
  fold: 0,
  lift: 0,
  spread: 1,
  breath: 1,
  glow: 1,
  split: 0,
  ghost: 0,
  ghostGap: 0,
  beacon: 0,
  beaconSlot: -1,
  drive: 0,
};

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** Hermite step from `edge0` to `edge1`. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const u = clamp01((x - edge0) / (edge1 - edge0));
  return u * u * (3 - 2 * u);
}

/** Rises over [a,b], holds, falls over [c,d]; zero outside. */
function pulse(a: number, b: number, c: number, d: number, x: number): number {
  if (x <= a || x >= d) return 0;
  if (x < b) return smoothstep(a, b, x);
  if (x > c) return 1 - smoothstep(c, d, x);
  return 1;
}

/** Eases a value toward 0 across the final `tail` of the gesture. */
function release(x: number, value: number, from = 0.86): number {
  return value * (1 - smoothstep(from, 1, x));
}

type Envelope = (t: number) => Partial<GesturePose>;

/**
 * Each envelope is the verb's physics in numbers. They are intentionally
 * sparse: a channel left out is neutral.
 */
const ENVELOPES: Record<GestureId, Envelope> = {
  clone: (t) => {
    const unwind = smoothstep(0.1, 0.8, t);
    const swell = pulse(0.04, 0.22, 0.62, 0.96, t);
    return {
      unwind,
      shear: 0.62 * (1 - unwind),
      lift: -0.3 * (1 - unwind),
      roll: 0.22 * (1 - unwind),
      spread: 1 + 0.18 * (1 - unwind),
      breath: 0.5 + 0.5 * unwind,
      glow: 0.55 + 0.8 * swell,
      beacon: 0.5 * release(t, 1, 0.7) * smoothstep(0.02, 0.16, t),
      beaconSlot: 0,
      drive: 0,
    };
  },

  fetch: (t) => {
    const approach = smoothstep(0, 0.55, t);
    const recede = smoothstep(0.78, 1, t);
    return {
      ghost: approach * (1 - recede),
      ghostGap: 0.6 - 0.25 * approach,
      shear: 0.12 * approach * (1 - recede),
      spread: 1 + 0.06 * approach,
      glow: 0.8 + 0.3 * approach,
      beacon: 0.35 * approach * (1 - recede),
      beaconSlot: 31,
    };
  },

  pull: (t) => {
    const approach = smoothstep(0, 0.34, t);
    const pass = smoothstep(0.34, 0.72, t);
    const settle = smoothstep(0.72, 1, t);
    return {
      ghost: approach * (1 - pass),
      ghostGap: 0.6 - 0.55 * approach - 0.15 * pass,
      fold: 0.45 * pulse(0.3, 0.55, 0.65, 0.85, t),
      unwind: 1 - 0.25 * pulse(0.35, 0.55, 0.68, 0.88, t),
      drive: 0.12 * pulse(0.35, 0.6, 0.7, 0.95, t),
      shear: 0.18 * approach * (1 - settle),
      glow: 0.8 + 0.5 * pulse(0.3, 0.6, 0.7, 1, t),
      beacon: 0.55 * pulse(0.45, 0.62, 0.78, 1, t),
      beaconSlot: 31,
    };
  },

  push: (t) => {
    const cast = pulse(0.18, 0.42, 0.58, 0.94, t);
    return {
      ghost: pulse(0.26, 0.45, 0.6, 0.9, t),
      ghostGap: 0.5 - 0.25 * smoothstep(0.2, 0.6, t),
      spread: 1 + 0.16 * cast,
      lift: 0.22 * cast,
      roll: 0.1 * cast,
      drive: 0.18 * cast,
      glow: 0.9 + 0.5 * cast,
      beacon: 0.7 * cast,
      beaconSlot: 31,
    };
  },

  merge: (t) => {
    const open = smoothstep(0, 0.14, t) * (1 - smoothstep(0.3, 0.8, t));
    const close = smoothstep(0.25, 0.75, t);
    const lock = pulse(0.52, 0.7, 0.86, 1, t);
    return {
      split: open,
      roll: 0.18 * (1 - close),
      shear: 0.1 * (1 - close),
      fold: 0.28 * pulse(0.5, 0.72, 0.8, 1, t),
      breath: 0.7 + 0.5 * close,
      glow: 0.8 + 0.6 * lock,
      beacon: 0.85 * lock,
      beaconSlot: 24,
    };
  },

  rebase: (t) => {
    const lift = pulse(0.08, 0.28, 0.6, 0.9, t);
    const slide = smoothstep(0.05, 0.3, t) - smoothstep(0.45, 0.82, t);
    return {
      lift: 0.45 * lift,
      shear: 0.45 * slide,
      unwind: 1 - 0.45 * pulse(0.1, 0.3, 0.6, 0.88, t),
      roll: 0.16 * lift,
      spread: 1 + 0.1 * lift,
      glow: 0.85 + 0.45 * pulse(0.2, 0.5, 0.7, 1, t),
      beacon: 0.6 * pulse(0.3, 0.55, 0.75, 1, t),
      beaconSlot: 20,
    };
  },

  branch: (t) => {
    const open = smoothstep(0.15, 0.7, t);
    const seam = pulse(0.05, 0.3, 0.7, 1, t);
    return {
      split: 0.9 * open * (1 - smoothstep(0.72, 1, t)),
      roll: 0.12 * open,
      shear: -0.1 * open,
      glow: 0.9 + 0.4 * seam,
      beacon: 0.5 * seam,
      beaconSlot: 31,
    };
  },

  conflict: (t) => {
    const collide = smoothstep(0.15, 0.6, t);
    const hold = pulse(0.35, 0.5, 0.82, 1, t);
    const shimmer = 0.5 + 0.5 * Math.sin(t * Math.PI * 12);
    return {
      split: (1 - 0.65 * collide) * (1 - smoothstep(0.86, 1, t)),
      fold: 0.2 * hold,
      breath: 1 + 0.9 * hold * shimmer,
      glow: 0.9 + 0.7 * hold * (0.6 + 0.4 * shimmer),
      beacon: 0.9 * hold,
      beaconSlot: 16,
      shear: 0.06 * release(t, hold, 0.8),
    };
  },

  commit: (t) => {
    const strike = pulse(0.02, 0.16, 0.34, 0.92, t);
    return {
      beacon: 0.95 * strike,
      beaconSlot: 31,
      glow: 0.95 + 0.75 * strike,
      lift: 0.07 * strike,
      breath: 1 + 0.7 * strike,
      drive: 0.02 * strike,
    };
  },
};

function phaseAt(def: GestureDef, t: number): GesturePhase {
  let current = def.phases[0];
  for (const phase of def.phases) {
    if (t >= phase.start) current = phase;
    else break;
  }
  return current;
}

/** Clamp every channel; a pose must never hand the renderer an unsafe value. */
function settlePose(pose: GesturePose): GesturePose {
  pose.unwind = clamp01(pose.unwind);
  pose.shear = clamp(pose.shear, -1, 1);
  pose.roll = clamp(pose.roll, -0.6, 0.6);
  pose.fold = clamp(pose.fold, -1, 1);
  pose.lift = clamp(pose.lift, -1, 1);
  pose.spread = clamp(pose.spread, 0.6, 1.6);
  pose.breath = clamp(pose.breath, 0, 2.4);
  pose.glow = clamp(pose.glow, 0, 2.2);
  pose.split = clamp01(pose.split);
  pose.ghost = clamp01(pose.ghost);
  pose.ghostGap = clamp(pose.ghostGap, -1.2, 1.4);
  pose.beacon = clamp01(pose.beacon);
  pose.beaconSlot =
    Number.isInteger(pose.beaconSlot) && pose.beaconSlot >= 0 && pose.beaconSlot < 32
      ? pose.beaconSlot
      : -1;
  pose.drive = clamp(pose.drive, -1, 1);
  pose.progress = clamp01(pose.progress);
  pose.t = clamp01(pose.t);
  return pose;
}

/**
 * Evaluate a gesture at `elapsedMs` since ignition.
 *
 * `detail` is a short plain-text subject for the chyron ("feature/x → main",
 * "3 commits"). It is shown verbatim, so callers must pass text, never markup.
 */
export function gesturePose(id: GestureId, elapsedMs: number, detail = ""): GesturePose {
  const def = gestureDef(id);
  const ms = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  const t = Math.min(1, ms / def.durationMs);
  const phase = phaseAt(def, t);

  if (t >= 1) {
    return settlePose({
      ...NEUTRAL_POSE,
      id,
      t: 1,
      phase: def.phases[def.phases.length - 1].id,
      phaseLabel: def.phases[def.phases.length - 1].label,
      progress: 1,
      done: true,
      tone: def.tone,
      verb: def.verb,
      detail: detail.trim(),
    });
  }

  const channels = ENVELOPES[id](t);
  return settlePose({
    ...NEUTRAL_POSE,
    ...channels,
    id,
    t,
    phase: phase.id,
    phaseLabel: phase.label,
    progress: t,
    done: false,
    tone: def.tone,
    verb: def.verb,
    detail: detail.trim().slice(0, 72),
  });
}

/** A single polite sentence for screen readers and the live region. */
export function gestureStatusText(pose: GesturePose): string {
  const pct = Math.round(pose.progress * 100);
  const subject = pose.detail ? `, ${pose.detail}` : "";
  return `${pose.verb} — ${pose.phaseLabel}${subject}, ${pct} percent`;
}

/* ------------------------------------------------------------------------- *
 * Observed gestures: reading what Git already did, never doing it.
 * ------------------------------------------------------------------------- */

/** The minimum a live snapshot delta needs in order to name a verb. */
export interface ObservedRepo {
  repoId: string;
  shas: readonly string[];
  mergeShas: readonly string[];
  refNames: readonly string[];
  /** Commits the local branch has that its upstream does not. */
  ahead: number;
  /** Commits the upstream has that the local branch does not. */
  behind: number;
}

export interface GestureSignal {
  id: GestureId;
  detail: string;
}

function countNew(next: readonly string[], previous: ReadonlySet<string>): number {
  let n = 0;
  for (const sha of next) if (!previous.has(sha)) n += 1;
  return n;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * Name the most salient verb a snapshot transition implies, or null.
 *
 * This is deliberately conservative: a transition that cannot be named with
 * confidence produces no gesture rather than a decorative lie.
 */
export function detectGesture(previous: ObservedRepo | null, next: ObservedRepo): GestureSignal | null {
  if (!next || !Array.isArray(next.shas)) return null;

  if (!previous || previous.repoId !== next.repoId) {
    return { id: "clone", detail: `${plural(next.refNames.length, "ref")} · ${plural(next.shas.length, "commit")}` };
  }

  const knownShas = new Set(previous.shas);
  const knownMerges = new Set(previous.mergeShas);
  const knownRefs = new Set(previous.refNames);
  const newCommits = countNew(next.shas, knownShas);
  const newMerges = countNew(next.mergeShas, knownMerges);
  const newRefs = next.refNames.filter((name) => !knownRefs.has(name));

  if (newMerges > 0) {
    return { id: "merge", detail: `${plural(newMerges, "merge")} · ${plural(newCommits, "commit")}` };
  }
  if (newCommits > 0) {
    if (previous.behind > 0 && next.behind < previous.behind) {
      return { id: "pull", detail: `${plural(newCommits, "commit")} received` };
    }
    if (newRefs.length > 0) {
      return { id: "fetch", detail: `${plural(newRefs.length, "ref")} updated` };
    }
    if (next.ahead > previous.ahead) {
      return { id: "commit", detail: plural(newCommits, "commit") };
    }
    return { id: "fetch", detail: `${plural(newCommits, "commit")} received` };
  }
  if (previous.ahead > 0 && next.ahead === 0) {
    return { id: "push", detail: `${plural(previous.ahead, "commit")} sent` };
  }
  if (previous.behind > 0 && next.behind === 0) {
    return { id: "pull", detail: "fast-forward" };
  }
  if (newRefs.length > 0) {
    return { id: "branch", detail: newRefs[0].slice(0, 40) };
  }
  return null;
}
