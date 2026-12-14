/**
 * cartridge.js — Bounce Repository / File to Playable AllWave WAV Cartridge.
 *
 * Lets the user toggle between Archive Microfiche (dense 1x storage) and
 * Harmor Crisp (large 2x eye-readable spectrogram), preview the exact
 * partial-aligned bitmap frames before rendering, and export a standard
 * 48 kHz / 24-bit `.wav` with Slot-0 AllWave L2 preamble, `AQLX` byte-offset
 * index, and optional `GWAV` snapshot recall chunk.
 *
 * Strictly zero-network, zero-innerHTML, zero ad-hoc hex colours.
 */

import { ctx, setAgent, startGesture } from "../app.ts";
import {
  CARTRIDGE_PRESETS,
  buildCartridgePages,
  buildLinearFreqGrid,
  encodeAllWaveL2Header,
  encodeCartridgeWav,
  estimateCartridgeSize,
  frameColumnCount,
  getCartridgePreset,
  rasterizePageToPlane,
  synthesizePlaneSlot,
} from "../core/cartridge.ts";
import {
  isDesktopRuntime,
  readDesktopRepoBundle,
  saveDesktopWavFile,
} from "../desktop.ts";
import { clear, el } from "./dom.js";
import { announce } from "./status.ts";

let modalOpen = false;
let presetId = "archive";
let scope = "repo"; // "file" | "repo" | "history"
let scopeTouched = false;
let includePreamble = true;
let embedRecall = true;
let previewIndex = 1; // default to Cover or first code page
let loadingFiles = false;
let bouncing = false;
let cancelBounce = false;
let bounceProgress = 0;
let bounceStatus = "";
let cachedFiles = [];
let cachedMeta = null;
let cachedScopeKey = "";

export function syncCartridgeDeck() {
  const desktop = isDesktopRuntime() && Boolean(ctx.liveSync?.repoPath);
  const activeFile = activePreviewFile();

  if (!scopeTouched) {
    if (activeFile) scope = "file";
    else if (desktop) scope = "repo";
    else scope = "history";
  } else {
    if (scope === "repo" && !desktop) scope = "history";
    if (scope === "file" && !activeFile) scope = desktop ? "repo" : "history";
  }

  const presetSel = document.getElementById("wavPresetSelect");
  if (presetSel instanceof HTMLSelectElement) {
    presetSel.value = presetId;
    presetSel.disabled = bouncing;
  }

  const scopeSel = document.getElementById("wavScopeSelect");
  if (scopeSel instanceof HTMLSelectElement) {
    const repoOpt = scopeSel.querySelector('option[value="repo"]');
    const fileOpt = scopeSel.querySelector('option[value="file"]');
    if (repoOpt instanceof HTMLOptionElement) {
      repoOpt.hidden = !desktop;
      repoOpt.disabled = !desktop;
    }
    if (fileOpt instanceof HTMLOptionElement) {
      fileOpt.hidden = !activeFile;
      fileOpt.disabled = !activeFile;
      fileOpt.textContent = activeFile
        ? `File (${activeFile.path.split("/").pop()})`
        : "File";
    }
    scopeSel.value = scope;
    scopeSel.disabled = bouncing;
  }

  const bounceBtn = document.getElementById("wavBounceBtn");
  if (bounceBtn instanceof HTMLButtonElement) {
    bounceBtn.classList.toggle("is-bouncing", bouncing);
    bounceBtn.textContent = bouncing ? "■ stop" : "● wav";
    bounceBtn.setAttribute("aria-pressed", bouncing ? "true" : "false");
  }

  const previewBtn = document.getElementById("wavBtn");
  if (previewBtn instanceof HTMLButtonElement) {
    previewBtn.setAttribute("aria-pressed", modalOpen ? "true" : "false");
  }
}

function activePreviewFile() {
  if (
    ctx.diffTarget === "file" &&
    ctx.diffFile &&
    !ctx.diffFile.endsWith("/") &&
    ctx.filePreview &&
    !ctx.filePreview.loading &&
    !ctx.filePreview.binary &&
    typeof ctx.filePreview.content === "string"
  ) {
    return { path: ctx.diffFile, content: ctx.filePreview.content };
  }
  return null;
}

