/**
 * sonify.ts — pure, deterministic acoustic & sparse-tactile synthesis model.
 *
 * Turns GitWave's real wavetable slices (`wavetable.ts`), Floating Agent
 * Oscillator formulas (`agent.ts`), and Stage Gesture physics (`gesture.ts`)
 * into studio-monitor-ready harmonic tables, stereo earcons, plain-language
 * screen-reader descriptions, and a sparse 0..1 tactile stimulus projection
 * (black = flat resting desk, green = active 3D displacement).
 *
 * Strictly pure & DOM-free: no AudioContext, no Date.now(), no Math.random().
 */

import type { AgentActivityId, AgentFormulaId, AgentOscConfig } from "./agent.ts";
import { activityProfile, evaluateAgentSlice } from "./agent.ts";
import type { GesturePose } from "./gesture.ts";
import type { PrView } from "./refs.ts";
import type { Slot, Window } from "./samples.ts";
import { SLOT_COUNT, clamp, dateMedium } from "./samples.ts";
import type { RepoDoc, Tag } from "./types.ts";

export type AudioMode = "off" | "earcons" | "ambient";

export const AUDIO_MODES: readonly AudioMode[] = ["off", "earcons", "ambient"];

export interface AudioSettings {
  /** Strictly "off" on boot (never autoplays). "earcons" is the default when enabled. */
  mode: AudioMode;
  /** Normalized master volume [0..1]; default 0.55 (~ -14 dBFS conservative studio ceiling). */
  gain: number;
  /** Optional 45-160 Hz monitor-cone tactile reinforcement gated by sparse stimulus energy. */
  subFeel: boolean;
  /** Optional offline browser speech narration for Welcome Tour & Hear Repo cues. */
  speech: boolean;
}

export interface AudioSettingsPatch {
  mode?: string;
  gain?: number;
  subFeel?: boolean;
  speech?: boolean;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  mode: "off",
  gain: 0.55,
  subFeel: false,
  speech: false,
};

const AUDIO_MODE_SET = new Set<string>(AUDIO_MODES);

export function normalizeAudioPatch(
  base: AudioSettings,
  patch: AudioSettingsPatch | null | undefined
): AudioSettings {
  if (!patch || typeof patch !== "object") return base;
  const mode =
    typeof patch.mode === "string" && AUDIO_MODE_SET.has(patch.mode)
      ? (patch.mode as AudioMode)
      : base.mode;
  const gain =
    typeof patch.gain === "number" && Number.isFinite(patch.gain)
      ? clamp(patch.gain, 0, 1)
      : base.gain;
  const subFeel = typeof patch.subFeel === "boolean" ? patch.subFeel : base.subFeel;
  const speech = typeof patch.speech === "boolean" ? patch.speech : base.speech;
  return { mode, gain, subFeel, speech };
}

/* ---- Fourier Harmonic Extractor (PeriodicWave source) -------------------- */

export interface HarmonicTable {
  /** Cosine coefficients; real[0] is strictly 0 (zero DC offset). */
  real: Float32Array;
  /** Sine coefficients; imag[0] is strictly 0. */
  imag: Float32Array;
  /** Normalized spectral brightness centroid in [0, 1]. */
  brightness: number;
}

/**
 * Compute deterministic Fourier harmonics directly from any GitWave wavetable
 * or Agent Oscillator `Float32Array` slice so Web Audio `PeriodicWave` voices
 * sound genuinely like the mathematical wave on screen — with zero DC offset
 * and gentle studio high-harmonic roll-off.
 */
