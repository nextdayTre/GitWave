/**
 * doc-viewer.js — dedicated, accessible, zero-dependency Document & Media Viewer
 * for GitWave.
 *
 * Strictly obeys Rules 1, 4, 5, 7:
 *   - Uses `src/core/markdown.ts` and `src/core/mermaid.ts` as single source of truth
 *   - ZERO `innerHTML` (every HTML & SVG node built via createElement / createElementNS)
 *   - ZERO ad-hoc hex colors (all SVG & UI styling uses CSS theme tokens)
 *   - ZERO network calls or external URLs (local images resolve via Desktop IPC or
 *     localhost companion bridge, degrading gracefully offline)
 */

import { ctx } from "../app.ts";
import { isImagePath, parseMarkdown } from "../core/markdown.ts";
import { speakPlain } from "../audio/engine.js";
import { el } from "./dom.js";
import { announce, copyText } from "./status.ts";

function svgNs() {
  return document.querySelector("svg")?.namespaceURI || "";
}

let lightboxEl = null;
let lightboxReturnFocus = null;
let imageZoom1to1 = false;
let imageBackdropGrid = false;

function svgEl(tag, attrs = {}, text = "") {
  const ns = svgNs();
  const node = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (text) node.textContent = text;
  return node;
}

/** Build a stable cache key scoped to the active repository or standalone folder. */
export function assetCacheKey(relPath, standaloneDir = "") {
  const scope = standaloneDir
    ? `standalone:${standaloneDir.toLowerCase()}`
    : `repo:${(ctx.liveSync?.repoPath || ctx.doc?.repo.id || "demo").toLowerCase()}`;
  return `${scope}::${String(relPath || "").replace(/\\/g, "/")}`;
}

/** Request a local image asset through the active live/desktop bridge (cached). */
export function requestLocalAsset(relPath, standaloneDir = "") {
  const clean = String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const key = assetCacheKey(clean, standaloneDir);
  const existing = ctx.docAssetCache.get(key);
  if (existing) return existing;

  if (!ctx.onLiveAction) {
    return { key, path: clean, error: "offline" };
  }

  const pending = { key, path: clean, loading: true };
  ctx.docAssetCache.set(key, pending);
  ctx.onLiveAction({
    method: "readAsset",
    params: {
      key,
      path: clean,
      standaloneDir: standaloneDir || undefined,
    },
  });
  return pending;
}

/** Apply an incoming resolved local image asset to cache and live DOM figures in-place. */
export function receiveResolvedAsset(payload) {
  if (!payload || typeof payload.path !== "string") return;
  const key = payload.key || assetCacheKey(payload.path, payload.standaloneDir || "");
  let entry;
  if (payload.error || !payload.dataBase64 || !payload.mime) {
    entry = {
      key,
      path: payload.path,
      loading: false,
      error: payload.error || "image unavailable",
    };
  } else {
    entry = {
      key,
      path: payload.path,
      loading: false,
      mime: payload.mime,
      sizeBytes: payload.sizeBytes ?? 0,
      dataUrl: `data:${payload.mime};base64,${payload.dataBase64}`,
    };
  }
  ctx.docAssetCache.set(key, entry);

  /* Hydrate any matching figure placeholders already mounted in the DOM without losing scroll */
  const slots = document.querySelectorAll(`[data-gw-asset-key="${CSS.escape(key)}"]`);
  for (const slot of slots) {
    hydrateFigureSlot(slot, entry);
  }
}

/* ---- Accessible Image Lightbox ------------------------------------------- */

export function isLightboxOpen() {
  return Boolean(lightboxEl && lightboxEl.isConnected);
}

export function closeLightbox() {
  if (!lightboxEl) return;
  lightboxEl.remove();
  lightboxEl = null;
  if (lightboxReturnFocus && typeof lightboxReturnFocus.focus === "function") {
    try {
      lightboxReturnFocus.focus();
    } catch {
      /* ignore */
    }
  }
  lightboxReturnFocus = null;
  announce("closed image zoom");
}

