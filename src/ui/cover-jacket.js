/**
 * cover-jacket.js — GitWave // AllWave Offline Cartridge Cover Art Generator.
 *
 * Renders a crisp 1024x1024 vinyl/CD jewel-case jacket featuring:
 *   1. The repository's live 3D isometric wavetable topography (in the active theme)
 *   2. Liner notes (repo name, branch, HEAD SHA, snapshot date, format, duration)
 *   3. Timestamped Side-A AQL Tracklist matching the companion .wav byte offsets
 *   4. AllWave's 512-bit 8x8 macro-block L2 optical header strip along the bottom
 *   5. Lossless embedded `GWAV` (.gitwave snapshot) + `AQLX` PNG tEXt chunks for
 *      0.1-second offline quick-reboot when dropped back into GitWave.
 *
 * Zero ad-hoc hex literals (all hues come strictly from `ctx.palette`),
 * zero network calls, zero `innerHTML`.
 */

import { ctx } from "../app.ts";
import {
  buildCartridgeTracklist,
  compressTextPayload,
  crc16Hex,
  encodeAllWaveL2Header,
  encodeCartridgeFileBundle,
  estimateCartridgeSize,
  formatTrackTime,
  frameColumnCount,
  injectPngTextChunks,
} from "../core/cartridge.ts";
import { rgba } from "../core/theme.ts";
import { renderStageCoverArt } from "../render/depth.js";

/**
 * Draw the sleeve's centerpiece artwork into the rounded hero frame:
 *   - Default (no custom art): true deterministic Stage volumetric wavetable
 *     at CANONICAL_COVER_POSE (`yaw 0`, `pitch 0.56`, `depth 100%`, `smooth 100%`).
 *   - Custom art (`artOverlay = false`, default): clean center-cropped artwork
 *     with zero unwanted wave overlap or dark veil.
 *   - Custom art (`artOverlay = true`): subtle dark veil + true volumetric Stage
 *     wavetable blended cleanly over the custom artwork.
 */
function drawWavetableArt(g, pal, x, y, w, h, opts = {}) {
  const { backdropImg = null, artOverlay = false, headSha = "" } = opts;

  g.save();
  g.beginPath();
  g.roundRect(x, y, w, h, 14);
  g.clip();

  if (backdropImg && backdropImg.width > 0 && backdropImg.height > 0) {
    const scale = Math.max(w / backdropImg.width, h / backdropImg.height);
    const dw = backdropImg.width * scale;
    const dh = backdropImg.height * scale;
    g.drawImage(backdropImg, x + (w - dw) * 0.5, y + (h - dh) * 0.5, dw, dh);
    if (artOverlay) {
      g.fillStyle = rgba(pal.bg, 0.44);
      g.fillRect(x, y, w, h);
      g.save();
      g.translate(x, y);
      renderStageCoverArt(g, w, h, {
        transparentBg: true,
        showCage: false,
        headSha,
      });
      g.restore();
    }
  } else {
    g.save();
    g.translate(x, y);
    const rendered = renderStageCoverArt(g, w, h, {
      transparentBg: false,
      showCage: true,
      headSha,
    });
    g.restore();
    if (!rendered) {
      g.fillStyle = pal.panel;
      g.fillRect(x, y, w, h);
    }
  }

  /* Subtle rounded viewport border matching the outer sleeve geometry */
  g.strokeStyle = rgba(pal.lineHi, 0.72);
  g.lineWidth = 1.5;
  g.beginPath();
  g.roundRect(x + 0.75, y + 0.75, w - 1.5, h - 1.5, 13.5);
  g.stroke();
  g.restore();
}

/**
 * Draw AllWave's 512-bit (64-byte) L2 macro-block optical strip cleanly across
 * the bottom edge using maximum luminance contrast (`pal.handle` on `pal.bg`)
 * so optical scan fidelity is identical across all 9 themes, cameras, printers,
 * and 4:2:0 JPEG/WebP re-encoding.
 */
