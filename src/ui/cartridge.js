/**
 * cartridge.js — Bounce Repository / File to Playable AllWave WAV Cartridge
 * & Offline Cover Art Jacket (.png).
 *
 * Lets the user toggle between Archive Microfiche (dense 1x storage) and
 * Harmor Crisp (large 2x eye-readable spectrogram), scrub frames with a fixed
 * slider, typed page input, stationary prev/next buttons, and file-jump menu,
 * preview & export a 1024x1024 Cover Jacket PNG with embedded GWAV quick-reboot
 * + AQLX tracklist + AllWave L2 optical strip, and bounce 48k/24-bit WAV audio.
 *
 * Strictly zero-network, zero-innerHTML, zero ad-hoc hex colours.
 */

import { CANONICAL_COVER_POSE, ctx, requestRender, setAgent, startGesture } from "../app.ts";
import {
  CARTRIDGE_PRESETS,
  buildCartridgeFilename,
  buildCartridgePages,
  buildCartridgeTracklist,
  buildLinearFreqGrid,
  encodeAllWaveL2Header,
  encodeCartridgeWav,
  estimateCartridgeSize,
  formatTrackTime,
  frameColumnCount,
  getCartridgePreset,
  rasterizePageToPlane,
  synthesizePlaneSlot,
} from "../core/cartridge.ts";
import {
  getDesktopDefaultExportDir,
  isDesktopRuntime,
  openDesktopExportFolder,
  pickDesktopExportDir,
  readDesktopRepoBundle,
  saveDesktopPngFile,
  saveDesktopWavFile,
  writeDesktopExportFile,
} from "../desktop.ts";
import { startCoverExportScan } from "../render/depth.js";
import { setUiMode } from "./controls.js";
import { buildCoverJacketPngBytes, renderCoverJacketToCanvas } from "./cover-jacket.js";
import { clear, el } from "./dom.js";
import { announce } from "./status.ts";

const EXPORT_DIR_KEY = "gitwave:wav-output-dir";

let modalOpen = false;
let presetId = "archive";
let scope = "repo"; // "file" | "repo" | "history"
let scopeTouched = false;
let previewTab = "frames"; // "frames" | "cover"
let previewZoom1to1 = false;
let coverBackdropImg = null;
let coverBackdropName = "";
let coverArtOverlay = false;
let savedCoverPose = null;
let lastCoverTheme = "";
let outputDir = "";
let outputDirLoaded = false;
let includePreamble = true;
let embedRecall = true;
let previewIndex = 1;
let loadingFiles = false;
let bouncing = false;
let cancelBounce = false;
let bounceProgress = 0;
let bounceStatus = "";
let cachedFiles = [];
let cachedMeta = null;
let cachedScopeKey = "";

async function ensureOutputDir() {
  if (!isDesktopRuntime()) return "";
  if (outputDirLoaded && outputDir) return outputDir;
  try {
    const saved = globalThis.localStorage?.getItem(EXPORT_DIR_KEY);
    if (saved && saved.trim()) {
      outputDir = saved.trim();
      outputDirLoaded = true;
      return outputDir;
    }
  } catch {
    /* ignore storage failures */
  }
  try {
    const defDir = await getDesktopDefaultExportDir();
    if (defDir) outputDir = defDir;
  } catch {
    /* fallback to save dialog if unavailable */
  }
  outputDirLoaded = true;
  return outputDir;
}

function setOutputDir(dir) {
  outputDir = String(dir || "").trim();
  outputDirLoaded = true;
  try {
    if (outputDir) globalThis.localStorage?.setItem(EXPORT_DIR_KEY, outputDir);
  } catch {
    /* optional */
  }
}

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

  if (modalOpen && previewTab === "cover" && ctx.paletteTheme && ctx.paletteTheme !== lastCoverTheme) {
    lastCoverTheme = ctx.paletteTheme;
    renderCartridgeModal();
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

  const recent = [...doc.commits].reverse().slice(0, 48);
  const logLines = recent.map((c) => {
    const sha7 = c.sha.slice(0, 7);
    const day = (c.time || "").slice(0, 10);
    const stat = `+${c.adds}/-${c.dels}`;
    return `${sha7} ${day} ${c.author.name} (${stat}) ${c.subject}`;
  });
  files.push({ path: "COMMITS.log", content: logLines.join("\n") });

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

function buildActivePages(filesOverride = null) {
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
    files: filesOverride ?? cachedFiles,
    preset,
    waveLevels: currentWaveLevels(),
    includePreamble,
  });
}