export function sliceToHarmonics(slice: Float32Array, maxHarmonics = 24): HarmonicTable {
  const n = slice.length;
  const count = Math.max(4, Math.min(48, Math.round(maxHarmonics)));
  const real = new Float32Array(count + 1);
  const imag = new Float32Array(count + 1);

  if (n < 4) {
    imag[1] = 1;
    return { real, imag, brightness: 0 };
  }

  /* Subtract mean to eliminate DC bias before projection */
  let mean = 0;
  for (let i = 0; i < n; i++) mean += slice[i];
  mean /= n;

  const twoPiOverN = (Math.PI * 2) / n;
  let peakMag = 0;
  let weightedHarm = 0;
  let sumMag = 0;

  for (let k = 1; k <= count; k++) {
    let re = 0;
    let im = 0;
    const step = twoPiOverN * k;
    for (let i = 0; i < n; i++) {
      const sample = slice[i] - mean;
      const angle = step * i;
      re += sample * Math.cos(angle);
      im += sample * Math.sin(angle);
    }
    /* Gentle studio tilt so upper partials stay silky on monitors */
    const tilt = 1 / (1 + 0.16 * (k - 1));
    re = (re / n) * 2 * tilt;
    im = (im / n) * 2 * tilt;
    real[k] = re;
    imag[k] = im;
    const mag = Math.hypot(re, im);
    if (mag > peakMag) peakMag = mag;
    weightedHarm += k * mag;
    sumMag += mag;
  }

  if (peakMag < 1e-6) {
    imag[1] = 1;
    return { real, imag, brightness: 0 };
  }

  const invPeak = 1 / peakMag;
  for (let k = 1; k <= count; k++) {
    real[k] *= invPeak;
    imag[k] *= invPeak;
  }

  const centroid = sumMag > 1e-9 ? weightedHarm / sumMag : 1;
  const brightness = clamp((centroid - 1) / Math.max(1, count - 1), 0, 1);
  return { real, imag, brightness };
}

/* ---- Calm Pentatonic Pitch Scale (G2 -> G5, 16 levels 0..15) ------------- */

export const PENTATONIC_HZ: readonly number[] = [
  98.0,   // 0: G2 (quiet floor)
  110.0,  // 1: A2
  130.81, // 2: C3
  146.83, // 3: D3
  164.81, // 4: E3
  196.0,  // 5: G3
  220.0,  // 6: A3
  261.63, // 7: C4
  293.66, // 8: D4
  329.63, // 9: E4
  392.0,  // 10: G4
  440.0,  // 11: A4
  523.25, // 12: C5
  587.33, // 13: D5
  659.25, // 14: E5
  783.99, // 15: G5
];

/* ---- Slot & Repository Wavetable Sonification ---------------------------- */

export interface SlotAcousticCue {
  index: number;
  empty: boolean;
  /** Primary pitch in Hz (calm pentatonic). */
  freqHz: number;
  /** Stereo pan: -0.78 (oldest/left) .. +0.78 (newest/right). */
  pan: number;
  /** Voice gain [0..0.42]. */
  gain: number;
  /** Low-pass filter cutoff in Hz [900..5800]. */
  cutoffHz: number;
  /** Ratio [0..1] of AI-agent commits in this slot (adds crystalline shimmer). */
  agentShimmer: number;
  /** True when slot contains a merge commit (adds warm fifth consonance). */
  isMerge: boolean;
  /** True when a release tag falls in this slot (adds gentle bell transient). */
  hasRelease: boolean;
  /** Gentle beating frequency in Hz [0 or 2.2..5.2] when open PR tension is elevated. */
  tensionBeatHz: number;
  /** Grain duration in seconds. */
  durationSec: number;
  /** Optional monitor-cone Sub Feel frequency [48..140 Hz]. */
  subHz: number;
  /** Optional monitor-cone Sub Feel gain [0..0.38]; strictly 0 when empty. */
  subGain: number;
}

export function slotPan(index: number, total = SLOT_COUNT): number {
  const denom = Math.max(1, total - 1);
  const u = clamp(index / denom, 0, 1);
  return Number((-0.78 + u * 1.56).toFixed(4));
}

export function slotAcousticCue(
  slot: Slot,
  index: number,
  total = SLOT_COUNT,
  hasRelease = false,
  tensionMax = 0
): SlotAcousticCue {
  const level = clamp(Math.round(slot.level), 0, 15);
  const norm = level / 15;
  const empty = slot.count === 0;
  const pan = slotPan(index, total);
  const agentShimmer = slot.count > 0 ? clamp(slot.agentCount / slot.count, 0, 1) : 0;
  const isMerge = slot.commits.some((commit) => commit.merge);
  const tension = clamp(tensionMax, 0, 1);

  return {
    index,
    empty,
    freqHz: PENTATONIC_HZ[level],
    pan,
    gain: empty ? 0.025 : Number((0.12 + norm * 0.24).toFixed(4)),
    cutoffHz: empty ? 1100 : Math.round(1450 + norm * 2900 + agentShimmer * 1100),
    agentShimmer,
    isMerge,
    hasRelease,
    tensionBeatHz: !empty && tension > 0.25 ? Number((2.2 + tension * 2.8).toFixed(2)) : 0,
    durationSec: empty ? 0.045 : Number((0.13 + norm * 0.09).toFixed(3)),
    subHz: Number((48 + norm * 92).toFixed(2)),
    subGain: empty ? 0 : Number((0.12 + norm * 0.24).toFixed(4)),
  };
}

