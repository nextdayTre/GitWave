/**
 * engine.js — Studio-monitor-grade, 100% offline Web Audio engine for GitWave.
 *
 * Realizes `src/core/sonify.ts` with zero external libraries, zero network
 * calls, zero DC offset, and click-free envelopes. Strictly opt-in: never
 * initializes AudioContext or plays sound until an explicit user gesture.
 *
 * Default active mode is Earcon-First (`earcons`): crisp, musical state cues
 * and gentle busy cadence while an agent works, completely silent at `idle`.
 */

import { ctx } from "../app.ts";
import { activityProfile } from "../core/agent.ts";
import { gestureDuration, gesturePose } from "../core/gesture.ts";
import { SLOT_COUNT, clamp } from "../core/samples.ts";
import {
  DEFAULT_AUDIO_SETTINGS,
  agentActivityMotif,
  agentAudioSignature,
  buildAudioGlancePlan,
  describeAgentPlain,
  describeGlancePlain,
  diffCueFromCounts,
  gestureAcousticEnvelope,
  normalizeAudioPatch,
  sliceToHarmonics,
  slotAcousticCue,
} from "../core/sonify.ts";
import { buildWavetable } from "../core/wavetable.ts";
import { announce } from "../ui/status.ts";

let settings = { ...DEFAULT_AUDIO_SETTINGS };
let audioCtx = null;
let masterBus = null;
let masterFilter = null;
let masterLimiter = null;
let masterGain = null;
let subBus = null;
let subFilter = null;

let busyPulseTimer = 0;
let ambientVoice = null;
let lastAuditionAt = 0;
let lastAudioError = "";
const listeners = new Set();

function emitChange() {
  const snapshot = getAudioSettings();
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch {
      /* listener errors must not break audio */
    }
  }
}

export function onAudioChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getAudioSettings() {
  return {
    ...settings,
    active: settings.mode !== "off" && Boolean(audioCtx && audioCtx.state === "running"),
    contextState: audioCtx ? audioCtx.state : "uninitialized",
    sampleRate: audioCtx ? audioCtx.sampleRate : 0,
    error: lastAudioError,
  };
}

function getAudioContextCtor() {
  if (typeof window === "undefined") return null;
  return window.AudioContext || window.webkitAudioContext || null;
}

function ensureGraph() {
  if (audioCtx) {
    if (audioCtx.state === "suspended") {
      audioCtx.resume().then(() => emitChange()).catch((err) => {
        lastAudioError = err instanceof Error ? err.message : String(err);
        emitChange();
      });
    }
    return audioCtx;
  }
  const Ctor = getAudioContextCtor();
  if (!Ctor) {
    lastAudioError = "Web Audio API unavailable in this runtime";
    emitChange();
    return null;
  }

  try {
    audioCtx = new Ctor();
    lastAudioError = "";
  } catch (err) {
    lastAudioError = err instanceof Error ? err.message : String(err);
    emitChange();
    return null;
  }

  audioCtx.onstatechange = () => {
    emitChange();
  };

  masterBus = audioCtx.createGain();
  masterBus.gain.value = 1.0;

  /* Gentle studio air ceiling: keeps high harmonics silky on nearfield monitors */
  masterFilter = audioCtx.createBiquadFilter();
  masterFilter.type = "lowpass";
  masterFilter.frequency.value = 9600;
  masterFilter.Q.value = 0.7;

  /* Transparent safety limiter so stacked chords stay crisp without clipping */
  masterLimiter = audioCtx.createDynamicsCompressor();
  masterLimiter.threshold.value = -4;
  masterLimiter.knee.value = 8;
  masterLimiter.ratio.value = 10;
  masterLimiter.attack.value = 0.003;
  masterLimiter.release.value = 0.1;

  masterGain = audioCtx.createGain();
  masterGain.gain.value = settings.mode === "off" ? 0 : settings.gain * 0.9;

  /* Optional 45-160 Hz monitor-cone tactile reinforcement bus */
  subBus = audioCtx.createGain();
  subBus.gain.value = settings.mode !== "off" && settings.subFeel ? 0.95 : 0;
  subFilter = audioCtx.createBiquadFilter();
  subFilter.type = "lowpass";
  subFilter.frequency.value = 210;
  subFilter.Q.value = 0.7;

  masterBus.connect(masterFilter);
  masterFilter.connect(masterLimiter);
  subBus.connect(subFilter);
  subFilter.connect(masterLimiter);
  masterLimiter.connect(masterGain);
  masterGain.connect(audioCtx.destination);

  if (audioCtx.state !== "running") {
    audioCtx.resume().then(() => emitChange()).catch((err) => {
      lastAudioError = err instanceof Error ? err.message : String(err);
      emitChange();
    });
  }

  return audioCtx;
}

