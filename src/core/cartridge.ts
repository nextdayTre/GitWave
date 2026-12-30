/**
 * cartridge.ts — Pure, DOM-free GitWave <-> AllWave Spectral WAV Cartridge engine.
 *
 * Encodes repository source files and commit manifests into deterministic,
 * Harmor-crisp green-on-black bitmap planes locked 1:1 to an additive partial
 * grid, synthesizes phase-continuous 48 kHz / 24-bit PCM audio with Schroeder
 * minimum-crest phase, prepends an AllWave-compatible Slot-0 L2 acoustic
 * preamble ('ST' + CRC16-CCITT), and embeds an `AQLX` byte-offset index plus
 * optional `GWAV` snapshot recall chunk inside a standard playable `.wav`.
 *
 * Zero DOM, zero network, zero external dependencies.
 */

export type CartridgePresetId = "archive" | "harmor";

export interface CartridgePreset {
  id: CartridgePresetId;
  label: string;
  tagline: string;
  partials: number;
  fMinHz: number;
  fMaxHz: number;
  scaleX: number;
  scaleY: number;
  gapX: number;
  gapY: number;
  padX: number;
  padY: number;
  maxCols: number;
  maxBodyLines: number;
  colsPerSec: number;
  sampleRate: number;
  bitDepth: 16 | 24;
  slotGapMs: number;
}

export const CARTRIDGE_PRESETS: Readonly<Record<CartridgePresetId, CartridgePreset>> = Object.freeze({
  archive: Object.freeze({
    id: "archive",
    label: "Archive Microfiche",
    tagline: "Dense 1x storage (~24 lines/page · 320 partials · 48k/24-bit)",
    partials: 320,
    fMinHz: 400,
    fMaxHz: 18400,
    scaleX: 2,
    scaleY: 1,
    gapX: 3,
    gapY: 4,
    padX: 16,
    padY: 14,
    maxCols: 64,
    maxBodyLines: 24,
    colsPerSec: 50,
    sampleRate: 48000,
    bitDepth: 24,
    slotGapMs: 12,
  }),
  harmor: Object.freeze({
    id: "harmor",
    label: "Harmor Crisp",
    tagline: "Eye-readable 2x CRT scale (~10 lines/page · 256 partials · 48k/24-bit)",
    partials: 256,
    fMinHz: 400,
    fMaxHz: 16400,
    scaleX: 2,
    scaleY: 2,
    gapX: 4,
    gapY: 5,
    padX: 16,
    padY: 14,
    maxCols: 44,
    maxBodyLines: 10,
    colsPerSec: 52,
    sampleRate: 48000,
    bitDepth: 24,
    slotGapMs: 12,
  }),
});

export function getCartridgePreset(id: string | null | undefined): CartridgePreset {
  return id === "harmor" ? CARTRIDGE_PRESETS.harmor : CARTRIDGE_PRESETS.archive;
}

/**
 * Deterministic 95-char printable ASCII 5x7 monospace bitmap font (0x20-0x7E).
 * Zero OS font drift; lowercase bowls aligned consistently to x-height (row 2).
 */