function buildHistoryFilesFromDoc() {
  const doc = ctx.doc;
  if (!doc) return [];
  const files = [];

  /* 1. Repository & Refs Manifest */
  const refLines = [
    `# ${doc.repo.name} (${doc.repo.id})`,
    `snapshotAt: ${doc.repo.snapshotAt}`,
    `refs: ${doc.refs.length}  commits: ${doc.commits.length}`,
    "",
    "REFS:",
    ...doc.refs.map((r) => {
      const pr = r.pr ? ` [PR #${r.pr.number} ${r.pr.state}]` : "";
      return `  ${r.kind.padEnd(6, " ")} ${r.name} -> ${r.tip.slice(0, 7)}${pr}`;
    }),
  ];
  files.push({ path: "MANIFEST.txt", content: refLines.join("\n") });

  /* 2. Recent Commit Log (newest first, up to 48 commits) */
  const recent = [...doc.commits].reverse().slice(0, 48);
  const logLines = recent.map((c) => {
    const sha7 = c.sha.slice(0, 7);
    const day = (c.time || "").slice(0, 10);
    const stat = `+${c.adds}/-${c.dels}`;
    return `${sha7} ${day} ${c.author.name} (${stat}) ${c.subject}`;
  });
  files.push({ path: "COMMITS.log", content: logLines.join("\n") });

  /* 3. Focused commit diff if present */
  const fc = ctx.focusCommit;
  if (fc && Array.isArray(fc.changes) && fc.changes.length) {
    const diffLines = [`commit ${fc.sha}`, `author: ${fc.author.name}`, `subject: ${fc.subject}`, ""];
    for (const ch of fc.changes.slice(0, 8)) {
      diffLines.push(`--- ${ch.path} (${ch.status} +${ch.adds}/-${ch.dels})`);
      if (ch.patch) diffLines.push(ch.patch);
      diffLines.push("");
    }
    files.push({ path: `DIFF_${fc.sha.slice(0, 7)}.patch`, content: diffLines.join("\n") });
  }

  return files;
}

function currentWaveLevels() {
  if (!ctx.slots || !ctx.slots.length) return [];
  return ctx.slots.map((s) => s.level);
}

async function ensureScopeFiles() {
  const activeFile = activePreviewFile();
  const repoPath = ctx.liveSync?.repoPath ?? "";
  const desktop = isDesktopRuntime() && Boolean(repoPath);

  if (!desktop && scope === "repo") scope = "history";
  if (!activeFile && scope === "file") scope = desktop ? "repo" : "history";

  const key = `${scope}|${repoPath}|${activeFile?.path ?? ""}|${ctx.doc?.repo.id ?? ""}`;
  if (key === cachedScopeKey && cachedFiles.length) return;

  if (scope === "file" && activeFile) {
    cachedScopeKey = key;
    cachedFiles = [activeFile];
    cachedMeta = {
      repoName: ctx.liveSync?.repoName ?? ctx.doc?.repo.name ?? "repo",
      branch: ctx.liveSync?.headRef ?? "main",
      headSha: ctx.focusCommit?.sha ?? ctx.doc?.commits.at(-1)?.sha ?? "",
      snapshotAt: ctx.doc?.repo.snapshotAt ?? "",
      skippedCount: 0,
      truncated: false,
    };
    previewIndex = includePreamble ? 2 : 1;
    return;
  }

  if (scope === "repo" && desktop) {
    loadingFiles = true;
    renderCartridgeModal();
    try {
      const bundle = await readDesktopRepoBundle({
        repoPath,
        maxFiles: 32,
        maxTotalBytes: 140 * 1024,
      });
      if (bundle && Array.isArray(bundle.files) && bundle.files.length) {
        cachedScopeKey = key;
        cachedFiles = bundle.files.map((f) => ({ path: f.path, content: f.content }));
        cachedMeta = {
          repoName: bundle.repoName,
          branch: bundle.headRef,
          headSha: bundle.headSha,
          snapshotAt: ctx.doc?.repo.snapshotAt ?? "",
          skippedCount: bundle.skippedCount,
          truncated: bundle.truncated,
        };
        previewIndex = includePreamble ? 2 : 1;
      } else {
        scope = "history";
        cachedScopeKey = "";
        await ensureScopeFiles();
        return;
      }
    } catch {
      scope = "history";
      cachedScopeKey = "";
      await ensureScopeFiles();
      return;
    } finally {
      loadingFiles = false;
    }
    renderCartridgeModal();
    return;
  }

  /* History manifest fallback (works 100% offline in standalone gitwave.html too) */
  cachedScopeKey = key;
  cachedFiles = buildHistoryFilesFromDoc();
  cachedMeta = {
    repoName: ctx.doc?.repo.name ?? "GitWave",
    branch: ctx.liveSync?.headRef ?? ctx.focusRef?.name ?? "main",
    headSha: ctx.focusCommit?.sha ?? ctx.doc?.commits.at(-1)?.sha ?? "",
    snapshotAt: ctx.doc?.repo.snapshotAt ?? "",
    skippedCount: 0,
    truncated: false,
  };
  previewIndex = includePreamble ? 2 : 1;
}

