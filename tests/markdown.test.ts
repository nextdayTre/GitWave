import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  inlinePlainText,
  isImagePath,
  parseInline,
  parseMarkdown,
  resolveRelativeTarget,
  slugifyHeading,
} from "../src/core/markdown.ts";
import { parseMermaid } from "../src/core/mermaid.ts";

test("parseInline unescapes backslash currency and protects snake_case identifiers", () => {
  const nodes = parseInline("91.7% (\\$60.19 billion) across secp256k1_structural_dependency and *italic* text.");
  const plain = inlinePlainText(nodes);
  assert.equal(plain, "91.7% ($60.19 billion) across secp256k1_structural_dependency and italic text.");
  assert.ok(nodes.some((n) => n.type === "em" && inlinePlainText(n.children) === "italic"));
  assert.ok(!nodes.some((n) => n.type === "em" && inlinePlainText(n.children).includes("structural")));
});

test("resolveRelativeTarget resolves repo files, anchors, and rejects unsafe traversal or schemes", () => {
  const img = resolveRelativeTarget("report/secp256k1_structural_dependency.md", "figs/fig01.png");
  assert.equal(img.kind, "repo-file");
  assert.equal(img.path, "report/figs/fig01.png");

  const up = resolveRelativeTarget("docs/personal.md", "../audit/POST_AUDIT_REPORT.md#Summary");
  assert.equal(up.kind, "repo-file");
  assert.equal(up.path, "audit/POST_AUDIT_REPORT.md");
  assert.equal(up.anchor, "summary");

  const anchor = resolveRelativeTarget("README.md", "#Accessibility");
  assert.equal(anchor.kind, "anchor");
  assert.equal(anchor.anchor, "accessibility");

  const escape = resolveRelativeTarget("docs/note.md", "../../etc/passwd");
  assert.equal(escape.kind, "unsafe");

  const gitDir = resolveRelativeTarget("README.md", ".git/config");
  assert.equal(gitDir.kind, "unsafe");

  const jsUrl = resolveRelativeTarget("README.md", "javascript:alert(1)");
  assert.equal(jsUrl.kind, "unsafe");

  const badData = resolveRelativeTarget("README.md", "data:text/html;base64,PHNjcmlwdD4=");
  assert.equal(badData.kind, "unsafe");

  const goodData = resolveRelativeTarget("README.md", "data:image/png;base64,iVBORw0KGgo=");
  assert.equal(goodData.kind, "data-image");
});

test("parseMarkdown promotes standalone images with captions, callouts, headings, and task lists", () => {
  const md = [
    "# Personal Viewpoints",
    "",
    "> [!NOTE]",
    "> Read [Audit Report](../audit/POST_AUDIT_REPORT.md) first.",
    "",
    "![Harmonic Waveguide](figs/waveguide.png)",
    "*P2PKH Harmonic Waveguide & Clef-Parity Signal Chain*",
    "",
    "## Section",
    "## Section",
    "",
    "- [x] Verify **deterministic** output",
    "- [ ] Review ~~legacy~~ draft",
  ].join("\n");

  const doc = parseMarkdown(md, "docs/personal.md");
  assert.equal(doc.title, "Personal Viewpoints");
  assert.equal(doc.headings.length, 3);
  assert.equal(doc.headings[1].id, "section");
  assert.equal(doc.headings[2].id, "section-1");

  const callout = doc.blocks.find((b) => b.type === "callout");
  assert.ok(callout && callout.type === "callout");
  assert.equal(callout.kind, "note");
  assert.equal(callout.tone, "review");

  const fig = doc.blocks.find((b) => b.type === "figure");
  assert.ok(fig && fig.type === "figure");
  assert.equal(fig.target.path, "docs/figs/waveguide.png");
  assert.equal(fig.captionText, "P2PKH Harmonic Waveguide & Clef-Parity Signal Chain");
  assert.equal(doc.figures.length, 1);
  assert.equal(doc.figures[0].resolvedPath, "docs/figs/waveguide.png");

  assert.equal(doc.links.length, 1);
  assert.equal(doc.links[0].resolvedPath, "audit/POST_AUDIT_REPORT.md");

  const list = doc.blocks.find((b) => b.type === "list");
  assert.ok(list && list.type === "list");
  assert.equal(list.items[0].checked, true);
  assert.equal(list.items[1].checked, false);
});

