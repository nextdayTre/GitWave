/**
 * markdown.js — compatibility wrapper exporting the clean Markdown DOM renderer
 * powered by `src/core/markdown.ts` and `src/ui/doc-viewer.js`.
 *
 * Strictly obeys Rule 5: zero `innerHTML`.
 */

import { renderDocumentSurface } from "./doc-viewer.js";

/** Render markdown string into an accessible, styled document container. */
export function renderMarkdownDom(markdown, opts = {}) {
  return renderDocumentSurface(markdown, opts);
}