/**
 * Run an audio scheduling callback once the Web Audio clock is genuinely running.
 * Avoids WebView2 / WASAPI startup drops where fresh contexts start suspended.
 */
function runWhenReady(fn) {
  const ac = ensureGraph();
  if (!ac) return;
  if (ac.state === "running") {
    fn(ac);
    return;
  }
  ac.resume()
    .then(() => {
      syncMasterGains();
      emitChange();
      if (settings.mode !== "off") fn(ac);
    })
    .catch((err) => {
      lastAudioError = err instanceof Error ? err.message : String(err);
      emitChange();
    });
}

function syncMasterGains() {
  if (!audioCtx || !masterGain || !subBus) return;
  const now = audioCtx.currentTime;
  const targetGain = settings.mode === "off" ? 0 : settings.gain * 0.9;
  masterGain.gain.cancelScheduledValues(now);
  masterGain.gain.setValueAtTime(masterGain.gain.value, now);
  masterGain.gain.linearRampToValueAtTime(targetGain, now + 0.025);

  const targetSub = settings.mode !== "off" && settings.subFeel ? 0.95 : 0;
  subBus.gain.cancelScheduledValues(now);
  subBus.gain.setValueAtTime(subBus.gain.value, now);
  subBus.gain.linearRampToValueAtTime(targetSub, now + 0.03);
}

function makePeriodicWave(harmonics) {
  if (!audioCtx || !harmonics) return null;
  try {
    return audioCtx.createPeriodicWave(harmonics.real, harmonics.imag, {
      disableNormalization: false,
    });
  } catch {
    return null;
  }
}

/**
 * Schedule one click-free tone on the Web Audio clock with optional stereo pan,
 * low-pass filter, custom PeriodicWave, and sparse Sub Feel monitor-cone pulse.
 */
