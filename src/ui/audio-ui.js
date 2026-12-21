/**
 * audio-ui.js — Header sound trigger and compact studio Audio Popover.
 *
 * Strictly zero-network, zero-innerHTML, theme tokens only. Never autoplays;
 * audio unlocks only when the user chooses a mode or clicks Hear Repo / Agent.
 */

import { ctx } from "../app.ts";
import {
  auditionAgent,
  getAudioSettings,
  onAudioChange,
  playAudioGlance,
  setAudioSettings,
  speechAvailable,
} from "../audio/engine.js";
import { clear, el } from "./dom.js";
import { announce } from "./status.ts";

let menuOpen = false;

export function closeAudioMenu() {
  if (!menuOpen) return;
  menuOpen = false;
  const menu = document.getElementById("audioMenu");
  const btn = document.getElementById("audioBtn");
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

export function openAudioMenu() {
  menuOpen = true;
  renderAudioMenu();
  const menu = document.getElementById("audioMenu");
  const btn = document.getElementById("audioBtn");
  if (menu) menu.hidden = false;
  if (btn) btn.setAttribute("aria-expanded", "true");
}

export function toggleAudioMenu() {
  if (menuOpen) closeAudioMenu();
  else openAudioMenu();
}

export function syncAudioButton() {
  const btn = document.getElementById("audioBtn");
  const label = document.getElementById("audioBtnLabel");
  const st = getAudioSettings();
  const on = st.mode !== "off";
  if (btn) {
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.classList.toggle("is-on", on);
    btn.classList.toggle("is-ambient", st.mode === "ambient");
    btn.setAttribute(
      "aria-label",
      on
        ? `Sound on (${st.mode} mode). Open audio controls, or press M to mute, G to hear the repository.`
        : "Sound off. Open audio controls, or press M to turn on earcon-first sound, G to hear the repository."
    );
  }
  if (label) {
    label.textContent = st.mode === "ambient" ? "ambient" : st.mode === "earcons" ? "earcons" : "sound";
  }
}

export function renderAudioMenu() {
  const host = document.getElementById("audioMenu");
  if (!host) return;
  syncAudioButton();
  if (!menuOpen) {
    host.hidden = true;
    return;
  }

  const st = getAudioSettings();
  clear(host);

  /* Header */
  const head = el("div", "am-head");
  head.appendChild(el("span", "am-title", "AUDIO & EYES-FREE"));
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ap-ico-btn";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", "Close audio menu");
  closeBtn.addEventListener("click", closeAudioMenu);
  head.appendChild(closeBtn);
  host.appendChild(head);

  /* Mode switcher: Off / Earcons (default) / Ambient */
  const modeBlock = el("div", "am-block");
  modeBlock.appendChild(el("span", "am-label", "mode"));
  const modeGroup = el("div", "am-seg");
  const modes = [
    { id: "off", label: "off", tip: "Muted — silent startup default (M)" },
    { id: "earcons", label: "earcons", tip: "Recommended: crisp state cues, silent at idle" },
    { id: "ambient", label: "ambient", tip: "Soft continuous Agent Oscillator synth voice" },
  ];
  for (const m of modes) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = st.mode === m.id ? "am-seg-btn is-active" : "am-seg-btn";
    b.textContent = m.label;
    b.title = m.tip;
    b.setAttribute("aria-pressed", st.mode === m.id ? "true" : "false");
    b.addEventListener("click", () => {
      setAudioSettings({ mode: m.id });
      announce(
        m.id === "off"
          ? "sound muted"
          : m.id === "earcons"
            ? "earcon-first sound enabled — silent at idle"
            : "ambient agent oscillator sound enabled"
      );
      renderAudioMenu();
    });
    modeGroup.appendChild(b);
  }
  modeBlock.appendChild(modeGroup);
  host.appendChild(modeBlock);

  /* Quick onboarding actions */
  const actionRow = el("div", "am-actions");
  const glanceBtn = document.createElement("button");
  glanceBtn.type = "button";
  glanceBtn.className = "op op-xs am-primary-btn";
  glanceBtn.textContent = "▶ hear repo (G)";
  glanceBtn.title = "1.6s stereo sweep of the active timeline: Left = past, Right = present";
  glanceBtn.addEventListener("click", () => {
    playAudioGlance({ autoEnable: true });
    renderAudioMenu();
  });

  const agentBtn = document.createElement("button");
  agentBtn.type = "button";
  agentBtn.className = "op op-xs";
  agentBtn.textContent = "▶ hear agent";
  agentBtn.title = "Audition the Agent Oscillator's current waveform formula & activity";
  agentBtn.addEventListener("click", () => {
    auditionAgent(ctx.agent, { autoEnable: true, announce: true });
    renderAudioMenu();
  });

  actionRow.appendChild(glanceBtn);
  actionRow.appendChild(agentBtn);
  host.appendChild(actionRow);

  /* Master Volume */
  const volBlock = el("label", "am-slider-row");
  const volTop = el("span", "am-slider-top");
  volTop.appendChild(el("span", "am-label", "level"));
  const volReadout = el("code", "am-val", `${Math.round(st.gain * 100)}%`);
  volTop.appendChild(volReadout);
  volBlock.appendChild(volTop);
  const volSlider = document.createElement("input");
  volSlider.type = "range";
  volSlider.min = "0";
  volSlider.max = "100";
  volSlider.step = "1";
  volSlider.value = String(Math.round(st.gain * 100));
  volSlider.setAttribute("aria-label", "Master audio level");
  volSlider.addEventListener("input", () => {
    const pct = Number(volSlider.value);
    volReadout.textContent = `${pct}%`;
    setAudioSettings({ gain: pct / 100 }, { silent: true });
  });
  volBlock.appendChild(volSlider);
  host.appendChild(volBlock);

  /* Toggles: Monitor-Cone Sub Feel + Offline Voice Cues */
  const toggleRow = el("div", "am-toggles");

  const subBtn = document.createElement("button");
  subBtn.type = "button";
  subBtn.className = st.subFeel ? "am-toggle is-active" : "am-toggle";
  subBtn.setAttribute("aria-pressed", st.subFeel ? "true" : "false");
  subBtn.title = "Add clean 45–160 Hz monitor-cone tactile reinforcement gated by active signal";
  subBtn.appendChild(el("span", "am-toggle-title", "Sub Feel (45–160 Hz)"));
  subBtn.appendChild(el("span", "am-toggle-sub", st.subFeel ? "on" : "off"));
  subBtn.addEventListener("click", () => {
    const next = !getAudioSettings().subFeel;
    setAudioSettings({ subFeel: next }, { silent: true });
    announce(next ? "sub feel monitor-cone layer on" : "sub feel layer off");
    renderAudioMenu();
  });
  toggleRow.appendChild(subBtn);

  if (speechAvailable()) {
    const speechBtn = document.createElement("button");
    speechBtn.type = "button";
    speechBtn.className = st.speech ? "am-toggle is-active" : "am-toggle";
    speechBtn.setAttribute("aria-pressed", st.speech ? "true" : "false");
    speechBtn.title = "Use offline browser speech for Hear Repo and Welcome Tour narration";
    speechBtn.appendChild(el("span", "am-toggle-title", "Voice Cues"));
    speechBtn.appendChild(el("span", "am-toggle-sub", st.speech ? "on" : "off"));
    speechBtn.addEventListener("click", () => {
      const next = !getAudioSettings().speech;
      setAudioSettings({ speech: next }, { silent: true });
      announce(next ? "offline voice cues on" : "offline voice cues off");
      renderAudioMenu();
    });
    toggleRow.appendChild(speechBtn);
  }
  host.appendChild(toggleRow);

  /* Live audio engine telemetry (helps verify WebView2 / audio interface state) */
  const diagText = st.error
    ? `Audio error: ${st.error}`
    : st.mode === "off"
      ? "Audio engine muted — choose Earcons or press G"
      : `Audio engine: ${st.contextState}${st.sampleRate ? ` · ${st.sampleRate} Hz` : ""}`;
  host.appendChild(el("div", "am-diag", diagText));

  /* Plain-language acoustic legend */
  const legend = el(
    "p",
    "am-legend",
    "Left → Right is Past → Present. Higher pitch means more activity. Shimmer marks AI agent work. Press M to mute anytime."
  );
  host.appendChild(legend);
}

export function initAudioUi() {
  const btn = document.getElementById("audioBtn");
  const menu = document.getElementById("audioMenu");
  if (btn) {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleAudioMenu();
    });
  }
  if (menu) {
    menu.addEventListener("click", (event) => {
      event.stopPropagation();
    });
  }

  document.addEventListener("click", (event) => {
    if (!menuOpen) return;
    const target = event.target;
    if (
      target instanceof Element &&
      (target.closest("#audioMenu") || target.closest("#audioBtn"))
    ) {
      return;
    }
    closeAudioMenu();
  });

  onAudioChange(() => {
    syncAudioButton();
    if (menuOpen) renderAudioMenu();
  });

  syncAudioButton();
}
