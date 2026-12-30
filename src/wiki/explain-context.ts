/**
 * Pure context/prompt assembly for the wiki reader's Select-to-Explain feature
 * (`GET /api/wiki/explain`). Given a reader-selected passage, the page it came
 * from, and the wiki's semantic cousins, this module composes the retrieval seed
 * question and the per-wiki synthesis system prompt. The route stays a thin I/O
 * shell: it reads the body + fetches similar titles, then calls
 * {@link buildExplainAskOptions}; it never composes prompts itself.
 *
 * Kept side-effect-free (no Huginn, no `claude` spawn, no filesystem) so the
 * locator + prompt shapes unit-test in isolation — this is the test seam.
 */

import { buildSynthesisSystemPrompt } from "../research/answer.ts";
import { stripFactWrappers } from "../format/markdown-ast.ts";
import { blankSlides } from "../format/slide-address.ts";
import { neutralizePromptFence, toPromptLine } from "../utils/prompt-fence.ts";

/** Server-side cap on the selected passage (chars) — a runaway selection can't blow the prompt. */
export const EXPLAIN_SELECTION_MAX = 1500;
/** Server-side cap on the optional heading/section hint (chars). */
export const EXPLAIN_HEADING_MAX = 200;
/** Chars of the original body kept either side of a located selection. */
export const EXPLAIN_WINDOW = 1200;
/** Bodies at or below this length skip locating — the whole page is sent as the excerpt. */
export const EXPLAIN_FULL_BODY_MAX = 3000;

/** Decode the handful of HTML entities that survive {@link htmlToText}'s tag strip.
 *  Deliberately narrow — named `&amp; &lt; &gt; &quot; &nbsp;` plus numeric
 *  `&#NNN;` / `&#xHH;` (which also covers `&#39;`). `&amp;` is decoded last so a
 *  single `&amp;lt;` folds to `&lt;` rather than double-decoding to `<`. */
function decodeExplainEntities(s: string): string {
  const fromCode = (n: number): string => {
    try {
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    } catch {
      return "";
    }
  };
  return s
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&nbsp;/gi, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => fromCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => fromCode(parseInt(d, 10)))
    .replace(/&amp;/gi, "&");
}

/**
 * Reduce an HTML explainer page to the plain prose a reader would have selected
 * from the RENDERED page, so the same {@link locateExcerpt}/{@link buildExplainAskOptions}
 * that serve markdown pages can run on explainers unchanged. This is an
 * excerpt-quality transform for prompt input, NOT a sanitizer — its output is
 * never re-inserted into HTML.
 *
 * Deterministically:
 *  - drops `<script>`/`<style>`/`<svg>` blocks wholesale (mermaid SVGs are huge
 *    and never selected as prose) and `<!-- comments -->`;
 *  - turns an opening `<hN>` into `\n` + `#`×N + a space so the stripped text
 *    carries markdown-style heading markers that {@link locateHeadingSection}'s
 *    regex still matches (keeping the `ctx` heading hint a live fallback tier);
 *  - emits `\n` at block-level boundary tags (`</p></div></li></h1..6></tr></section></blockquote>`
 *    and `<br>`) so the locator's line-snapping has real lines to snap to;
 *  - replaces every other tag with a single space;
 *  - decodes the common entities and collapses 3+ newlines to 2.
 */