export function openLightbox(src, alt, pathLabel = "") {
  closeLightbox();
  lightboxReturnFocus = document.activeElement;

  const overlay = el("div", "doc-lightbox");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", alt ? `Zoomed image: ${alt}` : "Zoomed image");

  const card = el("div", "doc-lightbox-card");
  const head = el("header", "doc-lightbox-head");
  const title = el("span", "doc-lightbox-title", alt || pathLabel || "Image preview");
  head.appendChild(title);

  const headBtns = el("div", "doc-lightbox-actions");
  if (pathLabel) {
    headBtns.appendChild(el("code", "doc-lightbox-path", pathLabel));
  }
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "op op-xs";
  closeBtn.textContent = "close (Esc)";
  closeBtn.addEventListener("click", closeLightbox);
  headBtns.appendChild(closeBtn);
  head.appendChild(headBtns);
  card.appendChild(head);

  const stage = el("div", "doc-lightbox-stage");
  const img = document.createElement("img");
  img.className = "doc-lightbox-img";
  img.src = src;
  img.alt = alt || pathLabel || "Document image";
  stage.appendChild(img);
  card.appendChild(stage);

  overlay.appendChild(card);
  overlay.addEventListener("click", (ev) => {
    if (ev.target === overlay) closeLightbox();
  });

  document.body.appendChild(overlay);
  lightboxEl = overlay;
  closeBtn.focus();
  announce(`zoomed image: ${alt || pathLabel}`);
}

/* ---- Heading & Anchor Scrolling ------------------------------------------ */

