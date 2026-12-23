/**
 * mermaid.ts — pure, zero-dependency Mermaid diagram parser, deterministic
 * layout engine, and accessible plain-English summarizer for GitWave.
 *
 * Supports the core diagram types used in architecture docs & agent workflows:
 *   - flowchart / graph (TD, TB, LR, RL, BT) with shapes, edge styles, subgraphs
 *   - sequenceDiagram with participants/actors, messages, self-calls, and notes
 *   - stateDiagram / stateDiagram-v2 with [*] start/end states and transitions
 *
 * Strictly DOM-free and clock-free so the same parsed graph feeds:
 *   1. Theme-token SVG rendering (zero innerHTML, zero ad-hoc hex)
 *   2. Screen-reader plain-English structural summaries & outline lists
 *   3. Agent Bridge document inspection
 */

export type MermaidKind = "flowchart" | "sequence" | "state" | "unsupported";
export type FlowDirection = "TD" | "LR" | "RL" | "BT";
export type NodeShape = "rect" | "round" | "stadium" | "diamond" | "circle" | "subroutine" | "start" | "end";
export type DiagramTone = "ok" | "review" | "open" | "agent" | "dim";

export interface MermaidPoint {
  x: number;
  y: number;
}

export interface MermaidNode {
  id: string;
  label: string;
  shape: NodeShape;
  x: number;
  y: number;
  w: number;
  h: number;
  tone: DiagramTone;
}

export interface MermaidEdge {
  from: string;
  to: string;
  label: string;
  dashed: boolean;
  thick: boolean;
  arrow: boolean;
  points: MermaidPoint[];
  labelPos: MermaidPoint | null;
}

export interface MermaidGroup {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: "subgraph" | "note";
}

export interface MermaidLifeline {
  id: string;
  label: string;
  x: number;
  topY: number;
  bottomY: number;
  w: number;
  h: number;
  isActor: boolean;
}

export interface MermaidDiagram {
  kind: MermaidKind;
  direction: FlowDirection;
  width: number;
  height: number;
  nodes: MermaidNode[];
  edges: MermaidEdge[];
  groups: MermaidGroup[];
  lifelines: MermaidLifeline[];
  summary: string;
  outlineLines: string[];
  raw: string;
  unsupportedType?: string;
}

const MAX_NODES = 80;
const MAX_EDGES = 160;

function stripQuotes(raw: string): string {
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).replace(/\\"/g, '"').replace(/<br\s*\/?>/gi, " / ");
  }
  return t.replace(/<br\s*\/?>/gi, " / ");
}

function estimateNodeSize(label: string, shape: NodeShape): { w: number; h: number } {
  if (shape === "start" || shape === "end") return { w: 26, h: 26 };
  const text = label.trim() || "node";
  const maxLine = Math.max(...text.split(/\s*\/\s*/).map((s) => s.length), 4);
  const lines = Math.min(3, Math.max(1, text.split(/\s*\/\s*/).length));
  const baseW = Math.max(88, Math.min(230, maxLine * 7.6 + 30));
  const baseH = Math.max(38, lines * 18 + 20);
  if (shape === "diamond") {
    return { w: Math.min(240, baseW + 34), h: Math.max(54, baseH + 18) };
  }
  if (shape === "circle") {
    const d = Math.max(52, Math.min(118, Math.max(baseW * 0.72, baseH + 14)));
    return { w: d, h: d };
  }
  return { w: baseW, h: baseH };
}

interface RawNode {
  id: string;
  label: string;
  shape: NodeShape;
  tone: DiagramTone;
  subgraph?: string;
}

interface RawEdge {
  from: string;
  to: string;
  label: string;
  dashed: boolean;
  thick: boolean;
  arrow: boolean;
}

