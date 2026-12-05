# Decision Log: Offline LaTeX Math Rendering (KaTeX)

> Issue: [#5 Support offline LaTeX math rendering (KaTeX) in Markdown preview](https://github.com/burnerous/antigravity-sidecar-studio/issues/5)

## Settled Decisions

1. **Syntax Scope & Anti-False-Positive Rules**
   - **Decision**: Support `$...$` (inline), `$$...$$` (block, single-line & multi-line), `\(...\)` (inline), and `\[...\]` (block); include inline `$` anti-false-positive guards (skip currency/env vars, skip code spans/fences, respect `\$` escapes). Exclude `mhchem` and bare top-level `\begin{...}` environments.
   - **Rationale**: Covers mainstream academic notes and AI-generated Markdown while avoiding extra dependencies and false matches on plain prose.

2. **Integration Architecture & Security Boundary**
   - **Decision**: Add `katex` as the sole pure-JS dependency; register custom `marked` block/inline extensions on an isolated `Marked` instance to emit safe placeholder elements (`[data-ws-math]`), pass through `DOMPurify.sanitize` with **zero relaxation** of `FORBID_TAGS`/`FORBID_ATTR`, and run `katex.render(..., { trust: false })` post-sanitization.
   - **Rationale**: Mirrors the existing `highlight.js` post-render pattern, preserves XSS boundaries, prevents `marked` from mangling `_`/`*`/`\\` inside math, and keeps `lexMarkdownBlocks` block offsets intact for Live Edit.

3. **Scope, Vendor Health & Error Tolerance**
   - **Decision**: Apply only to the Markdown file previewer (`rendered` / `live` / `split` modes), leaving Release Notes (`renderMarkdownSafe`) untouched. Register `katex` assets in `vendorReady` health checks, but degrade gracefully to raw delimited text if `katex` is missing at runtime. Use `throwOnError: false` for inline soft error highlighting on incomplete formulas.
   - **Rationale**: Keeps asset health observable without blocking document readability or interrupting live/split typing.

4. **Selection-to-Quote Extraction**
   - **Decision**: Preserve original delimited LaTeX in `data-ws-math-raw` and restore it when extracting text from selections in `app.js`.
   - **Rationale**: Prevents Chromium `getSelection().toString()` from duplicating `.katex-mathml` + `.katex-html` output and sends clean LaTeX source to agents.

5. **Live Edit Interaction**
   - **Decision**: Minimal change — apply monospace styling (`.is-code`) to `mathBlock` editors without adding new toolbar buttons or in-editor live preview.
   - **Rationale**: Keeps Live Edit focused and reliable; side-by-side live preview is already served by Split mode.

6. **Offline Font Distribution**
   - **Decision**: Serve `/vendor/katex/katex.min.js`, `/vendor/katex/katex.min.css`, and `/vendor/katex/fonts/` directly from `node_modules/katex/dist/` without trimming fonts or rewriting CSS.
   - **Rationale**: ~1.2–1.5 MB zip increase is acceptable and preserves zero-build, zero-maintenance upgrades.