function scheduleTone({
  startTime,
  durationSec = 0.16,
  freqHz = 261.63,
  gain = 0.14,
  pan = 0,
  cutoffHz = 3400,
  wave = null,
  type = "sine",
  attackSec = 0.012,
  releaseSec = 0.06,
  detuneCents = 0,
  subHz = 0,
  subGain = 0,
}) {
  if (!audioCtx || !masterBus || settings.mode === "off") return;
  const t0 = Math.max(audioCtx.currentTime + 0.005, startTime);
  const dur = Math.max(0.04, durationSec);
  const atk = Math.min(attackSec, dur * 0.35);
  const rel = Math.min(releaseSec, dur * 0.6);
  /* Studio gain staging: lift pure core normalized gains into -12..-6 dBFS range */
  const peak = clamp(gain * 2.5, 0.01, 0.78);

  const osc = audioCtx.createOscillator();
  if (wave) {
    osc.setPeriodicWave(wave);
  } else {
    osc.type = type;
  }
  osc.frequency.setValueAtTime(clamp(freqHz, 32, 6000), t0);
  if (detuneCents) osc.detune.setValueAtTime(detuneCents, t0);

  const filter = audioCtx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(clamp(cutoffHz, 260, 10000), t0);
  filter.Q.value = 0.85;

  const env = audioCtx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(peak, t0 + atk);
  const sustainEnd = Math.max(t0 + atk + 0.004, t0 + dur - rel);
  env.gain.setValueAtTime(peak, sustainEnd);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  env.gain.linearRampToValueAtTime(0, t0 + dur + 0.014);

  let tailNode = env;
  if (typeof audioCtx.createStereoPanner === "function") {
    const panner = audioCtx.createStereoPanner();
    panner.pan.setValueAtTime(clamp(pan, -1, 1), t0);
    env.connect(panner);
    tailNode = panner;
  }

  osc.connect(filter);
  filter.connect(env);
  tailNode.connect(masterBus);

  osc.start(t0);
  osc.stop(t0 + dur + 0.025);
  osc.onended = () => {
    try {
      osc.disconnect();
      filter.disconnect();
      env.disconnect();
      if (tailNode !== env) tailNode.disconnect();
    } catch {
      /* already collected */
    }
  };

  /* Optional sparse monitor-cone Sub Feel layer (45-160 Hz pure sine) */
  if (settings.subFeel && subBus && subHz >= 38 && subGain > 0.005) {
    const subOsc = audioCtx.createOscillator();
    subOsc.type = "sine";
    subOsc.frequency.setValueAtTime(clamp(subHz, 40, 180), t0);
    const subEnv = audioCtx.createGain();
    const sPeak = clamp(subGain * 2.2, 0.01, 0.65);
    const subAtk = Math.min(Math.max(0.014, atk), dur * 0.4);
    const subSustainEnd = Math.max(t0 + subAtk + 0.004, sustainEnd);
    subEnv.gain.setValueAtTime(0.0001, t0);
    subEnv.gain.linearRampToValueAtTime(sPeak, t0 + subAtk);
    subEnv.gain.setValueAtTime(sPeak, subSustainEnd);
    subEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + 0.025);
    subEnv.gain.linearRampToValueAtTime(0, t0 + dur + 0.04);
    subOsc.connect(subEnv);
    subEnv.connect(subBus);
    subOsc.start(t0);
    subOsc.stop(t0 + dur + 0.05);
    subOsc.onended = () => {
      try {
        subOsc.disconnect();
        subEnv.disconnect();
      } catch {
        /* already collected */
      }
    };
  }
}

/* ---- Continuous Ambient Agent Voice (only active in "ambient" mode) ------ */

function stopAmbientVoice() {
  if (!ambientVoice) return;
  const v = ambientVoice;
  ambientVoice = null;
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  try {
    v.gain.gain.cancelScheduledValues(now);
    v.gain.gain.setTargetAtTime(0.0001, now, 0.04);
    v.osc.stop(now + 0.16);
    v.subOsc.stop(now + 0.16);
  } catch {
    /* ignore */
  }
}

function syncAmbientVoice(config) {
  if (settings.mode !== "ambient" || !audioCtx || !masterBus) {
    stopAmbientVoice();
    return;
  }
  const sig = agentAudioSignature(config);
  const profile = activityProfile(config.activity);
  const wave = makePeriodicWave(sig.harmonics);
  const now = audioCtx.currentTime;
  const targetGain = config.activity === "idle" ? 0.16 : 0.22 + profile.energy * 0.12;

  if (!ambientVoice) {
    const osc = audioCtx.createOscillator();
    if (wave) osc.setPeriodicWave(wave);
    osc.frequency.setValueAtTime(sig.baseHz, now);

    const filter = audioCtx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(sig.cutoffHz * 0.65, now);
    filter.Q.value = 0.8;

    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.setTargetAtTime(targetGain, now, 0.1);

    const panner =
      typeof audioCtx.createStereoPanner === "function" ? audioCtx.createStereoPanner() : null;
    if (panner) {
      panner.pan.setValueAtTime(sig.pan, now);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(panner);
      panner.connect(masterBus);
    } else {
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(masterBus);
    }

    const subOsc = audioCtx.createOscillator();
    subOsc.type = "sine";
    subOsc.frequency.setValueAtTime(sig.subHz, now);
    const subGain = audioCtx.createGain();
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.setTargetAtTime(settings.subFeel ? 0.34 : 0.0001, now, 0.1);
    subOsc.connect(subGain);
    if (subBus) subGain.connect(subBus);

    osc.start(now);
    subOsc.start(now);
    ambientVoice = { osc, filter, gain, panner, subOsc, subGain };
    return;
  }

  if (wave) ambientVoice.osc.setPeriodicWave(wave);
  ambientVoice.osc.frequency.setTargetAtTime(sig.baseHz, now, 0.08);
  ambientVoice.filter.frequency.setTargetAtTime(sig.cutoffHz * 0.65, now, 0.08);
  ambientVoice.gain.gain.setTargetAtTime(targetGain, now, 0.08);
  if (ambientVoice.panner) ambientVoice.panner.pan.setTargetAtTime(sig.pan, now, 0.08);
  ambientVoice.subOsc.frequency.setTargetAtTime(sig.subHz, now, 0.08);
  ambientVoice.subGain.gain.setTargetAtTime(settings.subFeel ? 0.34 : 0.0001, now, 0.08);
}

