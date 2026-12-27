import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SLOT_COUNT,
  buildSlots,
  effectiveCeiling,
  levelOf,
  refWave,
  slotIndexForTime,
  windowFor,
} from "../src/core/samples.ts";
import { loadDemo } from "./fixtures.ts";
import { calendarDays, calendarRange, monthStart, utcDay } from "../src/core/calendar.ts";
import { DAY } from "../src/core/samples.ts";

test("calendar: four Monday-based weeks across years, Sunday inclusive", () => {
  const anchor = Date.parse("2027-01-03T23:59:59Z");
  const range = calendarRange(anchor, false);
  assert.equal(range.from, Date.UTC(2026, 11, 7));
  assert.equal(range.until, Date.UTC(2027, 0, 4));
  assert.equal(range.rows, 4);
  assert.equal(utcDay(anchor), range.until - DAY);
  assert.equal(monthStart(anchor, -1), Date.UTC(2026, 11, 1));
});

test("calendar: whole months cover leap days and six-week grids", () => {
  const feb = calendarRange(Date.UTC(2024, 1, 16), true);
  assert.equal(feb.until - feb.from, 29 * DAY);
  assert.equal(feb.start, Date.UTC(2024, 0, 29));
  assert.equal(calendarRange(Date.UTC(2026, 10, 1), true).rows, 6);
  assert.equal(calendarRange(Date.UTC(2021, 1, 1), true).rows, 4);
});

test("calendar: exact UTC boundaries, selected SHAs and merges without duplicated churn", () => {
  const { model } = loadDemo();
  const from = Date.UTC(2026, 9, 1);
  const commits = [0, DAY - 1, DAY, 2 * DAY].map((offset, i) => ({
    ...model.doc.commits[i], time: new Date(from + offset).toISOString(),
    merge: i === 2, insertions: 12, deletions: 3,
  }));
  const sample = { ...model, doc: { ...model.doc, commits },
    commitTimeMs: Float64Array.from(commits, c => Date.parse(c.time)) };
  const all = calendarDays(sample, null, from, from + 2 * DAY);
  assert.deepEqual([all.count, all.active, all.added, all.removed], [3, 2, 24, 6]);
  assert.equal(all.days[0].hours[0], 15);
  assert.equal(all.days[0].hours[23], 15);
  assert.equal(all.days[1].merges, 1);
  assert.equal(all.days[1].levels.every(level => level === 0), true);
  assert.equal(calendarDays(sample, new Set(), from, from + DAY).count, 0);
  const filtered = calendarDays(sample, new Set([commits[1].sha]), from, from + DAY);
  assert.deepEqual(filtered.days[0].commits, [commits[1]]);
  assert.equal(filtered.days[0].levels[23], levelOf(15, Math.max(15, model.doc.scale.churnCeiling)));
});

test("slots: levelOf is bounded, monotone and pinned at the ceiling", () => {
  assert.equal(levelOf(0, 46), 0);
  assert.ok(levelOf(1, 46) > 0 && levelOf(1, 46) < 15);
  assert.equal(levelOf(46, 46), 15);
  assert.equal(levelOf(100000, 46), 15);
  let previous = -1;
  for (const churn of [0, 1, 2, 5, 10, 20, 40, 46, 100]) {
    const level = levelOf(churn, 46);
    assert.ok(level >= 0 && level <= 15);
    assert.ok(level >= previous, "level must not decrease as churn grows");
    previous = level;
  }
});

test("slots: window clamps to history and to the span", () => {
  const { model } = loadDemo();
  const clampedLow = windowFor(model, "2026-01-01T00:00:00Z", "30d");
  assert.equal(clampedLow.endMs, model.startMs + 30 * 86400000);
  const clampedHigh = windowFor(model, "2030-01-01T00:00:00Z", "30d");
  assert.equal(clampedHigh.endMs, model.snapshotMs);
  const all = windowFor(model, model.doc.repo.snapshotAt, "all");
  assert.equal(all.startMs, model.startMs);
  assert.equal(all.endMs, model.snapshotMs);
  assert.equal(all.slotMs, (model.snapshotMs - model.startMs) / SLOT_COUNT);
});