export function htmlToText(html: string): string {
  return decodeExplainEntities(
    html
      // Script/style/svg blocks, content and all.
      .replace(/<(script|style|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      // HTML comments.
      .replace(/<!--[\s\S]*?-->/g, " ")
      // Opening headings → markdown heading markers on their own line.
      .replace(/<h([1-6])\b[^>]*>/gi, (_m, n: string) => "\n" + "#".repeat(Number(n)) + " ")
      // Block-level boundary close tags → newline (line-snapping fodder).
      .replace(/<\/(p|div|li|h[1-6]|tr|section|blockquote)\s*>/gi, "\n")
      // Line breaks.
      .replace(/<br\s*\/?>/gi, "\n")
      // Everything else → single space.
      .replace(/<[^>]+>/g, " "),
  ).replace(/\n{3,}/g, "\n\n");
}

/**
 * Collapse markdown source toward the plain, whitespace-normalized text a reader
 * would have selected from the RENDERED HTML, while recording, for every emitted
 * char, the offset it came from in the ORIGINAL body. That offset map is what
 * lets {@link locateExcerpt} snap a collapsed-space match back to a real body
 * window.
 *
 * "Collapse" strips, deterministically:
 *  - whitespace runs → a single space (leading whitespace dropped entirely);
 *  - the emphasis/code markers `*`, `_`, and backtick (so `**foo**` ≈ `foo`);
 *  - markdown links `[label](url)` → `label` (the URL and brackets vanish).
 *
 * It is intentionally shallow — it does not touch headings `#`, list bullets, or
 * HTML entities — because the selection comes from rendered text and only needs
 * to survive the most common inline-markup mismatches.
 *
 * Exported (beyond {@link locateExcerpt}) for the fact-check integrate path's
 * tier-2 edit resolution: an `old` that fails an exact unique match is retried
 * against the collapsed body and mapped back to raw offsets through this map.
 */
export function collapseWithMap(text: string): { collapsed: string; map: number[] } {
  const chars: string[] = [];
  const map: number[] = [];
  let lastWasSpace = true; // true so any leading whitespace is dropped

  const emit = (ch: string, origIdx: number) => {
    if (/\s/.test(ch)) {
      if (lastWasSpace) return; // collapse runs; drop leading
      chars.push(" ");
      map.push(origIdx);
      lastWasSpace = true;
    } else {
      chars.push(ch);
      map.push(origIdx);
      lastWasSpace = false;
    }
  };

  const n = text.length;
  let i = 0;
  while (i < n) {
    const ch = text[i]!;
    if (ch === "*" || ch === "_" || ch === "`") {
      i++;
      continue; // strip inline markup marker
    }
    if (ch === "[") {
      // Match `[label](url)` and emit only the label; skip the URL wholesale.
      const close = text.indexOf("]", i + 1);
      if (close !== -1 && text[close + 1] === "(") {
        const urlEnd = text.indexOf(")", close + 2);
        if (urlEnd !== -1) {
          for (let j = i + 1; j < close; j++) {
            const lc = text[j]!;
            if (lc === "*" || lc === "_" || lc === "`") continue;
            emit(lc, j);
          }
          i = urlEnd + 1;
          continue;
        }
      }
    }
    emit(ch, i);
    i++;
  }
  return { collapsed: chars.join(""), map };
}

/** ±`EXPLAIN_WINDOW` chars of the original body around a collapsed-space match,
 *  snapped out to line boundaries and trimmed. */
function windowAround(body: string, map: number[], collapsedIdx: number, collapsedLen: number): string {
  const origStart = map[collapsedIdx] ?? 0;
  const origEnd = (map[collapsedIdx + collapsedLen - 1] ?? origStart) + 1;
  let start = Math.max(0, origStart - EXPLAIN_WINDOW);
  let end = Math.min(body.length, origEnd + EXPLAIN_WINDOW);
  // Snap outward to whole lines so the excerpt reads as intact paragraphs — but
  // only when the snap stays small; a single huge line (e.g. an 8k-char table
  // row) would otherwise balloon the excerpt far past the window cap.
  const nlBefore = body.lastIndexOf("\n", start);
  const snappedStart = nlBefore === -1 ? 0 : nlBefore + 1;
  if (start - snappedStart <= EXPLAIN_WINDOW / 2) start = snappedStart;
  const nlAfter = body.indexOf("\n", end);
  const snappedEnd = nlAfter === -1 ? body.length : nlAfter;
  if (snappedEnd - end <= EXPLAIN_WINDOW / 2) end = snappedEnd;
  return body.slice(start, end).trim();
}

/** Locate the markdown section whose heading text contains `heading`
 *  (case-insensitive), from that heading to the next same-or-higher-level
 *  heading, capped at `2 × EXPLAIN_WINDOW`. Null when no heading matches. */
function locateHeadingSection(body: string, heading: string): string | null {
  const needle = heading.trim().toLowerCase();
  if (!needle) return null;
  const lines = body.split("\n");
  let startLine = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(/^(#{1,6})\s+(.*)$/);
    if (m && m[2]!.toLowerCase().includes(needle)) {
      startLine = i;
      level = m[1]!.length;
      break;
    }
  }
  if (startLine === -1) return null;
  let endLine = lines.length;
  for (let i = startLine + 1; i < lines.length; i++) {
    const m = lines[i]!.match(/^(#{1,6})\s+/);
    if (m && m[1]!.length <= level) {
      endLine = i;
      break;
    }
  }
  return lines.slice(startLine, endLine).join("\n").trim().slice(0, 2 * EXPLAIN_WINDOW);
}

/**
 * Best-effort locate the reader's `selection` inside the markdown `body` and
 * return a bounded excerpt around it. The selection comes from rendered HTML and
 * the body is markdown source, so an exact `indexOf` usually fails — the locator
 * is deliberately tolerant, in order:
 *  1. Whitespace/markup-collapse both, match the collapsed selection, map back.
 *  2. Retry with only the first 80 collapsed chars of the selection.
 *  3. If a `heading` hint is given, return that markdown section.
 *  4. Fall back to the head of the body (`2 × EXPLAIN_WINDOW` chars).
 * Bodies ≤ {@link EXPLAIN_FULL_BODY_MAX} skip all of this and return whole.
 */
export function locateExcerpt(rawBody: string, selection: string, heading?: string): string {
  // Strip inline `<Fact>` annotations FIRST. The selection comes from rendered
  // HTML, where the wrapper is a chip and a coloured underline — not text — so on an
  // annotated page a selection that starts inside a marked passage could never match
  // the source, and the locator silently degraded to the head of the body.
  //
  // Deliberately HERE and not inside `collapseWithMap`: that function is also the
  // integrate resolver's tier-2 machinery, whose `collapsedRescueRisk` gate counts
  // exactly the delimiters `collapseWithMap` discards. Teaching it to drop tags too
  // would widen those counts and start false-dropping edits that resolve today.
  const body = stripFactWrappers(rawBody);
  if (body.length <= EXPLAIN_FULL_BODY_MAX) return body.trim();

  // A selection holds no word of a slide the page quotes, drawn or not.
  const { collapsed: cBody, map } = collapseWithMap(blankSlides(body));
  const cSel = collapseWithMap(selection).collapsed.trim();

  const tryHit = (needle: string): string | null => {
    if (!needle) return null;
    const idx = cBody.indexOf(needle);
    if (idx === -1) return null;
    return windowAround(body, map, idx, needle.length);
  };

  // Step 1: full collapsed selection.
  const full = tryHit(cSel);
  if (full) return full;

  // Step 2: prefix of the collapsed selection (long selections often mismatch on
  // a trailing link/footnote the rendered text carried differently).
  const prefix = tryHit(cSel.slice(0, 80));
  if (prefix) return prefix;

  // Step 3: heading hint.
  if (heading) {
    const section = locateHeadingSection(body, heading);
    if (section) return section;
  }

  // Step 4: head of the body.
  return body.slice(0, 2 * EXPLAIN_WINDOW).trim();
}

/**
 * The user-facing question string — also the retrieval seed (fed through
 * `buildRetrievalQuestion` verbatim, so the decomposer sees the selection), the
 * `/agents` run name, and the citation-log key. Keeps the selection quoted so
 * the model knows exactly what to explain.
 */
export function buildExplainQuestion(selection: string, pageTitle: string): string {
  return `Explain this passage from "${pageTitle}": "${selection.trim()}"`;
}

/**
 * The article-context block appended to the synthesis system prompt: the page's
 * metadata, the excerpt around the selection, and (when non-empty) the wiki's
 * related pages, followed by the explain instruction. The related-pages line is
 * omitted entirely when `similarTitles` is empty (degrade path — no dangling
 * "Related pages: " label).
 */
export function buildExplainContextBlock(input: {
  meta: { title: string; tags: string[]; type: string };
  excerpt: string;
  similarTitles: string[];
}): string {
  const { meta, excerpt, similarTitles } = input;
  const promptLine = (field: string) => neutralizePromptFence(toPromptLine(field));
  const lines = [
    "ARTICLE CONTEXT (the passage the reader selected comes from this page):",
    `Title: ${promptLine(meta.title)}   Tags: ${meta.tags.map(promptLine).join(", ")}   Type: ${promptLine(meta.type)}`,
    "Excerpt around the selection:",
    '"""',
    neutralizePromptFence(excerpt),
    '"""',
  ];
  if (similarTitles.length) {
    lines.push(`Related pages in this wiki: ${similarTitles.map(promptLine).join(", ")}`);
  }
  lines.push("");
  lines.push(
    "Explain the selected passage for a reader of this article: what it means, where it " +
      "comes from, and what the wiki's sources add. Ground claims in the numbered sources; " +
      "the article context above is background, not a citable source. If the sources don't " +
      "cover something, say so.",
  );
  return lines.join("\n");
}

/**
 * End-to-end composition for the explain route: locate the excerpt, build the
 * question, and assemble the per-wiki synthesis system prompt (framing line +
 * shared rules body, via `buildSynthesisSystemPrompt`, then the context block).
 * The route supplies the raw body + similar titles and never composes prompts
 * itself — this is the thin-I/O-shell seam and the primary unit-test entry point.
 */
export function buildExplainAskOptions(input: {
  meta: { title: string; tags: string[]; type: string };
  body: string;
  sel: string;
  ctx?: string;
  similarTitles: string[];
  wikiName: string;
}): { question: string; systemPrompt: string } {
  const { meta, body, sel, ctx, similarTitles, wikiName } = input;
  const excerpt = locateExcerpt(body, sel, ctx);
  const question = buildExplainQuestion(sel, meta.title);
  const contextBlock = buildExplainContextBlock({ meta, excerpt, similarTitles });
  const systemPrompt =
    buildSynthesisSystemPrompt(
      `You explain passages from the "${wikiName}" knowledge wiki, using ONLY the numbered sources provided in the user message.`,
    ) +
    "\n\n" +
    contextBlock;
  return { question, systemPrompt };
}
