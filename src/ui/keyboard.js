/**
 * keyboard.js — global travel keys. Local widgets keep their native keys.
 */

import { ctx, setView } from "../app.ts";
import { SLOT_COUNT, isoOf, slotIndexForTime } from "../core/samples.ts";
import { describeAttentionPlain, describeSlotPlain } from "../core/sonify.ts";
import { cycleTheme, nudgeEnd, nowView, showRef } from "../core/view.ts";
import {
  auditionAgent,
  cancelSpeech,
  getAudioSettings,
  playAudioGlance,
  playSlotGrain,
  speakPlain,
  toggleAudio,
} from "../audio/engine.js";
import { closeAudioMenu } from "./audio-ui.js";
import { closeHelp, toggleHelp } from "./help.js";
import { closeTray, toggleTray } from "./tray.js";
import { closeDiffView, stepDiffFile, toggleDocOutline, toggleFileViewMode } from "./diff.js";
import { closeLightbox, isLightboxOpen } from "./doc-viewer.js";
import { toggleAgentPod } from "./agent-pod.js";
import { announce } from "./status.ts";
import { nextTourStep, prevTourStep, stopTour, toggleTourPlay } from "./tour.js";
import { closeThemeMenu, toggleDepth, togglePlay, toggleTree } from "./controls.js";

function isTyping(target) {
  return (
    target instanceof Element &&
    !!target.closest("input, select, textarea, [contenteditable='true']")
  );
}

function isWidget(target) {
  return (
    target instanceof Element &&
    !!target.closest("button, [role='button'], a, [role='menuitemradio']")
  );
}

function oldestEnd() {
  if (!ctx.model || !ctx.view || !ctx.window) return 0;
  const spanMs = ctx.window.endMs - ctx.window.startMs;
  return Math.min(ctx.model.snapshotMs, ctx.model.startMs + spanMs);
}

function announceAndSoundFocusedSlot() {
  if (!ctx.slots?.length || !ctx.window) return;
  let k = ctx.slots.length - 1;
  if (ctx.focusCommit && ctx.model) {
    const t = ctx.model.commitTimeBySha.get(ctx.focusCommit.sha) ?? Date.parse(ctx.focusCommit.time);
    if (Number.isFinite(t)) {
      k = Math.max(0, Math.min(ctx.slots.length - 1, slotIndexForTime(t, ctx.window)));
    }
  }
  const slot = ctx.slots[k];
  if (!slot) return;
  playSlotGrain(slot, k, SLOT_COUNT);
  announce(describeSlotPlain(slot, k, SLOT_COUNT));
}

export function initKeyboard() {
  window.addEventListener("keydown", (event) => {
    if (!ctx.model || !ctx.view) return;
    if (event.key === "Escape") {
      if (isLightboxOpen()) {
        closeLightbox();
        return;
      }
      if (ctx.tour?.active) {
        stopTour();
        return;
      }
      closeHelp();
      closeTray();
      closeThemeMenu();
      closeAudioMenu();
      closeDiffView();
      cancelSpeech();
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    if (isTyping(event.target)) return;

    if (event.key === "?") {
      event.preventDefault();
      toggleHelp();
      return;
    }

    if (event.altKey && /^[1-8]$/.test(event.key)) {
      const ref = ctx.model.doc.refs[Number(event.key) - 1];
      if (!ref) return;
      event.preventDefault();
      const next = showRef(ctx.view, ref.id);
      setView({ ...next, focusRef: ref.id, focusSha: ref.tip });
      return;
    }
    if (event.altKey) return;

    if (event.key === "/") {
      event.preventDefault();
      document.getElementById("findInput")?.focus();
      return;
    }
    if (event.key === "d" || event.key === "D") {
      toggleDepth();
      return;
    }
    if (event.key === "b" || event.key === "B") {
      toggleTree();
      return;
    }
    if (event.key === "t" || event.key === "T") {
      if (event.shiftKey) {
        event.preventDefault();
        const msg = describeAttentionPlain(ctx.prs);
        announce(msg);
        if (getAudioSettings().speech) speakPlain(msg);
        return;
      }
      setView(cycleTheme(ctx.view));
      return;
    }
    if (event.key === "a" || event.key === "A") {
      if (event.shiftKey) {
        event.preventDefault();
        auditionAgent(ctx.agent, { autoEnable: true, announce: true });
        return;
      }
      toggleAgentPod();
      return;
    }
    if (event.key === "m" || event.key === "M") {
      event.preventDefault();
      toggleAudio();
      return;
    }
    if (event.key === "g" || event.key === "G") {
      event.preventDefault();
      playAudioGlance({ autoEnable: true });
      return;
    }
    if (event.key === "[" && ctx.diffOpen) {
      event.preventDefault();
      stepDiffFile(-1);
      return;
    }
    if (event.key === "]" && ctx.diffOpen) {
      event.preventDefault();
      stepDiffFile(1);
      return;
    }
    if ((event.key === "v" || event.key === "V") && ctx.diffOpen && ctx.diffTarget === "file") {
      if (toggleFileViewMode()) {
        event.preventDefault();
        return;
      }
    }
    if ((event.key === "o" || event.key === "O") && ctx.diffOpen && ctx.diffTarget === "file") {
      if (toggleDocOutline()) {
        event.preventDefault();
        return;
      }
    }
    if (event.key === "p" || event.key === "P") {
      toggleTray();
      return;
    }
    if (event.code === "Space") {
      if (isWidget(event.target)) return;
      event.preventDefault();
      if (ctx.tour?.active) {
        toggleTourPlay();
        return;
      }
      togglePlay();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (ctx.tour?.active) {
        prevTourStep();
        return;
      }
      setView(nudgeEnd(ctx.model, ctx.view, -1));
      announceAndSoundFocusedSlot();
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      if (ctx.tour?.active) {
        nextTourStep();
        return;
      }
      setView(nudgeEnd(ctx.model, ctx.view, 1));
      announceAndSoundFocusedSlot();
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setView({ ...ctx.view, end: isoOf(oldestEnd()) });
      announceAndSoundFocusedSlot();
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      setView(nowView(ctx.model, ctx.view));
      announceAndSoundFocusedSlot();
    }
  });
}