/* ---- Earcon-First Agent Busy Pulse --------------------------------------- */

function clearBusyPulse() {
  if (busyPulseTimer) {
    clearInterval(busyPulseTimer);
    busyPulseTimer = 0;
  }
}

function scheduleBusyPulse(config) {
  clearBusyPulse();
  if (settings.mode !== "earcons" || !audioCtx) return;
  const motif = agentActivityMotif(config.activity);
  if (!motif.pulseIntervalMs || !motif.pulseNote) return;

  busyPulseTimer = setInterval(() => {
    if (settings.mode !== "earcons" || !audioCtx || ctx.agent.activity === "idle") {
      clearBusyPulse();
      return;
    }
    const sig = agentAudioSignature(ctx.agent);
    const wave = makePeriodicWave(sig.harmonics);
    const p = agentActivityMotif(ctx.agent.activity).pulseNote;
    if (!p) return;
    runWhenReady((ac) => {
      scheduleTone({
        startTime: ac.currentTime + 0.008,
        durationSec: p.durationSec,
        freqHz: sig.baseHz * p.ratio,
        gain: p.gain * 1.4,
        pan: clamp(sig.pan + p.pan * 0.4, -0.8, 0.8),
        cutoffHz: sig.cutoffHz * 0.78,
        wave,
        subHz: sig.subHz,
        subGain: 0.18,
      });
    });
  }, motif.pulseIntervalMs);
}

/* ---- Public Settings & Transport Control --------------------------------- */

export function setAudioSettings(patch, opts = {}) {
  const prev = settings;
  settings = normalizeAudioPatch(settings, patch);

  if (settings.mode !== "off") {
    ensureGraph();
  } else {
    clearBusyPulse();
    stopAmbientVoice();
    cancelSpeech();
  }

  syncMasterGains();

  if (settings.mode === "ambient") {
    clearBusyPulse();
    runWhenReady(() => syncAmbientVoice(ctx.agent));
  } else if (settings.mode === "earcons") {
    stopAmbientVoice();
    scheduleBusyPulse(ctx.agent);
  }

  /* Crisp confirmation chord when turning audio on from off */
  if (prev.mode === "off" && settings.mode !== "off" && !opts.silent) {
    runWhenReady((ac) => {
      const now = ac.currentTime;
      scheduleTone({
        startTime: now + 0.015,
        durationSec: 0.18,
        freqHz: 261.63,
        gain: 0.16,
        pan: -0.25,
        cutoffHz: 3200,
        subHz: 65.4,
        subGain: 0.22,
      });
      scheduleTone({
        startTime: now + 0.1,
        durationSec: 0.26,
        freqHz: 392.0,
        gain: 0.18,
        pan: 0.25,
        cutoffHz: 3800,
        subHz: 98.0,
        subGain: 0.24,
      });
    });
  }

  emitChange();
  return getAudioSettings();
}

export function toggleAudio() {
  if (settings.mode === "off") {
    const next = setAudioSettings({ mode: "earcons" });
    announce("sound on — earcon-first mode. Press G to hear the repository, M to mute.");
    return next;
  }
  return panicMute();
}

export function panicMute() {
  cancelSpeech();
  const next = setAudioSettings({ mode: "off" }, { silent: true });
  announce("sound muted");
  return next;
}