export interface GlanceEvent {
  offsetSec: number;
  kind: "slot" | "release" | "tension";
  cue?: SlotAcousticCue;
  freqHz?: number;
  pan: number;
  gain: number;
  durationSec: number;
  subHz?: number;
  subGain?: number;
}

/**
 * Build a deterministic 1.6-second stereo "Audio Glance" sweep plan across the
 * active 32-slot window so a blind listener hears the whole repo's rhythm in
 * the time a sighted user takes one glance at the waveform.
 */
export function buildAudioGlancePlan(
  slots: readonly Slot[],
  tags: readonly Tag[],
  window: Window,
  prs: readonly PrView[],
  durationSec = 1.6
): GlanceEvent[] {
  const n = Math.max(1, slots.length);
  const totalDur = clamp(durationSec, 0.8, 4.0);
  const stepSec = totalDur / n;
  const maxTension = prs.reduce((acc, pr) => Math.max(acc, pr.tension), 0);

  const releaseSlots = new Set<number>();
  const spanMs = Math.max(1, window.endMs - window.startMs);
  for (const tag of tags) {
    const t = Date.parse(tag.time);
    if (!Number.isFinite(t) || t < window.startMs || t > window.endMs) continue;
    const k = clamp(Math.floor(((t - window.startMs) / spanMs) * n), 0, n - 1);
    releaseSlots.add(k);
  }

  const events: GlanceEvent[] = [];
  for (let k = 0; k < n; k++) {
    const slot = slots[k];
    const hasRelease = releaseSlots.has(k);
    const cue = slotAcousticCue(slot, k, n, hasRelease, maxTension);
    const offsetSec = Number((k * stepSec).toFixed(4));

    /* Skip dead silence on empty slots except gentle quarter-bar orientation ticks */
    if (!cue.empty || k === 0 || k === n - 1 || k % 8 === 0) {
      events.push({
        offsetSec,
        kind: "slot",
        cue,
        freqHz: cue.freqHz,
        pan: cue.pan,
        gain: cue.empty ? 0.018 : cue.gain,
        durationSec: cue.empty ? 0.035 : Math.max(0.085, stepSec * 2.1),
        subHz: cue.subHz,
        subGain: cue.subGain,
      });
    }

    if (hasRelease) {
      events.push({
        offsetSec,
        kind: "release",
        freqHz: 1046.5, // C6 soft bell
        pan: cue.pan,
        gain: 0.14,
        durationSec: 0.28,
      });
    }
  }

  /* Soft closing attention chord when open PRs are waiting */
  if (prs.length > 0) {
    const staleCount = prs.filter((pr) => pr.stale).length;
    const baseOffset = Number((totalDur + 0.08).toFixed(4));
    events.push({
      offsetSec: baseOffset,
      kind: "tension",
      freqHz: staleCount > 0 ? 233.08 : 261.63, // Bb3 warm tension or C4 open
      pan: 0.25,
      gain: 0.13 + clamp(maxTension, 0, 1) * 0.08,
      durationSec: 0.42,
      subHz: staleCount > 0 ? 58 : 65,
      subGain: 0.16,
    });
  }

  return events;
}

/* ---- Agent Oscillator Sonic Signature & Earcon-First Motifs -------------- */

export interface AgentAudioSignature {
  formula: AgentFormulaId;
  harmonics: HarmonicTable;
  baseHz: number;
  cutoffHz: number;
  pan: number;
  subHz: number;
  /** Plain-English timbre character for onboarding & screen readers. */
  timbreNote: string;
}

const FORMULA_VOICE_BASE: Readonly<
  Record<AgentFormulaId, { baseHz: number; cutoffHz: number; timbreNote: string }>