function parseNodeToken(token: string): { id: string; label?: string; shape?: NodeShape } | null {
  const s = token.trim();
  if (!s) return null;

  /* Match id + shape bracket: id([..]), id[[..]], id((..)), id[(..)], id[..], id(..), id{..} */
  const patterns: Array<[RegExp, NodeShape]> = [
    [/^([A-Za-z0-9_.-]+)\(\[([\s\S]+)\]\)$/, "stadium"],
    [/^([A-Za-z0-9_.-]+)\[\[([\s\S]+)\]\]$/, "subroutine"],
    [/^([A-Za-z0-9_.-]+)\(\(([\s\S]+)\)\)$/, "circle"],
    [/^([A-Za-z0-9_.-]+)\[\(([\s\S]+)\)\]$/, "round"],
    [/^([A-Za-z0-9_.-]+)\[([\s\S]+)\]$/, "rect"],
    [/^([A-Za-z0-9_.-]+)\(([\s\S]+)\)$/, "round"],
    [/^([A-Za-z0-9_.-]+)\{([\s\S]+)\}$/, "diamond"],
  ];

  for (const [re, shape] of patterns) {
    const m = s.match(re);
    if (m) {
      return { id: m[1], label: stripQuotes(m[2]), shape };
    }
  }

  const bare = s.match(/^([A-Za-z0-9_.-]+)$/);
  if (bare) {
    return { id: bare[1] };
  }
  return null;
}

/** Split a flowchart line on top-level arrows while preserving arrow style and label. */
interface EdgeConnector {
  label: string;
  dashed: boolean;
  thick: boolean;
  arrow: boolean;
}

const CONNECTOR_RE =
  /(?:--+\s+([^-\n]+?)\s+-->|-\.\s+([^.\n]+?)\s+\.->|==+\s+([^=\n]+?)\s+==>|-->\|([^|]+)\||-\.->\|([^|]+)\||==>\|([^|]+)\||---\|([^|]+)\||-\.->|==>|-->|---|-\.-|===)/g;

function splitFlowChain(line: string): { tokens: string[]; connectors: EdgeConnector[] } {
  const tokens: string[] = [];
  const connectors: EdgeConnector[] = [];

  /* Avoid matching connectors inside quoted labels or brackets */
  let depth = 0;
  let inQuote = false;
  let quoteChar = "";
  const protectedRanges: Array<[number, number]> = [];
  let rangeStart = -1;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch === quoteChar && line[i - 1] !== "\\") inQuote = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = true;
      quoteChar = ch;
      continue;
    }
    if (ch === "[" || ch === "(" || ch === "{") {
      if (depth === 0) rangeStart = i;
      depth += 1;
    } else if (ch === "]" || ch === ")" || ch === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && rangeStart >= 0) {
        protectedRanges.push([rangeStart, i + 1]);
        rangeStart = -1;
      }
    }
  }

  const isProtected = (pos: number): boolean =>
    protectedRanges.some(([a, b]) => pos >= a && pos < b);

  CONNECTOR_RE.lastIndex = 0;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = CONNECTOR_RE.exec(line)) !== null) {
    if (isProtected(m.index)) continue;
    const before = line.slice(last, m.index).trim();
    if (!before) continue;
    tokens.push(before);
    const raw = m[0];
    const label = stripQuotes(m[1] || m[2] || m[3] || m[4] || m[5] || m[6] || m[7] || "");
    const dashed = raw.includes("-.");
    const thick = raw.includes("==");
    const arrow = raw.includes(">");
    connectors.push({ label, dashed, thick, arrow });
    last = CONNECTOR_RE.lastIndex;
  }

  const tail = line.slice(last).trim();
  if (tail) tokens.push(tail);
  return { tokens, connectors };
}