export const FONT_5X7: Readonly<Record<string, readonly string[]>> = Object.freeze({
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
  "\"": ["01010", "01010", "00000", "00000", "00000", "00000", "00000"],
  "#": ["01010", "01010", "11111", "01010", "11111", "01010", "01010"],
  "$": ["00100", "01111", "10100", "01110", "00101", "11110", "00100"],
  "%": ["11001", "11010", "00010", "00100", "01000", "01011", "10011"],
  "&": ["01100", "10010", "10100", "01000", "10101", "10010", "01101"],
  "'": ["00100", "00100", "00000", "00000", "00000", "00000", "00000"],
  "(": ["00010", "00100", "01000", "01000", "01000", "00100", "00010"],
  ")": ["01000", "00100", "00010", "00010", "00010", "00100", "01000"],
  "*": ["00000", "10101", "01110", "11111", "01110", "10101", "00000"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  ",": ["00000", "00000", "00000", "00000", "00000", "00100", "01000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  ";": ["00000", "00100", "00100", "00000", "00100", "00100", "01000"],
  "<": ["00010", "00100", "01000", "10000", "01000", "00100", "00010"],
  "=": ["00000", "00000", "11111", "00000", "11111", "00000", "00000"],
  ">": ["01000", "00100", "00010", "00001", "00010", "00100", "01000"],
  "?": ["01110", "10001", "00010", "00100", "00100", "00000", "00100"],
  "@": ["01110", "10001", "10111", "10101", "10110", "10000", "01110"],
  "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  "C": ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  "D": ["11100", "10010", "10001", "10001", "10001", "10010", "11100"],
  "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  "F": ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  "G": ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
  "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  "I": ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  "J": ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  "K": ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  "M": ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  "P": ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  "Q": ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  "U": ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  "V": ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  "W": ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  "X": ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  "Y": ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  "Z": ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "[": ["01110", "01000", "01000", "01000", "01000", "01000", "01110"],
  "\\": ["10000", "01000", "01000", "00100", "00010", "00010", "00001"],
  "]": ["01110", "00010", "00010", "00010", "00010", "00010", "01110"],
  "^": ["00100", "01010", "10001", "00000", "00000", "00000", "00000"],
  "_": ["00000", "00000", "00000", "00000", "00000", "00000", "11111"],
  "`": ["01000", "00100", "00000", "00000", "00000", "00000", "00000"],
  "a": ["00000", "00000", "01110", "00001", "01111", "10001", "01111"],
  "b": ["10000", "10000", "11110", "10001", "10001", "10001", "11110"],
  "c": ["00000", "00000", "01110", "10000", "10000", "10001", "01110"],
  "d": ["00001", "00001", "01111", "10001", "10001", "10001", "01111"],
  "e": ["00000", "00000", "01110", "10001", "11111", "10000", "01110"],
  "f": ["00110", "01001", "01000", "11100", "01000", "01000", "01000"],
  "g": ["00000", "00000", "01111", "10001", "01111", "00001", "01110"],
  "h": ["10000", "10000", "11110", "10001", "10001", "10001", "10001"],
  "i": ["00100", "00000", "01100", "00100", "00100", "00100", "01110"],
  "j": ["00010", "00000", "00110", "00010", "00010", "10010", "01100"],
  "k": ["10000", "10000", "10010", "10100", "11000", "10100", "10010"],
  "l": ["01100", "00100", "00100", "00100", "00100", "00100", "01110"],
  "m": ["00000", "00000", "11010", "10101", "10101", "10101", "10001"],
  "n": ["00000", "00000", "11110", "10001", "10001", "10001", "10001"],
  "o": ["00000", "00000", "01110", "10001", "10001", "10001", "01110"],
  "p": ["00000", "00000", "11110", "10001", "11110", "10000", "10000"],
  "q": ["00000", "00000", "01111", "10001", "01111", "00001", "00001"],
  "r": ["00000", "00000", "10110", "11001", "10000", "10000", "10000"],
  "s": ["00000", "00000", "01111", "10000", "01110", "00001", "11110"],
  "t": ["01000", "01000", "11110", "01000", "01000", "01001", "00110"],
  "u": ["00000", "00000", "10001", "10001", "10001", "10011", "01101"],
  "v": ["00000", "00000", "10001", "10001", "10001", "01010", "00100"],
  "w": ["00000", "00000", "10001", "10001", "10101", "10101", "01010"],
  "x": ["00000", "00000", "10001", "01010", "00100", "01010", "10001"],
  "y": ["00000", "00000", "10001", "10001", "01111", "00001", "01110"],
  "z": ["00000", "00000", "11111", "00010", "00100", "01000", "11111"],
  "{": ["00010", "00100", "00100", "01000", "00100", "00100", "00010"],
  "|": ["00100", "00100", "00100", "00100", "00100", "00100", "00100"],
  "}": ["01000", "00100", "00100", "00010", "00100", "00100", "01000"],
  "~": ["00000", "01001", "10110", "00000", "00000", "00000", "00000"],
});

/* ---- CRC16-CCITT (byte-identical to AllWave studio/payload.js) ----------- */

const CRC_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n << 8;
    for (let k = 0; k < 8; k++) {
      c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    }
    t[n] = c;
  }
  return t;
})();

export function crc16(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffff;
  for (let i = start; i < end; i++) {
    c = ((c << 8) & 0xffff) ^ CRC_TABLE[((c >> 8) ^ bytes[i]) & 0xff];
  }
  return c;
}

export function crc16Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return crc16(bytes).toString(16).toUpperCase().padStart(4, "0");
}

/* ---- AllWave Layer-2 Acoustic Preamble (Slot 0) -------------------------- */

const L2_MAGIC_0 = 0x53; // 'S'
const L2_MAGIC_1 = 0x54; // 'T'
const L2_VERSION = 1;
const L2_FLAG_LINEAR_AXIS = 1 << 2;
const L2_FLAG_PILOTS = 1 << 5;
export const L2_BYTES = 64;
const PREAMBLE_ROWS = 32;
const PREAMBLE_COLS = 16;

export function encodeAllWaveL2Header(params: {
  rows: number;
  cols: number;
  slotDurS: number;
  numSlots: number;
  seed?: number;
  pilots?: boolean;
}): Uint8Array {
  const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
  const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  const flags = L2_FLAG_LINEAR_AXIS | (params.pilots !== false ? L2_FLAG_PILOTS : 0);
  const body = Uint8Array.from([
    L2_MAGIC_0,
    L2_MAGIC_1,
    L2_VERSION,
    flags,
    ...u16(Math.max(1, Math.round(params.rows))),
    ...u16(Math.max(1, Math.round(params.cols))),
    ...u16(Math.max(1, Math.min(65535, Math.round(params.slotDurS * 1000)))),
    ...u16(Math.max(0, Math.min(65535, Math.round(params.numSlots)))),
    ...u16(800), // gain 0.08 * 10000
    Math.round(0.7 * 255), // knee
    255, // brightness
    255, // density
    ...u32((params.seed ?? 0x47574156) >>> 0), // 'GWAV'
    0, // trimCount
  ]);
  const sum = crc16(body);
  const out = new Uint8Array(L2_BYTES);
  out.set(body.subarray(0, L2_BYTES - 2));
  out[L2_BYTES - 2] = sum & 0xff;
  out[L2_BYTES - 1] = (sum >> 8) & 0xff;
  let s = (sum | 1) >>> 0;
  for (let i = body.length; i < L2_BYTES - 2; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = (s >>> 16) & 0xff;
  }
  return out;
}