> = {
  lissajous: { baseHz: 261.63, cutoffHz: 3200, timbreNote: "braided warm glass" },
  fm: { baseHz: 293.66, cutoffHz: 4200, timbreNote: "crystalline bell" },
  harmonic: { baseHz: 220.0, cutoffHz: 2800, timbreNote: "warm organ overtones" },
  chebyshev: { baseHz: 246.94, cutoffHz: 3600, timbreNote: "bright polynomial reed" },
  interference: { baseHz: 196.0, cutoffHz: 2900, timbreNote: "beating dual wave" },
  fold: { baseHz: 174.61, cutoffHz: 3400, timbreNote: "west-coast wavefold" },
  pulse: { baseHz: 233.08, cutoffHz: 3100, timbreNote: "sculpted synth pulse" },
};

export function agentAudioSignature(config: AgentOscConfig): AgentAudioSignature {
  const slice = evaluateAgentSlice(config, 0.25, 0, 64);
  const harmonics = sliceToHarmonics(slice, 20);
  const meta = FORMULA_VOICE_BASE[config.formula] ?? FORMULA_VOICE_BASE.lissajous;
  const carrierShift = 0.86 + ((clamp(config.params.carrier, 1, 8) - 1) / 7) * 0.42;
  const baseHz = Number((meta.baseHz * carrierShift).toFixed(2));
  const cutoffHz = Math.round(
    clamp(
      meta.cutoffHz + config.params.modDepth * 420 + config.params.fold * 380,
      1400,
      5800
    )
  );
  const pan = Number(clamp(config.params.symmetry * 0.55, -0.5, 0.5).toFixed(3));
  const subHz = Number(clamp(baseHz * 0.25, 48, 130).toFixed(2));
  return {
    formula: config.formula,
    harmonics,
    baseHz,
    cutoffHz,
    pan,
    subHz,
    timbreNote: meta.timbreNote,
  };
}

export interface EarconNote {
  /** Start offset in seconds from motif onset. */
  offsetSec: number;
  /** Frequency multiplier relative to the agent's baseHz. */
  ratio: number;
  /** Stereo pan [-0.8..0.8]. */
  pan: number;
  /** Gain [0.04..0.28]. */
  gain: number;
  /** Note duration in seconds. */
  durationSec: number;
}

export interface ActivityEarconPlan {
  activity: AgentActivityId;
  /** Played once when transitioning into this activity. */
  notes: readonly EarconNote[];
  /** Gentle periodic busy pulse interval in ms; strictly 0 for idle (silent at rest). */
  pulseIntervalMs: number;
  /** Subtle single pulse played while busy; null for idle. */
  pulseNote: EarconNote | null;
}

