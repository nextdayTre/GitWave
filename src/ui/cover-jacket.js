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

function withAlpha(hex, alpha) {
  if (typeof hex !== "string" || !hex.startsWith("#") || hex.length < 7) {
    return `rgba(128, 255, 200, ${alpha})`;
  }
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Draw the repository's real 3D isometric wavetable topography into the jacket artwork frame.
 */
function drawWavetableArt(g, pal, x, y, w, h, backdropImg = null) {
  const slices = ctx.depthSlices && ctx.depthSlices.length
    ? ctx.depthSlices
    : ctx.slots && ctx.slots.length
      ? [{ slots: ctx.slots }]
      : [];

  /* Deep subtle viewport frame + optional custom album-art backdrop + radial glow */
  g.save();
  g.beginPath();
  g.roundRect(x, y, w, h, 14);
  g.clip();

  if (backdropImg && backdropImg.width > 0 && backdropImg.height > 0) {
    /* Center-crop cover image cleanly, then apply a moody dark veil so the 3D wavetable pops */
    const scale = Math.max(w / backdropImg.width, h / backdropImg.height);
    const dw = backdropImg.width * scale;
    const dh = backdropImg.height * scale;
    g.drawImage(backdropImg, x + (w - dw) * 0.5, y + (h - dh) * 0.5, dw, dh);
    g.fillStyle = withAlpha(pal.bg, 0.52);
    g.fillRect(x, y, w, h);
  } else {
    const rad = g.createRadialGradient(
      x + w * 0.5,
      y + h * 0.52,
      18,
      x + w * 0.5,
      y + h * 0.52,
      w * 0.62
    );
    rad.addColorStop(0, withAlpha(pal.ok, 0.16));
    rad.addColorStop(0.55, withAlpha(pal.panel, 0.92));
    rad.addColorStop(1, pal.bg);
    g.fillStyle = rad;
    g.fillRect(x, y, w, h);
  }

  /* Faint perspective base grid */
  g.strokeStyle = withAlpha(pal.line, 0.45);
  g.lineWidth = 1;
  const gridCols = 8;
  for (let i = 0; i <= gridCols; i++) {
    const u = i / gridCols;
    g.beginPath();
    g.moveTo(x + w * (0.14 + u * 0.72), y + h * 0.24);
    g.lineTo(x + w * (0.04 + u * 0.92), y + h * 0.88);
    g.stroke();
  }

  const layers = Math.min(20, Math.max(1, slices.length));
  const frontAccent = pal.open;
  const midColor = pal.identity?.[1] || pal.okHi || pal.ok;
  const backColor = pal.identity?.[2] || pal.depth || pal.okLow;

  for (let li = layers - 1; li >= 0; li--) {
    const sliceIdx = slices.length > 1
      ? Math.round((li / Math.max(1, layers - 1)) * (slices.length - 1))
      : 0;
    const slots = slices[sliceIdx]?.slots ?? [];
    if (!slots.length) continue;

    /* depth t: 0 = front (closest/brightest), 1 = back */
    const t = layers > 1 ? li / (layers - 1) : 0;
    const baseY = y + h * (0.80 - t * 0.46);
    const leftX = x + w * (0.07 + t * 0.11);
    const spanW = w * (0.86 - t * 0.22);
    const ampH = h * (0.28 - t * 0.09);

    const pts = [];
    for (let s = 0; s < slots.length; s++) {
      const u = slots.length > 1 ? s / (slots.length - 1) : 0;
      const lv = (slots[s].level ?? 0) / 15;
      const harmonic = 0.08 * Math.sin(u * Math.PI * 6 + li * 0.45) * (0.25 + lv);
      const px = leftX + u * spanW;
      const py = baseY - (lv + harmonic) * ampH;
      pts.push([px, py]);
    }

    /* Subtle dark occlusion skirt so front ridges pop over back ridges */
    g.beginPath();
    g.moveTo(pts[0][0], baseY + 18);
    for (const [px, py] of pts) g.lineTo(px, py);
    g.lineTo(pts[pts.length - 1][0], baseY + 18);
    g.closePath();
    g.fillStyle = withAlpha(pal.bg, 0.72);
    g.fill();

    /* Luminous ridge line */
    g.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const [px, py] = pts[i];
      if (i === 0) g.moveTo(px, py);
      else {
        const [p0x, p0y] = pts[i - 1];
        const mx = (p0x + px) * 0.5;
        const my = (p0y + py) * 0.5;
        g.quadraticCurveTo(p0x, p0y, mx, my);
      }
    }
    const last = pts[pts.length - 1];
    g.lineTo(last[0], last[1]);

    if (li === 0) {
      g.strokeStyle = frontAccent;
      g.lineWidth = 3.2;
      g.shadowColor = withAlpha(frontAccent, 0.75);
      g.shadowBlur = 12;
    } else {
      const col = t < 0.45 ? pal.ok : t < 0.75 ? midColor : backColor;
      g.strokeStyle = withAlpha(col, 0.88 - t * 0.55);
      g.lineWidth = Math.max(1.1, 2.2 - t * 1.1);
      g.shadowColor = withAlpha(col, 0.35);
      g.shadowBlur = li < 4 ? 6 : 0;
    }
    g.stroke();
    g.shadowBlur = 0;
  }

  /* Subtle inner corner border */
  g.strokeStyle = withAlpha(pal.lineHi, 0.75);
  g.lineWidth = 1.5;
  g.strokeRect(x + 0.75, y + 0.75, w - 1.5, h - 1.5);
  g.restore();
}

/**
 * Draw AllWave's 512-bit (64-byte) L2 macro-block optical strip cleanly across the bottom edge.
 */
function drawOpticalL2Strip(g, pal, l2Bytes, x, y, w, h) {
  const cols = 64;
  const rows = 8; // 64 * 8 = 512 bits
  const cellW = w / cols;
  const cellH = h / rows;

  g.fillStyle = pal.bg;
  g.fillRect(x, y, w, h);

  for (let bitIdx = 0; bitIdx < 512; bitIdx++) {
    const byteVal = l2Bytes[bitIdx >> 3];
    const bit = (byteVal >> (7 - (bitIdx & 7))) & 1;
    const r = Math.floor(bitIdx / cols);
    const c = bitIdx % cols;
    g.fillStyle = bit ? pal.ok : withAlpha(pal.line, 0.25);
    g.fillRect(
      x + c * cellW + 0.6,
      y + r * cellH + 0.6,
      Math.max(1, cellW - 1.2),
      Math.max(1, cellH - 1.2)
    );
  }
  g.strokeStyle = withAlpha(pal.ok, 0.45);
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
  g.strokeStyle = withAlpha(pal.lineHi, 0.75);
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

  g.strokeStyle = withAlpha(pal.line, 0.85);
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(52, 82);
  g.lineTo(972, 82);
  g.stroke();

  /* 3. Centerpiece 3D Wavetable Art */
  drawWavetableArt(g, pal, 52, 102, 920, 420, backdropImg);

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
  g.strokeStyle = withAlpha(pal.line, 0.85);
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