test("parseMarkdown promotes trailing image at end of prose paragraph into a clean figure", () => {
  const md = "Deadlines accelerated in 2026 [25]. ![Figure 1: Keystone](figs/fig01.png)";
  const doc = parseMarkdown(md, "report/paper.md");
  assert.equal(doc.blocks.length, 2);
  assert.equal(doc.blocks[0].type, "paragraph");
  assert.equal(doc.blocks[1].type, "figure");
  if (doc.blocks[1].type === "figure") {
    assert.equal(doc.blocks[1].target.path, "report/figs/fig01.png");
  }
});

test("parseMermaid parses flowchart, sequenceDiagram, stateDiagram-v2, and graceful fallback", () => {
  const flow = parseMermaid(`
flowchart LR
  subgraph Pipeline [Build]
    A["Parse Markdown"] --> B{"Has Mermaid?"}
    B -->|Yes| C([Render SVG])
    B -->|No| D[Render Prose]
  end
`);
  assert.equal(flow.kind, "flowchart");
  assert.equal(flow.direction, "LR");
  assert.equal(flow.nodes.length, 4);
  assert.equal(flow.edges.length, 3);
  assert.equal(flow.groups.length, 1);
  assert.ok(flow.width >= 280 && flow.height >= 120);
  assert.ok(flow.summary.includes("4 nodes"));
  assert.equal(flow.outlineLines.length, 3);

  const seq = parseMermaid(`
sequenceDiagram
  actor Human as Trevor
  participant Agent as Antigravity
  Human->>Agent: Open rendered report
  Agent-->>Human: Highlight Figure 1
  Note over Human,Agent: Shared reading surface
`);
  assert.equal(seq.kind, "sequence");
  assert.equal(seq.lifelines.length, 2);
  assert.equal(seq.edges.length, 2);
  assert.equal(seq.groups.length, 1);
  assert.ok(seq.summary.includes("2 participants"));

  const state = parseMermaid(`
stateDiagram-v2
  [*] --> Preview
  Preview --> Raw : toggle V
  Raw --> Preview : toggle V
  Preview --> [*]
`);
  assert.equal(state.kind, "state");
  assert.ok(state.nodes.some((n) => n.shape === "start"));
  assert.ok(state.nodes.some((n) => n.shape === "end"));
  assert.equal(state.edges.length, 4);

  const unsupported = parseMermaid("gantt\n  title Demo\n  section A\n  Task :a1, 2026-01-01, 3d");
  assert.equal(unsupported.kind, "unsupported");
  assert.equal(unsupported.unsupportedType, "gantt");
});

test("parseMarkdown integrates mermaid fenced blocks into figures inventory", () => {
  const md = "# Arch\n\n```mermaid\ngraph TD\n  A[Repo] --> B[Wavetable]\n```\n";
  const doc = parseMarkdown(md, "docs/arch.md");
  const mm = doc.blocks.find((b) => b.type === "mermaid");
  assert.ok(mm && mm.type === "mermaid");
  assert.equal(doc.figures.length, 1);
  assert.equal(doc.figures[0].kind, "mermaid");
  assert.ok(doc.figures[0].summary?.includes("2 nodes"));
});

test("helpers slugifyHeading and isImagePath behave deterministically", () => {
  assert.equal(slugifyHeading("1. From Satoshi's Choice!"), "1-from-satoshis-choice");
  assert.equal(isImagePath("report/fig01.PNG"), true);
  assert.equal(isImagePath("diagram.svg"), true);
  assert.equal(isImagePath("README.md"), false);
});

test("document viewer UI modules never use innerHTML or raw hex color literals", () => {
  for (const rel of ["src/ui/doc-viewer.js", "src/ui/markdown.js"]) {
    const src = readFileSync(resolve(process.cwd(), rel), "utf8");
    assert.ok(!/\.innerHTML\b/.test(src), `${rel} must never assign innerHTML`);
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), `${rel} must use theme CSS variables, not hex literals`);
  }
});