function drawOpticalL2Strip(g, pal, l2Bytes, x, y, w, h) {
  const cols = 64;
  const rows = 8; // 64 * 8 = 512 bits
  const cellW = w / cols;
  const cellH = h / rows;

  g.fillStyle = pal.bg;
  g.fillRect(x, y, w, h);

  g.fillStyle = pal.handle;
  for (let bitIdx = 0; bitIdx < 512; bitIdx++) {
    const byteVal = l2Bytes[bitIdx >> 3];
    const bit = (byteVal >> (7 - (bitIdx & 7))) & 1;
    if (!bit) continue;
    const r = Math.floor(bitIdx / cols);
    const c = bitIdx % cols;
    g.fillRect(
      x + c * cellW + 0.6,
      y + r * cellH + 0.6,
      Math.max(1, cellW - 1.2),
      Math.max(1, cellH - 1.2)
    );
  }
  g.strokeStyle = rgba(pal.ok, 0.55);
  g.lineWidth = 1;
  g.strokeRect(x, y, w, h);
}

/**
 * Render the complete 1024x1024 Cover Art Jacket onto the supplied canvas.
 */
export function renderCoverJacketToCanvas(canvas, info) {
  const {
    repoName = "GitWave",
    branch = "main",
    headSha = "",
    snapshotAt = "",
    preset,
    pages = [],
    fileCount = 0,
    backdropImg = null,
    artOverlay = false,
    embedFiles = true,
  } = info;
  const pal = ctx.palette;
  if (!pal) return;

  const S = canvas.width;
  const g = canvas.getContext("2d");
  if (!g) return;

  const scale = S / 1024;
  g.save();
  g.scale(scale, scale);

  /* 1. Outer sleeve canvas */
  g.fillStyle = pal.bg;
  g.fillRect(0, 0, 1024, 1024);

  /* Subtle perimeter frame + registration corners */
  g.strokeStyle = rgba(pal.lineHi, 0.75);
  g.lineWidth = 2;
  g.strokeRect(24, 24, 976, 976);

  /* 2. Top Sleeve Header */
  g.fillStyle = pal.ok;
  g.font = '700 18px ui-monospace, "Cascadia Mono", Consolas, monospace';
  g.textBaseline = "top";
  g.textAlign = "left";
  g.fillText("GITWAVE // ALLWAVE OFFLINE CARTRIDGE", 52, 48);

  const badge = `${preset.id.toUpperCase()} ${preset.id === "harmor" ? "2X" : "1X"} · 48kHz 24-BIT`;
  g.textAlign = "right";
  g.fillStyle = pal.dim;
  g.font = '600 16px ui-monospace, "Cascadia Mono", Consolas, monospace';
  g.fillText(badge, 972, 50);

  g.strokeStyle = rgba(pal.line, 0.85);
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(52, 82);
  g.lineTo(972, 82);
  g.stroke();

  /* 3. Centerpiece 3D Wavetable Art */
  drawWavetableArt(g, pal, 52, 102, 920, 420, { backdropImg, artOverlay, headSha });

  /* 4. Repo Identity & Cryptographic Seal */
  g.textAlign = "left";
  g.fillStyle = pal.text;
  g.font = '700 44px system-ui, -apple-system, "Segoe UI", sans-serif';
  const titleText = String(repoName || "GitWave").slice(0, 26);
  g.fillText(titleText, 52, 544);

  const sha7 = (headSha || "0000000").slice(0, 7);
  const dateStr = (snapshotAt || "").slice(0, 19).replace("T", " ") || "offline snapshot";
  const est = estimateCartridgeSize(pages, preset);
  const seal = crc16Hex(`${repoName}|${branch}|${sha7}|${pages.length}|${preset.id}`);

  g.font = '600 17px ui-monospace, "Cascadia Mono", Consolas, monospace';
  g.fillStyle = pal.ok;
  g.fillText(
    `BRANCH ${branch}   ·   SHA ${sha7}   ·   SEAL ${seal}`,
    52,
    604
  );
  g.fillStyle = pal.dim;
  g.font = '500 15px ui-monospace, "Cascadia Mono", Consolas, monospace';
  g.fillText(
    `${fileCount} FILES  ·  ${pages.length} FRAMES  ·  ${formatTrackTime(est.durationSec)} AUDIO  ·  ${dateStr}`,
    52,
    632
  );

  /* 5. Side A — Timestamped AQL Tracklist */
  g.strokeStyle = rgba(pal.line, 0.85);
  g.beginPath();
  g.moveTo(52, 668);
  g.lineTo(972, 668);
  g.stroke();

  g.fillStyle = pal.dim;
  g.font = '700 13px ui-monospace, "Cascadia Mono", Consolas, monospace';
  g.fillText("SIDE A // AQL SPECTRAL TRACKLIST", 52, 682);
  g.textAlign = "right";
  g.fillStyle = pal.open;
  g.fillText("DROP THIS PNG INTO GITWAVE TO REBOOT", 972, 682);

  const tracks = buildCartridgeTracklist(pages, preset).filter((t) => t.kind === "code");
  const maxRows = 6;
  const colW = 448;
  g.font = '500 14px ui-monospace, "Cascadia Mono", Consolas, monospace';

  for (let i = 0; i < Math.min(tracks.length, maxRows * 2); i++) {
    const tr = tracks[i];
    const col = Math.floor(i / maxRows);
    const row = i % maxRows;
    const tx = 52 + col * (colW + 24);
    const ty = 712 + row * 28;
    const idxStr = String(i + 1).padStart(2, "0");
    const timeStr = formatTrackTime(tr.startSec);
    const pgStr = `${tr.pageCount}p`;
    const maxName = 28;
    const disp =
      tr.path.length > maxName ? `..${tr.path.slice(tr.path.length - maxName + 2)}` : tr.path;

    g.textAlign = "left";
    g.fillStyle = pal.dimmer;
    g.fillText(`${idxStr}  ${timeStr}`, tx, ty);
    g.fillStyle = pal.text;
    g.fillText(disp, tx + 86, ty);
    g.textAlign = "right";
    g.fillStyle = pal.ok;
    g.fillText(pgStr, tx + colW, ty);
  }
  if (tracks.length > maxRows * 2) {
    g.textAlign = "left";
    g.fillStyle = pal.dim;
    g.fillText(`+ ${tracks.length - maxRows * 2} more tracked files in AQLX index`, 52, 884);
  }

  /* 6. Bottom Optical L2 Binary Strip (AllWave-compatible 512-bit macro-blocks) */
  const l2 = encodeAllWaveL2Header({
    rows: preset.partials,
    cols: frameColumnCount(preset),
    slotDurS: frameColumnCount(preset) / preset.colsPerSec,
    numSlots: pages.length,
  });
  drawOpticalL2Strip(g, pal, l2, 52, 912, 920, 48);

  g.textAlign = "left";
  g.fillStyle = pal.dimmer;
  g.font = '500 12px ui-monospace, "Cascadia Mono", Consolas, monospace';
  const chunkTag =
    embedFiles && fileCount > 0
      ? `L2 OPTICAL (ST/CRC16) · EMBEDDED: GWAV + AQLX + GWFS (${fileCount} FILES)`
      : "L2 OPTICAL HEADER (ST/CRC16) · EMBEDDED PNG CHUNKS: GWAV + AQLX";
  g.fillText(chunkTag, 52, 970);
  g.textAlign = "right";
  g.fillText("NON-EXECUTABLE · AIR-GAP READY", 972, 970);

  g.restore();
}

