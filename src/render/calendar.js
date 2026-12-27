import { ctx, oscillators, setView, signatureColor } from "../app.ts";
import { calendarDays, calendarRange, monthStart, utcDay } from "../core/calendar.ts";
import { DAY, dateFull, dateMedium } from "../core/samples.ts";
import { buildSpline, evalSpline } from "../core/spline.ts";
import { rgba } from "../core/theme.ts";
import { focusCommitView } from "../core/view.ts";
import { openDiffView } from "../ui/diff.js";
import { el, shortSha } from "../ui/dom.js";

const $ = id => document.getElementById(id);
const months = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];
const countText = n => n === 1 ? "1 commit" : `${n} commits`;
const year = ms => new Date(ms).getUTCFullYear();
const hourTicks = Array.from({ length: 24 }, (_, i) => i);
let month = false;
let anchor, selected, lastModel, lastEnd, lastFocus, lastQuery;
let gridKey = "", days = [];

function trace(day) {
  const canvas = el("canvas", "cal-trace");
  canvas.width = 360;
  canvas.height = 80;
  canvas.setAttribute("aria-hidden", "true");
  const g = canvas.getContext("2d");
  const curve = buildSpline(hourTicks, day.levels);
  const color = ctx.palette.ok;
  const fill = g.createLinearGradient(0, 0, 0, 80);
  fill.addColorStop(0, rgba(color, 0.34));
  fill.addColorStop(1, rgba(color, 0.02));
  g.beginPath();
  for (let i = 0; i <= 184; i++) {
    g.lineTo(360 * i / 184, 74 - evalSpline(curve, i / 8) * 4.5);
  }
  g.strokeStyle = color;
  g.lineWidth = 3;
  g.lineJoin = "round";
  g.stroke();
  g.lineTo(360, 80);
  g.lineTo(0, 80);
  g.fillStyle = fill;
  g.fill();
  return canvas;
}

function changeDay(day, inspect = false) {
  selected = day.ms;
  const current = day.commits.find(c => c.sha === ctx.view.focusSha);
  const commit = current ?? day.commits.at(-1);
  if (!commit) {
    renderCalendar();
    return;
  }
  if (inspect) openDiffView(commit);
  else {
    if (ctx.search.shas) ctx.matchIndex = ctx.search.matches.indexOf(commit);
    setView(focusCommitView(ctx.model, { ...ctx.view, motion: { ...ctx.view.motion, playing: false } }, commit));
  }
}

function dayButton(day) {
  const date = new Date(day.ms);
  const n = day.commits.length;
  const button = el("button", "cal-day");
  button.type = "button";
  button.dataset.date = dateFull(day.ms);
  button.disabled = day.ms > ctx.model.snapshotMs || day.ms + DAY <= ctx.model.startMs;
  const number = el("span", "cal-number", date.getUTCDate() === 1 ? dateMedium(day.ms) : String(date.getUTCDate()));
  button.append(number);
  if (day.ms === utcDay(ctx.model.snapshotMs)) {
    number.classList.add("is-snapshot");
    number.title = "Repository snapshot";
  }
  let label = `${dateFull(day.ms)} UTC · ${button.disabled ? "outside snapshot" : countText(n)}`;
  if (n) {
    button.classList.add("has-work");
    const stats = el("span", "cal-stats");
    stats.append(el("span", "cal-plus", "+" + day.added), el("span", "", "−" + day.removed));
    label += ` · +${day.added} −${day.removed} · ${day.merges} merges`;
    const profiles = new Map();
    for (const c of day.commits) {
      const credits = oscillators.forCommit(c);
      for (const p of credits) profiles.set(p.id, p);
      if (c.author.kind === "agent" && !credits.length) {
        const name = c.agent?.model ?? c.author.name;
        profiles.set("author:" + name, { name, colorToken: "agent" });
      }
    }
    const marks = el("span", "cal-marks");
    for (const p of profiles.values()) {
      label += " · " + p.name;
      if (marks.childElementCount >= 3) continue;
      const mark = el("span", "", "◈");
      mark.style.color = signatureColor(p);
      marks.append(mark);
    }
    stats.append(marks);
    button.append(el("span", "cal-count", countText(n)), trace(day), stats);
  }
  button.title = label;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", () => changeDay(day));
  button.addEventListener("dblclick", () => changeDay(day, true));
  return button;
}