/* ---- Repository Wavetable & Slot Sonification ---------------------------- */

function activeWavetableHarmonics() {
  if (!ctx.model || !ctx.view || !ctx.metric) return null;
  try {
    const table = buildWavetable(ctx.model, ctx.view, ctx.metric.shas, ctx.metric.ceiling, {
      sliceCount: 8,
      sampleCount: 64,
      smooth: ctx.stageParams?.smooth ?? 0.52,
      seed: ctx.view.query || ctx.view.focusRef || "gitwave",
    });
    if (!table.frames.length) return null;
    return sliceToHarmonics(table.frames[0], 20);
  } catch {
    return null;
  }
}

function slotHasRelease(slot) {
  if (!ctx.doc?.tags?.length) return false;
  for (const tag of ctx.doc.tags) {
    const t = Date.parse(tag.time);
    if (Number.isFinite(t) && t >= slot.startMs && t < slot.endMs) return true;
  }
  return false;
}

export function playSlotGrain(slot, index, total = SLOT_COUNT) {
  if (settings.mode === "off" || !slot) return;

  const hasRelease = slotHasRelease(slot);
  const maxTension = ctx.prs.reduce((acc, pr) => Math.max(acc, pr.tension), 0);
  const cue = slotAcousticCue(slot, index, total, hasRelease, maxTension);
  const harmonics = activeWavetableHarmonics();

  runWhenReady((ac) => {
    const wave = harmonics ? makePeriodicWave(harmonics) : null;
    const now = ac.currentTime;

    scheduleTone({
      startTime: now + 0.008,
      durationSec: cue.durationSec,
      freqHz: cue.freqHz,
      gain: cue.gain,
      pan: cue.pan,
      cutoffHz: cue.cutoffHz,
      wave: cue.empty ? null : wave,
      type: "sine",
      subHz: cue.subHz,
      subGain: cue.subGain,
    });

    if (cue.isMerge && !cue.empty) {
      scheduleTone({
        startTime: now + 0.016,
        durationSec: cue.durationSec * 1.15,
        freqHz: cue.freqHz * 1.4983,
        gain: cue.gain * 0.58,
        pan: clamp(cue.pan + 0.08, -0.85, 0.85),
        cutoffHz: cue.cutoffHz,
        wave,
      });
    }

    if (cue.agentShimmer > 0 && !cue.empty) {
      scheduleTone({
        startTime: now + 0.02,
        durationSec: cue.durationSec * 1.1,
        freqHz: cue.freqHz * 2.0,
        gain: cue.gain * (0.3 + cue.agentShimmer * 0.24),
        pan: clamp(cue.pan - 0.1, -0.85, 0.85),
        cutoffHz: Math.min(6400, cue.cutoffHz + 1200),
        type: "sine",
      });
    }

    if (cue.hasRelease) {
      scheduleTone({
        startTime: now + 0.014,
        durationSec: 0.3,
        freqHz: 1046.5,
        gain: 0.14,
        pan: cue.pan,
        cutoffHz: 5600,
        type: "sine",
      });
    }
  });
}