function buildActivePages() {
  const preset = getCartridgePreset(presetId);
  const meta = cachedMeta ?? {
    repoName: ctx.doc?.repo.name ?? "GitWave",
    branch: ctx.liveSync?.headRef ?? "main",
    headSha: "",
    snapshotAt: ctx.doc?.repo.snapshotAt ?? "",
  };
  return buildCartridgePages({
    repoName: meta.repoName,
    branch: meta.branch,
    headSha: meta.headSha,
    snapshotAt: meta.snapshotAt,
    files: cachedFiles,
    preset,
    waveLevels: currentWaveLevels(),
    includePreamble,
  });
}

function drawPreviewCanvas(canvas, page, preset, totalPages) {
  const g = canvas.getContext("2d");
  if (!g) return;
  const pal = ctx.palette;
  const bg = pal?.bg || "black";
  const fg = pal?.ok || "lime";

  const l2 = encodeAllWaveL2Header({
    rows: preset.partials,
    cols: frameColumnCount(preset),
    slotDurS: frameColumnCount(preset) / preset.colsPerSec,
    numSlots: totalPages,
  });
  const raster = rasterizePageToPlane(page, preset, l2);
  const { plane, P, C } = raster;

  const w = canvas.width;
  const h = canvas.height;
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);

  g.fillStyle = fg;
  const sx = w / C;
  const sy = h / P;
  const pw = Math.max(1, Math.ceil(sx));
  const ph = Math.max(1, Math.ceil(sy));

  for (let p = 0; p < P; p++) {
    const rowOff = p * C;
    const py = Math.floor((P - 1 - p) * sy);
    for (let c = 0; c < C; c++) {
      if (plane[rowOff + c] > 0.25) {
        g.fillRect(Math.floor(c * sx), py, pw, ph);
      }
    }
  }
}