function showSelection() {
  const host = $("calSelected");
  const day = days.find(d => d.ms === selected);
  host.replaceChildren();
  if (!day) {
    host.textContent = "Select a day to inspect commits";
    return;
  }
  host.append(el("strong", "", dateMedium(day.ms)));
  const commit = day.commits.find(c => c.sha === ctx.view.focusSha) ?? day.commits.at(-1);
  if (!commit) {
    host.append(el("span", "", ctx.search.query ? "No matching commits" : "No commits"));
    return;
  }
  const subject = el("span", "cal-subject", commit.subject);
  subject.title = commit.subject;
  const open = el("button", "op", day.commits.length > 1 ? `View ${day.commits.length} commits ↗` : "View diff ↗");
  open.type = "button";
  open.addEventListener("click", () => changeDay(day, true));
  host.append(el("code", "", shortSha(commit.sha)), subject, open);
}

function page(delta, byMonth = month) {
  const next = byMonth ? monthStart(anchor, delta) : anchor + delta * 7 * DAY;
  const range = calendarRange(next, byMonth);
  if (range.from > ctx.model.snapshotMs || range.until <= ctx.model.startMs) return;
  anchor = next;
  month = byMonth;
  renderCalendar();
}

export function initCalendar(initialMonth = false) {
  month = initialMonth;
  $("calPrev").onclick = () => page(-1);
  $("calNext").onclick = () => page(1);
  $("calNow").onclick = () => {
    anchor = ctx.model.snapshotMs;
    selected = utcDay(anchor);
    renderCalendar();
  };
  $("calWeeks").onclick = () => {
    if (!month) return;
    const range = calendarRange(anchor, true);
    anchor = selected >= range.from && selected < range.until ? selected : Math.min(range.until - 1, ctx.model.snapshotMs);
    month = false;
    renderCalendar();
  };
  $("calMonth").onclick = () => page(0, true);
  $("calendar").addEventListener("keydown", e => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (e.key === "PageUp" || e.key === "PageDown") {
      page(e.key === "PageUp" ? -1 : 1, true);
      $("calDays").querySelector("button:not(:disabled)")?.focus();
    } else if (step && e.target.matches(".cal-day")) {
      const next = Date.parse(e.target.dataset.date) + step * DAY;
      if (next >= utcDay(ctx.model.startMs) && next <= ctx.model.snapshotMs) {
        if (!days.some(d => d.ms === next)) page(Math.sign(step));
        $("calDays").querySelector(`[data-date="${dateFull(next)}"]`)?.focus();
      }
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
}

export function renderCalendar() {
  const { model, view, search, focusCommit, window: win } = ctx;
  const focus = focusCommit && (!search.shas || search.shas.has(focusCommit.sha))
    ? utcDay(model.commitTimeBySha.get(focusCommit.sha)) : null;
  if (model !== lastModel || view.query !== lastQuery) {
    anchor = view.query && focus !== null ? focus : win.endMs;
    selected = focus ?? utcDay(anchor);
    gridKey = "";
  } else if (focus !== lastFocus && focus !== null) {
    selected = focus;
    const range = calendarRange(anchor, month);
    if (focus < range.from || focus >= range.until) anchor = focus;
  } else if (win.endMs !== lastEnd) {
    anchor = win.endMs;
    selected = utcDay(anchor);
  }
  lastModel = model;
  lastEnd = win.endMs;
  lastFocus = focus;
  lastQuery = view.query;
  const { from, until, start, rows } = calendarRange(anchor, month);
  const key = [from, until, month, view.theme, oscillators.revision].join("|");
  const grid = $("calDays");
  if (key !== gridKey) {
    gridKey = key;
    const data = calendarDays(model, search.shas, from, until);
    days = data.days;
    const end = until - DAY;
    $("calRange").textContent = month ? months[new Date(from).getUTCMonth()] + " " + year(from)
      : dateMedium(from) + (year(from) !== year(end) ? ", " + year(from) : "") + " – " + dateMedium(end) + ", " + year(end);
    $("calSummary").textContent = `${countText(data.count)} · ${data.active} active ${data.active === 1 ? "day" : "days"} · +${data.added} −${data.removed} · UTC`;
    $("calSummary").title = "Hourly churn from 00:00 to 23:59 UTC. Line totals exclude merges.";
    $("calWeeks").setAttribute("aria-pressed", String(!month));
    $("calMonth").setAttribute("aria-pressed", String(month));
    for (const [id, dir] of [["calPrev", -1], ["calNext", 1]]) {
      const btn = $(id);
      btn.disabled = dir < 0 ? from <= model.startMs : until > model.snapshotMs;
      btn.title = (dir < 0 ? "Previous " : "Next ") + (month ? "month" : "week");
      btn.setAttribute("aria-label", btn.title);
    }
    grid.style.setProperty("--rows", rows);
    grid.classList.toggle("is-month", month);
    const cells = days.map(dayButton);
    cells[0].style.gridColumnStart = String((from - start) / DAY + 1);
    grid.replaceChildren(...cells);
  }
  const selectedDate = dateFull(selected);
  for (const cell of grid.children) cell.setAttribute("aria-pressed", String(cell.dataset.date === selectedDate));
  showSelection();
}
