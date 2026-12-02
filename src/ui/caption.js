/**
 * caption.js — the stage chyron: what Git verb is playing, and where it is.
 *
 * The caption is the accessible half of a gesture. The surface shows the
 * physics; this line says it in words, and only re-announces when the phase
 * changes so a polite live region never chatters at 60 fps.
 */

import { currentGesturePose } from "../app.ts";
import { gestureStatusText } from "../core/gesture.ts";
import { announce } from "./status.ts";

let lastKey = "";

function el(id) {
  return document.getElementById(id);
}

/**
 * Render the caption for `pose` (defaults to the live pose). Called once per
 * 3D frame; it touches the DOM only when the phase, tone or width changes.
 */
export function renderStageCaption(pose = currentGesturePose()) {
  const node = el("stageCaption");
  if (!node) return;

  if (!pose || pose.done) {
    if (!node.hidden) node.hidden = true;
    lastKey = "";
    return;
  }

  node.hidden = false;
  if (node.dataset.tone !== pose.tone) node.dataset.tone = pose.tone;

  const key = `${pose.id}|${pose.phase}|${pose.detail}`;
  if (key !== lastKey) {
    lastKey = key;
    const verb = el("stageCaptionVerb");
    const detail = el("stageCaptionDetail");
    if (verb) verb.textContent = pose.verb;
    if (detail) detail.textContent = pose.detail || pose.phaseLabel;
    node.setAttribute("aria-label", gestureStatusText(pose));
    announce(gestureStatusText(pose));
  }

  const pct = Math.round(pose.progress * 100);
  const fill = el("stageCaptionFill");
  if (fill) fill.style.width = `${pct}%`;
  const readout = el("stageCaptionPct");
  if (readout && readout.textContent !== `${pct}%`) readout.textContent = `${pct}%`;
}
