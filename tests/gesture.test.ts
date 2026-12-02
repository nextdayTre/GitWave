import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  GESTURES,
  GESTURE_IDS,
  NEUTRAL_POSE,
  detectGesture,
  gestureDef,
  gestureDuration,
  gesturePose,
  gestureStatusText,
  normalizeGestureId,
} from "../src/core/gesture.ts";
import type { GesturePose, ObservedRepo } from "../src/core/gesture.ts";

const CHANNELS: Array<keyof GesturePose> = [
  "unwind",
  "shear",
  "roll",
  "fold",
  "lift",
  "spread",
  "breath",
  "glow",
  "split",
  "ghost",
  "ghostGap",
  "beacon",
  "drive",
];

function observed(patch: Partial<ObservedRepo> = {}): ObservedRepo {
  return {
    repoId: "repo/one",
    shas: ["a", "b", "c"],
    mergeShas: [],
    refNames: ["main"],
    ahead: 0,
    behind: 0,
    ...patch,
  };
}

test("gesture: the catalogue is nine unique verbs with contiguous phases", () => {
  assert.equal(GESTURES.length, 9);
  assert.equal(new Set(GESTURE_IDS).size, 9);
  for (const def of GESTURES) {
    assert.ok(def.durationMs > 0, `${def.id} has a duration`);
    assert.ok(def.phases.length >= 2, `${def.id} has at least two phases`);
    assert.equal(def.phases[0].start, 0, `${def.id} starts at 0`);
    for (let i = 1; i < def.phases.length; i++) {
      assert.ok(
        def.phases[i].start > def.phases[i - 1].start,
        `${def.id} phases are strictly ordered`
      );
      assert.ok(def.phases[i].start < 1, `${def.id} phase ${i} starts before the end`);
    }
    assert.equal(def.verb, def.verb.toLowerCase(), `${def.id} verb is lowercase`);
    assert.ok(def.outcome.length > 0 && def.physics.length > 0);
  }
});

test("gesture: every channel is finite and bounded across the whole timeline", () => {
  for (const id of GESTURE_IDS) {
    for (let frame = 0; frame <= 100; frame++) {
      const pose = gesturePose(id, (frame / 100) * gestureDuration(id));
      for (const channel of CHANNELS) {
        const value = pose[channel];
        assert.ok(Number.isFinite(value), `${id}.${channel} finite at ${frame}%`);
      }
      assert.ok(pose.t >= 0 && pose.t <= 1, `${id} t bounded`);
      assert.ok(pose.progress >= 0 && pose.progress <= 1, `${id} progress bounded`);
      assert.ok(pose.split >= 0 && pose.split <= 1, `${id} split bounded`);
      assert.ok(pose.ghost >= 0 && pose.ghost <= 1, `${id} ghost bounded`);
      assert.ok(pose.spread >= 0.6 && pose.spread <= 1.6, `${id} spread bounded`);
      assert.ok(
        pose.beaconSlot === -1 || (pose.beaconSlot >= 0 && pose.beaconSlot < 32),
        `${id} beacon slot valid`
      );
    }
  }
});

test("gesture: every gesture lands exactly on the neutral pose", () => {
  for (const id of GESTURE_IDS) {
    const pose = gesturePose(id, gestureDuration(id) + 5000);
    assert.equal(pose.done, true, `${id} is done`);
    assert.equal(pose.progress, 1, `${id} is complete`);
    for (const channel of CHANNELS) {
      assert.equal(pose[channel], NEUTRAL_POSE[channel], `${id}.${channel} recovered`);
    }
    assert.equal(pose.beaconSlot, -1, `${id} releases the beacon`);
  }
});