export function scrollToDocAnchor(anchorId) {
  const clean = String(anchorId || "").replace(/^#/, "").trim().toLowerCase();
  if (!clean) return false;
  const target =
    document.getElementById(`gw-doc-${clean}`) ||
    document.getElementById(clean);
  if (!target) return false;
  target.scrollIntoView({ behavior: ctx.reducedMotion ? "auto" : "smooth", block: "start" });
  target.setAttribute("tabindex", "-1");
  try {
    target.focus({ preventScroll: true });
  } catch {
    /* ignore */
  }
  announce(`jumped to section ${target.textContent?.trim() || clean}`);
  return true;
}

/* ---- Theme-Token Native Mermaid SVG Builder (Zero innerHTML) ------------- */

function toneStrokeVar(tone) {
  switch (tone) {
    case "ok":
      return "var(--ok)";
    case "open":
      return "var(--open)";
    case "agent":
      return "var(--agent)";
    case "dim":
      return "var(--dim)";
    default:
      return "var(--review)";
  }
}

function buildFlowSvg(diagram, markerId) {
  const svg = svgEl("svg", {
    class: "md-mermaid-svg",
    viewBox: `0 0 ${diagram.width} ${diagram.height}`,
    width: diagram.width,
    height: diagram.height,
    role: "img",
    "aria-label": diagram.summary,
  });

  const defs = svgEl("defs");
  const marker = svgEl("marker", {
    id: markerId,
    viewBox: "0 0 10 10",
    refX: "8.5",
    refY: "5",
    markerWidth: "7",
    markerHeight: "7",
    orient: "auto-start-reverse",
  });
  marker.appendChild(
    svgEl("path", {
      d: "M 0 1.5 L 9 5 L 0 8.5 z",
      fill: "var(--line-hi)",
    })
  );
  defs.appendChild(marker);
  svg.appendChild(defs);

  /* Subgraph frames behind nodes */
  for (const g of diagram.groups) {
    const grp = svgEl("g", { class: "mm-group" });
    grp.appendChild(
      svgEl("rect", {
        x: g.x,
        y: g.y,
        width: g.w,
        height: g.h,
        rx: 8,
        fill: "var(--panel)",
        "fill-opacity": "0.55",
        stroke: "var(--line-hi)",
        "stroke-dasharray": "5 4",
        "stroke-width": "1.2",
      })
    );
    grp.appendChild(
      svgEl(
        "text",
        {
          x: g.x + 10,
          y: g.y + 15,
          fill: "var(--dim)",
          "font-family": "var(--mono)",
          "font-size": "10",
          "font-weight": "600",
        },
        g.label
      )
    );
    svg.appendChild(grp);
  }

  /* Edges */
  for (const e of diagram.edges) {
    const grp = svgEl("g", { class: "mm-edge" });
    let d = "";
    if (e.points.length === 4) {
      const [p1, c1, c2, p2] = e.points;
      d = `M ${p1.x} ${p1.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p2.x} ${p2.y}`;
    } else if (e.points.length >= 2) {
      d = e.points.map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
    }
    if (d) {
      const attrs = {
        d,
        fill: "none",
        stroke: e.thick ? "var(--ok)" : "var(--line-hi)",
        "stroke-width": e.thick ? "2.4" : "1.5",
      };
      if (e.dashed) attrs["stroke-dasharray"] = "5 4";
      if (e.arrow) attrs["marker-end"] = `url(#${markerId})`;
      grp.appendChild(svgEl("path", attrs));
    }
    if (e.label && e.labelPos) {
      const lw = Math.max(28, e.label.length * 6.5 + 12);
      grp.appendChild(
        svgEl("rect", {
          x: e.labelPos.x - lw / 2,
          y: e.labelPos.y - 10,
          width: lw,
          height: 18,
          rx: 4,
          fill: "var(--bg)",
          stroke: "var(--line)",
          "stroke-width": "1",
        })
      );
      grp.appendChild(
        svgEl(
          "text",
          {
            x: e.labelPos.x,
            y: e.labelPos.y + 3,
            "text-anchor": "middle",
            fill: "var(--dim)",
            "font-family": "var(--mono)",
            "font-size": "10.5",
          },
          e.label
        )
      );
    }
    svg.appendChild(grp);
  }

  /* Nodes */
  for (const n of diagram.nodes) {
    const grp = svgEl("g", { class: "mm-node" });
    const stroke = toneStrokeVar(n.tone);
    const cx = n.x + n.w / 2;
    const cy = n.y + n.h / 2;

    if (n.shape === "start") {
      grp.appendChild(
        svgEl("circle", {
          cx,
          cy,
          r: Math.min(n.w, n.h) / 2 - 2,
          fill: "var(--ok)",
        })
      );
    } else if (n.shape === "end") {
      const r = Math.min(n.w, n.h) / 2 - 2;
      grp.appendChild(
        svgEl("circle", {
          cx,
          cy,
          r,
          fill: "var(--bg)",
          stroke: "var(--open)",
          "stroke-width": "2",
        })
      );
      grp.appendChild(svgEl("circle", { cx, cy, r: r * 0.52, fill: "var(--open)" }));
    } else if (n.shape === "diamond") {
      const pts = `${cx},${n.y} ${n.x + n.w},${cy} ${cx},${n.y + n.h} ${n.x},${cy}`;
      grp.appendChild(
        svgEl("polygon", {
          points: pts,
          fill: "var(--panel-hi)",
          stroke,
          "stroke-width": "1.6",
        })
      );
    } else if (n.shape === "circle") {
      grp.appendChild(
        svgEl("circle", {
          cx,
          cy,
          r: Math.min(n.w, n.h) / 2,
          fill: "var(--panel-hi)",
          stroke,
          "stroke-width": "1.6",
        })
      );
    } else {
      const rx = n.shape === "stadium" ? n.h / 2 : n.shape === "round" ? 10 : 5;
      grp.appendChild(
        svgEl("rect", {
          x: n.x,
          y: n.y,
          width: n.w,
          height: n.h,
          rx,
          fill: "var(--panel-hi)",
          stroke,
          "stroke-width": "1.6",
        })
      );
      if (n.shape === "subroutine") {
        grp.appendChild(
          svgEl("line", { x1: n.x + 8, y1: n.y, x2: n.x + 8, y2: n.y + n.h, stroke, "stroke-width": "1.2" })
        );
        grp.appendChild(
          svgEl("line", {
            x1: n.x + n.w - 8,
            y1: n.y,
            x2: n.x + n.w - 8,
            y2: n.y + n.h,
            stroke,
            "stroke-width": "1.2",
          })
        );
      }
    }

    if (n.shape !== "start" && n.shape !== "end") {
      const lines = n.label.split(/\s*\/\s*/).slice(0, 3);
      const startY = cy - ((lines.length - 1) * 14) / 2 + 4;
      lines.forEach((ln, idx) => {
        grp.appendChild(
          svgEl(
            "text",
            {
              x: cx,
              y: startY + idx * 14,
              "text-anchor": "middle",
              fill: "var(--text)",
              "font-family": "var(--sans)",
              "font-size": "12",
              "font-weight": "500",
            },
            ln
          )
        );
      });
    }
    svg.appendChild(grp);
  }

  return svg;
}

function buildSequenceSvg(diagram, markerId) {
  const svg = svgEl("svg", {
    class: "md-mermaid-svg",
    viewBox: `0 0 ${diagram.width} ${diagram.height}`,
    width: diagram.width,
    height: diagram.height,
    role: "img",
    "aria-label": diagram.summary,
  });

  const defs = svgEl("defs");
  const marker = svgEl("marker", {
    id: markerId,
    viewBox: "0 0 10 10",
    refX: "8.5",
    refY: "5",
    markerWidth: "7",
    markerHeight: "7",
    orient: "auto-start-reverse",
  });
  marker.appendChild(svgEl("path", { d: "M 0 1.5 L 9 5 L 0 8.5 z", fill: "var(--ok)" }));
  defs.appendChild(marker);
  svg.appendChild(defs);

  /* Lifelines + participant headers */
  for (const lf of diagram.lifelines) {
    svg.appendChild(
      svgEl("line", {
        x1: lf.x,
        y1: lf.topY,
        x2: lf.x,
        y2: lf.bottomY,
        stroke: "var(--line-hi)",
        "stroke-dasharray": "4 4",
        "stroke-width": "1.2",
      })
    );
    svg.appendChild(
      svgEl("rect", {
        x: lf.x - lf.w / 2,
        y: lf.topY - lf.h,
        width: lf.w,
        height: lf.h,
        rx: lf.isActor ? 16 : 6,
        fill: "var(--panel-hi)",
        stroke: lf.isActor ? "var(--agent)" : "var(--review)",
        "stroke-width": "1.5",
      })
    );
    svg.appendChild(
      svgEl(
        "text",
        {
          x: lf.x,
          y: lf.topY - lf.h / 2 + 4,
          "text-anchor": "middle",
          fill: "var(--text)",
          "font-family": "var(--sans)",
          "font-size": "12",
          "font-weight": "600",
        },
        lf.label
      )
    );
  }

  /* Notes */
  for (const g of diagram.groups) {
    svg.appendChild(
      svgEl("rect", {
        x: g.x,
        y: g.y,
        width: g.w,
        height: g.h,
        rx: 5,
        fill: "var(--panel)",
        stroke: "var(--open)",
        "stroke-width": "1.2",
      })
    );
    svg.appendChild(
      svgEl(
        "text",
        {
          x: g.x + g.w / 2,
          y: g.y + g.h / 2 + 4,
          "text-anchor": "middle",
          fill: "var(--text)",
          "font-family": "var(--sans)",
          "font-size": "11",
        },
        g.label
      )
    );
  }

  /* Messages */
  for (const e of diagram.edges) {
    const d = e.points.map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
    const attrs = {
      d,
      fill: "none",
      stroke: "var(--ok)",
      "stroke-width": "1.5",
    };
    if (e.dashed) attrs["stroke-dasharray"] = "5 4";
    if (e.arrow) attrs["marker-end"] = `url(#${markerId})`;
    svg.appendChild(svgEl("path", attrs));

    if (e.label && e.labelPos) {
      svg.appendChild(
        svgEl(
          "text",
          {
            x: e.labelPos.x,
            y: e.labelPos.y,
            "text-anchor": e.from === e.to ? "start" : "middle",
            fill: "var(--text)",
            "font-family": "var(--mono)",
            "font-size": "11",
          },
          e.label
        )
      );
    }
  }

  return svg;
}

let mermaidSeq = 0;

function renderMermaidFigure(block) {
  const diagram = block.diagram;
  const fig = el("figure", "md-figure md-mermaid-figure");
  fig.id = `gw-fig-${block.index}`;
  fig.setAttribute("role", "group");
  fig.setAttribute("aria-label", diagram.summary);

  const head = el("div", "md-mermaid-head");
  const badgeText =
    diagram.kind === "unsupported"
      ? `MERMAID · ${(diagram.unsupportedType || "SOURCE").toUpperCase()}`
      : `MERMAID · ${diagram.kind.toUpperCase()}`;
  head.appendChild(el("span", "md-mermaid-badge", badgeText));

  const tools = el("div", "md-mermaid-tools");
  let showStructure = false;
  let showSource = diagram.kind === "unsupported";

  const structWrap = el("div", "md-mermaid-struct");
  structWrap.hidden = true;
  if (diagram.outlineLines.length) {
    const ol = el("ol", "md-mermaid-list");
    for (const ln of diagram.outlineLines) {
      ol.appendChild(el("li", "", ln));
    }
    structWrap.appendChild(ol);
  }

  const srcWrap = el("pre", "md-pre md-mermaid-src");
  srcWrap.hidden = !showSource;
  srcWrap.appendChild(el("code", "", diagram.raw));

  if (diagram.kind !== "unsupported") {
    const structBtn = document.createElement("button");
    structBtn.type = "button";
    structBtn.className = "op op-xs";
    structBtn.textContent = "structure";
    structBtn.setAttribute("aria-pressed", "false");
    structBtn.title = "Toggle plain-text node and connection outline";
    structBtn.addEventListener("click", () => {
      showStructure = !showStructure;
      structWrap.hidden = !showStructure;
      structBtn.setAttribute("aria-pressed", String(showStructure));
    });
    tools.appendChild(structBtn);

    const srcBtn = document.createElement("button");
    srcBtn.type = "button";
    srcBtn.className = "op op-xs";
    srcBtn.textContent = "source";
    srcBtn.setAttribute("aria-pressed", "false");
    srcBtn.title = "Toggle raw Mermaid source";
    srcBtn.addEventListener("click", () => {
      showSource = !showSource;
      srcWrap.hidden = !showSource;
      srcBtn.setAttribute("aria-pressed", String(showSource));
    });
    tools.appendChild(srcBtn);
  }

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "op op-xs";
  copyBtn.textContent = "copy";
  copyBtn.addEventListener("click", () => copyText(diagram.raw, "Mermaid source copied"));
  tools.appendChild(copyBtn);

  head.appendChild(tools);
  fig.appendChild(head);

  if (diagram.kind !== "unsupported") {
    const stage = el("div", "md-mermaid-stage");
    const markerId = `gw-mm-arrow-${++mermaidSeq}`;
    const svg =
      diagram.kind === "sequence"
        ? buildSequenceSvg(diagram, markerId)
        : buildFlowSvg(diagram, markerId);
    stage.appendChild(svg);
    fig.appendChild(stage);
  }

  fig.appendChild(structWrap);
  fig.appendChild(srcWrap);
  fig.appendChild(el("figcaption", "md-fig-cap", diagram.summary));
  return fig;
}

/* ---- Local Image Figure Hydration ---------------------------------------- */

function hydrateFigureSlot(slot, entry) {
  const alt = slot.dataset.gwAlt || "Document image";
  const pathLabel = slot.dataset.gwPath || "";
  slot.textContent = "";

  if (entry.loading) {
    slot.appendChild(el("div", "md-fig-status", `Loading image ${pathLabel}…`));
    return;
  }

  if (entry.dataUrl) {
    const zoomBtn = document.createElement("button");
    zoomBtn.type = "button";
    zoomBtn.className = "md-fig-btn";
    zoomBtn.setAttribute("aria-label", `Zoom image: ${alt}`);
    zoomBtn.title = "Click or press Enter to zoom image";

    const img = document.createElement("img");
    img.className = "md-fig-img";
    img.src = entry.dataUrl;
    img.alt = alt;
    zoomBtn.appendChild(img);

    zoomBtn.addEventListener("click", () => openLightbox(entry.dataUrl, alt, pathLabel));
    slot.appendChild(zoomBtn);
    return;
  }

  const fallback = el("div", "md-fig-fallback");
  fallback.appendChild(el("div", "md-fig-fallback-title", alt));
  if (pathLabel) {
    fallback.appendChild(el("code", "md-fig-fallback-path", pathLabel));
  }
  const note =
    entry.error === "offline"
      ? "Local image preview is available in GitWave Desktop or Live Companion."
      : `Could not load image (${entry.error || "not found"}).`;
  fallback.appendChild(el("div", "md-fig-fallback-note", note));
  slot.appendChild(fallback);
}

/* ---- Inline & Block DOM Renderer (Zero innerHTML) ------------------------ */

function appendInlineNodes(parent, nodes, opts) {
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        parent.appendChild(document.createTextNode(node.text));
        break;
      case "code":
        parent.appendChild(el("code", "md-inline-code", node.text));
        break;
      case "strong": {
        const strong = document.createElement("strong");
        appendInlineNodes(strong, node.children, opts);
        parent.appendChild(strong);
        break;
      }
      case "em": {
        const em = document.createElement("em");
        appendInlineNodes(em, node.children, opts);
        parent.appendChild(em);
        break;
      }
      case "del": {
        const del = document.createElement("del");
        appendInlineNodes(del, node.children, opts);
        parent.appendChild(del);
        break;
      }
      case "link": {
        const t = node.target;
        if (t.kind === "repo-file" && t.path && opts.onOpenFile) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "md-link md-link-internal";
          btn.title = `Open ${t.path}${t.anchor ? `#${t.anchor}` : ""} in GitWave`;
          appendInlineNodes(btn, node.label, opts);
          btn.addEventListener("click", () => opts.onOpenFile(t.path, { anchor: t.anchor || null }));
          parent.appendChild(btn);
        } else if (t.kind === "anchor" && t.anchor) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "md-link md-link-anchor";
          btn.title = `Jump to #${t.anchor}`;
          appendInlineNodes(btn, node.label, opts);
          btn.addEventListener("click", () => scrollToDocAnchor(t.anchor));
          parent.appendChild(btn);
        } else if (t.kind === "external") {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "md-link md-link-external";
          btn.title = opts.onOpenExternal
            ? `Open external link: ${node.href}`
            : `Copy link URL: ${node.href}`;
          appendInlineNodes(btn, node.label, opts);
          btn.appendChild(el("span", "md-ext-mark", " ↗"));
          btn.addEventListener("click", () => {
            if (opts.onOpenExternal) opts.onOpenExternal(node.href);
            else copyText(node.href, "link URL copied");
          });
          parent.appendChild(btn);
        } else {
          const span = el("span", "md-link is-inert");
          span.title = node.href;
          appendInlineNodes(span, node.label, opts);
          parent.appendChild(span);
        }
        break;
      }
      case "image": {
        const t = node.target;
        if (t.kind === "data-image") {
          const img = document.createElement("img");
          img.className = "md-inline-img";
          img.src = node.src;
          img.alt = node.alt;
          parent.appendChild(img);
        } else if (t.kind === "repo-file" && t.path) {
          const wrap = el("span", "md-inline-fig");
          const entry = requestLocalAsset(t.path, opts.standaloneDir || "");
          wrap.dataset.gwAssetKey = entry.key;
          wrap.dataset.gwAlt = node.alt;
          wrap.dataset.gwPath = t.path;
          hydrateFigureSlot(wrap, entry);
          parent.appendChild(wrap);
        } else {
          const chip = el("span", "md-fig-chip", node.alt);
          chip.setAttribute("role", "img");
          chip.setAttribute("aria-label", `Image: ${node.alt}`);
          chip.title = node.src;
          parent.appendChild(chip);
        }
        break;
      }
    }
  }
}

