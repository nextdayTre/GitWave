import test from "node:test";
import assert from "node:assert/strict";
import {
  AGENT_ACTIVITIES,
  AGENT_FORMULAS,
  defaultAgentConfig,
  evaluateAgentSlice,
  normalizeAgentPatch,
} from "../src/core/agent.ts";
import { GESTURE_IDS, gestureDuration, gesturePose } from "../src/core/gesture.ts";
import { openPrs } from "../src/core/refs.ts";
import { SLOT_COUNT, buildSlots, effectiveCeiling, windowFor } from "../src/core/samples.ts";
import {
  DEFAULT_AUDIO_SETTINGS,
  PENTATONIC_HZ,
  agentActivityMotif,
  agentAudioSignature,
  buildAudioGlancePlan,
  describeAgentPlain,
  describeAttentionPlain,
  describeGlancePlain,
  describeSlotPlain,
  diffCueFromCounts,
  gestureAcousticEnvelope,
  normalizeAudioPatch,
  sliceToHarmonics,
  slotAcousticCue,
  slotPan,
  stimulusFieldFromSlice,
  stimulusFieldFromSlots,
} from "../src/core/sonify.ts";
import { loadDemo } from "./fixtures.ts";

test("sonify: default audio settings boot muted (never autoplays) and normalize safely", () => {
  assert.equal(DEFAULT_AUDIO_SETTINGS.mode, "off");
  assert.equal(DEFAULT_AUDIO_SETTINGS.subFeel, false);
  assert.equal(DEFAULT_AUDIO_SETTINGS.speech, false);

  const patched = normalizeAudioPatch(DEFAULT_AUDIO_SETTINGS, {
    mode: "earcons",
    gain: 5.5,
    subFeel: true,
    speech: true,
  });
  assert.equal(patched.mode, "earcons");
  assert.equal(patched.gain, 1);
  assert.equal(patched.subFeel, true);
  assert.equal(patched.speech, true);

  const bad = normalizeAudioPatch(patched, { mode: "loud-siren", gain: Number.NaN });
  assert.equal(bad.mode, "earcons");
  assert.equal(bad.gain, 1);
});

test("sonify: sliceToHarmonics removes DC offset, stays bounded, and separates all 7 formulas", () => {
  const fingerprints = new Set<string>();
  const base = defaultAgentConfig();

  for (const formula of AGENT_FORMULAS) {
    const cfg = normalizeAgentPatch(base, { formula: formula.id, activity: "editing" });
    const slice = evaluateAgentSlice(cfg, 0.25, 0, 64);
    const table = sliceToHarmonics(slice, 16);

    assert.equal(table.real.length, 17);
    assert.equal(table.imag.length, 17);
    assert.equal(table.real[0], 0, `${formula.id} DC real must be 0`);
    assert.equal(table.imag[0], 0, `${formula.id} DC imag must be 0`);
    assert.ok(table.brightness >= 0 && table.brightness <= 1);

    for (let k = 1; k < table.real.length; k++) {
      assert.ok(Number.isFinite(table.real[k]) && Math.abs(table.real[k]) <= 1.0001);
      assert.ok(Number.isFinite(table.imag[k]) && Math.abs(table.imag[k]) <= 1.0001);
    }

    const sig = agentAudioSignature(cfg);
    assert.ok(sig.baseHz >= 120 && sig.baseHz <= 480);
    assert.ok(sig.subHz >= 45 && sig.subHz <= 140);
    fingerprints.add(`${sig.baseHz}|${table.brightness.toFixed(3)}`);
  }

  assert.equal(fingerprints.size, AGENT_FORMULAS.length, "all 7 formulas must have distinct sonic signatures");
});

test("sonify: Earcon-First motifs cover all 9 activities and stay silent at idle", () => {
  for (const act of AGENT_ACTIVITIES) {
    const motif = agentActivityMotif(act.id);
    assert.equal(motif.activity, act.id);
    assert.ok(motif.notes.length >= 1, `${act.id} must have at least one transition note`);
    for (const note of motif.notes) {
      assert.ok(note.offsetSec >= 0);
      assert.ok(note.ratio > 0 && note.ratio <= 2.5);
      assert.ok(note.pan >= -1 && note.pan <= 1);
      assert.ok(note.gain > 0 && note.gain <= 0.3);
      assert.ok(note.durationSec >= 0.05 && note.durationSec <= 0.5);
    }
    if (act.id === "idle") {
      assert.equal(motif.pulseIntervalMs, 0, "idle must have zero repeat pulse");
      assert.equal(motif.pulseNote, null, "idle must not schedule busy pulses");
    } else {
      assert.ok(motif.pulseIntervalMs >= 2000, `${act.id} busy pulse should stay gentle`);
      assert.ok(motif.pulseNote !== null, `${act.id} should define a gentle busy pulse`);
    }
  }
});