function downloadWavBlob(filename, wavBytes) {
  const blob = new Blob([wavBytes], { type: "audio/wav" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function runBounce() {
  if (bouncing) return;
  await ensureScopeFiles();
  if (!cachedFiles.length) {
    announce("no source files ready to bounce");
    return;
  }
  const preset = getCartridgePreset(presetId);
  const pages = buildActivePages();
  const meta = cachedMeta ?? {
    repoName: ctx.doc?.repo.name ?? "GitWave",
    branch: ctx.liveSync?.headRef ?? "main",
    headSha: "",
  };

  bouncing = true;
  cancelBounce = false;
  bounceProgress = 0;
  bounceStatus = `Synthesizing 0 / ${pages.length} frames…`;
  setAgent({ activity: "syncing", task: `Bouncing ${meta.repoName} WAV (${preset.id})` });
  syncCartridgeDeck();
  renderCartridgeModal();
  announce(`bouncing ${meta.repoName} (${preset.label})…`);

  try {
    const freqs = buildLinearFreqGrid(preset.partials, preset.fMinHz, preset.fMaxHz);
    const l2 = encodeAllWaveL2Header({
      rows: preset.partials,
      cols: frameColumnCount(preset),
      slotDurS: frameColumnCount(preset) / preset.colsPerSec,
      numSlots: pages.length,
    });
    const slotAudio = [];

    for (let i = 0; i < pages.length; i++) {
      if (cancelBounce) {
        bounceStatus = "Bounce cancelled";
        setAgent({ activity: "idle", task: "WAV bounce cancelled" });
        announce("WAV bounce cancelled");
        return;
      }
      bounceStatus = `Synthesizing ${i + 1} / ${pages.length} (${pages[i].path})…`;
      bounceProgress = i / pages.length;
      if (modalOpen) renderCartridgeModal();
      else announce(`bouncing ${i + 1}/${pages.length}…`);
      /* Yield one macrotask so UI & cancel button stay silky responsive */
      await new Promise((r) => setTimeout(r, 0));

      const raster = rasterizePageToPlane(pages[i], preset, l2);
      const samples = synthesizePlaneSlot(raster, freqs, preset.sampleRate, preset.slotGapMs);
      slotAudio.push(samples);
    }

    if (cancelBounce) {
      bounceStatus = "Bounce cancelled";
      setAgent({ activity: "idle", task: "WAV bounce cancelled" });
      announce("WAV bounce cancelled");
      return;
    }

    bounceStatus = "Encoding 24-bit RIFF + AQLX cartridge…";
    bounceProgress = 0.96;
    if (modalOpen) renderCartridgeModal();
    await new Promise((r) => setTimeout(r, 0));

    const snapshotJson = embedRecall && ctx.doc ? JSON.stringify(ctx.doc) : null;
    const { wavBytes, manifest } = encodeCartridgeWav({
      slotAudio,
      pages,
      preset,
      repoName: meta.repoName,
      branch: meta.branch,
      headSha: meta.headSha,
      gitwaveSnapshotJson: snapshotJson,
    });

    const slug = (meta.repoName || "gitwave")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-|-$/g, "");
    const defaultName = `${slug || "gitwave"}-${preset.id}.wav`;

    let savedLabel = defaultName;
    if (isDesktopRuntime()) {
      const savedPath = await saveDesktopWavFile(defaultName, wavBytes);
      if (!savedPath) {
        bounceStatus = "Save cancelled";
        setAgent({ activity: "idle", task: "WAV save cancelled" });
        announce("WAV save cancelled");
        return;
      }
      savedLabel = savedPath;
    } else {
      downloadWavBlob(defaultName, wavBytes);
    }

    const mb = (wavBytes.length / (1024 * 1024)).toFixed(2);
    bounceProgress = 1;
    bounceStatus = `Saved ${defaultName} (${mb} MB · ${manifest.totalDurationSec}s · ${pages.length} frames)`;
    startGesture("commit", { detail: `${defaultName} (${pages.length} frames)` });
    setAgent({ activity: "idle", task: `Bounced ${defaultName} (${mb} MB)` });
    announce(`bounced ${defaultName} (${mb} MB · ${pages.length} frames)`);
  } catch (err) {
    bounceStatus = `Bounce failed: ${err instanceof Error ? err.message : String(err)}`;
    setAgent({ activity: "idle", task: "WAV bounce error" });
    announce(bounceStatus);
  } finally {
    bouncing = false;
    syncCartridgeDeck();
    renderCartridgeModal();
  }
}

export function openCartridgeModal() {
  modalOpen = true;
  bounceStatus = "";
  bounceProgress = 0;
  syncCartridgeDeck();
  cachedScopeKey = "";
  void ensureScopeFiles().then(() => renderCartridgeModal());
  renderCartridgeModal();
}

export function closeCartridgeModal() {
  if (!modalOpen) return;
  modalOpen = false;
  const elModal = document.getElementById("wavModal");
  if (elModal) elModal.hidden = true;
  syncCartridgeDeck();
}

export function initCartridgeModal() {
  const bounceBtn = document.getElementById("wavBounceBtn");
  if (bounceBtn) {
    bounceBtn.addEventListener("click", () => {
      if (bouncing) {
        cancelBounce = true;
        return;
      }
      cachedScopeKey = "";
      void runBounce();
    });
  }

  const presetSel = document.getElementById("wavPresetSelect");
  if (presetSel instanceof HTMLSelectElement) {
    presetSel.addEventListener("change", () => {
      presetId = presetSel.value === "harmor" ? "harmor" : "archive";
      syncCartridgeDeck();
      if (modalOpen) renderCartridgeModal();
    });
  }

  const scopeSel = document.getElementById("wavScopeSelect");
  if (scopeSel instanceof HTMLSelectElement) {
    scopeSel.addEventListener("change", () => {
      const v = scopeSel.value;
      scope = v === "file" || v === "repo" || v === "history" ? v : "history";
      scopeTouched = true;
      cachedScopeKey = "";
      syncCartridgeDeck();
      if (modalOpen) void ensureScopeFiles().then(() => renderCartridgeModal());
    });
  }

  const btn = document.getElementById("wavBtn");
  if (btn) {
    btn.addEventListener("click", () => {
      if (modalOpen) closeCartridgeModal();
      else openCartridgeModal();
    });
  }
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && modalOpen) {
      event.stopPropagation();
      closeCartridgeModal();
    }
  });
  syncCartridgeDeck();
}