const ACTIVITY_MOTIFS: Readonly<Record<AgentActivityId, ActivityEarconPlan>> = {
  idle: {
    activity: "idle",
    notes: [{ offsetSec: 0, ratio: 1.0, pan: 0, gain: 0.08, durationSec: 0.22 }],
    pulseIntervalMs: 0,
    pulseNote: null,
  },
  reading: {
    activity: "reading",
    notes: [
      { offsetSec: 0, ratio: 1.0, pan: -0.35, gain: 0.13, durationSec: 0.14 },
      { offsetSec: 0.11, ratio: 1.1225, pan: 0.35, gain: 0.14, durationSec: 0.18 },
    ],
    pulseIntervalMs: 3600,
    pulseNote: { offsetSec: 0, ratio: 1.0, pan: -0.15, gain: 0.055, durationSec: 0.12 },
  },
  searching: {
    activity: "searching",
    notes: [
      { offsetSec: 0, ratio: 1.0, pan: -0.45, gain: 0.13, durationSec: 0.11 },
      { offsetSec: 0.12, ratio: 1.4983, pan: 0.45, gain: 0.15, durationSec: 0.22 },
    ],
    pulseIntervalMs: 2800,
    pulseNote: { offsetSec: 0, ratio: 1.4983, pan: 0.2, gain: 0.06, durationSec: 0.11 },
  },
  diffing: {
    activity: "diffing",
    notes: [
      { offsetSec: 0, ratio: 1.0, pan: -0.6, gain: 0.14, durationSec: 0.12 },
      { offsetSec: 0.13, ratio: 1.2599, pan: 0.6, gain: 0.14, durationSec: 0.16 },
    ],
    pulseIntervalMs: 3000,
    pulseNote: { offsetSec: 0, ratio: 1.2599, pan: 0.35, gain: 0.055, durationSec: 0.11 },
  },
  editing: {
    activity: "editing",
    notes: [
      { offsetSec: 0, ratio: 1.0, pan: -0.2, gain: 0.14, durationSec: 0.09 },
      { offsetSec: 0.09, ratio: 1.2599, pan: 0.0, gain: 0.15, durationSec: 0.1 },
      { offsetSec: 0.18, ratio: 1.4983, pan: 0.2, gain: 0.16, durationSec: 0.18 },
    ],
    pulseIntervalMs: 2600,
    pulseNote: { offsetSec: 0, ratio: 1.2599, pan: 0, gain: 0.06, durationSec: 0.09 },
  },
  pushing: {
    activity: "pushing",
    notes: [
      { offsetSec: 0, ratio: 1.0, pan: -0.25, gain: 0.13, durationSec: 0.11 },
      { offsetSec: 0.1, ratio: 1.4983, pan: 0.0, gain: 0.15, durationSec: 0.12 },
      { offsetSec: 0.2, ratio: 2.0, pan: 0.35, gain: 0.17, durationSec: 0.24 },
    ],
    pulseIntervalMs: 2500,
    pulseNote: { offsetSec: 0, ratio: 1.4983, pan: 0.25, gain: 0.06, durationSec: 0.1 },
  },
  merging: {
    activity: "merging",
    notes: [
      { offsetSec: 0, ratio: 0.8909, pan: -0.65, gain: 0.13, durationSec: 0.16 },
      { offsetSec: 0, ratio: 1.1225, pan: 0.65, gain: 0.13, durationSec: 0.16 },
      { offsetSec: 0.16, ratio: 1.0, pan: 0, gain: 0.16, durationSec: 0.26 },
      { offsetSec: 0.16, ratio: 1.4983, pan: 0, gain: 0.12, durationSec: 0.26 },
    ],
    pulseIntervalMs: 3000,
    pulseNote: { offsetSec: 0, ratio: 1.0, pan: 0, gain: 0.06, durationSec: 0.14 },
  },
  cloning: {
    activity: "cloning",
    notes: [
      { offsetSec: 0, ratio: 0.5, pan: -0.5, gain: 0.13, durationSec: 0.14 },
      { offsetSec: 0.1, ratio: 0.7492, pan: -0.15, gain: 0.14, durationSec: 0.14 },
      { offsetSec: 0.2, ratio: 1.0, pan: 0.2, gain: 0.15, durationSec: 0.16 },
      { offsetSec: 0.3, ratio: 1.4983, pan: 0.5, gain: 0.16, durationSec: 0.24 },
    ],
    pulseIntervalMs: 3200,
    pulseNote: { offsetSec: 0, ratio: 0.7492, pan: 0, gain: 0.055, durationSec: 0.13 },
  },
  syncing: {
    activity: "syncing",
    notes: [
      { offsetSec: 0, ratio: 1.0, pan: -0.45, gain: 0.13, durationSec: 0.13 },
      { offsetSec: 0.12, ratio: 1.4983, pan: 0.45, gain: 0.14, durationSec: 0.13 },
      { offsetSec: 0.24, ratio: 1.0, pan: 0, gain: 0.15, durationSec: 0.2 },
    ],
    pulseIntervalMs: 3200,
    pulseNote: { offsetSec: 0, ratio: 1.0, pan: 0, gain: 0.055, durationSec: 0.12 },
  },
};

export function agentActivityMotif(activity: AgentActivityId): ActivityEarconPlan {
  return ACTIVITY_MOTIFS[activity] ?? ACTIVITY_MOTIFS.idle;
}

/* ---- Stage Gesture Acoustic Mapping (13 Channels -> Sound) --------------- */

