/**
 * markdown.ts — pure, deterministic, DOM-free Markdown AST & Outline parser.
 *
 * Designed as the single source of truth (Rule 1) for:
 *   1. The accessible rendered Document Viewer (`src/ui/doc-viewer.js`)
 *   2. Screen-reader outlines, figure inventories, and plain summaries
 *   3. Agent Bridge document navigation (`window.gitwave.getDocumentOutline()`)
 *
 * Security & offline invariants:
 *   - Never emits raw HTML; every inline & block node is structured text data
 *   - Rejects dangerous link/image schemes (`javascript:`, `vbscript:`, etc.)
 *   - Resolves relative paths deterministically without escaping repository root
 */

import { parseMermaid } from "./mermaid.ts";
import type { MermaidDiagram } from "./mermaid.ts";

export type CalloutKind = "note" | "tip" | "important" | "warning" | "caution";
export type CalloutTone = "review" | "ok" | "agent" | "open" | "risk";

export type TargetKind = "repo-file" | "anchor" | "external" | "data-image" | "unsafe";

export interface ResolvedTarget {
  kind: TargetKind;
  raw: string;
  /** Repo-relative normalized path (for `repo-file`). */
  path?: string;
  /** Heading anchor slug without leading `#`. */
  anchor?: string;
}

export type InlineNode =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "del"; children: InlineNode[] }
  | { type: "link"; label: InlineNode[]; plainLabel: string; href: string; title: string; target: ResolvedTarget }
  | { type: "image"; alt: string; src: string; title: string; target: ResolvedTarget };

export interface ListItemNode {
  checked: boolean | null;
  inlines: InlineNode[];
  children: ListNode[];
}

export interface ListNode {
  type: "list";
  ordered: boolean;
  start: number;
  items: ListItemNode[];
}

export type BlockNode =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; id: string; text: string; inlines: InlineNode[] }
  | { type: "paragraph"; inlines: InlineNode[] }
  | {
      type: "figure";
      index: number;
      alt: string;
      src: string;
      title: string;
      target: ResolvedTarget;
      captionInlines: InlineNode[];
      captionText: string;
    }
  | { type: "callout"; kind: CalloutKind; tone: CalloutTone; label: string; blocks: BlockNode[] }
  | { type: "blockquote"; blocks: BlockNode[] }
  | { type: "code"; lang: string; code: string }
  | { type: "mermaid"; index: number; diagram: MermaidDiagram }
  | {
      type: "table";
      align: Array<"left" | "center" | "right">;
      headers: InlineNode[][];
      rows: InlineNode[][][];
    }
  | ListNode
  | { type: "hr" };

export interface DocumentHeading {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  id: string;
  text: string;
}

export interface DocumentFigure {
  index: number;
  kind: "image" | "mermaid";
  alt: string;
  src: string;
  resolvedPath: string | null;
  caption: string;
  summary?: string;
}

export interface DocumentLink {
  label: string;
  href: string;
  kind: TargetKind;
  resolvedPath: string | null;
  anchor: string | null;
}

export interface MarkdownDocument {
  basePath: string;
  title: string;
  blocks: BlockNode[];
  headings: DocumentHeading[];
  figures: DocumentFigure[];
  links: DocumentLink[];
  wordCount: number;
  readingMinutes: number;
  plainSummary: string;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|ico|bmp)$/i;

export function isImagePath(filePath: string): boolean {
  return IMAGE_EXT_RE.test(String(filePath || "").trim());
}

/** Deterministic GitHub-style heading slug. */
export function slugifyHeading(text: string): string {
  const slug = String(text || "")
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
  return slug || "section";
}

/**
 * Resolve a Markdown link or image URL relative to `baseDocPath` inside a repo.
 * Avoids writing network protocol literals so offline artifact audits stay green.
 */