export function buildPreamblePlane(l2Bytes: Uint8Array, P: number, C: number): Float32Array {
  const plane = new Float32Array(P * C);
  const guard = Math.max(2, Math.round(P * 0.04));
  const lo = guard;
  const hi = Math.max(lo + PREAMBLE_ROWS, P - guard);
  const span = hi - lo;
  const colStep = C / PREAMBLE_COLS;

  for (let r = 0; r < PREAMBLE_ROWS; r++) {
    const r0 = lo + Math.floor((r * span) / PREAMBLE_ROWS);
    const r1 = Math.max(r0 + 1, lo + Math.floor(((r + 1) * span) / PREAMBLE_ROWS));
    const row = Math.min(P - 2, Math.max(1, Math.floor((r0 + r1) * 0.5)));
    const off = row * C;
    for (let c = 0; c < PREAMBLE_COLS; c++) {
      const bitIdx = r * PREAMBLE_COLS + c;
      const byteVal = l2Bytes[bitIdx >> 3];
      const bit = (byteVal >> (7 - (bitIdx & 7))) & 1;
      if (!bit) continue;
      const c0 = Math.floor(c * colStep);
      const c1 = Math.max(c0 + 1, Math.min(C, Math.floor((c + 1) * colStep)));
      for (let cc = c0; cc < c1; cc++) plane[off + cc] = 1.0;
    }
  }

  /* Continuous fMin / fMax boundary pilot rails */
  if (P >= 8) {
    for (let c = 0; c < C; c++) {
      plane[c] = 0.85;
      plane[(P - 1) * C + c] = 0.85;
    }
  }
  return plane;
}

/* ---- Pagination & Code Formatting ---------------------------------------- */

export interface CartridgeSourceFile {
  path: string;
  content: string;
}

export interface CartridgePage {
  id: string;
  kind: "preamble" | "cover" | "code";
  path: string;
  page: number;
  totalPages: number;
  crc16: string;
  lines: string[];
  /** Optional 0..15 wavetable levels drawn on the cover card. */
  waveLevels?: number[];
}

export function sanitizeAsciiLine(raw: string): string {
  return String(raw ?? "")
    .replace(/\t/g, "  ")
    .replace(/\r/g, "")
    .replace(/[^\x20-\x7E]/g, "?");
}

export function wrapCodeLines(content: string, maxCols: number): string[] {
  const width = Math.max(16, maxCols);
  const rawLines = String(content ?? "").replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const raw of rawLines) {
    const clean = sanitizeAsciiLine(raw);
    if (clean.length <= width) {
      out.push(clean);
      continue;
    }
    let pos = 0;
    let first = true;
    while (pos < clean.length) {
      const limit = first ? width : width - 2;
      const slice = clean.slice(pos, pos + limit);
      out.push(first ? slice : `> ${slice}`);
      pos += limit;
      first = false;
    }
  }
  return out;
}

export function buildCartridgePages(input: {
  repoName: string;
  branch: string;
  headSha: string;
  snapshotAt: string;
  files: CartridgeSourceFile[];
  preset: CartridgePreset;
  waveLevels?: number[];
  includePreamble?: boolean;
}): CartridgePage[] {
  const { preset } = input;
  const sha7 = (input.headSha || "0000000").slice(0, 7);
  const dateStr = (input.snapshotAt || "").slice(0, 19).replace("T", " ");
  const pages: CartridgePage[] = [];

  /* Paginate every code file first so cover knows exact page count */
  const codePages: CartridgePage[] = [];
  const sortedFiles = [...input.files].sort((a, b) => a.path.localeCompare(b.path));
  for (const file of sortedFiles) {
    const wrapped = wrapCodeLines(file.content, preset.maxCols);
    const totalPages = Math.max(1, Math.ceil(wrapped.length / preset.maxBodyLines));
    for (let p = 0; p < totalPages; p++) {
      const chunk = wrapped.slice(p * preset.maxBodyLines, (p + 1) * preset.maxBodyLines);
      const bodyText = chunk.join("\n");
      const pageCrc = crc16Hex(`${file.path}#${p + 1}\n${bodyText}`);
      const pageTag = `[${p + 1}/${totalPages}]`;
      const rightTag = `${pageTag} ${pageCrc}`;
      const maxPathLen = Math.max(8, preset.maxCols - rightTag.length - 1);
      const pathDisp =
        file.path.length > maxPathLen
          ? `..${file.path.slice(file.path.length - maxPathLen + 2)}`
          : file.path;
      const header = `${pathDisp.padEnd(maxPathLen, " ")} ${rightTag}`;
      const rule = "-".repeat(preset.maxCols);
      codePages.push({
        id: `${file.path}#p${p + 1}`,
        kind: "code",
        path: file.path,
        page: p + 1,
        totalPages,
        crc16: pageCrc,
        lines: [header, rule, ...chunk],
      });
    }
  }

  if (input.includePreamble !== false) {
    pages.push({
      id: "slot-0-preamble",
      kind: "preamble",
      path: "ALLWAVE-L2-PREAMBLE",
      page: 1,
      totalPages: 1,
      crc16: "0000",
      lines: [],
    });
  }

  const coverLines = [
    `GITWAVE // ALLWAVE WAV CARTRIDGE`,
    "=".repeat(preset.maxCols),
    `REPO:   ${sanitizeAsciiLine(input.repoName)}`,
    `BRANCH: ${sanitizeAsciiLine(input.branch || "main")}  SHA: ${sha7}`,
    `DATE:   ${sanitizeAsciiLine(dateStr || "offline")}`,
    `MODE:   ${preset.id.toUpperCase()} (${preset.partials}p ${preset.fMinHz}-${preset.fMaxHz}Hz)`,
    `FILES:  ${sortedFiles.length}  PAGES: ${codePages.length}`,
  ];
  const coverCrc = crc16Hex(coverLines.join("\n"));
  pages.push({
    id: "slot-1-cover",
    kind: "cover",
    path: "COVER",
    page: 1,
    totalPages: 1,
    crc16: coverCrc,
    lines: coverLines,
    waveLevels: input.waveLevels,
  });

  pages.push(...codePages);
  return pages;
}