test("gesture: evaluation is deterministic and clock-free", () => {
  for (const id of GESTURE_IDS) {
    const a = gesturePose(id, 1234, "feature/x");
    const b = gesturePose(id, 1234, "feature/x");
    assert.deepEqual(a, b, `${id} is repeatable`);
  }
  const source = readFileSync(new URL("../src/core/gesture.ts", import.meta.url), "utf8");
  assert.ok(!/Date\.now\s*\(/.test(source), "gesture.ts must not read the wall clock");
  assert.ok(!/Math\.random\s*\(/.test(source), "gesture.ts must not use randomness");
});

test("gesture: clone unwinds monotonically and starts empty", () => {
  let previous = -1;
  for (let frame = 0; frame <= 100; frame++) {
    const pose = gesturePose("clone", (frame / 100) * gestureDuration("clone"));
    assert.ok(pose.unwind >= previous - 1e-9, `clone unwind never reverses at ${frame}%`);
    previous = pose.unwind;
  }
  assert.equal(gesturePose("clone", 0).unwind, 0);
  assert.ok(gesturePose("clone", 0).shear > 0.4, "the stack is still sheared in at t=0");
});

test("gesture: merge parts, interleaves and closes; conflict holds then releases", () => {
  const mergeOpen = gesturePose("merge", gestureDuration("merge") * 0.2);
  const mergeEnd = gesturePose("merge", gestureDuration("merge") * 0.95);
  assert.ok(mergeOpen.split > 0.5, `merge parts the sheet (${mergeOpen.split})`);
  assert.ok(mergeEnd.split < 0.05, `merge closes (${mergeEnd.split})`);

  const conflictEarly = gesturePose("conflict", gestureDuration("conflict") * 0.2);
  const conflictHold = gesturePose("conflict", gestureDuration("conflict") * 0.62);
  assert.ok(conflictEarly.split > conflictHold.split, "the halves converge");
  assert.ok(conflictHold.split > 0.05, "a conflict keeps a visible gap");
  assert.equal(conflictHold.tone, "risk");
  assert.ok(conflictHold.beacon > 0.5, "the conflict flags a slot");

  const conflictEnd = gesturePose("conflict", gestureDuration("conflict"));
  assert.equal(conflictEnd.split, 0, "the instrument regains composure");
});

test("gesture: push casts a copy forward and fetch keeps its distance", () => {
  const push = gesturePose("push", gestureDuration("push") * 0.5);
  assert.ok(push.ghost > 0.4, "a departing copy is visible");
  assert.ok(push.ghostGap > 0, "the copy is emitted in front of the sheet");
  assert.ok(push.drive > 0.05, "the read head drives forward");

  const fetch = gesturePose("fetch", gestureDuration("fetch") * 0.55);
  assert.ok(fetch.ghost > 0.8, "the remote surface is present");
  assert.ok(fetch.ghostGap > 0.3, "fetch stops short of the local sheet");
  assert.equal(fetch.drive, 0, "fetch never advances the read head");
});

test("gesture: the chyron text is plain, short and announces progress", () => {
  const pose = gesturePose("merge", gestureDuration("merge") * 0.5, "feature/x → main");
  assert.equal(pose.verb, "merging");
  assert.equal(pose.detail, "feature/x → main");
  const status = gestureStatusText(pose);
  assert.match(status, /^merging — /);
  assert.match(status, /50 percent$/);

  const long = gesturePose("pull", 100, "x".repeat(200));
  assert.ok(long.detail.length <= 72, "detail is bounded");
  assert.equal(gestureDef("pull").id, "pull");
});

test("gesture: ids normalize from loose input", () => {
  assert.equal(normalizeGestureId(" MERGE "), "merge");
  assert.equal(normalizeGestureId("conflict"), "conflict");
  assert.equal(normalizeGestureId("rebase"), "rebase");
  assert.equal(normalizeGestureId("nope"), null);
  assert.equal(normalizeGestureId(42), null);
  assert.equal(normalizeGestureId(null), null);
});

test("gesture: observed deltas name the verb Git already performed", () => {
  const base = observed();

  assert.deepEqual(detectGesture(null, base), {
    id: "clone",
    detail: "1 ref · 3 commits",
  });
  assert.deepEqual(detectGesture(observed({ repoId: "repo/other" }), base), {
    id: "clone",
    detail: "1 ref · 3 commits",
  });
  assert.equal(detectGesture(base, base), null);

  const landed = observed({ shas: ["a", "b", "c", "d"], ahead: 1 });
  assert.equal(detectGesture(base, landed)?.id, "commit");

  const pulled = observed({ shas: ["a", "b", "c", "d"], behind: 0 });
  assert.equal(detectGesture(observed({ behind: 2 }), pulled)?.id, "pull");

  const merged = observed({ shas: ["a", "b", "c", "d"], mergeShas: ["m"] });
  assert.equal(detectGesture(base, merged)?.id, "merge");

  const forked = observed({ refNames: ["main", "origin/topic"] });
  assert.equal(detectGesture(base, forked)?.id, "branch");

  const pushed = observed({ ahead: 0 });
  assert.equal(detectGesture(observed({ ahead: 2 }), pushed)?.id, "push");

  const fastForward = observed({ behind: 0 });
  assert.equal(detectGesture(observed({ behind: 3 }), fastForward)?.id, "pull");

  assert.equal(detectGesture(base, { ...base, shas: [] }), null);
});