function layoutGraph(
  kind: "flowchart" | "state",
  direction: FlowDirection,
  rawNodes: Map<string, RawNode>,
  rawEdges: RawEdge[],
  subgraphMeta: Map<string, { label: string; memberIds: string[] }>,
  raw: string
): MermaidDiagram {
  const nodeList = [...rawNodes.values()].slice(0, MAX_NODES);
  const nodeIds = new Set(nodeList.map((n) => n.id));
  const edges = rawEdges.filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to)).slice(0, MAX_EDGES);

  /* Build adjacency for deterministic topological layering */
  const outMap = new Map<string, string[]>();
  const inDeg = new Map<string, number>();
  for (const n of nodeList) {
    outMap.set(n.id, []);
    inDeg.set(n.id, 0);
  }
  for (const e of edges) {
    if (e.from === e.to) continue;
    outMap.get(e.from)?.push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }

  /* Assign rank via Kahn / relaxed longest-path with cycle guard */
  const rank = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodeList) {
    if ((inDeg.get(n.id) ?? 0) === 0) {
      rank.set(n.id, 0);
      queue.push(n.id);
    }
  }
  if (!queue.length && nodeList.length) {
    rank.set(nodeList[0].id, 0);
    queue.push(nodeList[0].id);
  }

  const visitedCount = new Map<string, number>();
  while (queue.length) {
    const cur = queue.shift()!;
    const curRank = rank.get(cur) ?? 0;
    for (const nxt of outMap.get(cur) ?? []) {
      const visits = (visitedCount.get(nxt) ?? 0) + 1;
      if (visits > nodeList.length + 2) continue;
      visitedCount.set(nxt, visits);
      const prev = rank.get(nxt);
      if (prev === undefined || curRank + 1 > prev) {
        rank.set(nxt, Math.min(nodeList.length, curRank + 1));
        queue.push(nxt);
      }
    }
  }

  for (const n of nodeList) {
    if (!rank.has(n.id)) rank.set(n.id, 0);
  }

  /* Group nodes by rank */
  const layers = new Map<number, RawNode[]>();
  let maxRank = 0;
  for (const n of nodeList) {
    const r = rank.get(n.id) ?? 0;
    maxRank = Math.max(maxRank, r);
    const arr = layers.get(r) ?? [];
    arr.push(n);
    layers.set(r, arr);
  }

  const horizontal = direction === "LR" || direction === "RL";
  const reversed = direction === "RL" || direction === "BT";

  /* Measure each node */
  const sizes = new Map<string, { w: number; h: number }>();
  for (const n of nodeList) {
    sizes.set(n.id, estimateNodeSize(n.label, n.shape));
  }

  const PAD = 34;
  const MAIN_GAP = horizontal ? 64 : 52;
  const CROSS_GAP = horizontal ? 26 : 30;

  const layerIndices: number[] = [];
  for (let r = 0; r <= maxRank; r++) {
    if (layers.has(r)) layerIndices.push(r);
  }
  if (reversed) layerIndices.reverse();

  /* Compute main-axis extent and cross-axis extent per layer */
  const layerDepths: number[] = [];
  const layerSpans: number[] = [];
  for (const r of layerIndices) {
    const items = layers.get(r) ?? [];
    let depth = 0;
    let span = 0;
    items.forEach((n, idx) => {
      const sz = sizes.get(n.id)!;
      depth = Math.max(depth, horizontal ? sz.w : sz.h);
      span += (horizontal ? sz.h : sz.w) + (idx > 0 ? CROSS_GAP : 0);
    });
    layerDepths.push(depth);
    layerSpans.push(span);
  }

  const maxSpan = Math.max(180, ...layerSpans);
  const nodes: MermaidNode[] = [];
  const nodeById = new Map<string, MermaidNode>();

  let cursorMain = PAD;
  layerIndices.forEach((r, li) => {
    const items = layers.get(r) ?? [];
    const depth = layerDepths[li];
    const span = layerSpans[li];
    let cursorCross = PAD + (maxSpan - span) / 2;

    for (const n of items) {
      const sz = sizes.get(n.id)!;
      const x = horizontal
        ? cursorMain + (depth - sz.w) / 2
        : cursorCross;
      const y = horizontal
        ? cursorCross
        : cursorMain + (depth - sz.h) / 2;
      const placed: MermaidNode = {
        id: n.id,
        label: n.label,
        shape: n.shape,
        x: Math.round(x),
        y: Math.round(y),
        w: Math.round(sz.w),
        h: Math.round(sz.h),
        tone: n.tone,
      };
      nodes.push(placed);
      nodeById.set(placed.id, placed);
      cursorCross += (horizontal ? sz.h : sz.w) + CROSS_GAP;
    }
    cursorMain += depth + MAIN_GAP;
  });

  /* Compute subgraph bounding boxes */
  const groups: MermaidGroup[] = [];
  for (const [sgId, sg] of subgraphMeta) {
    const members = sg.memberIds
      .map((id) => nodeById.get(id))
      .filter((n): n is MermaidNode => Boolean(n));
    if (!members.length) continue;
    const minX = Math.min(...members.map((m) => m.x)) - 14;
    const minY = Math.min(...members.map((m) => m.y)) - 26;
    const maxX = Math.max(...members.map((m) => m.x + m.w)) + 14;
    const maxY = Math.max(...members.map((m) => m.y + m.h)) + 14;
    groups.push({
      id: sgId,
      label: sg.label,
      x: Math.round(minX),
      y: Math.round(minY),
      w: Math.round(maxX - minX),
      h: Math.round(maxY - minY),
      kind: "subgraph",
    });
  }

  /* Route edges cleanly between node anchors */
  const placedEdges: MermaidEdge[] = [];
  for (const e of edges) {
    const a = nodeById.get(e.from);
    const b = nodeById.get(e.to);
    if (!a || !b) continue;

    if (a.id === b.id) {
      /* Self-loop */
      const x1 = a.x + a.w;
      const y1 = a.y + a.h * 0.35;
      const x2 = a.x + a.w;
      const y2 = a.y + a.h * 0.72;
      const pts: MermaidPoint[] = [
        { x: x1, y: y1 },
        { x: x1 + 30, y: y1 - 12 },
        { x: x2 + 30, y: y2 + 12 },
        { x: x2, y: y2 },
      ];
      placedEdges.push({
        from: e.from,
        to: e.to,
        label: e.label,
        dashed: e.dashed,
        thick: e.thick,
        arrow: e.arrow,
        points: pts,
        labelPos: e.label ? { x: x1 + 34, y: (y1 + y2) / 2 } : null,
      });
      continue;
    }

    const acx = a.x + a.w / 2;
    const acy = a.y + a.h / 2;
    const bcx = b.x + b.w / 2;
    const bcy = b.y + b.h / 2;

    let p1: MermaidPoint;
    let p2: MermaidPoint;
    let c1: MermaidPoint;
    let c2: MermaidPoint;

    if (horizontal) {
      const forward = bcx >= acx;
      p1 = { x: forward ? a.x + a.w : a.x, y: acy };
      p2 = { x: forward ? b.x : b.x + b.w, y: bcy };
      const dx = Math.max(26, Math.abs(p2.x - p1.x) * 0.45);
      c1 = { x: p1.x + (forward ? dx : -dx), y: p1.y };
      c2 = { x: p2.x + (forward ? -dx : dx), y: p2.y };
    } else {
      const forward = bcy >= acy;
      p1 = { x: acx, y: forward ? a.y + a.h : a.y };
      p2 = { x: bcx, y: forward ? b.y : b.y + b.h };
      const dy = Math.max(24, Math.abs(p2.y - p1.y) * 0.45);
      c1 = { x: p1.x, y: p1.y + (forward ? dy : -dy) };
      c2 = { x: p2.x, y: p2.y + (forward ? -dy : dy) };
    }

    const mid = {
      x: Math.round((p1.x + c1.x + c2.x + p2.x) / 4),
      y: Math.round((p1.y + c1.y + c2.y + p2.y) / 4),
    };

    placedEdges.push({
      from: e.from,
      to: e.to,
      label: e.label,
      dashed: e.dashed,
      thick: e.thick,
      arrow: e.arrow,
      points: [p1, c1, c2, p2],
      labelPos: e.label ? mid : null,
    });
  }

  /* Shift everything cleanly into positive bounds with margin */
  const allX = [
    ...nodes.flatMap((n) => [n.x, n.x + n.w]),
    ...groups.flatMap((g) => [g.x, g.x + g.w]),
    ...placedEdges.flatMap((e) => e.points.map((p) => p.x)),
  ];
  const allY = [
    ...nodes.flatMap((n) => [n.y, n.y + n.h]),
    ...groups.flatMap((g) => [g.y, g.y + g.h]),
    ...placedEdges.flatMap((e) => e.points.map((p) => p.y)),
  ];

  const minX = allX.length ? Math.min(...allX) : 0;
  const minY = allY.length ? Math.min(...allY) : 0;
  const shiftX = minX < 20 ? 20 - minX : 0;
  const shiftY = minY < 20 ? 20 - minY : 0;

  if (shiftX || shiftY) {
    for (const n of nodes) {
      n.x += shiftX;
      n.y += shiftY;
    }
    for (const g of groups) {
      g.x += shiftX;
      g.y += shiftY;
    }
    for (const e of placedEdges) {
      for (const p of e.points) {
        p.x += shiftX;
        p.y += shiftY;
      }
      if (e.labelPos) {
        e.labelPos.x += shiftX;
        e.labelPos.y += shiftY;
      }
    }
  }

  const maxX = allX.length ? Math.max(...allX) + shiftX : 280;
  const maxY = allY.length ? Math.max(...allY) + shiftY : 120;
  const width = Math.max(280, Math.round(maxX + 28));
  const height = Math.max(120, Math.round(maxY + 28));

  const dirLabel =
    direction === "LR"
      ? "left to right"
      : direction === "RL"
        ? "right to left"
        : direction === "BT"
          ? "bottom to top"
          : "top to bottom";
  const kindTitle = kind === "state" ? "State diagram" : `Flowchart diagram (${dirLabel})`;
  const summary = `${kindTitle}: ${nodes.length} ${nodes.length === 1 ? "node" : "nodes"} and ${placedEdges.length} ${placedEdges.length === 1 ? "connection" : "connections"}.`;

  const outlineLines: string[] = [];
  for (const e of placedEdges.slice(0, 40)) {
    const fn = nodeById.get(e.from)?.label ?? e.from;
    const tn = nodeById.get(e.to)?.label ?? e.to;
    outlineLines.push(e.label ? `${fn} → ${tn} (${e.label})` : `${fn} → ${tn}`);
  }
  if (!outlineLines.length) {
    for (const n of nodes.slice(0, 40)) {
      outlineLines.push(n.label);
    }
  }

  return {
    kind,
    direction,
    width,
    height,
    nodes,
    edges: placedEdges,
    groups,
    lifelines: [],
    summary,
    outlineLines,
    raw,
  };
}