/* ---- Direct 1:1 Partial-Aligned Plane Rasterizer (Zero Resampling Blur) -- */

export interface RasterizedPlane {
  plane: Float32Array;
  P: number;
  C: number;
  durationS: number;
  fillRatio: number;
}

export function frameColumnCount(preset: CartridgePreset): number {
  const cellW = 5 * preset.scaleX + preset.gapX;
  return preset.padX * 2 + preset.maxCols * cellW;
}

export function rasterizePageToPlane(
  page: CartridgePage,
  preset: CartridgePreset,
  l2Header?: Uint8Array
): RasterizedPlane {
  const P = preset.partials;
  if (page.kind === "preamble") {
    const C = Math.max(64, Math.round(preset.colsPerSec * 1.0));
    const header =
      l2Header ??
      encodeAllWaveL2Header({
        rows: P,
        cols: frameColumnCount(preset),
        slotDurS: frameColumnCount(preset) / preset.colsPerSec,
        numSlots: 1,
      });
    const plane = buildPreamblePlane(header, P, C);
    return { plane, P, C, durationS: 1.0, fillRatio: 0.08 };
  }

  const C = frameColumnCount(preset);
  const plane = new Float32Array(P * C);
  const cellW = 5 * preset.scaleX + preset.gapX;
  const cellH = 7 * preset.scaleY + preset.gapY;
  let active = 0;

  for (let li = 0; li < page.lines.length; li++) {
    const topY = preset.padY + li * cellH;
    if (topY + 7 * preset.scaleY >= P - preset.padY) break;
    const line = page.lines[li];
    const lim = Math.min(line.length, preset.maxCols);
    for (let ci = 0; ci < lim; ci++) {
      const ch = line[ci];
      const glyph = FONT_5X7[ch] ?? FONT_5X7[" "];
      const baseX = preset.padX + ci * cellW;
      for (let gy = 0; gy < 7; gy++) {
        const rowBits = glyph[gy];
        for (let gx = 0; gx < 5; gx++) {
          if (rowBits[gx] !== "1") continue;
          for (let sy = 0; sy < preset.scaleY; sy++) {
            const tdY = topY + gy * preset.scaleY + sy;
            const p = P - 1 - tdY; // bottom-anchored: row 0 = fMinHz
            if (p < 0 || p >= P) continue;
            const rowOff = p * C;
            for (let sx = 0; sx < preset.scaleX; sx++) {
              const c = baseX + gx * preset.scaleX + sx;
              if (c >= 0 && c < C) {
                plane[rowOff + c] = 1.0;
                active += 1;
              }
            }
          }
        }
      }
    }
  }

  /* Cover card: draw crisp 2px GitWave wavetable silhouette in the lower frequency band */
  if (page.kind === "cover" && page.waveLevels && page.waveLevels.length >= 2) {
    const levels = page.waveLevels;
    const bandLo = preset.padY;
    const bandHi = Math.min(Math.floor(P * 0.34), Math.max(bandLo + 20, P - preset.padY - page.lines.length * cellH - 12));
    const usableC = C - preset.padX * 2;
    if (bandHi > bandLo + 8 && usableC > 16) {
      let prevP = -1;
      for (let x = 0; x < usableC; x++) {
        const u = (x / (usableC - 1)) * (levels.length - 1);
        const i0 = Math.floor(u);
        const i1 = Math.min(levels.length - 1, i0 + 1);
        const f = u - i0;
        const lv = (levels[i0] * (1 - f) + levels[i1] * f) / 15;
        const p = Math.round(bandLo + lv * (bandHi - bandLo));
        const col = preset.padX + x;
        const loP = prevP >= 0 ? Math.min(prevP, p) : p;
        const hiP = prevP >= 0 ? Math.max(prevP, p) : p;
        for (let py = loP; py <= hiP; py++) {
          for (let thick = 0; thick < 2; thick++) {
            const row = Math.min(P - 1, py + thick);
            plane[row * C + col] = 1.0;
            active += 1;
          }
        }
        prevP = p;
      }
    }
  }

  return {
    plane,
    P,
    C,
    durationS: C / preset.colsPerSec,
    fillRatio: active / Math.max(1, P * C),
  };
}