export function playAudioGlance(opts = {}) {
  if (!ctx.doc || !ctx.window || !ctx.slots?.length) return null;

  /* Pressing G or clicking Hear Repo explicitly unlocks Earcon-First audio */
  if (settings.mode === "off" && opts.autoEnable !== false) {
    setAudioSettings({ mode: "earcons" }, { silent: true });
  }

  const durationSec = typeof opts.durationSec === "number" ? opts.durationSec : 1.6;
  const plan = buildAudioGlancePlan(ctx.slots, ctx.doc.tags, ctx.window, ctx.prs, durationSec);
  const harmonics = activeWavetableHarmonics();

  runWhenReady((ac) => {
    const wave = harmonics ? makePeriodicWave(harmonics) : null;
    const t0 = ac.currentTime + 0.035;

    for (const ev of plan) {
      if (ev.kind === "slot" && ev.cue) {
        const cue = ev.cue;
        scheduleTone({
          startTime: t0 + ev.offsetSec,
          durationSec: ev.durationSec,
          freqHz: cue.freqHz,
          gain: ev.gain,
          pan: cue.pan,
          cutoffHz: cue.cutoffHz,
          wave: cue.empty ? null : wave,
          type: "sine",
          attackSec: 0.009,
          releaseSec: Math.min(0.055, ev.durationSec * 0.55),
          subHz: ev.subHz ?? 0,
          subGain: ev.subGain ?? 0,
        });
        if (cue.agentShimmer > 0 && !cue.empty) {
          scheduleTone({
            startTime: t0 + ev.offsetSec + 0.008,
            durationSec: ev.durationSec * 0.9,
            freqHz: cue.freqHz * 2.0,
            gain: ev.gain * (0.28 + cue.agentShimmer * 0.22),
            pan: cue.pan,
            cutoffHz: 5800,
            type: "sine",
          });
        }
      } else if (ev.kind === "release") {
        scheduleTone({
          startTime: t0 + ev.offsetSec,
          durationSec: ev.durationSec,
          freqHz: ev.freqHz ?? 1046.5,
          gain: ev.gain,
          pan: ev.pan,
          cutoffHz: 6000,
          type: "sine",
        });
      } else if (ev.kind === "tension") {
        const root = ev.freqHz ?? 261.63;
        scheduleTone({
          startTime: t0 + ev.offsetSec,
          durationSec: ev.durationSec,
          freqHz: root,
          gain: ev.gain,
          pan: -0.25,
          cutoffHz: 2400,
          type: "triangle",
          subHz: ev.subHz ?? 58,
          subGain: ev.subGain ?? 0.22,
        });
        scheduleTone({
          startTime: t0 + ev.offsetSec,
          durationSec: ev.durationSec,
          freqHz: root * 1.4983,
          detuneCents: 9,
          gain: ev.gain * 0.75,
          pan: 0.25,
          cutoffHz: 2600,
          type: "sine",
        });
      }
    }
  });

  const summary = describeGlancePlain(ctx.doc, ctx.slots, ctx.prs);
  announce(summary);
  if (settings.speech || opts.speak) {
    speakPlain(summary);
  }
  return { events: plan.length, durationSec, summary };
}

/* ---- Agent Oscillator Audio Reactions ------------------------------------ */

export function auditionAgent(config = ctx.agent, opts = {}) {
  if (!config) return;
  if (settings.mode === "off") {
    if (opts.autoEnable) {
      setAudioSettings({ mode: "earcons" }, { silent: true });
    } else {
      return;
    }
  }

  const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (opts.throttleMs && nowMs - lastAuditionAt < opts.throttleMs) return;
  lastAuditionAt = nowMs;

  const sig = agentAudioSignature(config);
  const motif = agentActivityMotif(config.activity);

  runWhenReady((ac) => {
    const wave = makePeriodicWave(sig.harmonics);
    const t0 = ac.currentTime + 0.015;

    if (opts.short) {
      scheduleTone({
        startTime: t0,
        durationSec: 0.22,
        freqHz: sig.baseHz,
        gain: 0.18,
        pan: sig.pan,
        cutoffHz: sig.cutoffHz,
        wave,
        subHz: sig.subHz,
        subGain: 0.24,
      });
      return;
    }

    for (const note of motif.notes) {
      scheduleTone({
        startTime: t0 + note.offsetSec,
        durationSec: Math.max(0.16, note.durationSec),
        freqHz: sig.baseHz * note.ratio,
        gain: Math.max(0.14, note.gain),
        pan: clamp(sig.pan + note.pan * 0.55, -0.85, 0.85),
        cutoffHz: sig.cutoffHz,
        wave,
        subHz: sig.subHz,
        subGain: 0.22,
      });
    }
  });

  if (opts.announce) {
    const line = describeAgentPlain(config);
    announce(line);
    if (settings.speech) speakPlain(line);
  }
}