function parseFlowchart(lines: string[], headerLine: string, raw: string): MermaidDiagram {
  const dirMatch = headerLine.match(/\b(TD|TB|LR|RL|BT)\b/i);
  const rawDir = (dirMatch?.[1] || "TD").toUpperCase();
  const direction: FlowDirection =
    rawDir === "LR" || rawDir === "RL" || rawDir === "BT" ? rawDir : "TD";

  const nodes = new Map<string, RawNode>();
  const edges: RawEdge[] = [];
  const subgraphStack: string[] = [];
  const subgraphMeta = new Map<string, { label: string; memberIds: string[] }>();

  const ensureNode = (spec: { id: string; label?: string; shape?: NodeShape }): string => {
    const existing = nodes.get(spec.id);
    const activeSg = subgraphStack[subgraphStack.length - 1];
    if (existing) {
      if (spec.label && existing.label === existing.id) existing.label = spec.label;
      if (spec.shape && existing.shape === "rect") existing.shape = spec.shape;
    } else {
      const shape = spec.shape ?? "rect";
      const tone: DiagramTone =
        shape === "diamond" ? "open" : shape === "stadium" || shape === "circle" ? "ok" : "review";
      nodes.set(spec.id, {
        id: spec.id,
        label: spec.label ?? spec.id,
        shape,
        tone,
        subgraph: activeSg,
      });
    }
    if (activeSg) {
      const sg = subgraphMeta.get(activeSg);
      if (sg && !sg.memberIds.includes(spec.id)) sg.memberIds.push(spec.id);
    }
    return spec.id;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim().replace(/;$/, "").trim();
    if (!trimmed || trimmed.startsWith("%%")) continue;
    if (/^(style|classDef|class|click|linkStyle|direction)\b/i.test(trimmed)) continue;

    if (/^subgraph\b/i.test(trimmed)) {
      const rest = trimmed.replace(/^subgraph\s+/i, "").trim();
      const bracketed = rest.match(/^([A-Za-z0-9_.-]+)\s*\[(.+)\]$/);
      const sgId = bracketed ? bracketed[1] : `sg_${subgraphMeta.size + 1}`;
      const sgLabel = bracketed ? stripQuotes(bracketed[2]) : stripQuotes(rest || sgId);
      subgraphMeta.set(sgId, { label: sgLabel, memberIds: [] });
      subgraphStack.push(sgId);
      continue;
    }
    if (/^end$/i.test(trimmed)) {
      subgraphStack.pop();
      continue;
    }

    const { tokens, connectors } = splitFlowChain(trimmed);
    if (connectors.length > 0 && tokens.length === connectors.length + 1) {
      for (let i = 0; i < connectors.length; i++) {
        const leftParts = tokens[i].split("&").map((s) => s.trim()).filter(Boolean);
        const rightParts = tokens[i + 1].split("&").map((s) => s.trim()).filter(Boolean);
        const conn = connectors[i];
        for (const lp of leftParts) {
          const ln = parseNodeToken(lp);
          if (!ln) continue;
          const fromId = ensureNode(ln);
          for (const rp of rightParts) {
            const rn = parseNodeToken(rp);
            if (!rn) continue;
            const toId = ensureNode(rn);
            edges.push({
              from: fromId,
              to: toId,
              label: conn.label,
              dashed: conn.dashed,
              thick: conn.thick,
              arrow: conn.arrow,
            });
          }
        }
      }
      continue;
    }

    const single = parseNodeToken(trimmed);
    if (single) ensureNode(single);
  }

  return layoutGraph("flowchart", direction, nodes, edges, subgraphMeta, raw);
}