/* ---- Additive Synthesizer (Schroeder Phase, Phase-Continuous) ------------ */

export function buildLinearFreqGrid(P: number, fMinHz: number, fMaxHz: number): Float64Array {
  const freqs = new Float64Array(P);
  const step = P > 1 ? (fMaxHz - fMinHz) / (P - 1) : 0;
  for (let i = 0; i < P; i++) freqs[i] = fMinHz + i * step;
  return freqs;
}

export function synthesizePlaneSlot(
  raster: RasterizedPlane,
  freqsHz: Float64Array,
  sampleRate: number,
  slotGapMs = 12
): Float64Array {
  const { plane, P, C, durationS } = raster;
  const n = Math.max(1, Math.round(durationS * sampleRate));
  const out = new Float64Array(n);
  if (P <= 0 || C <= 0) return out;

  const colScale = C / n;
  const cMax = C - 1;

  for (let p = 0; p < P; p++) {
    const rowOff = p * C;
    let active = false;
    for (let c = 0; c < C; c++) {
      if (plane[rowOff + c] > 1e-4) {
        active = true;
        break;
      }
    }
    if (!active) continue;

    /* Schroeder minimum-crest phase law */
    const phase0 = (Math.PI * p * (p - 1)) / Math.max(1, P);
    const w = (2 * Math.PI * freqsHz[p]) / sampleRate;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    let u = Math.cos(phase0);
    let v = Math.sin(phase0);

    for (let i = 0; i < n; i++) {
      const cf = i * colScale;
      const c0 = cf | 0;
      const c1 = c0 < cMax ? c0 + 1 : cMax;
      const frac = cf - c0;
      const amp = plane[rowOff + c0] * (1 - frac) + plane[rowOff + c1] * frac;
      out[i] += amp * v;

      const nu = cw * u - sw * v;
      const nv = sw * u + cw * v;
      u = nu;
      v = nv;
      if ((i & 4095) === 4095) {
        const inv = 1.0 / Math.hypot(u, v);
        u *= inv;
        v *= inv;
      }
    }
  }

  /* Analytic RMS leveling per slot + raised-cosine boundary fade */
  let ss = 0;
  for (let i = 0; i < n; i++) ss += out[i] * out[i];
  const rms = Math.sqrt(ss / n);
  if (rms > 1e-9) {
    const targetRms = 0.22;
    const g = targetRms / rms;
    for (let i = 0; i < n; i++) out[i] *= g;
  }

  const fadeN = Math.floor(sampleRate * (slotGapMs / 1000));
  if (fadeN > 0 && fadeN * 2 < n) {
    for (let i = 0; i < fadeN; i++) {
      const ramp = 0.5 * (1 - Math.cos((Math.PI * i) / fadeN));
      out[i] *= ramp;
      out[n - 1 - i] *= ramp;
    }
  }
  return out;
}

/* ---- RIFF / WAVE + AQLX + GWAV Container --------------------------------- */

export interface AqlxAssetEntry {
  id: string;
  kind: "preamble" | "cover" | "code";
  path: string;
  page: number;
  totalPages: number;
  crc16: string;
  byteOffset: number;
  byteLength: number;
  startSec: number;
  durationSec: number;
}

export interface AqlxManifest {
  schema: "aqlx/1";
  generator: "gitwave";
  preset: CartridgePresetId;
  repoName: string;
  branch: string;
  headSha: string;
  sampleRate: number;
  bitDepth: 16 | 24;
  channels: 1;
  freqAxis: "linear";
  fMinHz: number;
  fMaxHz: number;
  partials: number;
  colsPerSec: number;
  totalDurationSec: number;
  assets: AqlxAssetEntry[];
}

function writeFourCC(u8: Uint8Array, offset: number, fourCC: string): void {
  for (let i = 0; i < 4; i++) u8[offset + i] = fourCC.charCodeAt(i) & 0x7f;
}

function makeRiffChunk(fourCC: string, payload: Uint8Array): Uint8Array {
  const pad = payload.length & 1;
  const chunk = new Uint8Array(8 + payload.length + pad);
  const dv = new DataView(chunk.buffer);
  writeFourCC(chunk, 0, fourCC);
  dv.setUint32(4, payload.length, true);
  chunk.set(payload, 8);
  return chunk;
}