function renderListNode(list, opts) {
  const tag = list.ordered ? "ol" : "ul";
  const ul = el(tag, "md-list");
  if (list.ordered && list.start > 1) ul.setAttribute("start", String(list.start));

  for (const item of list.items) {
    const li = document.createElement("li");
    if (item.checked !== null) {
      li.className = item.checked ? "md-task-item is-done" : "md-task-item";
      const box = el("span", item.checked ? "md-task-box is-done" : "md-task-box", item.checked ? "✓" : "");
      box.setAttribute("aria-hidden", "true");
      li.appendChild(box);
      const sr = el("span", "sr-only", item.checked ? "Completed: " : "Not completed: ");
      li.appendChild(sr);
    }
    appendInlineNodes(li, item.inlines, opts);
    for (const child of item.children) {
      li.appendChild(renderListNode(child, opts));
    }
    ul.appendChild(li);
  }
  return ul;
}

function renderFigureBlock(block, opts) {
  const fig = el("figure", "md-figure");
  fig.id = `gw-fig-${block.index}`;
  const slot = el("div", "md-fig-slot");
  slot.dataset.gwAlt = block.alt;
  slot.dataset.gwPath = block.target.path || block.src;

  if (block.target.kind === "data-image") {
    hydrateFigureSlot(slot, { key: "", path: block.src, dataUrl: block.src });
  } else if (block.target.kind === "repo-file" && block.target.path) {
    const entry = requestLocalAsset(block.target.path, opts.standaloneDir || "");
    slot.dataset.gwAssetKey = entry.key;
    hydrateFigureSlot(slot, entry);
  } else if (block.target.kind === "external") {
    const fb = el("div", "md-fig-fallback");
    fb.appendChild(el("div", "md-fig-fallback-title", block.alt));
    fb.appendChild(el("code", "md-fig-fallback-path", block.src));
    fb.appendChild(
      el(
        "div",
        "md-fig-fallback-note",
        "External network images are not fetched automatically (offline-first policy)."
      )
    );
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "op op-xs";
    btn.textContent = opts.onOpenExternal ? "open in browser" : "copy image URL";
    btn.addEventListener("click", () => {
      if (opts.onOpenExternal) opts.onOpenExternal(block.src);
      else copyText(block.src, "image URL copied");
    });
    fb.appendChild(btn);
    slot.appendChild(fb);
  } else {
    hydrateFigureSlot(slot, { key: "", path: block.src, error: "invalid image path" });
  }

  fig.appendChild(slot);

  const cap = el("figcaption", "md-fig-cap");
  if (block.captionInlines.length) {
    appendInlineNodes(cap, block.captionInlines, opts);
  } else {
    cap.appendChild(document.createTextNode(block.title || block.alt));
  }
  if (block.target.path) {
    cap.appendChild(el("span", "md-fig-meta", ` · ${block.target.path}`));
  }
  fig.appendChild(cap);
  return fig;
}