function parseStateDiagram(lines: string[], raw: string): MermaidDiagram {
  const nodes = new Map<string, RawNode>();
  const edges: RawEdge[] = [];
  let direction: FlowDirection = "TD";
  let startCount = 0;
  let endCount = 0;

  const ensureState = (token: string, role: "from" | "to"): string => {
    const clean = token.trim();
    if (clean === "[*]") {
      if (role === "from") {
        const id = startCount === 0 ? "__start" : `__start_${startCount}`;
        startCount += 1;
        if (!nodes.has(id)) {
          nodes.set(id, { id, label: "Start", shape: "start", tone: "ok" });
        }
        return id;
      }
      const id = endCount === 0 ? "__end" : `__end_${endCount}`;
      endCount += 1;
      if (!nodes.has(id)) {
        nodes.set(id, { id, label: "End", shape: "end", tone: "open" });
      }
      return id;
    }
    if (!nodes.has(clean)) {
      nodes.set(clean, { id: clean, label: clean, shape: "round", tone: "review" });
    }
    return clean;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("%%")) continue;
    const dirM = trimmed.match(/^direction\s+(LR|RL|TD|TB|BT)$/i);
    if (dirM) {
      const d = dirM[1].toUpperCase();
      direction = d === "LR" || d === "RL" || d === "BT" ? d : "TD";
      continue;
    }
    const aliasM = trimmed.match(/^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/i);
    if (aliasM) {
      nodes.set(aliasM[2], { id: aliasM[2], label: aliasM[1], shape: "round", tone: "review" });
      continue;
    }
    const transM = trimmed.match(/^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.+))?$/);
    if (transM) {
      const fromId = ensureState(transM[1], "from");
      const toId = ensureState(transM[2], "to");
      edges.push({
        from: fromId,
        to: toId,
        label: transM[3] ? transM[3].trim() : "",
        dashed: false,
        thick: false,
        arrow: true,
      });
      continue;
    }
    const descM = trimmed.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/);
    if (descM && !/^(note|state|classDef|class)\b/i.test(descM[1])) {
      const id = descM[1];
      const existing = nodes.get(id);
      if (existing) existing.label = `${id} / ${descM[2].trim()}`;
      else nodes.set(id, { id, label: `${id} / ${descM[2].trim()}`, shape: "round", tone: "review" });
    }
  }

  return layoutGraph("state", direction, nodes, edges, new Map(), raw);
}