export function renderCartridgeModal() {
  const host = document.getElementById("wavModal");
  if (!host) return;
  host.hidden = !modalOpen;
  if (!modalOpen) return;

  clear(host);

  /* Header */
  const head = el("div", "wav-head");
  const titleBox = el("div", "wav-title-box");
  titleBox.appendChild(el("span", "wav-tag", "ALLWAVE CARTRIDGE"));
  titleBox.appendChild(el("h2", "wav-title", "Bounce to Spectral WAV"));
  head.appendChild(titleBox);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "op op-xs";
  closeBtn.textContent = "×";
  closeBtn.setAttribute("aria-label", "Close WAV cartridge exporter");
  closeBtn.addEventListener("click", closeCartridgeModal);
  head.appendChild(closeBtn);
  host.appendChild(head);

  /* 1. Preset Toggle: Archive Microfiche (default) vs Harmor Crisp */
  const presetRow = el("div", "wav-section");
  presetRow.appendChild(el("div", "wav-label", "SPECTROGRAM FORMAT"));
  const toggleGroup = el("div", "wav-toggle-group");
  for (const id of ["archive", "harmor"]) {
    const p = CARTRIDGE_PRESETS[id];
    const b = document.createElement("button");
    b.type = "button";
    b.className = presetId === id ? "wav-choice is-active" : "wav-choice";
    b.disabled = bouncing;
    b.appendChild(el("span", "wav-choice-title", p.label));
    b.appendChild(el("span", "wav-choice-sub", p.tagline));
    b.addEventListener("click", () => {
      presetId = id;
      syncCartridgeDeck();
      renderCartridgeModal();
    });
    toggleGroup.appendChild(b);
  }
  presetRow.appendChild(toggleGroup);
  host.appendChild(presetRow);

  /* 2. Source Scope */
  const activeFile = activePreviewFile();
  const desktop = isDesktopRuntime() && Boolean(ctx.liveSync?.repoPath);
  const scopeRow = el("div", "wav-section");
  scopeRow.appendChild(el("div", "wav-label", "SOURCE PAYLOAD"));
  const scopeBtns = el("div", "wav-scope-row");
  const scopeChoices = [
    ...(activeFile ? [{ id: "file", label: `Active file (${activeFile.path})` }] : []),
    ...(desktop ? [{ id: "repo", label: "Repository source files" }] : []),
    { id: "history", label: "History & commit log (.gitwave)" },
  ];
  for (const sc of scopeChoices) {
    const sb = document.createElement("button");
    sb.type = "button";
    sb.className = scope === sc.id ? "op op-xs is-active" : "op op-xs";
    sb.disabled = bouncing;
    sb.textContent = sc.label;
    sb.addEventListener("click", () => {
      scope = sc.id;
      scopeTouched = true;
      cachedScopeKey = "";
      syncCartridgeDeck();
      void ensureScopeFiles().then(() => renderCartridgeModal());
    });
    scopeBtns.appendChild(sb);
  }
  scopeRow.appendChild(scopeBtns);
  host.appendChild(scopeRow);

  /* 3. Live Bitmap Preview Canvas */
  const preset = getCartridgePreset(presetId);
  const pages = loadingFiles ? [] : buildActivePages();
  const safeIdx = Math.max(0, Math.min(pages.length - 1, previewIndex));
  previewIndex = safeIdx;

  const previewSec = el("div", "wav-preview-wrap");
  if (loadingFiles) {
    previewSec.appendChild(el("div", "wav-loading", "Reading tracked source files…"));
  } else if (pages.length) {
    const est = estimateCartridgeSize(pages, preset);
    const metaBar = el("div", "wav-meta-bar");
    metaBar.appendChild(
      el(
        "span",
        "wav-meta-stat",
        `${cachedFiles.length} ${cachedFiles.length === 1 ? "file" : "files"} · ${pages.length} frames · ${est.durationSec}s · ~${est.mb} MB`
      )
    );
    const nav = el("div", "wav-preview-nav");
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "op op-xs";
    prevBtn.textContent = "‹";
    prevBtn.disabled = safeIdx <= 0;
    prevBtn.addEventListener("click", () => {
      previewIndex = Math.max(0, safeIdx - 1);
      renderCartridgeModal();
    });
    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "op op-xs";
    nextBtn.textContent = "›";
    nextBtn.disabled = safeIdx >= pages.length - 1;
    nextBtn.addEventListener("click", () => {
      previewIndex = Math.min(pages.length - 1, safeIdx + 1);
      renderCartridgeModal();
    });
    nav.appendChild(prevBtn);
    nav.appendChild(
      el("span", "wav-preview-pos", `${safeIdx + 1}/${pages.length} · ${pages[safeIdx].path}`)
    );
    nav.appendChild(nextBtn);
    metaBar.appendChild(nav);
    previewSec.appendChild(metaBar);

    const canvas = document.createElement("canvas");
    canvas.className = "wav-preview-canvas";
    canvas.width = 520;
    canvas.height = 200;
    drawPreviewCanvas(canvas, pages[safeIdx], preset, pages.length);
    previewSec.appendChild(canvas);
  }
  host.appendChild(previewSec);

  /* 4. Options */
  const optsRow = el("div", "wav-opts");
  const mkCheck = (checked, labelText, onChange) => {
    const lbl = document.createElement("label");
    lbl.className = "wav-check";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = checked;
    cb.disabled = bouncing;
    cb.addEventListener("change", () => onChange(cb.checked));
    lbl.appendChild(cb);
    lbl.appendChild(el("span", "", labelText));
    return lbl;
  };
  optsRow.appendChild(
    mkCheck(includePreamble, "AllWave Slot-0 L2 preamble", (v) => {
      includePreamble = v;
      renderCartridgeModal();
    })
  );
  optsRow.appendChild(
    mkCheck(embedRecall, "Embed .gitwave recall chunk (GWAV)", (v) => {
      embedRecall = v;
    })
  );
  host.appendChild(optsRow);

  /* 5. Progress + Footer Actions */
  if (bouncing || bounceStatus) {
    const progWrap = el("div", "wav-progress");
    if (bouncing) {
      const track = el("div", "wav-prog-track");
      const fill = el("div", "wav-prog-fill");
      fill.style.width = `${Math.round(bounceProgress * 100)}%`;
      track.appendChild(fill);
      progWrap.appendChild(track);
    }
    progWrap.appendChild(el("div", "wav-prog-text", bounceStatus));
    host.appendChild(progWrap);
  }

  const foot = el("div", "wav-foot");
  if (bouncing) {
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "op";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => {
      cancelBounce = true;
    });
    foot.appendChild(cancelBtn);
  } else {
    const bounceBtn = document.createElement("button");
    bounceBtn.type = "button";
    bounceBtn.className = "wav-bounce-btn";
    bounceBtn.disabled = loadingFiles || !cachedFiles.length;
    bounceBtn.textContent = `Bounce ${preset.label} (.wav)`;
    bounceBtn.addEventListener("click", () => void runBounce());
    foot.appendChild(bounceBtn);
  }
  host.appendChild(foot);
}