test("slots: a 30d window has 32 slots and every commit lands in exactly one", () => {
  const { model } = loadDemo();
  const window = windowFor(model, model.doc.repo.snapshotAt, "30d");
  const slots = buildSlots(model, window);
  assert.equal(slots.length, SLOT_COUNT);
  const inWindow = model.doc.commits.filter((commit) => {
    if (commit.merge) return false;
    const t = Date.parse(commit.time);
    return t >= window.startMs && t <= window.endMs;
  });
  const counted = slots.reduce((total, slot) => total + slot.count, 0);
  assert.equal(counted, inWindow.length);
  for (const slot of slots) {
    assert.ok(slot.level >= 0 && slot.level <= 15);
    assert.equal(slot.commits.length, slot.count);
    for (const entry of slot.byRef.values()) {
      assert.ok(entry.level >= 0 && entry.level <= 15);
      assert.ok(entry.churn > 0);
    }
  }
});

test("slots: slotIndexForTime is clamped at both edges", () => {
  const { model } = loadDemo();
  const window = windowFor(model, model.doc.repo.snapshotAt, "30d");
  assert.equal(slotIndexForTime(window, window.startMs), 0);
  assert.equal(slotIndexForTime(window, window.endMs), SLOT_COUNT - 1);
  assert.equal(slotIndexForTime(window, window.startMs - 1000), 0);
  assert.equal(slotIndexForTime(window, window.endMs + 1000), SLOT_COUNT - 1);
});

test("slots: the trunk wave spans the window; a quiet branch has no wave", () => {
  const { model } = loadDemo();
  const window = windowFor(model, model.doc.repo.snapshotAt, "30d");
  const slots = buildSlots(model, window);
  const trunk = model.doc.refs.find((ref) => ref.kind === "trunk");
  assert.ok(trunk);
  const trunkWave = refWave(model, trunk, window, slots);
  assert.equal(trunkWave.length, SLOT_COUNT);
  assert.equal(trunkWave[trunkWave.length - 1].k, SLOT_COUNT - 1);

  const chore = model.doc.refs.find((ref) => ref.id === "chore/ci");
  assert.ok(chore);
  assert.deepEqual(refWave(model, chore, window, slots), []);
});

test("slots: a branch wave starts at its first commit and ends at its tip", () => {
  const { model } = loadDemo();
  const window = windowFor(model, model.doc.repo.snapshotAt, "30d");
  const slots = buildSlots(model, window);
  const feat = model.doc.refs.find((ref) => ref.id === "feat/editor");
  assert.ok(feat);
  const wave = refWave(model, feat, window, slots);
  assert.ok(wave.length > 1 && wave.length < SLOT_COUNT);
  assert.equal(wave[0].k, 0);
  const tipSlot = slots[wave[wave.length - 1].k];
  assert.ok(tipSlot.byRef.has(feat.id));
  for (const point of wave) {
    const entry = slots[point.k].byRef.get(feat.id);
    assert.equal(point.level, entry ? entry.level : 0);
  }
});

test("slots: the window scale never drops below the document ceiling", () => {
  const { model } = loadDemo();
  const quiet = windowFor(model, "2026-10-20T00:00:00Z", "7d");
  const slots = buildSlots(model, quiet);
  const ceiling = effectiveCeiling(model, quiet);
  assert.ok(ceiling >= model.doc.scale.churnCeiling);
  for (const slot of slots) {
    assert.equal(slot.level, levelOf(slot.churn, ceiling));
    for (const entry of slot.byRef.values()) {
      assert.equal(entry.level, levelOf(entry.churn, ceiling));
    }
  }
});