export function encodeCartridgeWav(params: {
  slotAudio: Float64Array[];
  pages: CartridgePage[];
  preset: CartridgePreset;
  repoName: string;
  branch: string;
  headSha: string;
  gitwaveSnapshotJson?: string | null;
}): { wavBytes: Uint8Array; manifest: AqlxManifest } {
  const { slotAudio, pages, preset } = params;
  const sr = preset.sampleRate;
  const bitDepth = preset.bitDepth;
  const bytesPerSample = bitDepth === 24 ? 3 : 2;

  /* Peak-normalize across the full cartridge cleanly to -1 dBFS (0.89) */
  let totalSamples = 0;
  let peak = 0;
  for (const seg of slotAudio) {
    totalSamples += seg.length;
    for (let i = 0; i < seg.length; i++) {
      const a = Math.abs(seg[i]);
      if (a > peak) peak = a;
    }
  }
  const scale = peak > 1e-9 ? 0.89 / peak : 1.0;

  /* 12 bytes RIFF header + 24 bytes fmt chunk + 8 bytes data chunk header = 44 */
  const dataStartOffset = 44;
  const assets: AqlxAssetEntry[] = [];
  let sampleCursor = 0;
  for (let i = 0; i < slotAudio.length; i++) {
    const segLen = slotAudio[i].length;
    const p = pages[i];
    assets.push({
      id: p.id,
      kind: p.kind,
      path: p.path,
      page: p.page,
      totalPages: p.totalPages,
      crc16: p.crc16,
      byteOffset: dataStartOffset + sampleCursor * bytesPerSample,
      byteLength: segLen * bytesPerSample,
      startSec: Number((sampleCursor / sr).toFixed(4)),
      durationSec: Number((segLen / sr).toFixed(4)),
    });
    sampleCursor += segLen;
  }

  const manifest: AqlxManifest = {
    schema: "aqlx/1",
    generator: "gitwave",
    preset: preset.id,
    repoName: params.repoName,
    branch: params.branch,
    headSha: params.headSha,
    sampleRate: sr,
    bitDepth,
    channels: 1,
    freqAxis: "linear",
    fMinHz: preset.fMinHz,
    fMaxHz: preset.fMaxHz,
    partials: preset.partials,
    colsPerSec: preset.colsPerSec,
    totalDurationSec: Number((totalSamples / sr).toFixed(3)),
    assets,
  };

  const encoder = new TextEncoder();
  const aqlxChunk = makeRiffChunk("AQLX", encoder.encode(JSON.stringify(manifest)));
  const gwavChunk = params.gitwaveSnapshotJson
    ? makeRiffChunk("GWAV", encoder.encode(params.gitwaveSnapshotJson))
    : new Uint8Array(0);

  const dataBytes = totalSamples * bytesPerSample;
  const dataPad = dataBytes & 1;
  const totalBytes = 44 + dataBytes + dataPad + aqlxChunk.length + gwavChunk.length;
  const out = new Uint8Array(totalBytes);
  const dv = new DataView(out.buffer);

  writeFourCC(out, 0, "RIFF");
  dv.setUint32(4, totalBytes - 8, true);
  writeFourCC(out, 8, "WAVE");
  writeFourCC(out, 12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); // PCM
  dv.setUint16(22, 1, true); // mono
  dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * bytesPerSample, true);
  dv.setUint16(32, bytesPerSample, true);
  dv.setUint16(34, bitDepth, true);
  writeFourCC(out, 36, "data");
  dv.setUint32(40, dataBytes, true);

  let o = 44;
  if (bitDepth === 24) {
    for (const seg of slotAudio) {
      for (let i = 0; i < seg.length; i++, o += 3) {
        const s = Math.max(-8388608, Math.min(8388607, Math.round(seg[i] * scale * 8388607)));
        out[o] = s & 0xff;
        out[o + 1] = (s >> 8) & 0xff;
        out[o + 2] = (s >> 16) & 0xff;
      }
    }
  } else {
    for (const seg of slotAudio) {
      for (let i = 0; i < seg.length; i++, o += 2) {
        const s = Math.max(-32768, Math.min(32767, Math.round(seg[i] * scale * 32767)));
        dv.setInt16(o, s, true);
      }
    }
  }

  let tail = 44 + dataBytes + dataPad;
  out.set(aqlxChunk, tail);
  tail += aqlxChunk.length;
  if (gwavChunk.length) out.set(gwavChunk, tail);

  return { wavBytes: out, manifest };
}

/**
 * Parse embedded `AQLX` and `GWAV` RIFF chunks from a GitWave WAV cartridge.
 */
export function parseCartridgeRiff(bytes: Uint8Array): {
  validWav: boolean;
  aqlx: AqlxManifest | null;
  gitwaveJson: string | null;
} {
  if (!bytes || bytes.length < 12) return { validWav: false, aqlx: null, gitwaveJson: null };
  const readFourCC = (off: number) =>
    String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
  if (readFourCC(0) !== "RIFF" || readFourCC(8) !== "WAVE") {
    return { validWav: false, aqlx: null, gitwaveJson: null };
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  let aqlx: AqlxManifest | null = null;
  let gitwaveJson: string | null = null;

  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = readFourCC(pos);
    const size = dv.getUint32(pos + 4, true);
    const start = pos + 8;
    const end = Math.min(bytes.length, start + size);
    if (id === "AQLX") {
      try {
        aqlx = JSON.parse(decoder.decode(bytes.subarray(start, end))) as AqlxManifest;
      } catch {
        aqlx = null;
      }
    } else if (id === "GWAV") {
      gitwaveJson = decoder.decode(bytes.subarray(start, end));
    }
    pos = start + size + (size & 1);
  }
  return { validWav: true, aqlx, gitwaveJson };
}

export function estimateCartridgeSize(
  pages: CartridgePage[],
  preset: CartridgePreset
): { durationSec: number; bytes: number; mb: number } {
  const colsPerFrame = frameColumnCount(preset);
  let durationSec = 0;
  for (const p of pages) {
    durationSec += p.kind === "preamble" ? 1.0 : colsPerFrame / preset.colsPerSec;
  }
  const bytesPerSample = preset.bitDepth === 24 ? 3 : 2;
  const bytes = Math.round(durationSec * preset.sampleRate) * bytesPerSample + 4096;
  return {
    durationSec: Number(durationSec.toFixed(1)),
    bytes,
    mb: Number((bytes / (1024 * 1024)).toFixed(2)),
  };
}