export interface GestureAudioState {
  active: boolean;
  /** Pitch multiplier around 1.0 [0.75..1.45]. */
  pitchMult: number;
  /** Low-pass cutoff [1200..5600 Hz]. */
  cutoffHz: number;
  /** Stereo spread [0..0.8] driven directly by `pose.split` and `pose.shear`. */
  spread: number;
  /** Main swell gain [0..0.24]; strictly 0 when pose.done is true. */
  gain: number;
  /** Beacon chime gain [0..0.2]; strictly 0 when pose.done is true. */
  beaconGain: number;
  /** Beacon chime pitch [440..1046.5 Hz]. */
  beaconHz: number;
  /** Sub Feel monitor-cone frequency [48..145 Hz]. */
  subHz: number;
  /** Sub Feel gain [0..0.28]; strictly 0 when pose.done is true. */
  subGain: number;
}

export const NEUTRAL_GESTURE_AUDIO: GestureAudioState = {
  active: false,
  pitchMult: 1,
  cutoffHz: 2400,
  spread: 0,
  gain: 0,
  beaconGain: 0,
  beaconHz: 523.25,
  subHz: 55,
  subGain: 0,
};

export function gestureAcousticEnvelope(pose: GesturePose | null): GestureAudioState {
  if (!pose || pose.done) return { ...NEUTRAL_GESTURE_AUDIO };

  const energy = clamp(
    Math.abs(pose.lift) * 0.65 +
      Math.abs(pose.shear) * 0.55 +
      pose.split * 0.65 +
      pose.ghost * 0.55 +
      pose.beacon * 0.7 +
      (1 - pose.unwind) * 0.6 +
      Math.abs(pose.fold) * 0.5,
    0,
    1
  );

  const pitchMult = Number(
    clamp(1 + pose.lift * 0.35 + pose.drive * 0.4 - (1 - pose.unwind) * 0.18, 0.75, 1.45).toFixed(4)
  );
  const cutoffHz = Math.round(clamp(1600 + pose.glow * 1400 + pose.beacon * 1200, 1200, 5600));
  const spread = Number(clamp(pose.split * 0.75 + Math.abs(pose.shear) * 0.35, 0, 0.8).toFixed(4));
  const toneBeaconHz =
    pose.tone === "risk"
      ? 466.16 // Bb4 caution
      : pose.tone === "agent"
        ? 659.25 // E5 agent
        : pose.tone === "review"
          ? 587.33 // D5 review
          : pose.tone === "open"
            ? 783.99 // G5 open/commit
            : 523.25; // C5 ok

  return {
    active: true,
    pitchMult,
    cutoffHz,
    spread,
    gain: Number((0.06 + energy * 0.16).toFixed(4)),
    beaconGain: Number((pose.beacon * 0.18).toFixed(4)),
    beaconHz: toneBeaconHz,
    subHz: Number(clamp(52 + energy * 85, 48, 145).toFixed(2)),
    subGain: Number((energy * 0.24).toFixed(4)),
  };
}

/* ---- Diff Step Stereo Cue (Left = Removed, Right = Added) ---------------- */

export interface DiffStepCue {
  /** Deletion voice (left-panned warm fourth). */
  delPan: number;
  delHz: number;
  delGain: number;
  /** Addition voice (right-panned bright fifth). */
  addPan: number;
  addHz: number;
  addGain: number;
}

export function diffCueFromCounts(adds: number, dels: number): DiffStepCue {
  const safeAdds = Math.max(0, Number.isFinite(adds) ? adds : 0);
  const safeDels = Math.max(0, Number.isFinite(dels) ? dels : 0);
  const total = Math.max(1, safeAdds + safeDels);
  const addRatio = safeAdds / total;
  const delRatio = safeDels / total;
  return {
    delPan: -0.58,
    delHz: 196.0, // G3 warm lower voice
    delGain: safeDels > 0 ? Number((0.08 + delRatio * 0.12).toFixed(4)) : 0,
    addPan: 0.58,
    addHz: 392.0, // G4 bright upper fifth
    addGain: safeAdds > 0 ? Number((0.08 + addRatio * 0.12).toFixed(4)) : 0,
  };
}

/* ---- Sparse Green-on-Black Tactile Stimulus Field ------------------------ */

/**
 * Project the 32-slot repository timeline into a normalized sparse `[0..1]`
 * stimulus vector: `0` = flat resting black surface, `> 0` = active green
 * information emerging physically into 3D.
 */