/**
 * Render the 1024x1024 Cover Jacket and return lossless PNG bytes with embedded
 * `GWAV` (full .gitwave snapshot), `AQLX` (tracklist index), and compressed
 * `GWFS` (source file bundle for 1-click offline repo replication).
 */
export async function buildCoverJacketPngBytes(info) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 1024;
  renderCoverJacketToCanvas(canvas, info);

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encode failed"))), "image/png");
  });
  const rawBytes = new Uint8Array(await blob.arrayBuffer());

  const tracks = buildCartridgeTracklist(info.pages ?? [], info.preset);
  const aqlxSummary = JSON.stringify({
    schema: "aqlx/1",
    generator: "gitwave-cover",
    preset: info.preset.id,
    repoName: info.repoName,
    branch: info.branch,
    headSha: info.headSha,
    totalFrames: info.pages?.length ?? 0,
    tracks,
  });

  const chunks = { AQLX: aqlxSummary };
  if (info.embedRecall !== false && ctx.doc) {
    chunks.GWAV = JSON.stringify(ctx.doc);
  }
  if (info.embedFiles !== false && Array.isArray(info.files) && info.files.length) {
    const bundle = encodeCartridgeFileBundle({
      repoName: info.repoName,
      branch: info.branch,
      headSha: info.headSha,
      files: info.files,
    });
    chunks.GWFS = await compressTextPayload(JSON.stringify(bundle));
  }
  return injectPngTextChunks(rawBytes, chunks);
}