test("sonify: slot cues pan Left->Right, respect calm pentatonic pitch, and keep empty slots flat", () => {
  const { doc, model } = loadDemo();
  const win = windowFor(model, doc.repo.snapshotAt, "90d");
  const ceiling = effectiveCeiling(model, win, null);
  const slots = buildSlots(model, win, null, ceiling);
  const prs = openPrs(model);

  assert.equal(slots.length, SLOT_COUNT);
  assert.ok(slotPan(0, SLOT_COUNT) < -0.7);
  assert.ok(slotPan(SLOT_COUNT - 1, SLOT_COUNT) > 0.7);

  for (let k = 0; k < slots.length; k++) {
    const cue = slotAcousticCue(slots[k], k, slots.length, false, 0.5);
    assert.ok(PENTATONIC_HZ.includes(cue.freqHz));
    assert.ok(cue.pan >= -0.8 && cue.pan <= 0.8);
    assert.ok(cue.subHz >= 45 && cue.subHz <= 160);
    if (cue.empty) {
      assert.equal(cue.subGain, 0, "empty slot must produce zero tactile sub displacement");
    } else {
      assert.ok(cue.subGain > 0);
    }
  }

  const plan = buildAudioGlancePlan(slots, doc.tags, win, prs, 1.6);
  assert.ok(plan.length > 5, "Audio Glance should schedule active events");
  assert.ok(plan.some((e) => e.kind === "tension"), "open PRs should emit a soft closing attention chord");

  const summary = describeGlancePlain(doc, slots, prs);
  assert.ok(summary.includes(doc.repo.name));
  assert.ok(!summary.includes("<"), "plain descriptions must never contain markup");

  const attention = describeAttentionPlain(prs);
  assert.ok(attention.includes("waiting for review"));
});

test("sonify: gestureAcousticEnvelope covers all 9 gestures and lands neutral at t = 1", () => {
  for (const id of GESTURE_IDS) {
    const dur = gestureDuration(id);
    const mid = gestureAcousticEnvelope(gesturePose(id, dur * 0.45, "main"));
    assert.equal(mid.active, true, `${id} should be acoustically active mid-gesture`);
    assert.ok(mid.pitchMult >= 0.75 && mid.pitchMult <= 1.45);
    assert.ok(mid.spread >= 0 && mid.spread <= 0.8);
    assert.ok(mid.subHz >= 48 && mid.subHz <= 145);

    const end = gestureAcousticEnvelope(gesturePose(id, dur, "main"));
    assert.equal(end.active, false, `${id} must return inactive at t = 1`);
    assert.equal(end.gain, 0);
    assert.equal(end.beaconGain, 0);
    assert.equal(end.subGain, 0);
  }
});

test("sonify: diff stereo cues and sparse green-on-black tactile stimulus fields are bounded", () => {
  const addHeavy = diffCueFromCounts(40, 0);
  assert.equal(addHeavy.delGain, 0);
  assert.ok(addHeavy.addGain > 0 && addHeavy.addPan > 0);

  const delHeavy = diffCueFromCounts(0, 25);
  assert.equal(delHeavy.addGain, 0);
  assert.ok(delHeavy.delGain > 0 && delHeavy.delPan < 0);

  const { doc, model } = loadDemo();
  const win = windowFor(model, doc.repo.snapshotAt, "90d");
  const slots = buildSlots(model, win, null, effectiveCeiling(model, win, null));

  const field = stimulusFieldFromSlots(slots);
  assert.equal(field.length, SLOT_COUNT);
  for (let i = 0; i < field.length; i++) {
    assert.ok(field[i] >= 0 && field[i] <= 1);
    if (slots[i].count === 0) assert.equal(field[i], 0);
  }

  const quietSlice = new Float32Array(64);
  const quietStim = stimulusFieldFromSlice(quietSlice, 32);
  assert.ok(quietStim.every((v) => v === 0), "flat resting slice must yield all-zero stimulus");

  const activeSlice = evaluateAgentSlice(defaultAgentConfig(), 0.25, 0.5, 64);
  const activeStim = stimulusFieldFromSlice(activeSlice, 32);
  assert.equal(activeStim.length, 32);
  assert.ok(activeStim.some((v) => v > 0.2), "active agent wave must emerge above flat surface");

  const slotText = describeSlotPlain(slots[slots.length - 1], slots.length - 1, slots.length);
  assert.ok(slotText.startsWith("Step 32 of 32"));

  const agentText = describeAgentPlain(defaultAgentConfig());
  assert.ok(agentText.includes("Antigravity"));
  assert.ok(agentText.includes("standing by"));
});
