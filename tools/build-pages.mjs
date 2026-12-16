#!/usr/bin/env node
/**
 * build-pages.mjs — assemble the GitHub Pages static site into `_site/`.
 *
 * Keeps `gitwave.html` completely untouched (single-file, offline, zero-network)
 * while enhancing `_site/index.html` (the GitHub Pages landing view only) with
 * a direct Play button backed by the pre-rendered `examples/demo-cartridge.wav`
 * so visitors can immediately hear & inspect the spectral WAV on any phone or
 * desktop spectrogram without downloading files to their PC.
 *
 * RUN: node tools/build-pages.mjs
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCartridgeRiff } from "../src/core/cartridge.ts";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SITE = resolve(ROOT, "_site");
const ARTIFACT = resolve(ROOT, "gitwave.html");
const DEMO_WAV = resolve(ROOT, "examples/demo-cartridge.wav");

if (!existsSync(ARTIFACT)) {
  console.error("x gitwave.html is missing — run: npm run build");
  process.exit(1);
}
if (!existsSync(DEMO_WAV)) {
  console.error("x examples/demo-cartridge.wav is missing");
  process.exit(1);
}

/* Extract AQLX chapter metadata directly from the pre-rendered WAV */
const wavBuf = new Uint8Array(readFileSync(DEMO_WAV));
const parsed = parseCartridgeRiff(wavBuf);
if (!parsed.validWav) {
  console.error("x examples/demo-cartridge.wav is not a valid WAV file");
  process.exit(1);
}

const aqlx = parsed.aqlx;
const chapters = Array.isArray(aqlx?.assets)
  ? aqlx.assets.map((asset) => {
      const shortLabel =
        asset.kind === "preamble"
          ? "Preamble"
          : asset.kind === "cover"
            ? "Cover"
            : asset.totalPages > 1
              ? `Code ${asset.page}/${asset.totalPages}`
              : asset.path.split("/").pop() || asset.path;
      const fullLabel =
        asset.kind === "preamble"
          ? "ALLWAVE L2 Preamble"
          : asset.kind === "cover"
            ? "Cover Card + Wavetable"
            : `${asset.path} [${asset.page}/${asset.totalPages}]`;
      return {
        shortLabel,
        fullLabel,
        kind: asset.kind,
        startSec: asset.startSec,
        durationSec: asset.durationSec,
      };
    })
  : [];

const demoConfig = {
  src: "./examples/demo-cartridge.wav",
  repoName: aqlx?.repoName || "GitWave",
  preset: aqlx?.preset || "archive",
  sampleRate: aqlx?.sampleRate || 48000,
  bitDepth: aqlx?.bitDepth || 24,
  fMinHz: aqlx?.fMinHz || 400,
  fMaxHz: aqlx?.fMaxHz || 18400,
  totalDurationSec: aqlx?.totalDurationSec || 0,
  chapters,
};