export function stimulusFieldFromSlots(slots: readonly Slot[]): Float32Array {
  const out = new Float32Array(slots.length);
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    out[i] = slot.count > 0 ? clamp(slot.level / 15, 0, 1) : 0;
  }
  return out;
}

/**
 * Project any bipolar wavetable or Agent Oscillator slice (`[-1, 1]`) onto a
 * sparse `[0..1]` tactile stimulus array of width `cols` with a clean dead-zone
 * noise floor so quiet regions stay genuinely flat (`0`).
 */
export function stimulusFieldFromSlice(
  slice: Float32Array,
  cols = SLOT_COUNT,
  deadZone = 0.06
): Float32Array {
  const width = Math.max(4, Math.min(128, Math.round(cols)));
  const out = new Float32Array(width);
  const n = slice.length;
  if (n === 0) return out;
  const dz = clamp(deadZone, 0, 0.5);
  const invSpan = 1 / Math.max(1e-6, 1 - dz);
  for (let c = 0; c < width; c++) {
    const idx = Math.min(n - 1, Math.round((c / Math.max(1, width - 1)) * (n - 1)));
    const mag = Math.abs(slice[idx]);
    out[c] = mag <= dz ? 0 : clamp((mag - dz) * invSpan, 0, 1);
  }
  return out;
}

/* ---- Plain-English Onboarding & Screen-Reader Summaries ------------------ */

export function describeSlotPlain(slot: Slot, index: number, total = SLOT_COUNT): string {
  const date = dateMedium(slot.startMs);
  if (slot.count === 0) {
    return `Step ${index + 1} of ${total}, ${date}: quiet period, no changes.`;
  }
  const latest = slot.newest;
  const changesWord = slot.count === 1 ? "1 change" : `${slot.count} changes`;
  const who =
    slot.agentCount > 0 && slot.agentCount === slot.count
      ? "by AI agent"
      : slot.agentCount > 0
        ? `including ${slot.agentCount} by AI agent`
        : latest
          ? `by ${latest.author.name}`
          : "";
  const subject = latest?.subject ? ` — ${latest.subject}` : "";
  return `Step ${index + 1} of ${total}, ${date}: ${changesWord}${who ? ` ${who}` : ""}${subject}`;
}

export function describeAgentPlain(config: AgentOscConfig): string {
  const profile = activityProfile(config.activity);
  const sig = agentAudioSignature(config);
  const status =
    config.activity === "idle"
      ? "standing by"
      : `${profile.label.toLowerCase()} (${profile.note})`;
  const task = config.task ? ` — ${config.task}` : "";
  return `${config.name}, ${sig.timbreNote} voice, ${status}${task}`;
}

export function describeGlancePlain(
  doc: RepoDoc,
  slots: readonly Slot[],
  prs: readonly PrView[]
): string {
  let activeSteps = 0;
  let totalChanges = 0;
  let agentChanges = 0;
  for (const s of slots) {
    if (s.count > 0) {
      activeSteps += 1;
      totalChanges += s.count;
      agentChanges += s.agentCount;
    }
  }
  const stale = prs.filter((pr) => pr.stale).length;
  const agentPart = agentChanges > 0 ? `, ${agentChanges} by AI agents` : "";
  const prPart =
    prs.length > 0
      ? ` ${prs.length} open item${prs.length === 1 ? "" : "s"} waiting for review${
          stale > 0 ? `, ${stale} older than 14 days` : ""
        }.`
      : " Nothing waiting for review.";
  return `${doc.repo.name}: ${totalChanges} changes across ${activeSteps} of ${slots.length} time steps${agentPart}.${prPart}`;
}

export function describeAttentionPlain(prs: readonly PrView[]): string {
  if (!prs.length) return "All clear — no pull requests waiting for review.";
  const stale = prs.filter((pr) => pr.stale).length;
  const top = [...prs].sort((a, b) => b.tension - a.tension)[0];
  const stalePart = stale > 0 ? `, including ${stale} older than 14 days` : "";
  const topPart = top
    ? ` Highest attention: ${top.pr.title} (${Math.round(top.ageDays)} days old).`
    : "";
  return `${prs.length} item${prs.length === 1 ? "" : "s"} waiting for review${stalePart}.${topPart}`;
}