function parseSequenceDiagram(lines: string[], raw: string): MermaidDiagram {
  const participants: Array<{ id: string; label: string; isActor: boolean }> = [];
  const participantMap = new Map<string, { id: string; label: string; isActor: boolean }>();

  const ensureParticipant = (id: string, label?: string, isActor = false) => {
    const clean = id.trim();
    if (!clean) return;
    const existing = participantMap.get(clean);
    if (existing) {
      if (label) existing.label = label;
      if (isActor) existing.isActor = true;
    } else {
      const item = { id: clean, label: label || clean, isActor };
      participantMap.set(clean, item);
      participants.push(item);
    }
  };

  interface SeqStep {
    kind: "msg" | "note";
    from: string;
    to: string;
    label: string;
    dashed: boolean;
    arrow: boolean;
  }
  const steps: SeqStep[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("%%")) continue;
    if (/^(autonumber|activate|deactivate|loop|alt|else|opt|par|and|end|rect)\b/i.test(trimmed)) {
      continue;
    }

    const partM = trimmed.match(/^(participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i);
    if (partM) {
      ensureParticipant(partM[2], partM[3] ? stripQuotes(partM[3]) : undefined, partM[1].toLowerCase() === "actor");
      continue;
    }

    const noteM = trimmed.match(/^Note\s+(?:right of|left of|over)\s+([A-Za-z0-9_.,\s-]+)\s*:\s*(.+)$/i);
    if (noteM) {
      const targets = noteM[1].split(",").map((s) => s.trim()).filter(Boolean);
      for (const t of targets) ensureParticipant(t);
      if (targets.length) {
        steps.push({
          kind: "note",
          from: targets[0],
          to: targets[targets.length - 1],
          label: stripQuotes(noteM[2]),
          dashed: false,
          arrow: false,
        });
      }
      continue;
    }

    const msgM = trimmed.match(/^([A-Za-z0-9_.]+(?:-[A-Za-z0-9_.]+)*)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*([A-Za-z0-9_.]+(?:-[A-Za-z0-9_.]+)*)\s*:\s*(.*)$/);
    if (msgM) {
      const from = msgM[1];
      const op = msgM[2];
      const to = msgM[3];
      const label = stripQuotes(msgM[4] || "");
      ensureParticipant(from);
      ensureParticipant(to);
      steps.push({
        kind: "msg",
        from,
        to,
        label,
        dashed: op.startsWith("--"),
        arrow: !op.endsWith("x"),
      });
    }
  }

  const COL_W = 152;
  const HEADER_H = 38;
  const PAD_X = 36;
  const PAD_Y = 22;
  const ROW_H = 44;

  const lifelines: MermaidLifeline[] = [];
  const xById = new Map<string, number>();
  const bodyHeight = Math.max(1, steps.length) * ROW_H + 26;
  const topY = PAD_Y + HEADER_H;
  const bottomY = topY + bodyHeight;

  participants.forEach((p, idx) => {
    const cx = PAD_X + idx * COL_W + 64;
    const w = Math.max(96, Math.min(138, p.label.length * 7.4 + 24));
    xById.set(p.id, cx);
    lifelines.push({
      id: p.id,
      label: p.label,
      x: cx,
      topY,
      bottomY,
      w: Math.round(w),
      h: HEADER_H,
      isActor: p.isActor,
    });
  });

  const edges: MermaidEdge[] = [];
  const groups: MermaidGroup[] = [];
  const outlineLines: string[] = [];

  steps.forEach((st, idx) => {
    const y = topY + 26 + idx * ROW_H;
    const fx = xById.get(st.from) ?? PAD_X + 64;
    const tx = xById.get(st.to) ?? fx;
    const fromLabel = participantMap.get(st.from)?.label ?? st.from;
    const toLabel = participantMap.get(st.to)?.label ?? st.to;

    if (st.kind === "note") {
      const minX = Math.min(fx, tx);
      const maxX = Math.max(fx, tx);
      const w = Math.max(120, maxX - minX + 60);
      groups.push({
        id: `note_${idx}`,
        label: st.label,
        x: Math.round((minX + maxX) / 2 - w / 2),
        y: Math.round(y - 14),
        w: Math.round(w),
        h: 28,
        kind: "note",
      });
      outlineLines.push(`Note on ${fromLabel}: ${st.label}`);
      return;
    }

    if (st.from === st.to) {
      edges.push({
        from: st.from,
        to: st.to,
        label: st.label,
        dashed: st.dashed,
        thick: false,
        arrow: st.arrow,
        points: [
          { x: fx, y: y - 6 },
          { x: fx + 44, y: y - 6 },
          { x: fx + 44, y: y + 12 },
          { x: fx, y: y + 12 },
        ],
        labelPos: { x: fx + 50, y: y + 3 },
      });
      outlineLines.push(`${fromLabel} (self): ${st.label || "step"}`);
    } else {
      edges.push({
        from: st.from,
        to: st.to,
        label: st.label,
        dashed: st.dashed,
        thick: false,
        arrow: st.arrow,
        points: [
          { x: fx, y },
          { x: tx, y },
        ],
        labelPos: { x: Math.round((fx + tx) / 2), y: y - 10 },
      });
      outlineLines.push(`${fromLabel} → ${toLabel}: ${st.label || "message"}`);
    }
  });

  const width = Math.max(320, PAD_X * 2 + Math.max(1, participants.length) * COL_W);
  const height = Math.max(160, bottomY + 24);
  const msgCount = steps.filter((s) => s.kind === "msg").length;
  const summary = `Sequence diagram: ${participants.length} ${participants.length === 1 ? "participant" : "participants"} and ${msgCount} ${msgCount === 1 ? "message" : "messages"}.`;

  return {
    kind: "sequence",
    direction: "LR",
    width,
    height,
    nodes: [],
    edges,
    groups,
    lifelines,
    summary,
    outlineLines,
    raw,
  };
}