/* ---- Tracklist Index (shared by Cover Jacket & File Jump UI) ------------- */

export interface CartridgeTrackEntry {
  path: string;
  kind: "preamble" | "cover" | "code";
  startFrame: number; // 0-based page index
  pageCount: number;
  startSec: number;
  durationSec: number;
}

export function buildCartridgeTracklist(
  pages: CartridgePage[],
  preset: CartridgePreset
): CartridgeTrackEntry[] {
  const frameDur = frameColumnCount(preset) / preset.colsPerSec;
  const tracks: CartridgeTrackEntry[] = [];
  let cursorSec = 0;

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const dur = p.kind === "preamble" ? 1.0 : frameDur;
    const prev = tracks[tracks.length - 1];
    if (prev && prev.kind === "code" && p.kind === "code" && prev.path === p.path) {
      prev.pageCount += 1;
      prev.durationSec = Number((prev.durationSec + dur).toFixed(2));
    } else {
      tracks.push({
        path: p.path,
        kind: p.kind,
        startFrame: i,
        pageCount: 1,
        startSec: Number(cursorSec.toFixed(2)),
        durationSec: Number(dur.toFixed(2)),
      });
    }
    cursorSec += dur;
  }
  return tracks;
}

export function formatTrackTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

/* ---- Pure PNG tEXt Chunk Codec (Quick-Reboot Cover Art Jacket) ----------- */

const PNG_SIG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function isPngBytes(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) return false;
  return true;
}

function makePngTextChunk(keyword: string, value: string): Uint8Array {
  const encoder = new TextEncoder();
  const keyBytes = encoder.encode(keyword.slice(0, 79));
  const valBytes = encoder.encode(value);
  const dataLen = keyBytes.length + 1 + valBytes.length;
  const chunk = new Uint8Array(12 + dataLen);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, dataLen, false); // big-endian
  chunk[4] = 0x74; // 't'
  chunk[5] = 0x45; // 'E'
  chunk[6] = 0x58; // 'X'
  chunk[7] = 0x74; // 't'
  chunk.set(keyBytes, 8);
  chunk[8 + keyBytes.length] = 0; // null separator
  chunk.set(valBytes, 8 + keyBytes.length + 1);
  const sum = crc32(chunk, 4, 8 + dataLen);
  dv.setUint32(8 + dataLen, sum, false);
  return chunk;
}

/**
 * Insert standard lossless PNG `tEXt` chunks cleanly right before `IEND`.
 * Ordinary image viewers ignore them; GitWave reads `GWAV` for 0.1s reboot.
 */
export function injectPngTextChunks(
  pngBytes: Uint8Array,
  entries: Record<string, string>
): Uint8Array {
  if (!isPngBytes(pngBytes)) throw new Error("not a valid PNG file");
  const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let iendPos = -1;
  let pos = 8;
  while (pos + 12 <= pngBytes.length) {
    const len = dv.getUint32(pos, false);
    const type = String.fromCharCode(
      pngBytes[pos + 4],
      pngBytes[pos + 5],
      pngBytes[pos + 6],
      pngBytes[pos + 7]
    );
    if (type === "IEND") {
      iendPos = pos;
      break;
    }
    pos += 12 + len;
  }
  if (iendPos < 0) throw new Error("PNG missing IEND chunk");

  const extraChunks = Object.entries(entries)
    .filter(([k, v]) => k.length > 0 && typeof v === "string")
    .map(([k, v]) => makePngTextChunk(k, v));
  const extraLen = extraChunks.reduce((acc, c) => acc + c.length, 0);

  const out = new Uint8Array(pngBytes.length + extraLen);
  out.set(pngBytes.subarray(0, iendPos), 0);
  let cursor = iendPos;
  for (const c of extraChunks) {
    out.set(c, cursor);
    cursor += c.length;
  }
  out.set(pngBytes.subarray(iendPos), cursor);
  return out;
}

export function extractPngTextChunks(pngBytes: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPngBytes(pngBytes)) return out;
  const dv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  const decoder = new TextDecoder();
  let pos = 8;
  while (pos + 12 <= pngBytes.length) {
    const len = dv.getUint32(pos, false);
    const type = String.fromCharCode(
      pngBytes[pos + 4],
      pngBytes[pos + 5],
      pngBytes[pos + 6],
      pngBytes[pos + 7]
    );
    const dataStart = pos + 8;
    const dataEnd = Math.min(pngBytes.length - 4, dataStart + len);
    if (type === "tEXt") {
      let sep = -1;
      for (let i = dataStart; i < dataEnd; i++) {
        if (pngBytes[i] === 0) {
          sep = i;
          break;
        }
      }
      if (sep > dataStart) {
        const key = decoder.decode(pngBytes.subarray(dataStart, sep));
        const val = decoder.decode(pngBytes.subarray(sep + 1, dataEnd));
        out[key] = val;
      }
    }
    if (type === "IEND") break;
    pos += 12 + len;
  }
  return out;
}

/* ---- GWFS Embedded Source File Bundle (PNG Cover Quick-Replication) ------ */