export function notifyAgentChange(prevAgent, nextAgent) {
  if (!nextAgent) return;
  if (settings.mode === "off") return;

  const activityChanged = !prevAgent || prevAgent.activity !== nextAgent.activity;
  const formulaChanged = !prevAgent || prevAgent.formula !== nextAgent.formula;

  if (settings.mode === "ambient") {
    runWhenReady(() => syncAmbientVoice(nextAgent));
  }

  if (activityChanged) {
    auditionAgent(nextAgent);
    scheduleBusyPulse(nextAgent);
  } else if (formulaChanged) {
    auditionAgent(nextAgent, { short: true });
  }
}

/* ---- Stage Gestures & Diff Stereo Cues ----------------------------------- */

export function playGestureCue(id, detail = "") {
  if (settings.mode === "off") return;

  const durMs = gestureDuration(id);
  const durSec = Math.min(2.0, Math.max(0.55, durMs / 1600));
  const steps = 5;
  const stepSec = durSec / steps;
  const sig = agentAudioSignature(ctx.agent);

  runWhenReady((ac) => {
    const wave = makePeriodicWave(sig.harmonics);
    const t0 = ac.currentTime + 0.015;

    for (let i = 0; i < steps; i++) {
      const frac = (i + 0.5) / steps;
      const pose = gesturePose(id, frac * durMs, detail);
      const env = gestureAcousticEnvelope(pose);
      if (!env.active) continue;

      if (env.spread > 0.18) {
        scheduleTone({
          startTime: t0 + i * stepSec,
          durationSec: stepSec * 1.25,
          freqHz: sig.baseHz * env.pitchMult * 0.94,
          gain: env.gain * 0.72,
          pan: -env.spread,
          cutoffHz: env.cutoffHz,
          wave,
          subHz: env.subHz,
          subGain: env.subGain * 0.7,
        });
        scheduleTone({
          startTime: t0 + i * stepSec,
          durationSec: stepSec * 1.25,
          freqHz: sig.baseHz * env.pitchMult * 1.06,
          gain: env.gain * 0.72,
          pan: env.spread,
          cutoffHz: env.cutoffHz,
          wave,
        });
      } else {
        scheduleTone({
          startTime: t0 + i * stepSec,
          durationSec: stepSec * 1.25,
          freqHz: sig.baseHz * env.pitchMult,
          gain: env.gain,
          pan: 0,
          cutoffHz: env.cutoffHz,
          wave,
          subHz: env.subHz,
          subGain: env.subGain,
        });
      }

      if (env.beaconGain > 0.08 && i === steps - 2) {
        scheduleTone({
          startTime: t0 + i * stepSec + 0.02,
          durationSec: 0.24,
          freqHz: env.beaconHz,
          gain: env.beaconGain,
          pan: 0,
          cutoffHz: 5200,
          type: "sine",
        });
      }
    }
  });
}

export function playDiffStepCue(adds, dels) {
  if (settings.mode === "off") return;

  const cue = diffCueFromCounts(adds, dels);
  runWhenReady((ac) => {
    const t0 = ac.currentTime + 0.01;
    if (cue.delGain > 0) {
      scheduleTone({
        startTime: t0,
        durationSec: 0.14,
        freqHz: cue.delHz,
        gain: cue.delGain,
        pan: cue.delPan,
        cutoffHz: 2200,
        type: "triangle",
        subHz: 55,
        subGain: 0.18,
      });
    }
    if (cue.addGain > 0) {
      scheduleTone({
        startTime: t0 + (cue.delGain > 0 ? 0.06 : 0),
        durationSec: 0.17,
        freqHz: cue.addHz,
        gain: cue.addGain,
        pan: cue.addPan,
        cutoffHz: 4000,
        type: "sine",
        subHz: 82,
        subGain: 0.18,
      });
    }
  });
}

/* ---- Optional Offline Speech Synthesis (User-Triggered Only) ------------- */

export function speechAvailable() {
  return typeof window !== "undefined" && typeof window.speechSynthesis !== "undefined";
}

export function cancelSpeech() {
  if (!speechAvailable()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
}

export function speakPlain(text) {
  if (!speechAvailable() || !text) return false;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(String(text));
    utter.rate = 1.02;
    utter.pitch = 1.0;
    utter.volume = clamp(settings.gain + 0.25, 0.2, 1.0);
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}