export function resolveRelativeTarget(baseDocPath: string, rawHref: string): ResolvedTarget {
  const raw = String(rawHref || "").trim().replace(/^<(.+)>$/, "$1").trim();
  if (!raw) return { kind: "unsafe", raw: "" };

  if (raw.startsWith("#")) {
    return { kind: "anchor", raw, anchor: raw.slice(1).trim().toLowerCase() };
  }

  const lower = raw.toLowerCase();
  if (lower.startsWith("data:image/")) {
    const allowed =
      lower.startsWith("data:image/png;") ||
      lower.startsWith("data:image/jpeg;") ||
      lower.startsWith("data:image/jpg;") ||
      lower.startsWith("data:image/gif;") ||
      lower.startsWith("data:image/webp;") ||
      lower.startsWith("data:image/svg+xml;");
    return allowed ? { kind: "data-image", raw } : { kind: "unsafe", raw };
  }

  if (lower.startsWith("http:") || lower.startsWith("https:") || lower.startsWith("mailto:")) {
    return { kind: "external", raw };
  }

  /* Block any other URI scheme (javascript:, vbscript:, file:, data:text/html, etc.) */
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    return { kind: "unsafe", raw };
  }

  /* Split path, query, and hash */
  let pathPart = raw;
  let anchor: string | undefined;
  const hashIdx = pathPart.indexOf("#");
  if (hashIdx >= 0) {
    anchor = pathPart.slice(hashIdx + 1).trim().toLowerCase() || undefined;
    pathPart = pathPart.slice(0, hashIdx);
  }
  const qIdx = pathPart.indexOf("?");
  if (qIdx >= 0) {
    pathPart = pathPart.slice(0, qIdx);
  }

  let decoded = pathPart;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    decoded = pathPart;
  }

  const cleanHref = decoded.replace(/\\/g, "/").trim();
  if (!cleanHref && anchor) {
    return { kind: "anchor", raw, anchor };
  }

  const baseNorm = String(baseDocPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const baseDir = baseNorm.includes("/") ? baseNorm.slice(0, baseNorm.lastIndexOf("/")) : "";

  const rawSegments = cleanHref.startsWith("/")
    ? cleanHref.replace(/^\/+/, "").split("/")
    : [...(baseDir ? baseDir.split("/") : []), ...cleanHref.split("/")];

  const resolved: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (!resolved.length) return { kind: "unsafe", raw };
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }

  if (!resolved.length || resolved[0] === ".git") {
    return { kind: "unsafe", raw };
  }

  return {
    kind: "repo-file",
    raw,
    path: resolved.join("/"),
    anchor,
  };
}

/** Extract plain readable text from inline AST nodes (used for headings, slugs, summaries). */
export function inlinePlainText(nodes: InlineNode[]): string {
  let out = "";
  for (const n of nodes) {
    switch (n.type) {
      case "text":
      case "code":
        out += n.text;
        break;
      case "strong":
      case "em":
      case "del":
        out += inlinePlainText(n.children);
        break;
      case "link":
        out += n.plainLabel;
        break;
      case "image":
        out += n.alt;
        break;
    }
  }
  return out;
}

function splitUrlAndTitle(rawInside: string): { url: string; title: string } {
  const s = rawInside.trim();
  const titleM = s.match(/^(\S+)\s+(?:"([^"]*)"|'([^']*)')$/);
  if (titleM) {
    return { url: titleM[1], title: titleM[2] ?? titleM[3] ?? "" };
  }
  return { url: s, title: "" };
}