export interface CartridgeFileBundle {
  schema: "gwfs/1";
  repoName: string;
  branch: string;
  headSha: string;
  crc16: string;
  files: CartridgeSourceFile[];
}

export function sanitizeBundleRelPath(raw: string): string | null {
  const clean = String(raw ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .trim();
  if (
    !clean ||
    clean.includes("..") ||
    clean.includes(":") ||
    clean === ".git" ||
    clean.startsWith(".git/") ||
    clean.includes("/.git/")
  ) {
    return null;
  }
  return clean;
}

export function encodeCartridgeFileBundle(params: {
  repoName: string;
  branch: string;
  headSha: string;
  files: CartridgeSourceFile[];
}): CartridgeFileBundle {
  const cleanFiles: CartridgeSourceFile[] = [];
  for (const f of params.files) {
    const safePath = sanitizeBundleRelPath(f.path);
    if (!safePath) continue;
    cleanFiles.push({ path: safePath, content: String(f.content ?? "") });
  }
  cleanFiles.sort((a, b) => a.path.localeCompare(b.path));
  const digestSeed = cleanFiles.map((f) => `${f.path}\0${f.content}`).join("\0");
  return {
    schema: "gwfs/1",
    repoName: String(params.repoName || "repo").slice(0, 80),
    branch: String(params.branch || "main").slice(0, 80),
    headSha: String(params.headSha || "").slice(0, 40),
    crc16: crc16Hex(digestSeed),
    files: cleanFiles,
  };
}

export function parseCartridgeFileBundle(rawJson: string): CartridgeFileBundle | null {
  try {
    const obj = JSON.parse(rawJson);
    if (!obj || obj.schema !== "gwfs/1" || !Array.isArray(obj.files)) return null;
    const files: CartridgeSourceFile[] = [];
    for (const item of obj.files) {
      if (!item || typeof item.path !== "string" || typeof item.content !== "string") continue;
      const safePath = sanitizeBundleRelPath(item.path);
      if (!safePath) continue;
      files.push({ path: safePath, content: item.content });
    }
    const digestSeed = files.map((f) => `${f.path}\0${f.content}`).join("\0");
    const actualCrc = crc16Hex(digestSeed);
    if (typeof obj.crc16 === "string" && obj.crc16 && obj.crc16 !== actualCrc) {
      return null;
    }
    return {
      schema: "gwfs/1",
      repoName: String(obj.repoName || "repo"),
      branch: String(obj.branch || "main"),
      headSha: String(obj.headSha || ""),
      crc16: actualCrc,
      files,
    };
  } catch {
    return null;
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * Compress UTF-8 text via native CompressionStream("gzip") when available,
 * falling back cleanly to plain JSON ("raw:") when unavailable.
 */
export async function compressTextPayload(text: string): Promise<string> {
  if (typeof CompressionStream === "function") {
    try {
      const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
      const buf = new Uint8Array(await new Response(stream).arrayBuffer());
      return `gz:${bytesToBase64(buf)}`;
    } catch {
      /* fall back to raw */
    }
  }
  return `raw:${text}`;
}

export async function decompressTextPayload(encoded: string): Promise<string> {
  if (encoded.startsWith("gz:") && typeof DecompressionStream === "function") {
    const bytes = base64ToBytes(encoded.slice(3));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).text();
  }
  if (encoded.startsWith("raw:")) return encoded.slice(4);
  return encoded;
}

/* ---- Deterministic Paired Export Filenames (.png & .wav) ----------------- */

export function slugFilenamePart(raw: string, fallback = "gitwave"): string {
  const s = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || fallback;
}

export function fileStemPart(filePath: string): string {
  const base = String(filePath || "").split(/[\\/]/).pop() || "";
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return slugFilenamePart(stem, "file");
}

/**
 * Build a deterministic, chronologically sortable, record+sleeve paired
 * filename: `{repo}-{YYYY-MM-DD}-{sha7}-{subject}.{ext}`.
 *
 * Examples:
 *   - repo scope:    `thankyouglobe-2026-12-30-ed3c513-archive.png` / `.wav`
 *   - file scope:    `thankyouglobe-2026-12-30-ed3c513-readme.png`  / `.wav`
 *   - history scope: `thankyouglobe-2026-12-30-ed3c513-history.png` / `.wav`
 */
export function buildCartridgeFilename(params: {
  repoName?: string;
  snapshotAt?: string;
  headSha?: string;
  scope: "repo" | "file" | "history";
  filePath?: string | null;
  ext: "png" | "wav";
}): string {
  const repoSlug = slugFilenamePart(params.repoName || "gitwave", "gitwave");
  const dateMatch = String(params.snapshotAt || "").match(/^(\d{4}-\d{2}-\d{2})/);
  const datePart = dateMatch ? dateMatch[1] : "";
  const shaClean = String(params.headSha || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-f0-9]/g, "")
    .slice(0, 7);
  const subject =
    params.scope === "file" && params.filePath
      ? fileStemPart(params.filePath)
      : params.scope === "history"
        ? "history"
        : "archive";

  const parts = [repoSlug];
  if (datePart) parts.push(datePart);
  if (shaClean) parts.push(shaClean);
  parts.push(subject);
  return `${parts.join("-")}.${params.ext}`;
}