/**
 * Draw at exact 1:1 native [C, P] bitmap resolution (zero dropped rows, zero clipping).
 */
function drawPreviewCanvas(canvas, page, preset, totalPages) {
  const l2 = encodeAllWaveL2Header({
    rows: preset.partials,
    cols: frameColumnCount(preset),
    slotDurS: frameColumnCount(preset) / preset.colsPerSec,
    numSlots: totalPages,
  });
  const raster = rasterizePageToPlane(page, preset, l2);
  const { plane, P, C } = raster;

  if (canvas.width !== C || canvas.height !== P) {
    canvas.width = C;
    canvas.height = P;
  }
  const g = canvas.getContext("2d");
  if (!g) return;
  const pal = ctx.palette;
  g.fillStyle = pal?.bg || "black";
  g.fillRect(0, 0, C, P);

  g.fillStyle = pal?.ok || "lime";
  for (let p = 0; p < P; p++) {
    const rowOff = p * C;
    const py = P - 1 - p;
    for (let c = 0; c < C; c++) {
      if (plane[rowOff + c] > 0.25) {
        g.fillRect(c, py, 1, 1);
      }
    }
  }
}

function downloadBlob(filename, bytes, mime) {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function currentExportFilename(ext, opts = {}) {
  const meta = cachedMeta ?? {
    repoName: ctx.liveSync?.repoName ?? ctx.doc?.repo.name ?? "GitWave",
    headSha: ctx.focusCommit?.sha ?? ctx.doc?.commits.at(-1)?.sha ?? "",
    snapshotAt: ctx.doc?.repo.snapshotAt ?? "",
  };
  const filePath =
    opts.singleFilePath ??
    (scope === "file" && cachedFiles.length === 1 ? cachedFiles[0].path : null);
  const effectiveScope = filePath ? "file" : scope;
  return buildCartridgeFilename({
    repoName: meta.repoName,
    snapshotAt: meta.snapshotAt || ctx.doc?.repo.snapshotAt || "",
    headSha: meta.headSha || ctx.doc?.commits.at(-1)?.sha || "",
    scope: effectiveScope,
    filePath,
    ext,
  });
}

async function runBounce(singleFilePath = null) {
  if (bouncing) return;
  await ensureScopeFiles();
  const chosenFiles = singleFilePath
    ? cachedFiles.filter((f) => f.path === singleFilePath)
    : cachedFiles;
  if (!chosenFiles.length) {
    announce("no source files ready to bounce");
    return;
  }

  const preset = getCartridgePreset(presetId);
  const pages = buildActivePages(chosenFiles);
  const meta = cachedMeta ?? {
    repoName: ctx.doc?.repo.name ?? "GitWave",
    branch: ctx.liveSync?.headRef ?? "main",
    headSha: ctx.doc?.commits.at(-1)?.sha ?? "",
    snapshotAt: ctx.doc?.repo.snapshotAt ?? "",
  };
  const targetLabel = singleFilePath
    ? singleFilePath.split("/").pop() || singleFilePath
    : meta.repoName;

  bouncing = true;
  cancelBounce = false;
  bounceProgress = 0;
  bounceStatus = `Synthesizing 0 / ${pages.length} frames…`;
  setAgent({ activity: "syncing", task: `Bouncing ${targetLabel} WAV (${preset.id})` });
  syncCartridgeDeck();
  renderCartridgeModal();
  announce(`bouncing ${targetLabel} (${preset.label})…`);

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

    const defaultName = currentExportFilename("wav", { singleFilePath });

    let savedFullPath = defaultName;
    if (isDesktopRuntime()) {
      const dir = await ensureOutputDir();
      if (dir) {
        const written = await writeDesktopExportFile(dir, defaultName, wavBytes);
        if (!written) {
          bounceStatus = "Save failed";
          setAgent({ activity: "idle", task: "WAV save failed" });
          return;
        }
        savedFullPath = written;
      } else {
        const savedPath = await saveDesktopWavFile(defaultName, wavBytes);
        if (!savedPath) {
          bounceStatus = "Save cancelled";
          setAgent({ activity: "idle", task: "WAV save cancelled" });
          announce("WAV save cancelled");
          return;
        }
        savedFullPath = savedPath;
      }
    } else {
      downloadBlob(defaultName, wavBytes, "audio/wav");
    }

    const mb = (wavBytes.length / (1024 * 1024)).toFixed(2);
    bounceProgress = 1;
    bounceStatus = `Saved ${savedFullPath} (${mb} MB · ${formatTrackTime(manifest.totalDurationSec)} · ${pages.length} frames)`;
    startGesture("commit", { detail: `${defaultName} (${pages.length} frames)` });
    setAgent({ activity: "idle", task: `Bounced ${defaultName} (${mb} MB)` });
    announce(`saved ${savedFullPath} (${mb} MB)`);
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

function engageCoverPose(instant = false) {
  if (!ctx.view) return;
  if (!savedCoverPose) {
    const prevMode = ctx.browserOpen
      ? "browser"
      : !ctx.view.depth
        ? "calendar"
        : ctx.view.rack
          ? "rack"
          : "stage";
    savedCoverPose = {
      mode: prevMode,
      diffOpen: Boolean(ctx.diffOpen),
      yaw: ctx.camera.yaw,
      pitch: ctx.camera.pitch,
      targetYaw: ctx.camera.targetYaw,
      targetPitch: ctx.camera.targetPitch,
      depth: ctx.stageParams.depth,
      smooth: ctx.stageParams.smooth,
      pos: ctx.stageParams.pos,
    };
  }
  if (ctx.diffOpen) ctx.diffOpen = false;
  if (!ctx.view.depth || ctx.view.rack || ctx.browserOpen) {
    setUiMode("stage");
  }
  ctx.camera.targetYaw = CANONICAL_COVER_POSE.yaw;
  ctx.camera.targetPitch = CANONICAL_COVER_POSE.pitch;
  if (instant || ctx.reducedMotion) {
    ctx.camera.yaw = CANONICAL_COVER_POSE.yaw;
    ctx.camera.pitch = CANONICAL_COVER_POSE.pitch;
  }
  ctx.stageParams.depth = CANONICAL_COVER_POSE.depth;
  ctx.stageParams.smooth = CANONICAL_COVER_POSE.smooth;
  ctx.stageParams.pos = CANONICAL_COVER_POSE.wtPos;
  requestRender();
}

function restoreCoverPose() {
  if (!savedCoverPose) return;
  const prev = savedCoverPose;
  savedCoverPose = null;
  ctx.camera.targetYaw = prev.targetYaw;
  ctx.camera.targetPitch = prev.targetPitch;
  if (ctx.reducedMotion) {
    ctx.camera.yaw = prev.yaw;
    ctx.camera.pitch = prev.pitch;
  }
  ctx.stageParams.depth = prev.depth;
  ctx.stageParams.smooth = prev.smooth;
  ctx.stageParams.pos = prev.pos;
  if (prev.mode !== "stage") {
    setUiMode(prev.mode);
  }
  if (prev.diffOpen) {
    ctx.diffOpen = true;
  }
  requestRender();
}

async function exportCoverJacket() {
  if (bouncing) return;
  await ensureScopeFiles();
  const preset = getCartridgePreset(presetId);
  const pages = buildActivePages();
  const meta = cachedMeta ?? {
    repoName: ctx.doc?.repo.name ?? "GitWave",
    branch: ctx.liveSync?.headRef ?? "main",
    headSha: "",
    snapshotAt: ctx.doc?.repo.snapshotAt ?? "",
  };

  try {
    startCoverExportScan();
    const pngBytes = await buildCoverJacketPngBytes({
      repoName: meta.repoName,
      branch: meta.branch,
      headSha: meta.headSha,
      snapshotAt: meta.snapshotAt,
      preset,
      pages,
      fileCount: cachedFiles.length,
      files: cachedFiles,
      backdropImg: coverBackdropImg,
      artOverlay: coverArtOverlay,
      embedRecall,
      embedFiles: embedRecall,
    });
    const defaultName = currentExportFilename("png");
    let savedFullPath = defaultName;
    if (isDesktopRuntime()) {
      const dir = await ensureOutputDir();
      if (dir) {
        const written = await writeDesktopExportFile(dir, defaultName, pngBytes);
        if (!written) {
          bounceStatus = "Cover save failed";
          renderCartridgeModal();
          return;
        }
        savedFullPath = written;
      } else {
        const saved = await saveDesktopPngFile(defaultName, pngBytes);
        if (!saved) {
          bounceStatus = "Cover save cancelled";
          renderCartridgeModal();
          return;
        }
        savedFullPath = saved;
      }
    } else {
      downloadBlob(defaultName, pngBytes, "image/png");
    }
    const kb = (pngBytes.length / 1024).toFixed(0);
    bounceStatus = `Saved ${savedFullPath} (${kb} KB · GWAV + AQLX + ${cachedFiles.length} files embedded)`;
    if (!savedCoverPose) {
      startGesture("commit", { detail: `${defaultName} (offline jacket)` });
    }
    setAgent({ activity: "idle", task: `Exported ${defaultName}` });
    announce(`saved Cover Jacket: ${savedFullPath}`);
    renderCartridgeModal();
  } catch (err) {
    bounceStatus = `Cover export failed: ${err instanceof Error ? err.message : String(err)}`;
    renderCartridgeModal();
  }
}

export function openCartridgeModal(tab = null, opts = {}) {
  modalOpen = true;
  if (tab === "cover" || tab === "frames") previewTab = tab;
  bounceStatus = "";
  bounceProgress = 0;
  syncCartridgeDeck();
  cachedScopeKey = "";
  if (previewTab === "cover") engageCoverPose(Boolean(opts?.instant));
  void Promise.all([ensureOutputDir(), ensureScopeFiles()]).then(() => renderCartridgeModal());
  renderCartridgeModal();
}

export function closeCartridgeModal() {
  if (!modalOpen) return;
  modalOpen = false;
  restoreCoverPose();
  const elModal = document.getElementById("wavModal");
  if (elModal) elModal.hidden = true;
  syncCartridgeDeck();
  if (isDesktopRuntime()) void ensureOutputDir();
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
  if (isDesktopRuntime()) void ensureOutputDir();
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
  titleBox.appendChild(el("h2", "wav-title", "Spectral WAV & Cover Jacket"));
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

  /* 2. Source Scope + Preview Mode Tabs */
  const activeFile = activePreviewFile();
  const desktop = isDesktopRuntime() && Boolean(ctx.liveSync?.repoPath);
  const scopeRow = el("div", "wav-section");
  const scopeHeader = el("div", "wav-scope-head");
  scopeHeader.appendChild(el("div", "wav-label", "SOURCE PAYLOAD"));
  const tabBar = el("div", "wav-tabs");
  for (const tb of [
    { id: "frames", label: "Frames" },
    { id: "cover", label: "Cover Jacket" },
  ]) {
    const tBtn = document.createElement("button");
    tBtn.type = "button";
    tBtn.className = previewTab === tb.id ? "op op-xs is-active" : "op op-xs";
    tBtn.textContent = tb.label;
    tBtn.addEventListener("click", () => {
      previewTab = tb.id;
      if (previewTab === "cover") engageCoverPose();
      else restoreCoverPose();
      renderCartridgeModal();
    });
    tabBar.appendChild(tBtn);
  }
  scopeHeader.appendChild(tabBar);
  scopeRow.appendChild(scopeHeader);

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

  /* 3. Live Preview Area: Spectrogram Frames OR Cover Jacket */
  const preset = getCartridgePreset(presetId);
  const pages = loadingFiles ? [] : buildActivePages();
  const safeIdx = Math.max(0, Math.min(pages.length - 1, previewIndex));
  previewIndex = safeIdx;

  const previewSec = el("div", "wav-preview-wrap");
  if (loadingFiles) {
    previewSec.appendChild(el("div", "wav-loading", "Reading tracked source files…"));
  } else if (pages.length && previewTab === "frames") {
    const est = estimateCartridgeSize(pages, preset);
    const tracks = buildCartridgeTracklist(pages, preset);

    /* Top row: summary stats + File Jump dropdown + Bounce-this-file quick button */
    const metaBar = el("div", "wav-meta-bar");
    metaBar.appendChild(
      el(
        "span",
        "wav-meta-stat",
        `${cachedFiles.length} ${cachedFiles.length === 1 ? "file" : "files"} · ${pages.length} frames · ${formatTrackTime(est.durationSec)} · ~${est.mb} MB`
      )
    );

    const fileJumpRow = el("div", "wav-jump-row");
    const fileSel = document.createElement("select");
    fileSel.className = "wav-file-select";
    fileSel.setAttribute("aria-label", "Jump to file");
    for (const tr of tracks) {
      const opt = document.createElement("option");
      opt.value = String(tr.startFrame);
      opt.textContent =
        tr.kind === "code"
          ? `${tr.path} (${tr.pageCount}p · ${formatTrackTime(tr.startSec)})`
          : `${tr.path} (${formatTrackTime(tr.startSec)})`;
      fileSel.appendChild(opt);
    }

    const syncFileDropdown = (idx) => {
      let chosen = tracks[0]?.startFrame ?? 0;
      for (const tr of tracks) {
        if (tr.startFrame <= idx) chosen = tr.startFrame;
        else break;
      }
      fileSel.value = String(chosen);
    };
    syncFileDropdown(safeIdx);
    fileJumpRow.appendChild(fileSel);

    const onlyFileBtn = document.createElement("button");
    onlyFileBtn.type = "button";
    onlyFileBtn.className = "op op-xs wav-only-btn";
    onlyFileBtn.title = "Bounce just the currently previewed file into the output folder";
    const updateOnlyBtn = (idx) => {
      const cur = pages[idx];
      const isCode = cur?.kind === "code" && cachedFiles.length > 1;
      onlyFileBtn.hidden = !isCode;
      onlyFileBtn.disabled = bouncing;
      onlyFileBtn.textContent = "bounce file";
    };
    updateOnlyBtn(safeIdx);
    onlyFileBtn.addEventListener("click", () => {
      const cur = pages[previewIndex];
      if (cur?.kind === "code") void runBounce(cur.path);
    });
    fileJumpRow.appendChild(onlyFileBtn);

    const zoomBtn = document.createElement("button");
    zoomBtn.type = "button";
    zoomBtn.className = previewZoom1to1 ? "op op-xs is-active" : "op op-xs";
    zoomBtn.textContent = previewZoom1to1 ? "fit" : "1:1";
    zoomBtn.title = previewZoom1to1
      ? "Fit full frame smoothly inside preview"
      : "Inspect exact 1:1 unscaled synthesizer pixels (scrollable)";
    zoomBtn.addEventListener("click", () => {
      previewZoom1to1 = !previewZoom1to1;
      renderCartridgeModal();
    });
    fileJumpRow.appendChild(zoomBtn);

    metaBar.appendChild(fileJumpRow);
    previewSec.appendChild(metaBar);

    /* Crisp bitmap preview viewport (smooth fit by default, click or 1:1 for native scroll) */
    const viewport = el(
      "div",
      previewZoom1to1 ? "wav-preview-viewport is-zoom" : "wav-preview-viewport"
    );
    const canvas = document.createElement("canvas");
    canvas.className = previewZoom1to1
      ? "wav-preview-canvas is-zoom"
      : "wav-preview-canvas";
    canvas.title = previewZoom1to1
      ? "Click to fit frame to preview"
      : "Click to inspect 1:1 native partial pixels";
    canvas.addEventListener("click", () => {
      previewZoom1to1 = !previewZoom1to1;
      renderCartridgeModal();
    });
    drawPreviewCanvas(canvas, pages[safeIdx], preset, pages.length);
    viewport.appendChild(canvas);
    previewSec.appendChild(viewport);

    /* Fixed, zero-jitter scrubber strip: [Slider] [Page # / Total] [‹][›] */
    const navBar = el("div", "wav-scrubber-bar");

    const slider = document.createElement("input");
    slider.type = "range";
    slider.className = "wav-slider";
    slider.min = "1";
    slider.max = String(pages.length);
    slider.step = "1";
    slider.value = String(safeIdx + 1);
    slider.setAttribute("aria-label", "Scrub cartridge frames");

    const pageBox = el("div", "wav-page-box");
    const pageInput = document.createElement("input");
    pageInput.type = "number";
    pageInput.className = "wav-page-input";
    pageInput.min = "1";
    pageInput.max = String(pages.length);
    pageInput.value = String(safeIdx + 1);
    pageInput.setAttribute("aria-label", "Frame number");
    const pageTotal = el("span", "wav-page-total", `/ ${pages.length}`);
    pageBox.appendChild(pageInput);
    pageBox.appendChild(pageTotal);

    const stepGroup = el("div", "wav-step-group");
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "op op-xs";
    prevBtn.textContent = "‹";
    prevBtn.title = "Previous frame";
    prevBtn.setAttribute("aria-label", "Previous frame");
    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "op op-xs";
    nextBtn.textContent = "›";
    nextBtn.title = "Next frame";
    nextBtn.setAttribute("aria-label", "Next frame");
    stepGroup.appendChild(prevBtn);
    stepGroup.appendChild(nextBtn);

    /* Fast in-place update without tearing down the slider DOM during drag */
    const setFrameLive = (nextIdx) => {
      const clamped = Math.max(0, Math.min(pages.length - 1, nextIdx));
      previewIndex = clamped;
      slider.value = String(clamped + 1);
      pageInput.value = String(clamped + 1);
      prevBtn.disabled = clamped <= 0;
      nextBtn.disabled = clamped >= pages.length - 1;
      syncFileDropdown(clamped);
      updateOnlyBtn(clamped);
      drawPreviewCanvas(canvas, pages[clamped], preset, pages.length);
    };

    prevBtn.disabled = safeIdx <= 0;
    nextBtn.disabled = safeIdx >= pages.length - 1;

    slider.addEventListener("input", () => {
      setFrameLive(Number(slider.value) - 1);
    });
    pageInput.addEventListener("change", () => {
      const n = Number.parseInt(pageInput.value, 10);
      if (Number.isFinite(n)) setFrameLive(n - 1);
      else pageInput.value = String(previewIndex + 1);
    });
    pageInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        const n = Number.parseInt(pageInput.value, 10);
        if (Number.isFinite(n)) setFrameLive(n - 1);
      }
    });
    prevBtn.addEventListener("click", () => setFrameLive(previewIndex - 1));
    nextBtn.addEventListener("click", () => setFrameLive(previewIndex + 1));
    fileSel.addEventListener("change", () => {
      setFrameLive(Number(fileSel.value));
    });

    navBar.appendChild(slider);
    navBar.appendChild(pageBox);
    navBar.appendChild(stepGroup);
    previewSec.appendChild(navBar);
  } else if (pages.length && previewTab === "cover") {
    const meta = cachedMeta ?? {
      repoName: ctx.doc?.repo.name ?? "GitWave",
      branch: ctx.liveSync?.headRef ?? "main",
      headSha: "",
      snapshotAt: ctx.doc?.repo.snapshotAt ?? "",
    };
    const coverWrap = el("div", "wav-cover-stage");
    const coverCanvas = document.createElement("canvas");
    coverCanvas.className = "wav-cover-canvas";
    coverCanvas.width = 512;
    coverCanvas.height = 512;
    lastCoverTheme = ctx.paletteTheme || "";
    renderCoverJacketToCanvas(coverCanvas, {
      repoName: meta.repoName,
      branch: meta.branch,
      headSha: meta.headSha,
      snapshotAt: meta.snapshotAt,
      preset,
      pages,
      fileCount: cachedFiles.length,
      backdropImg: coverBackdropImg,
      artOverlay: coverArtOverlay,
      embedFiles: embedRecall,
    });
    coverWrap.appendChild(coverCanvas);

    const artRow = el("div", "wav-cover-art-row");
    const artInput = document.createElement("input");
    artInput.type = "file";
    artInput.accept = "image/*";
    artInput.hidden = true;
    artInput.addEventListener("change", () => {
      const f = artInput.files?.[0];
      if (!f) return;
      const url = URL.createObjectURL(f);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        coverBackdropImg = img;
        coverBackdropName = f.name;
        renderCartridgeModal();
      };
      img.onerror = () => URL.revokeObjectURL(url);
      img.src = url;
    });
    const artBtn = document.createElement("button");
    artBtn.type = "button";
    artBtn.className = "op op-xs";
    artBtn.textContent = coverBackdropName ? `Art: ${coverBackdropName}` : "Custom artwork…";
    artBtn.title = "Replace or blend custom artwork inside the cover art viewport";
    artBtn.addEventListener("click", () => artInput.click());
    artRow.appendChild(artInput);
    artRow.appendChild(artBtn);

    if (coverBackdropImg) {
      const overlayBtn = document.createElement("button");
      overlayBtn.type = "button";
      overlayBtn.className = coverArtOverlay ? "op op-xs is-active" : "op op-xs";
      overlayBtn.textContent = coverArtOverlay ? "Wave overlay: on" : "Wave overlay: off";
      overlayBtn.title = "Toggle blending the canonical 3D wavetable over your custom artwork";
      overlayBtn.addEventListener("click", () => {
        coverArtOverlay = !coverArtOverlay;
        renderCartridgeModal();
      });
      artRow.appendChild(overlayBtn);

      const clearArt = document.createElement("button");
      clearArt.type = "button";
      clearArt.className = "op op-xs";
      clearArt.textContent = "Clear art";
      clearArt.addEventListener("click", () => {
        coverBackdropImg = null;
        coverBackdropName = "";
        coverArtOverlay = false;
        renderCartridgeModal();
      });
      artRow.appendChild(clearArt);
    }
    coverWrap.appendChild(artRow);

    const coverNote = el(
      "div",
      "wav-cover-note",
      `1024×1024 lossless PNG · Embeds GWAV reboot + AQLX tracklist + GWFS (${cachedFiles.length} compressed source files) + AllWave L2 optical strip. Drag onto GitWave anytime to reboot & replicate offline.`
    );
    coverWrap.appendChild(coverNote);
    previewSec.appendChild(coverWrap);
  }
  host.appendChild(previewSec);

  /* 4. Output Destination Folder Bar */
  const expectedFile = currentExportFilename(previewTab === "cover" ? "png" : "wav");
  const destSec = el("div", "wav-dest-box");
  const destTop = el("div", "wav-dest-top");
  destTop.appendChild(el("span", "wav-label", "OUTPUT FOLDER"));
  destTop.appendChild(el("span", "wav-dest-file", `→ ${expectedFile}`));
  destSec.appendChild(destTop);

  const destRow = el("div", "wav-dest-row");
  if (isDesktopRuntime()) {
    const dirLabel = el(
      "div",
      "wav-dest-path",
      outputDir || "Resolving default export folder…"
    );
    dirLabel.title = outputDir || "";
    destRow.appendChild(dirLabel);

    const chooseBtn = document.createElement("button");
    chooseBtn.type = "button";
    chooseBtn.className = "op op-xs";
    chooseBtn.textContent = "Choose…";
    chooseBtn.disabled = bouncing;
    chooseBtn.title = "Pick destination folder for WAV cartridges and Cover Jackets";
    chooseBtn.addEventListener("click", () => {
      void pickDesktopExportDir().then((picked) => {
        if (picked) {
          setOutputDir(picked);
          announce(`export folder set to ${picked}`);
          renderCartridgeModal();
        }
      });
    });
    destRow.appendChild(chooseBtn);

    const openDirBtn = document.createElement("button");
    openDirBtn.type = "button";
    openDirBtn.className = "op op-xs";
    openDirBtn.textContent = "Open ↗";
    openDirBtn.disabled = !outputDir;
    openDirBtn.title = "Open destination folder in file explorer";
    openDirBtn.addEventListener("click", () => {
      if (outputDir) void openDesktopExportFolder(outputDir);
    });
    destRow.appendChild(openDirBtn);
  } else {
    destRow.appendChild(el("div", "wav-dest-path", "Browser Downloads folder"));
  }
  destSec.appendChild(destRow);
  host.appendChild(destSec);

  /* 5. Options */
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
    mkCheck(embedRecall, "Embed .gitwave quick-reboot (GWAV)", (v) => {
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

    const coverBtn = document.createElement("button");
    coverBtn.type = "button";
    coverBtn.className = "wav-cover-btn";
    coverBtn.disabled = loadingFiles || !cachedFiles.length;
    coverBtn.textContent = "Save Cover (.png)";
    coverBtn.title = "Save 1024×1024 Cover Art Jacket PNG with GWAV quick-reboot + AQLX tracklist";
    coverBtn.addEventListener("click", () => void exportCoverJacket());
    foot.appendChild(coverBtn);
  }
  host.appendChild(foot);
}
