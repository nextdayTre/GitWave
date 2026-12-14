import test from "node:test";
import assert from "node:assert/strict";
import {
  CARTRIDGE_PRESETS,
  FONT_5X7,
  L2_BYTES,
  buildCartridgePages,
  buildLinearFreqGrid,
  crc16,
  encodeAllWaveL2Header,
  encodeCartridgeWav,
  estimateCartridgeSize,
  parseCartridgeRiff,
  rasterizePageToPlane,
  synthesizePlaneSlot,
  wrapCodeLines,
} from "../src/core/cartridge.ts";

test("cartridge: FONT_5X7 covers all 95 printable ASCII characters uniformly", () => {
  let count = 0;
  for (let code = 0x20; code <= 0x7e; code++) {
    const ch = String.fromCharCode(code);
    const glyph = FONT_5X7[ch];
    assert.ok(glyph, `missing glyph for ASCII ${code} (${ch})`);
    assert.equal(glyph.length, 7, `glyph ${ch} must have 7 rows`);
    for (const row of glyph) {
      assert.equal(row.length, 5, `glyph ${ch} rows must be 5 cols`);
      assert.match(row, /^[01]{5}$/);
    }
    count++;
  }
  assert.equal(count, 95);
});

test("cartridge: both presets respect Gabor pixel-rate bound (P * colsPerSec <= B)", () => {
  for (const preset of Object.values(CARTRIDGE_PRESETS)) {
    const bandwidth = preset.fMaxHz - preset.fMinHz;
    const pixelRate = preset.partials * preset.colsPerSec;
    assert.ok(
      pixelRate <= bandwidth,
      `${preset.id} exceeds Gabor bound: ${pixelRate} > ${bandwidth}`
    );
    assert.ok(preset.fMinHz >= 300, `${preset.id} fMinHz stays above bottom-octave bias`);
  }
});

test("cartridge: AllWave L2 header encodes valid ST magic and CRC16-CCITT", () => {
  const bytes = encodeAllWaveL2Header({
    rows: 320,
    cols: 480,
    slotDurS: 8.5,
    numSlots: 4,
  });
  assert.equal(bytes.length, L2_BYTES);
  assert.equal(bytes[0], 0x53); // 'S'
  assert.equal(bytes[1], 0x54); // 'T'
  assert.equal(bytes[2], 1); // version
  const expectedCrc = bytes[L2_BYTES - 2] | (bytes[L2_BYTES - 1] << 8);
  assert.equal(crc16(bytes, 0, 22), expectedCrc);
});

test("cartridge: wrapCodeLines preserves every character without silent truncation", () => {
  const long = "export const message = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';";
  const wrapped = wrapCodeLines(long, 32);
  assert.ok(wrapped.length >= 3);
  for (const line of wrapped) {
    assert.ok(line.length <= 32);
  }
  const reconstructed = wrapped
    .map((line, i) => (i === 0 ? line : line.replace(/^> /, "")))
    .join("");
  assert.equal(reconstructed, long);
});

test("cartridge: full pipeline encodes playable 24-bit WAV with AQLX and GWAV round-trip", () => {
  const preset = CARTRIDGE_PRESETS.harmor;
  const pages = buildCartridgePages({
    repoName: "GitWave",
    branch: "main",
    headSha: "efd1755000000000000000000000000000000000",
    snapshotAt: "2026-12-14T04:00:00Z",
    files: [{ path: "src/hello.ts", content: "export const hi = (n: number) => n + 1;\n" }],
    preset,
    waveLevels: [2, 5, 11, 7, 14, 9, 4, 8],
    includePreamble: true,
  });
  assert.equal(pages.length, 3); // preamble + cover + 1 code page
  assert.equal(pages[0].kind, "preamble");
  assert.equal(pages[1].kind, "cover");
  assert.equal(pages[2].kind, "code");

  const est = estimateCartridgeSize(pages, preset);
  assert.ok(est.durationSec > 1);
  assert.ok(est.bytes > 10000);

  /* Use a lightweight sample rate for a fast unit test of exact RIFF framing */
  const fastPreset = { ...preset, sampleRate: 8000, colsPerSec: 120 };
  const freqs = buildLinearFreqGrid(fastPreset.partials, 400, 3200);
  const slotAudio = pages.map((page) => {
    const raster = rasterizePageToPlane(page, fastPreset);
    assert.ok(raster.fillRatio > 0 && raster.fillRatio < 0.35);
    return synthesizePlaneSlot(raster, freqs, fastPreset.sampleRate, 4);
  });

  const snapshotJson = JSON.stringify({ tool: "gitwave", schemaVersion: 1, repo: { name: "GitWave" } });
  const { wavBytes, manifest } = encodeCartridgeWav({
    slotAudio,
    pages,
    preset: fastPreset,
    repoName: "GitWave",
    branch: "main",
    headSha: "efd1755",
    gitwaveSnapshotJson: snapshotJson,
  });

  assert.equal(manifest.assets.length, 3);
  const parsed = parseCartridgeRiff(wavBytes);
  assert.equal(parsed.validWav, true);
  assert.ok(parsed.aqlx);
  assert.equal(parsed.aqlx.repoName, "GitWave");
  assert.equal(parsed.aqlx.assets.length, 3);
  assert.equal(parsed.aqlx.assets[2].path, "src/hello.ts");
  assert.equal(parsed.gitwaveJson, snapshotJson);
});