const pagesOverlay = `
<style id="gw-pages-wav-style">
.pages-wav-header-btn {
  color: var(--ok);
  border-color: color-mix(in srgb, var(--ok) 48%, var(--line));
  background: color-mix(in srgb, var(--ok) 12%, var(--panel-hi));
}
.pages-wav-header-btn:hover {
  color: var(--ok-hi, var(--ok));
  background: color-mix(in srgb, var(--ok) 22%, var(--panel-hi));
}
.pages-wav-header-btn.is-playing {
  color: var(--open);
  border-color: color-mix(in srgb, var(--open) 58%, var(--line));
  background: color-mix(in srgb, var(--open) 16%, var(--panel-hi));
}
.pages-wav-player {
  position: fixed;
  right: 18px;
  bottom: 132px;
  width: 432px;
  max-width: calc(100vw - 24px);
  background: var(--panel-hi);
  border: 1px solid color-mix(in srgb, var(--ok) 45%, var(--line-hi));
  border-radius: 10px;
  box-shadow: 0 18px 46px rgba(0, 0, 0, 0.72);
  padding: 11px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 74;
}
.pages-wav-player[hidden] {
  display: none;
}
.pages-wav-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.pages-wav-title-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.pages-wav-tag {
  font-family: var(--mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--ok);
  white-space: nowrap;
}
.pages-wav-spec {
  font-family: var(--mono);
  font-size: 9.5px;
  color: var(--dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pages-wav-hint {
  font-size: 11px;
  line-height: 1.38;
  color: var(--dim);
}
.pages-wav-transport {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 8px;
}
.pages-wav-scrub {
  width: 100%;
  min-width: 0;
  accent-color: var(--ok);
  cursor: pointer;
}
.pages-wav-time {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text);
  white-space: nowrap;
}
.pages-wav-now {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--ok);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pages-wav-now.is-error {
  color: var(--open);
}
.pages-wav-chapters {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.pages-wav-chip {
  font-family: var(--mono);
  font-size: 9.5px;
  padding: 2px 7px;
}
.pages-wav-chip.is-active {
  color: var(--ok);
  border-color: color-mix(in srgb, var(--ok) 60%, var(--line));
  background: color-mix(in srgb, var(--ok) 15%, var(--panel));
}
</style>
<script id="gw-pages-wav-script">
(function () {
  var CFG = ${JSON.stringify(demoConfig)};

  function fmtTime(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return String(m).padStart(2, "0") + ":" + String(r).padStart(2, "0");
  }

  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (typeof text === "string") n.textContent = text;
    return n;
  }

  function chapterAt(t) {
    var list = CFG.chapters || [];
    if (!list.length) return -1;
    var active = 0;
    for (var i = 0; i < list.length; i++) {
      if (t + 0.05 >= list[i].startSec) active = i;
      else break;
    }
    return active;
  }

  function mount() {
    var audio = document.createElement("audio");
    audio.src = CFG.src;
    audio.preload = "none";
    audio.hidden = true;
    document.body.appendChild(audio);

    var playerOpen = false;
    var scrubbing = false;
    var errorMsg = "";

    /* 1. Topbar button (immediately discoverable on GitHub Pages) */
    var headerBtn = null;
    var headerActions = document.querySelector(".header-actions");
    var agentBtn = document.getElementById("agentBtn");
    if (headerActions) {
      headerBtn = mk("button", "op pages-wav-header-btn");
      headerBtn.id = "pagesWavHeaderBtn";
      headerBtn.type = "button";
      headerBtn.setAttribute("aria-pressed", "false");
      headerBtn.title = "Play pre-rendered Spectral WAV demo — view on any phone or desktop spectrogram (no file download)";
      headerBtn.textContent = "▶ demo wav";
      if (agentBtn && agentBtn.parentNode === headerActions) {
        headerActions.insertBefore(headerBtn, agentBtn);
      } else {
        headerActions.prepend(headerBtn);
      }
    }

    /* 2. Replace download-triggering bounce button in 03 // WAV DECK on Pages only */
    var deckBtn = null;
    var origBounce = document.getElementById("wavBounceBtn");
    if (origBounce && origBounce.parentNode) {
      origBounce.hidden = true;
      deckBtn = mk("button", "op op-play op-wav-bounce", "▶ wav");
      deckBtn.id = "pagesWavDeckBtn";
      deckBtn.type = "button";
      deckBtn.setAttribute("aria-pressed", "false");
      deckBtn.title = "Play pre-rendered Spectral WAV demo in-browser — hold any spectrogram app up to your speakers";
      origBounce.parentNode.insertBefore(deckBtn, origBounce);
    }

    /* 3. Compact floating player shown while playing */
    var panel = mk("aside", "pages-wav-player");
    panel.id = "pagesWavPlayer";
    panel.hidden = true;
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "Spectral WAV demo player");

    var head = mk("div", "pages-wav-head");
    var titleWrap = mk("div", "pages-wav-title-wrap");
    titleWrap.appendChild(mk("span", "pages-wav-tag", "SPECTRAL WAV DEMO"));
    titleWrap.appendChild(
      mk(
        "span",
        "pages-wav-spec",
        Math.round(CFG.sampleRate / 1000) + "kHz · " + CFG.bitDepth + "-bit · " + CFG.fMinHz + "–" + CFG.fMaxHz + "Hz"
      )
    );
    head.appendChild(titleWrap);

    var closeBtn = mk("button", "op op-xs", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Stop and close WAV demo player");
    head.appendChild(closeBtn);
    panel.appendChild(head);

    panel.appendChild(
      mk(
        "div",
        "pages-wav-hint",
        "Point any phone or desktop spectrogram app at your speakers — readable source & wavetable with zero proprietary decoder."
      )
    );

    var transport = mk("div", "pages-wav-transport");
    var toggleBtn = mk("button", "op op-xs op-wav-bounce", "▶ play");
    toggleBtn.type = "button";
    var scrub = document.createElement("input");
    scrub.type = "range";
    scrub.className = "pages-wav-scrub";
    scrub.min = "0";
    scrub.max = String(CFG.totalDurationSec || 70);
    scrub.step = "0.05";
    scrub.value = "0";
    scrub.setAttribute("aria-label", "Seek demo WAV playback");
    var timeOut = mk("span", "pages-wav-time", "00:00 / " + fmtTime(CFG.totalDurationSec));
    transport.appendChild(toggleBtn);
    transport.appendChild(scrub);
    transport.appendChild(timeOut);
    panel.appendChild(transport);

    var nowOut = mk("div", "pages-wav-now", "Ready");
    panel.appendChild(nowOut);

    var chipBtns = [];
    if (CFG.chapters && CFG.chapters.length) {
      var chapRow = mk("div", "pages-wav-chapters");
      for (var i = 0; i < CFG.chapters.length; i++) {
        (function (ch) {
          var cb = mk("button", "op op-xs pages-wav-chip", ch.shortLabel + " " + fmtTime(ch.startSec));
          cb.type = "button";
          cb.title = "Jump to " + ch.fullLabel;
          cb.addEventListener("click", function () {
            errorMsg = "";
            playerOpen = true;
            audio.currentTime = ch.startSec;
            var p = audio.play();
            if (p && typeof p.catch === "function") {
              p.catch(function (err) {
                errorMsg = "Playback blocked or unavailable: " + (err && err.message ? err.message : String(err));
                syncUI();
              });
            }
            syncUI();
          });
          chapRow.appendChild(cb);
          chipBtns.push(cb);
        })(CFG.chapters[i]);
      }
      panel.appendChild(chapRow);
    }

    document.body.appendChild(panel);

    function syncUI() {
      var playing = !audio.paused && !audio.ended;
      var dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (CFG.totalDurationSec || 70);
      var cur = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;

      panel.hidden = !playerOpen;

      if (headerBtn) {
        headerBtn.classList.toggle("is-playing", playing);
        headerBtn.setAttribute("aria-pressed", playing ? "true" : "false");
        headerBtn.textContent = playing ? "■ stop " + fmtTime(cur) : "▶ demo wav";
      }
      if (deckBtn) {
        deckBtn.classList.toggle("is-bouncing", playing);
        deckBtn.setAttribute("aria-pressed", playing ? "true" : "false");
        deckBtn.textContent = playing ? "■ stop" : "▶ wav";
      }

      toggleBtn.classList.toggle("is-bouncing", playing);
      toggleBtn.textContent = playing ? "❚❚ pause" : "▶ play";

      if (!scrubbing) {
        scrub.max = String(dur);
        scrub.value = String(Math.min(dur, cur));
      }
      timeOut.textContent = fmtTime(cur) + " / " + fmtTime(dur);

      var idx = chapterAt(cur);
      for (var i = 0; i < chipBtns.length; i++) {
        chipBtns[i].classList.toggle("is-active", i === idx);
      }

      if (errorMsg) {
        nowOut.className = "pages-wav-now is-error";
        nowOut.textContent = errorMsg;
      } else {
        nowOut.className = "pages-wav-now";
        var ch = idx >= 0 ? CFG.chapters[idx] : null;
        nowOut.textContent = playing
          ? (ch ? "PLAYING · " + ch.fullLabel : "PLAYING · " + CFG.repoName)
          : (ch ? "PAUSED · " + ch.fullLabel : "READY · " + CFG.repoName);
      }
    }

    function togglePlayFromButton() {
      errorMsg = "";
      if (!audio.paused && !audio.ended) {
        audio.pause();
        audio.currentTime = 0;
        playerOpen = false;
        syncUI();
        return;
      }
      playerOpen = true;
      var p = audio.play();
      if (p && typeof p.catch === "function") {
        p.catch(function (err) {
          errorMsg = "Playback error: " + (err && err.message ? err.message : String(err));
          syncUI();
        });
      }
      syncUI();
    }

    if (headerBtn) headerBtn.addEventListener("click", togglePlayFromButton);
    if (deckBtn) deckBtn.addEventListener("click", togglePlayFromButton);

    toggleBtn.addEventListener("click", function () {
      errorMsg = "";
      if (!audio.paused && !audio.ended) {
        audio.pause();
      } else {
        var p = audio.play();
        if (p && typeof p.catch === "function") {
          p.catch(function (err) {
            errorMsg = "Playback error: " + (err && err.message ? err.message : String(err));
            syncUI();
          });
        }
      }
      syncUI();
    });

    closeBtn.addEventListener("click", function () {
      audio.pause();
      audio.currentTime = 0;
      playerOpen = false;
      errorMsg = "";
      syncUI();
    });

    scrub.addEventListener("pointerdown", function () { scrubbing = true; });
    scrub.addEventListener("pointerup", function () { scrubbing = false; });
    scrub.addEventListener("input", function () {
      var val = Number(scrub.value);
      if (Number.isFinite(val)) {
        audio.currentTime = val;
        timeOut.textContent = fmtTime(val) + " / " + fmtTime(audio.duration || CFG.totalDurationSec);
      }
    });
    scrub.addEventListener("change", function () {
      scrubbing = false;
      syncUI();
    });

    audio.addEventListener("timeupdate", syncUI);
    audio.addEventListener("play", syncUI);
    audio.addEventListener("pause", syncUI);
    audio.addEventListener("loadedmetadata", syncUI);
    audio.addEventListener("ended", function () {
      audio.currentTime = 0;
      syncUI();
    });
    audio.addEventListener("error", function () {
      errorMsg = "Could not load demo-cartridge.wav";
      syncUI();
    });

    syncUI();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }
})();
</script>
`;