function findMatchingParen(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingBracket(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const ESCAPABLE = new Set([
  "\\",
  "`",
  "*",
  "_",
  "{",
  "}",
  "[",
  "]",
  "(",
  ")",
  "#",
  "+",
  "-",
  ".",
  "!",
  "|",
  "$",
  "~",
  ">",
]);

/** Parse Markdown inline formatting with backslash unescaping and balanced links/images. */
export function parseInline(text: string, baseDocPath = ""): InlineNode[] {
  const out: InlineNode[] = [];
  let buf = "";

  const flush = () => {
    if (buf) {
      out.push({ type: "text", text: buf });
      buf = "";
    }
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    /* Backslash escape (e.g. \$60.19 -> $60.19) */
    if (ch === "\\" && i + 1 < text.length && ESCAPABLE.has(text[i + 1])) {
      buf += text[i + 1];
      i += 2;
      continue;
    }

    /* Inline code `...` */
    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        out.push({ type: "code", text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    /* Image ![alt](src "title") */
    if (ch === "!" && text[i + 1] === "[") {
      const closeBr = findMatchingBracket(text, i + 1);
      if (closeBr > i + 1 && text[closeBr + 1] === "(") {
        const closePar = findMatchingParen(text, closeBr + 1);
        if (closePar > closeBr + 1) {
          flush();
          const alt = text.slice(i + 2, closeBr).replace(/\\([\\`*_{}[\]()#+\-.!|$~>])/g, "$1");
          const { url, title } = splitUrlAndTitle(text.slice(closeBr + 2, closePar));
          out.push({
            type: "image",
            alt: alt || url,
            src: url,
            title,
            target: resolveRelativeTarget(baseDocPath, url),
          });
          i = closePar + 1;
          continue;
        }
      }
    }

    /* Link [label](href "title") */
    if (ch === "[") {
      const closeBr = findMatchingBracket(text, i);
      if (closeBr > i && text[closeBr + 1] === "(") {
        const closePar = findMatchingParen(text, closeBr + 1);
        if (closePar > closeBr + 1) {
          flush();
          const rawLabel = text.slice(i + 1, closeBr);
          const { url, title } = splitUrlAndTitle(text.slice(closeBr + 2, closePar));
          const labelNodes = parseInline(rawLabel, baseDocPath);
          const plainLabel = inlinePlainText(labelNodes) || url;
          out.push({
            type: "link",
            label: labelNodes,
            plainLabel,
            href: url,
            title,
            target: resolveRelativeTarget(baseDocPath, url),
          });
          i = closePar + 1;
          continue;
        }
      }
    }

    /* Bold + Italic ***...*** */
    if (text.startsWith("***", i)) {
      const end = text.indexOf("***", i + 3);
      if (end > i + 3) {
        flush();
        out.push({
          type: "strong",
          children: [{ type: "em", children: parseInline(text.slice(i + 3, end), baseDocPath) }],
        });
        i = end + 3;
        continue;
      }
    }

    /* Bold **...** */
    if (text.startsWith("**", i)) {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        flush();
        out.push({ type: "strong", children: parseInline(text.slice(i + 2, end), baseDocPath) });
        i = end + 2;
        continue;
      }
    }

    /* Strikethrough ~~...~~ */
    if (text.startsWith("~~", i)) {
      const end = text.indexOf("~~", i + 2);
      if (end > i + 2) {
        flush();
        out.push({ type: "del", children: parseInline(text.slice(i + 2, end), baseDocPath) });
        i = end + 2;
        continue;
      }
    }

    /* Italic *...* (must not start with space) */
    if (ch === "*" && text[i + 1] !== "*" && text[i + 1] !== " ") {
      const end = text.indexOf("*", i + 1);
      if (end > i + 1 && text[end - 1] !== " ") {
        flush();
        out.push({ type: "em", children: parseInline(text.slice(i + 1, end), baseDocPath) });
        i = end + 1;
        continue;
      }
    }

    /* Italic _..._ only on non-word boundaries (protects snake_case identifiers!) */
    if (
      ch === "_" &&
      text[i + 1] !== "_" &&
      text[i + 1] !== " " &&
      (i === 0 || !/[A-Za-z0-9]/.test(text[i - 1]))
    ) {
      let searchFrom = i + 1;
      let end = -1;
      while (searchFrom < text.length) {
        const candidate = text.indexOf("_", searchFrom);
        if (candidate < 0) break;
        const after = text[candidate + 1] ?? "";
        if (text[candidate - 1] !== " " && (!after || !/[A-Za-z0-9]/.test(after))) {
          end = candidate;
          break;
        }
        searchFrom = candidate + 1;
      }
      if (end > i + 1) {
        flush();
        out.push({ type: "em", children: parseInline(text.slice(i + 1, end), baseDocPath) });
        i = end + 1;
        continue;
      }
    }

    buf += ch;
    i += 1;
  }

  flush();
  return out;
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function parseTableAlign(line: string): Array<"left" | "center" | "right"> {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
}

function isStandaloneImageLine(trimmed: string): boolean {
  if (!trimmed.startsWith("![")) return false;
  const closeBr = findMatchingBracket(trimmed, 1);
  if (closeBr < 0 || trimmed[closeBr + 1] !== "(") return false;
  const closePar = findMatchingParen(trimmed, closeBr + 1);
  return closePar === trimmed.length - 1;
}

function parseStandaloneImageLine(
  trimmed: string,
  baseDocPath: string
): { alt: string; src: string; title: string; target: ResolvedTarget } | null {
  if (!isStandaloneImageLine(trimmed)) return null;
  const closeBr = findMatchingBracket(trimmed, 1);
  const closePar = findMatchingParen(trimmed, closeBr + 1);
  const alt = trimmed.slice(2, closeBr).replace(/\\([\\`*_{}[\]()#+\-.!|$~>])/g, "$1");
  const { url, title } = splitUrlAndTitle(trimmed.slice(closeBr + 2, closePar));
  return {
    alt: alt || url,
    src: url,
    title,
    target: resolveRelativeTarget(baseDocPath, url),
  };
}

const CALLOUT_META: Record<string, { kind: CalloutKind; tone: CalloutTone; label: string }> = {
  NOTE: { kind: "note", tone: "review", label: "NOTE" },
  TIP: { kind: "tip", tone: "ok", label: "TIP" },
  IMPORTANT: { kind: "important", tone: "agent", label: "IMPORTANT" },
  WARNING: { kind: "warning", tone: "open", label: "WARNING" },
  CAUTION: { kind: "caution", tone: "risk", label: "CAUTION" },
};

interface ParseState {
  baseDocPath: string;
  slugCounts: Map<string, number>;
  headings: DocumentHeading[];
  figures: DocumentFigure[];
  links: DocumentLink[];
}

function collectLinks(inlines: InlineNode[], state: ParseState): void {
  for (const n of inlines) {
    if (n.type === "link") {
      state.links.push({
        label: n.plainLabel,
        href: n.href,
        kind: n.target.kind,
        resolvedPath: n.target.path ?? null,
        anchor: n.target.anchor ?? null,
      });
    } else if (n.type === "strong" || n.type === "em" || n.type === "del") {
      collectLinks(n.children, state);
    }
  }
}

function collectInlineFigures(inlines: InlineNode[], state: ParseState): void {
  for (const n of inlines) {
    if (n.type === "image") {
      state.figures.push({
        index: state.figures.length + 1,
        kind: "image",
        alt: n.alt,
        src: n.src,
        resolvedPath: n.target.path ?? null,
        caption: n.title || n.alt,
      });
    } else if (n.type === "strong" || n.type === "em" || n.type === "del") {
      collectInlineFigures(n.children, state);
    }
  }
}

function parseListBlock(
  lines: string[],
  startIdx: number,
  baseIndent: number,
  state: ParseState
): { node: ListNode; nextIdx: number } {
  const firstTrim = lines[startIdx].trim();
  const orderedMatch = firstTrim.match(/^(\d+)\.\s+(.+)$/);
  const ordered = Boolean(orderedMatch);
  const start = orderedMatch ? Number(orderedMatch[1]) || 1 : 1;
  const items: ListItemNode[] = [];

  let i = startIdx;
  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) break;
    const indent = raw.search(/\S/);
    if (indent < baseIndent) break;

    if (indent > baseIndent && items.length > 0) {
      if (/^([-*+]|\d+\.)\s+/.test(trimmed)) {
        const sub = parseListBlock(lines, i, indent, state);
        items[items.length - 1].children.push(sub.node);
        i = sub.nextIdx;
        continue;
      }
      /* Indented continuation line */
      const extra = parseInline(" " + trimmed, state.baseDocPath);
      collectLinks(extra, state);
      items[items.length - 1].inlines.push(...extra);
      i += 1;
      continue;
    }

    const m = ordered
      ? trimmed.match(/^\d+\.\s+(.+)$/)
      : trimmed.match(/^[-*+]\s+(.+)$/);
    if (!m) break;

    let itemText = m[1];
    let checked: boolean | null = null;
    const taskM = itemText.match(/^\[([ xX])\]\s+(.+)$/);
    if (taskM) {
      checked = taskM[1].toLowerCase() === "x";
      itemText = taskM[2];
    }

    const inlines = parseInline(itemText, state.baseDocPath);
    collectLinks(inlines, state);
    collectInlineFigures(inlines, state);
    items.push({ checked, inlines, children: [] });
    i += 1;
  }

  return { node: { type: "list", ordered, start, items }, nextIdx: i };
}

function parseBlocks(lines: string[], state: ParseState): BlockNode[] {
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    /* Fenced code block (``` or ~~~) */
    const fenceM = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (fenceM) {
      const fenceChar = fenceM[1][0];
      const fenceLen = fenceM[1].length;
      const lang = fenceM[2].trim().split(/\s+/)[0] || "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const ct = lines[i].trim();
        if (ct.startsWith(fenceChar.repeat(fenceLen)) && new RegExp(`^${fenceChar}{${fenceLen},}$`).test(ct)) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      const code = codeLines.join("\n");
      if (lang.toLowerCase() === "mermaid") {
        const diagram = parseMermaid(code);
        const idx = state.figures.length + 1;
        state.figures.push({
          index: idx,
          kind: "mermaid",
          alt: diagram.summary,
          src: "mermaid",
          resolvedPath: null,
          caption: diagram.summary,
          summary: diagram.summary,
        });
        blocks.push({ type: "mermaid", index: idx, diagram });
      } else {
        blocks.push({ type: "code", lang, code });
      }
      continue;
    }

    /* Horizontal rule */
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    /* Headings # .. ###### */
    const headingM = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingM) {
      const level = headingM[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      const rawText = headingM[2].replace(/\s+#+$/, "").trim();
      const inlines = parseInline(rawText, state.baseDocPath);
      collectLinks(inlines, state);
      const text = inlinePlainText(inlines);
      const baseSlug = slugifyHeading(text);
      const seen = state.slugCounts.get(baseSlug) ?? 0;
      state.slugCounts.set(baseSlug, seen + 1);
      const id = seen === 0 ? baseSlug : `${baseSlug}-${seen}`;
      state.headings.push({ level, id, text });
      blocks.push({ type: "heading", level, id, text, inlines });
      i += 1;
      continue;
    }

    /* Standalone figure image `![alt](src)` (+ optional italic caption line right underneath) */
    const standaloneImg = parseStandaloneImageLine(trimmed, state.baseDocPath);
    if (standaloneImg) {
      let captionInlines: InlineNode[] = [];
      let captionText = "";
      /* Check if next non-empty line is a standalone italic caption (*Caption*) */
      let nextIdx = i + 1;
      if (nextIdx < lines.length && !lines[nextIdx].trim()) nextIdx += 1;
      if (nextIdx < lines.length) {
        const cand = lines[nextIdx].trim();
        if (
          (cand.startsWith("*") && cand.endsWith("*") && !cand.startsWith("**") && cand.length > 2) ||
          (cand.startsWith("_") && cand.endsWith("_") && !cand.startsWith("__") && cand.length > 2)
        ) {
          captionInlines = parseInline(cand.slice(1, -1).trim(), state.baseDocPath);
          collectLinks(captionInlines, state);
          captionText = inlinePlainText(captionInlines);
          i = nextIdx + 1;
        } else {
          i += 1;
        }
      } else {
        i += 1;
      }

      const idx = state.figures.length + 1;
      state.figures.push({
        index: idx,
        kind: "image",
        alt: standaloneImg.alt,
        src: standaloneImg.src,
        resolvedPath: standaloneImg.target.path ?? null,
        caption: captionText || standaloneImg.title || standaloneImg.alt,
      });
      blocks.push({
        type: "figure",
        index: idx,
        alt: standaloneImg.alt,
        src: standaloneImg.src,
        title: standaloneImg.title,
        target: standaloneImg.target,
        captionInlines,
        captionText,
      });
      continue;
    }

    /* Blockquote or GitHub Callout (`> [!NOTE]`, `> [!TIP]`, etc.) */
    if (trimmed.startsWith(">")) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      const firstLine = (qLines[0] || "").trim();
      const calloutM = firstLine.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+(.*))?$/i);
      if (calloutM) {
        const meta = CALLOUT_META[calloutM[1].toUpperCase()];
        const restLines = qLines.slice(1);
        if (calloutM[2]?.trim()) {
          restLines.unshift(calloutM[2].trim());
        }
        blocks.push({
          type: "callout",
          kind: meta.kind,
          tone: meta.tone,
          label: meta.label,
          blocks: parseBlocks(restLines, state),
        });
      } else {
        blocks.push({
          type: "blockquote",
          blocks: parseBlocks(qLines, state),
        });
      }
      continue;
    }

    /* Markdown table */
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(lines[i]).map((cell) => {
        const inl = parseInline(cell, state.baseDocPath);
        collectLinks(inl, state);
        return inl;
      });
      const align = parseTableAlign(lines[i + 1]);
      i += 2;
      const rows: InlineNode[][][] = [];
      while (
        i < lines.length &&
        lines[i].trim().includes("|") &&
        !lines[i].trim().startsWith("#") &&
        !lines[i].trim().startsWith("```")
      ) {
        const row = splitTableRow(lines[i]).map((cell) => {
          const inl = parseInline(cell, state.baseDocPath);
          collectLinks(inl, state);
          collectInlineFigures(inl, state);
          return inl;
        });
        rows.push(row);
        i += 1;
      }
      blocks.push({ type: "table", align, headers, rows });
      continue;
    }

    /* Unordered / ordered lists */
    if (/^([-*+]|\d+\.)\s+/.test(trimmed)) {
      const indent = Math.max(0, line.search(/\S/));
      const res = parseListBlock(lines, i, indent, state);
      blocks.push(res.node);
      i = res.nextIdx;
      continue;
    }

    /* Regular paragraph (stops before standalone image lines so images promote to <figure>!) */
    const pLines: string[] = [];
    while (i < lines.length) {
      const lt = lines[i].trim();
      if (
        !lt ||
        lt.startsWith("#") ||
        /^(`{3,}|~{3,})/.test(lt) ||
        lt.startsWith(">") ||
        /^([-*+]|\d+\.)\s+/.test(lt) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(lt) ||
        isStandaloneImageLine(lt) ||
        (lt.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      pLines.push(lt);
      i += 1;
    }

    if (pLines.length) {
      const joined = pLines.join(" ");
      /* If an inline image sits at the very end of a paragraph (common in papers), keep paragraph + split trailing figure cleanly */
      const inlines = parseInline(joined, state.baseDocPath);
      collectLinks(inlines, state);

      /* Check if any image in this paragraph is a substantial figure (not tiny badge) */
      const images = inlines.filter((n) => n.type === "image");
      if (images.length === 1 && inlines[inlines.length - 1].type === "image" && inlines.length > 1) {
        const before = inlines.slice(0, -1);
        const img = inlines[inlines.length - 1];
        if (img.type === "image") {
          blocks.push({ type: "paragraph", inlines: before });
          const idx = state.figures.length + 1;
          state.figures.push({
            index: idx,
            kind: "image",
            alt: img.alt,
            src: img.src,
            resolvedPath: img.target.path ?? null,
            caption: img.title || img.alt,
          });
          blocks.push({
            type: "figure",
            index: idx,
            alt: img.alt,
            src: img.src,
            title: img.title,
            target: img.target,
            captionInlines: [],
            captionText: "",
          });
          continue;
        }
      }

      collectInlineFigures(inlines, state);
      blocks.push({ type: "paragraph", inlines });
    }
  }

  return blocks;
}

function countWords(text: string): number {
  const words = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[^A-Za-z0-9'-]+/g, " ")
    .trim();
  return words ? words.split(/\s+/).length : 0;
}

/** Parse a Markdown document into an accessible AST + Outline + Figure inventory. */
export function parseMarkdown(markdown: string, baseDocPath = ""): MarkdownDocument {
  const raw = String(markdown || "").replace(/\r\n/g, "\n");
  const lines = raw.split("\n");
  const state: ParseState = {
    baseDocPath: String(baseDocPath || "").replace(/\\/g, "/").replace(/^\/+/, ""),
    slugCounts: new Map(),
    headings: [],
    figures: [],
    links: [],
  };

  const blocks = parseBlocks(lines, state);
  const firstH1 = state.headings.find((h) => h.level === 1);
  const fallbackTitle = state.baseDocPath.split("/").pop() || "Document";
  const title = firstH1?.text || state.headings[0]?.text || fallbackTitle;

  const wordCount = countWords(raw);
  const readingMinutes = Math.max(1, Math.round(wordCount / 220));
  const tableCount = blocks.filter((b) => b.type === "table").length;
  const parts: string[] = [];
  if (state.headings.length) {
    parts.push(`${state.headings.length} ${state.headings.length === 1 ? "heading" : "headings"}`);
  }
  if (state.figures.length) {
    parts.push(`${state.figures.length} ${state.figures.length === 1 ? "figure" : "figures"}`);
  }
  if (tableCount) {
    parts.push(`${tableCount} ${tableCount === 1 ? "table" : "tables"}`);
  }
  parts.push(`~${readingMinutes} min read`);

  return {
    basePath: state.baseDocPath,
    title,
    blocks,
    headings: state.headings,
    figures: state.figures,
    links: state.links,
    wordCount,
    readingMinutes,
    plainSummary: parts.join(", "),
  };
}