/** Parse a fenced Mermaid code string into a deterministic diagram model. */
export function parseMermaid(source: string): MermaidDiagram {
  const raw = String(source || "").replace(/\r\n/g, "\n").trim();
  const allLines = raw.split("\n");

  /* Find first non-empty, non-comment header line */
  let headerIdx = 0;
  while (
    headerIdx < allLines.length &&
    (!allLines[headerIdx].trim() || allLines[headerIdx].trim().startsWith("%%"))
  ) {
    headerIdx += 1;
  }

  const header = (allLines[headerIdx] || "").trim();
  const body = allLines.slice(headerIdx + 1);

  if (/^(flowchart|graph)\b/i.test(header)) {
    return parseFlowchart(body, header, raw);
  }
  if (/^sequenceDiagram\b/i.test(header)) {
    return parseSequenceDiagram(body, raw);
  }
  if (/^stateDiagram(?:-v2)?\b/i.test(header)) {
    return parseStateDiagram(body, raw);
  }

  const detected = header.split(/\s+/)[0] || "diagram";
  return {
    kind: "unsupported",
    direction: "TD",
    width: 0,
    height: 0,
    nodes: [],
    edges: [],
    groups: [],
    lifelines: [],
    summary: `Mermaid ${detected} diagram source (${allLines.length} lines).`,
    outlineLines: allLines.slice(0, 20),
    raw,
    unsupportedType: detected,
  };
}