const html = readFileSync(ARTIFACT, "utf8");
const closeBodyIdx = html.lastIndexOf("</body>");
if (closeBodyIdx < 0) {
  console.error("x gitwave.html missing closing </body> tag");
  process.exit(1);
}
const pagesHtml = html.slice(0, closeBodyIdx) + pagesOverlay + html.slice(closeBodyIdx);

rmSync(SITE, { recursive: true, force: true });
mkdirSync(resolve(SITE, "examples"), { recursive: true });

writeFileSync(resolve(SITE, "index.html"), pagesHtml, "utf8");
cpSync(ARTIFACT, resolve(SITE, "gitwave.html"));
cpSync(resolve(ROOT, "examples/demo.gitwave.json"), resolve(SITE, "examples/demo.gitwave.json"));
cpSync(DEMO_WAV, resolve(SITE, "examples/demo-cartridge.wav"));
cpSync(resolve(ROOT, "llms.txt"), resolve(SITE, "llms.txt"));
cpSync(resolve(ROOT, "docs"), resolve(SITE, "docs"), { recursive: true });
writeFileSync(resolve(SITE, ".nojekyll"), "", "utf8");

const wavMb = (wavBuf.length / (1024 * 1024)).toFixed(2);
console.log(
  `_site/ ready — index.html (with Pages WAV demo player) + gitwave.html (pure offline) + examples/demo-cartridge.wav (${wavMb} MB, ${chapters.length} chapters)`
);
