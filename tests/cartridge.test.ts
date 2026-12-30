import test from "node:test";
import assert from "node:assert/strict";
import {
  CARTRIDGE_PRESETS,
  FONT_5X7,
  L2_BYTES,
  buildCartridgeFilename,
  buildCartridgePages,
  buildCartridgeTracklist,
  buildLinearFreqGrid,
  compressTextPayload,
  crc16,
  decompressTextPayload,
  encodeAllWaveL2Header,
  encodeCartridgeFileBundle,
  encodeCartridgeWav,
  estimateCartridgeSize,
  extractPngTextChunks,
  formatTrackTime,
  injectPngTextChunks,
  parseCartridgeFileBundle,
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

test("cartridge: tracklist groups multi-page files with deterministic timestamps", () => {
  const preset = CARTRIDGE_PRESETS.harmor;
  const longBody = Array.from({ length: 25 }, (_, i) => `const line_${i} = ${i};`).join("\n");
  const pages = buildCartridgePages({
    repoName: "GitWave",
    branch: "main",
    headSha: "efd1755",
    snapshotAt: "2026-12-14T00:00:00Z",
    files: [
      { path: "a.ts", content: longBody },
      { path: "b.ts", content: "export const b = 2;\n" },
    ],
    preset,
    includePreamble: true,
  });
  const tracks = buildCartridgeTracklist(pages, preset);
  assert.equal(tracks.length, 4); // preamble + cover + a.ts (grouped) + b.ts
  assert.equal(tracks[2].path, "a.ts");
  assert.equal(tracks[2].pageCount, 3);
  assert.equal(tracks[3].path, "b.ts");
  assert.equal(tracks[3].startFrame, tracks[2].startFrame + 3);
  assert.equal(formatTrackTime(65), "01:05");
});

test("cartridge: PNG tEXt chunk injection and extraction round-trip GWAV and AQLX", () => {
  // Minimal valid 1x1 PNG (signature + IHDR + IEND)
  const minimalPng = Uint8Array.from([
    137, 80, 78, 71, 13, 10, 26, 10,
    0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
    0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ]);
  const gwav = JSON.stringify({ tool: "gitwave", schemaVersion: 1, repo: { name: "CoverTest" } });
  const aqlx = JSON.stringify({ schema: "aqlx/1", repoName: "CoverTest" });
  const stamped = injectPngTextChunks(minimalPng, { GWAV: gwav, AQLX: aqlx });
  const chunks = extractPngTextChunks(stamped);
  assert.equal(chunks.GWAV, gwav);
  assert.equal(chunks.AQLX, aqlx);
});

test("cartridge: GWFS source bundle validates paths, CRC16, and gzip round-trips inside PNG", async () => {
  const bundle = encodeCartridgeFileBundle({
    repoName: "GitWave",
    branch: "main",
    headSha: "efd1755",
    files: [
      { path: "src/index.ts", content: "export const ok = true;\n" },
      { path: "../evil.txt", content: "should be stripped" },
      { path: ".git/config", content: "should be stripped" },
      { path: "README.md", content: "# Soundload\n" },
    ],
  });
  assert.equal(bundle.files.length, 2);
  assert.equal(bundle.files[0].path, "README.md");
  assert.equal(bundle.files[1].path, "src/index.ts");

  const compressed = await compressTextPayload(JSON.stringify(bundle));
  assert.ok(compressed.startsWith("gz:") || compressed.startsWith("raw:"));
  const restoredJson = await decompressTextPayload(compressed);
  const parsed = parseCartridgeFileBundle(restoredJson);
  assert.ok(parsed);
  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.crc16, bundle.crc16);

  /* Corrupt CRC is rejected */
  const tampered = JSON.stringify({ ...bundle, crc16: "0000" });
  assert.equal(parseCartridgeFileBundle(tampered), null);
});

test("cartridge: export filenames pair .png and .wav by repo, date, sha, and rendered subject", () => {
  const base = {
    repoName: "ThankYouGlobe",
    snapshotAt: "2026-12-30T11:15:42Z",
    headSha: "ed3c513999999999999999999999999999999999",
  };
  assert.equal(
    buildCartridgeFilename({ ...base, scope: "repo", ext: "png" }),
    "thankyouglobe-2026-12-30-ed3c513-archive.png"
  );
  assert.equal(
    buildCartridgeFilename({ ...base, scope: "repo", ext: "wav" }),
    "thankyouglobe-2026-12-30-ed3c513-archive.wav"
  );
  assert.equal(
    buildCartridgeFilename({ ...base, scope: "file", filePath: "docs/README.md", ext: "png" }),
    "thankyouglobe-2026-12-30-ed3c513-readme.png"
  );
  assert.equal(
    buildCartridgeFilename({ ...base, scope: "file", filePath: "docs/README.md", ext: "wav" }),
    "thankyouglobe-2026-12-30-ed3c513-readme.wav"
  );
  assert.equal(
    buildCartridgeFilename({ ...base, scope: "history", ext: "png" }),
    "thankyouglobe-2026-12-30-ed3c513-history.png"
  );
  assert.equal(
    buildCartridgeFilename({
      repoName: "My New Repo",
      snapshotAt: "2026-12-30T00:00:00Z",
      headSha: "",
      scope: "file",
      filePath: ".gitignore",
      ext: "wav",
    }),
    "my-new-repo-2026-12-30-gitignore.wav"
  );
});