function renderBlockNodes(container, blocks, opts) {
  for (const block of blocks) {
    switch (block.type) {
      case "heading": {
        const tag = `h${Math.min(6, Math.max(1, block.level))}`;
        const h = el(tag, `md-h${Math.min(4, block.level)}`);
        h.id = `gw-doc-${block.id}`;
        appendInlineNodes(h, block.inlines, opts);
        const anchorBtn = document.createElement("button");
        anchorBtn.type = "button";
        anchorBtn.className = "md-heading-anchor";
        anchorBtn.textContent = "#";
        anchorBtn.setAttribute("aria-label", `Jump to heading ${block.text}`);
        anchorBtn.title = `Focus section #${block.id}`;
        anchorBtn.addEventListener("click", () => scrollToDocAnchor(block.id));
        h.appendChild(anchorBtn);
        container.appendChild(h);
        break;
      }
      case "paragraph": {
        const p = el("p", "md-p");
        appendInlineNodes(p, block.inlines, opts);
        container.appendChild(p);
        break;
      }
      case "figure": {
        container.appendChild(renderFigureBlock(block, opts));
        break;
      }
      case "mermaid": {
        container.appendChild(renderMermaidFigure(block));
        break;
      }
      case "callout": {
        const aside = el("aside", "md-callout");
        aside.dataset.tone = block.tone;
        aside.setAttribute("role", "note");
        aside.setAttribute("aria-label", `${block.label} callout`);
        aside.appendChild(el("div", "md-callout-label", block.label));
        const inner = el("div", "md-callout-body");
        renderBlockNodes(inner, block.blocks, opts);
        aside.appendChild(inner);
        container.appendChild(aside);
        break;
      }
      case "blockquote": {
        const bq = el("blockquote", "md-quote");
        renderBlockNodes(bq, block.blocks, opts);
        container.appendChild(bq);
        break;
      }
      case "code": {
        const wrap = el("div", "md-code-block");
        const head = el("div", "md-code-head");
        head.appendChild(el("span", "md-code-lang", block.lang || "code"));
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "op op-xs";
        copyBtn.textContent = "copy";
        copyBtn.addEventListener("click", () => copyText(block.code, "code block copied"));
        head.appendChild(copyBtn);
        wrap.appendChild(head);
        const pre = el("pre", "md-pre");
        pre.appendChild(el("code", "", block.code));
        wrap.appendChild(pre);
        container.appendChild(wrap);
        break;
      }
      case "table": {
        const tableWrap = el("div", "md-table-wrap");
        const table = el("table", "md-table");
        const thead = document.createElement("thead");
        const hRow = document.createElement("tr");
        block.headers.forEach((cell, ci) => {
          const th = document.createElement("th");
          th.scope = "col";
          const al = block.align[ci];
          if (al && al !== "left") th.style.textAlign = al;
          appendInlineNodes(th, cell, opts);
          hRow.appendChild(th);
        });
        thead.appendChild(hRow);
        table.appendChild(thead);

        const tbody = document.createElement("tbody");
        for (const row of block.rows) {
          const tr = document.createElement("tr");
          row.forEach((cell, ci) => {
            const td = document.createElement("td");
            const al = block.align[ci];
            if (al && al !== "left") td.style.textAlign = al;
            appendInlineNodes(td, cell, opts);
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        tableWrap.appendChild(table);
        container.appendChild(tableWrap);
        break;
      }
      case "list": {
        container.appendChild(renderListNode(block, opts));
        break;
      }
      case "hr": {
        container.appendChild(document.createElement("hr"));
        break;
      }
    }
  }
}

/**
 * Render a full Markdown document with semantic outline rail, live figures,
 * native theme-aware Mermaid diagrams, and GitHub-style callouts.
 */
export function renderDocumentSurface(markdown, opts = {}) {
  const basePath = opts.basePath || "";
  const doc = parseMarkdown(markdown, basePath);
  ctx.docParsed = doc;

  const shell = el("div", "doc-shell");
  const hasOutline = doc.headings.length >= 2 || doc.figures.length >= 1;

  if (hasOutline && ctx.docOutlineOpen) {
    const nav = el("nav", "doc-outline");
    nav.setAttribute("aria-label", "Document outline");

    if (doc.headings.length) {
      nav.appendChild(el("div", "doc-outline-head", `OUTLINE (${doc.headings.length})`));
      const list = el("ul", "doc-outline-list");
      for (const h of doc.headings) {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `doc-outline-item is-l${Math.min(4, h.level)}`;
        btn.textContent = h.text;
        btn.title = h.text;
        btn.addEventListener("click", () => scrollToDocAnchor(h.id));
        li.appendChild(btn);
        list.appendChild(li);
      }
      nav.appendChild(list);
    }

    if (doc.figures.length) {
      nav.appendChild(el("div", "doc-outline-head", `FIGURES (${doc.figures.length})`));
      const fList = el("ul", "doc-outline-list");
      for (const fig of doc.figures) {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "doc-outline-item is-fig";
        const prefix = fig.kind === "mermaid" ? "Diagram" : "Fig";
        btn.textContent = `${prefix} ${fig.index}: ${fig.alt}`;
        btn.title = fig.caption || fig.alt;
        btn.addEventListener("click", () => scrollToDocAnchor(`gw-fig-${fig.index}`));
        li.appendChild(btn);
        fList.appendChild(li);
      }
      nav.appendChild(fList);
    }

    shell.appendChild(nav);
  }

  const mainCol = el("div", "doc-article-col");

  /* Accessible summary ribbon */
  const ribbon = el("div", "doc-summary-bar");
  ribbon.appendChild(el("span", "doc-summary-text", doc.plainSummary));
  const ribbonBtns = el("div", "doc-summary-actions");

  const speakBtn = document.createElement("button");
  speakBtn.type = "button";
  speakBtn.className = "op op-xs";
  speakBtn.textContent = "summary";
  speakBtn.title = "Announce and speak a plain-language structural summary of this document";
  speakBtn.addEventListener("click", () => {
    const msg = `${doc.title}. ${doc.plainSummary}.`;
    announce(msg);
    speakPlain(msg);
  });
  ribbonBtns.appendChild(speakBtn);
  ribbon.appendChild(ribbonBtns);
  mainCol.appendChild(ribbon);

  const article = el("article", "md-doc");
  article.setAttribute("aria-label", doc.title);
  renderBlockNodes(article, doc.blocks, opts);
  mainCol.appendChild(article);
  shell.appendChild(mainCol);

  if (ctx.docAnchor) {
    const pending = ctx.docAnchor;
    ctx.docAnchor = null;
    requestAnimationFrame(() => scrollToDocAnchor(pending));
  }

  return shell;
}

/**
 * Render a standalone image file preview (`.png`, `.jpg`, `.webp`, `.gif`, `.svg`)
 * when selected directly in the file explorer.
 */
export function renderImageFileSurface(filePath, opts = {}) {
  const wrap = el("section", "diff-file-block img-preview-surface");
  const clean = String(filePath || "").replace(/\\/g, "/");

  const bar = el("div", "img-preview-bar");
  bar.appendChild(el("span", "img-preview-meta", clean));

  const controls = el("div", "img-preview-controls");
  const zoomBtn = document.createElement("button");
  zoomBtn.type = "button";
  zoomBtn.className = "op op-xs";
  zoomBtn.textContent = imageZoom1to1 ? "fit view" : "1:1 zoom";
  zoomBtn.setAttribute("aria-pressed", String(imageZoom1to1));

  const gridBtn = document.createElement("button");
  gridBtn.type = "button";
  gridBtn.className = "op op-xs";
  gridBtn.textContent = imageBackdropGrid ? "dark bg" : "grid bg";
  gridBtn.setAttribute("aria-pressed", String(imageBackdropGrid));

  controls.appendChild(zoomBtn);
  controls.appendChild(gridBtn);
  bar.appendChild(controls);
  wrap.appendChild(bar);

  const stage = el("div", imageBackdropGrid ? "img-preview-stage is-grid" : "img-preview-stage");
  const entry =
    opts.preloadedDataUrl
      ? { key: "", path: clean, dataUrl: opts.preloadedDataUrl }
      : requestLocalAsset(clean, opts.standaloneDir || "");

  const slot = el("div", "img-preview-slot");
  slot.dataset.gwAssetKey = entry.key || "";
  slot.dataset.gwAlt = clean;
  slot.dataset.gwPath = clean;
  if (imageZoom1to1) slot.classList.add("is-zoom");
  hydrateFigureSlot(slot, entry);
  stage.appendChild(slot);
  wrap.appendChild(stage);

  zoomBtn.addEventListener("click", () => {
    imageZoom1to1 = !imageZoom1to1;
    slot.classList.toggle("is-zoom", imageZoom1to1);
    zoomBtn.textContent = imageZoom1to1 ? "fit view" : "1:1 zoom";
    zoomBtn.setAttribute("aria-pressed", String(imageZoom1to1));
  });

  gridBtn.addEventListener("click", () => {
    imageBackdropGrid = !imageBackdropGrid;
    stage.classList.toggle("is-grid", imageBackdropGrid);
    gridBtn.textContent = imageBackdropGrid ? "dark bg" : "grid bg";
    gridBtn.setAttribute("aria-pressed", String(imageBackdropGrid));
  });

  return wrap;
}

export { isImagePath };
