/** UTC calendar buckets are independent of the transport's 32 equal slots. */
import { DAY, levelOf } from "./samples.ts";
import type { Commit, Model } from "./types.ts";

export const utcDay = (ms: number) => Math.floor(ms / DAY) * DAY;
const monday = (ms: number) => utcDay(ms) - ((new Date(ms).getUTCDay() + 6) % 7) * DAY;

export function monthStart(ms: number, delta = 0): number {
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + delta, 1);
}

export function calendarRange(anchor: number, month: boolean) {
  const from = month ? monthStart(anchor) : monday(anchor) - 21 * DAY;
  const until = month ? monthStart(anchor, 1) : from + 28 * DAY;
  const start = monday(from);
  const rows = Math.ceil((until - start) / (7 * DAY));
  return { start, from, until, rows };
}

export function calendarDays(model: Model, shas: Set<string> | null, from: number, until: number) {
  const days = Array.from({ length: (until - from) / DAY }, (_, i) => ({
    ms: from + i * DAY,
    commits: [] as Commit[],
    added: 0, removed: 0, merges: 0,
    hours: Array<number>(24).fill(0),
  }));
  let count = 0, active = 0, added = 0, removed = 0;
  let ceiling = model.doc.scale.churnCeiling;
  for (let i = 0; i < model.doc.commits.length; i++) {
    const t = model.commitTimeMs[i];
    if (t >= until) break;
    const commit = model.doc.commits[i];
    if (t < from || (shas && !shas.has(commit.sha))) continue;
    const day = days[Math.floor((t - from) / DAY)];
    if (!day.commits.length) active++;
    day.commits.push(commit);
    count++;
    // A merge is navigable but must not count the integrated work twice.
    if (commit.merge) {
      day.merges++;
      continue;
    }
    day.added += commit.insertions;
    day.removed += commit.deletions;
    added += commit.insertions;
    removed += commit.deletions;
    const hour = Math.floor((t - day.ms) / (DAY / 24));
    day.hours[hour] += commit.insertions + commit.deletions;
    ceiling = Math.max(ceiling, day.hours[hour]);
  }
  return { count, active, added, removed, days: days.map(day => ({
    ...day, levels: day.hours.map(value => levelOf(value, ceiling)),
  })) };
}
