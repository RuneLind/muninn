/**
 * Markdown → email HTML. The fourth {@link BlockRenderer}, beside web, telegram
 * and slack, so a new `Block` variant is a compile error here too.
 *
 * Why a separate renderer instead of reusing `formatWebHtml`: mail clients drop
 * `<style>` blocks and ignore classes, and `formatWebHtml`'s components are
 * class-driven `<div>`s whose entire appearance lives in the page's CSS. Pasted
 * into a mail client, a `<div class="callout callout-warn">` is an unstyled
 * paragraph and a `<details>` is a body of text with no way to tell it was
 * collapsed. So every rule here rides an inline `style=` attribute, and anything
 * that cannot survive as inline style degrades to something readable rather than
 * to nothing.
 *
 * Deliberately conservative: no flexbox, no CSS variables, no pseudo-elements, no
 * `<details>`. Table cells carry their own borders (a bare `<table>` renders
 * borderless in most clients). Colours are a fixed light palette — a mail body
 * has no theme to follow, and a dark-mode client inverts it on its own terms.
 */

import {
  parseBlocks,
  scanInlineComponents,
  normalizeCalloutTone,
  normalizePillTone,
  normalizeVerdictValue,
  normalizeFactVerdict,
  FACT_VERDICT_MARK,
  FACT_VERDICT_WORD,
  FACT_COUNT_WORD,
  parseMeterAttrs,
  firstCodeBlock,
  parseChecklist,
  runChecklistBody,
  parseResolvedDate,
  historicLeadText,
  resolvedLeadText,
  laneFromAttrs,
  laneLeadText,
} from "./markdown-ast.ts";
import type { Block, ChecklistRow, FactVerdict } from "./markdown-ast.ts";
import { tldrFallbackLabel } from "./genre-lists.ts";
import { statusRows, visibleText } from "./report-top.ts";
import { questionLeadText } from "./question.ts";
import { nestedChildren, ordinals, renderBlocks, type BlockRenderer, type RenderedChild } from "./block-renderer.ts";
import { parseEmbedAttrs } from "./embed.ts";
import { blockFileLine, parseQueryAttrs, queryLead, queryResultLine, renderCodeSpans } from "./query-block.ts";
import {
  Placeholders,
  escapeHtml,
  ESCAPED_EMPHASIS_SOURCES,
  parkLeftoverStarRuns,
  LINKABLE_TARGET_RE,
} from "./markdown-core.ts";

type ComponentBlock = Extract<Block, { type: "component" }>;
const isTab = (b: Block): b is ComponentBlock => b.type === "component" && b.name === "Tab";

// ── Inline style vocabulary ──────────────────────────────────────────────────
// One place per role, so the renderer below reads as structure rather than as a
// wall of style strings.

const TEXT = "#1f2328";
const DIM = "#57606a";
const BORDER = "#d0d7de";
const SURFACE = "#f6f8fa";
const LINK = "#0969da";

const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

const S = {
  h: (level: number) =>
    `margin:24px 0 8px;font-size:${[22, 19, 17, 16, 15, 14][Math.min(level, 6) - 1]}px;` +
    `font-weight:600;line-height:1.3;color:${TEXT};`,
  p: `margin:0 0 12px;line-height:1.55;color:${TEXT};`,
  list: `margin:0 0 12px;padding-left:22px;line-height:1.55;color:${TEXT};`,
  li: "margin:0 0 4px;",
  sublist: `margin:4px 0 0;padding-left:22px;line-height:1.55;color:${TEXT};`,
  itemP: "margin:6px 0 0;",
  pre:
    `margin:0 0 12px;padding:12px;background:${SURFACE};border:1px solid ${BORDER};` +
    `border-radius:6px;overflow-x:auto;font-family:${MONO};font-size:13px;line-height:1.45;`,
  code: `padding:1px 4px;background:${SURFACE};border-radius:4px;font-family:${MONO};font-size:13px;`,
  quote: `margin:0 0 12px;padding:2px 0 2px 12px;border-left:3px solid ${BORDER};color:${DIM};`,
  hr: `border:0;border-top:1px solid ${BORDER};margin:20px 0;`,
  table: `border-collapse:collapse;margin:0 0 12px;font-size:14px;`,
  th: `border:1px solid ${BORDER};padding:6px 10px;background:${SURFACE};text-align:left;font-weight:600;`,
  td: `border:1px solid ${BORDER};padding:6px 10px;vertical-align:top;`,
  link: `color:${LINK};text-decoration:underline;`,
  dim: `color:${DIM};font-size:13px;`,
} as const;

/** Callout accent per tone — the one thing a callout has that a plain box hasn't. */
const CALLOUT_ACCENT: Record<"info" | "warn" | "good" | "bad", string> = {
  info: "#0969da",
  warn: "#bf8700",
  good: "#1a7f37",
  bad: "#cf222e",
};

const VERDICT_COLOR = { yes: "#1a7f37", no: "#cf222e" } as const;

const FACT_COLOR: Record<FactVerdict, string> = {
  ok: "#1a7f37",
  warn: "#bf8700",
  bad: "#cf222e",
  unknown: DIM,
};

/**
 * Convert markdown to inline-styled HTML suitable for pasting into an email.
 * Returns a document FRAGMENT (no `<html>`/`<body>`) — the caller decides whether
 * it becomes a mail body, a clipboard payload or a preview pane.
 */
export function formatEmailHtml(text: string): string {
  return renderBlocks(parseBlocks(text), emailRenderer).replace(/\n{3,}/g, "\n\n").trim();
}

/** A list item's text, a continuation line after a `<br>`. */
function itemEmail(text: string): string {
  return text.split("\n").map(renderInline).join("<br>");
}

/** A further paragraph of a list item, inside its `<li>`. */
function itemParaEmail(text: string): string {
  return `<p style="${S.itemP}">${itemEmail(text)}</p>`;
}

function childrenEmail(children: RenderedChild[] | undefined): string {
  return children?.map((c) => (c.kind === "para" ? itemParaEmail(c.text) : c.out)).join("") ?? "";
}

/** Checklist rows as a styled `<ul>`, a nested list inside its parent row; a
 *  nested row with no task marker is an ordinary bullet (or number). */
function checklistEmail(
  rows: ChecklistRow[],
  depth: number,
  ordered = false,
  start = 1,
  values?: (number | undefined)[],
  /** A `RunChecklist` step list: an ordered one writes each step's number. */
  steps = false,
): string {
  const nums = steps && ordered ? ordinals(start, rows.length, values) : undefined;
  const lis = rows
    .map((it, k) => {
      const nested = (it.children ?? [])
        .map((c) =>
          c.type === "code_block"
            ? emailRenderer.code_block(c)
            : c.type === "paragraph"
              ? itemParaEmail(c.text)
              : checklistEmail(c.rows, depth + 1, c.ordered, c.start, c.values),
        )
        .join("");
      const v = values?.[k];
      if (it.plain) return `<li style="${S.li}"${v === undefined ? "" : ` value="${v}"`}>${itemEmail(it.text)}${nested}</li>`;
      return (
        `<li style="${S.li}list-style:none;">` +
        (nums ? `<span style="color:${DIM};">${nums[k]}.</span> ` : "") +
        `<span style="color:${it.checked ? VERDICT_COLOR.yes : DIM};">${it.checked ? "☑" : "☐"}</span> ` +
        `${itemEmail(it.text)}${nested}</li>`
      );
    })
    .join("");
  const tag = ordered ? "ol" : "ul";
  const style = depth > 0 ? S.sublist : `${S.list}padding-left:4px;`;
  return `<${tag} style="${style}"${ordered && start !== 1 ? ` start="${start}"` : ""}>${lis}</${tag}>`;
}

const emailRenderer: BlockRenderer = {
  code_block: (block) => `<pre style="${S.pre}"><code>${escapeHtml(block.code)}</code></pre>`,
  hr: () => `<hr style="${S.hr}">`,
  heading(block) {
    const tag = `h${Math.min(block.level + 1, 6)}`;
    return `<${tag} style="${S.h(block.level + 1)}">${renderInline(block.content)}</${tag}>`;
  },
  blockquote: (lines) =>
    `<blockquote style="${S.quote}">${lines.map(renderInline).join("<br>")}</blockquote>`,
  ul: (items, nest) =>
    `<ul style="${nest.depth > 0 ? S.sublist : S.list}">` +
    items.map((i, k) => `<li style="${S.li}">${itemEmail(i)}${childrenEmail(nest.children[k])}</li>`).join("") +
    `</ul>`,
  ol: (items, start, nest) =>
    `<ol style="${nest.depth > 0 ? S.sublist : S.list}"${start !== 1 ? ` start="${start}"` : ""}>` +
    items
      .map((i, k) => {
        const v = nest.values?.[k];
        return `<li style="${S.li}"${v === undefined ? "" : ` value="${v}"`}>${itemEmail(i)}${childrenEmail(nest.children[k])}</li>`;
      })
      .join("") +
    `</ol>`,
  table(headers, rows) {
    const thead =
      "<thead><tr>" + headers.map((h) => `<th style="${S.th}">${renderInline(h)}</th>`).join("") + "</tr></thead>";
    const tbody =
      "<tbody>" +
      rows
        .map((row) => "<tr>" + row.map((c) => `<td style="${S.td}">${renderInline(c)}</td>`).join("") + "</tr>")
        .join("") +
      "</tbody>";
    return `<table style="${S.table}" cellspacing="0" cellpadding="0">${thead}${tbody}</table>`;
  },
  component(name, attrs, children, rawChildren) {
    switch (name) {
      case "Callout": {
        // A resolved callout: good-tone accent and a "✓ <date> · <title>" line;
        // no <details> in mail, so the body stays open under it.
        const resolved = parseResolvedDate(attrs.resolved);
        const accent = CALLOUT_ACCENT[resolved ? "good" : normalizeCalloutTone(attrs.tone)];
        const titleText = resolved ? resolvedLeadText(resolved, attrs.title) : attrs.title?.trim();
        const title = titleText
          ? `<div style="font-weight:600;margin:0 0 6px;color:${accent};">${escapeHtml(titleText)}</div>`
          : "";
        return (
          `<div style="margin:0 0 12px;padding:10px 14px;background:${SURFACE};` +
          `border-left:3px solid ${accent};border-radius:0 6px 6px 0;">${title}${children}</div>`
        );
      }
      case "Verdict": {
        const value = normalizeVerdictValue(attrs.value);
        const label = children.trim() || (value === "yes" ? "Yes" : "No");
        return verdictSpan(value, label);
      }
      case "Pill":
        return pillSpan(normalizePillTone(attrs.tone), children.trim());
      case "Figure": {
        const caption = attrs.caption
          ? `<div style="${S.dim}margin-top:6px;">${escapeHtml(attrs.caption)}</div>`
          : "";
        return `<div style="margin:0 0 12px;">${children}${caption}</div>`;
      }
      case "Embed":
        return `<div style="${S.dim}margin:0 0 12px;">Embedded page: ${escapeHtml(parseEmbedAttrs(attrs)?.src ?? "invalid embed")}</div>`;
      case "FileRef":
        return `<code style="${S.code}">${children.trim() || escapeHtml(attrs.path ?? "")}</code>`;
      case "ComparisonTable":
        return children;
      case "Meter": {
        const meter = parseMeterAttrs(attrs);
        // No bar: a `width:%` div inside a mail client is a coin flip, and a
        // half-drawn bar misstates the value. The number always reads.
        if (!meter) return children;
        return `<div style="margin:0 0 8px;color:${TEXT};">${children}: <strong>${meter.value}/${meter.max}</strong></div>`;
      }
      case "Diff": {
        const fence = firstCodeBlock(rawChildren);
        if (!fence) return children;
        return `<pre style="${S.pre}"><code>${escapeHtml(fence.code)}</code></pre>`;
      }
      case "FileTree":
        return children; // the rendered fence IS the tree
      case "Checklist": {
        const items = parseChecklist(rawChildren);
        if (items.length === 0) return children;
        return checklistEmail(items, 0);
      }
      case "AnnotatedCode": {
        const fence = firstCodeBlock(rawChildren);
        if (!fence) return children;
        const file = attrs.file
          ? `<div style="${S.dim}font-family:${MONO};margin:0 0 4px;">${escapeHtml(attrs.file)}</div>`
          : "";
        const notes = renderBlocks(
          rawChildren.filter((b) => b.type !== "code_block"),
          emailRenderer,
        );
        return `<div style="margin:0 0 12px;">${file}<pre style="${S.pre}"><code>${escapeHtml(fence.code)}</code></pre>${notes}</div>`;
      }
      case "CodeTabs": {
        const tabs = rawChildren.filter(isTab);
        // No tab bar is possible without JS, so every tab is rendered in sequence
        // under its own label — the reader sees all of them rather than one.
        if (tabs.length === 0) return children;
        return tabs
          .map((t, i) => emailRenderer.component("Tab", { label: t.attrs.label ?? `Tab ${i + 1}` },
            renderBlocks(t.children, emailRenderer), t.children))
          .join("");
      }
      case "Tab": {
        const label = attrs.label ? escapeHtml(attrs.label) : "Tab";
        return `<div style="margin:0 0 12px;"><div style="${S.dim}font-weight:600;margin:0 0 4px;">${label}</div>${children}</div>`;
      }
      case "Fact": {
        const v = normalizeFactVerdict(attrs.v);
        if (!children.trim()) return factMarker(v);
        return (
          `<div style="margin:0 0 12px;padding-left:10px;border-left:3px solid ${FACT_COLOR[v]};">` +
          `${children} ${factMarker(v)}</div>`
        );
      }
      case "Fold": {
        // No fold in mail either: the title becomes a run-in heading and the body
        // renders open, the way the FactCheck appendix below does.
        const foldTitle = attrs.title?.trim() ?? "";
        const teaser = attrs.summary?.trim();
        const teaserHtml = teaser
          ? `${foldTitle ? " — " : ""}<span style="font-weight:400;color:${DIM};">${escapeHtml(teaser)}</span>`
          : "";
        const title = foldTitle || teaser
          ? `<div style="font-weight:600;margin:0 0 6px;color:${TEXT};">${escapeHtml(foldTitle)}${teaserHtml}</div>`
          : "";
        return `<div style="margin:0 0 12px;">${title}${children}</div>`;
      }
      case "Historic":
        // No CSS dimming in mail: a dim lead line names what superseded the body.
        return (
          `<div style="margin:0 0 12px;">` +
          `<div style="${S.dim}font-style:italic;margin:0 0 6px;">${escapeHtml(historicLeadText(attrs))}</div>` +
          `${children}</div>`
        );
      // No grid in mail: each lane is a bold label line (+ " — since <date>")
      // over its items, the block itself only their sequence.
      case "NextMoves":
        return `<div style="margin:0 0 12px;">${children}</div>`;
      case "Lane":
        return (
          `<div style="margin:0 0 12px;">` +
          `<div style="font-weight:600;margin:0 0 6px;color:${TEXT};">` +
          `${escapeHtml(laneLeadText(laneFromAttrs(attrs, rawChildren)))}</div>${children}</div>`
        );
      case "Query": {
        // No card and no file read in mail: lead lines, the body, the result's name.
        const q = parseQueryAttrs(attrs);
        const { head, answer } = queryLead(q);
        const inline = (s: string) => renderCodeSpans(s, escapeHtml, (c) => `<code style="${S.code}">${escapeHtml(c)}</code>`);
        const result = queryResultLine(q);
        return (
          `<div style="margin:0 0 12px;">` +
          (head ? `<div style="font-weight:600;margin:0 0 6px;color:${TEXT};">${inline(head)}</div>` : "") +
          (answer ? `<div style="margin:0 0 6px;">${inline(answer)}</div>` : "") +
          children +
          (result ? `<div style="${S.dim}margin:6px 0 0;">${escapeHtml(result)}</div>` : "") +
          `</div>`
        );
      }
      case "CaseBoard":
      case "DeltaTable":
      case "Diagram":
      case "Steps": {
        // No file read in mail: the body (a DeltaTable's pipe table renders as
        // a table, with no delta), then the file's name.
        const line = blockFileLine(name, attrs);
        return children + (line ? `<div style="${S.dim}margin:6px 0 12px;">${escapeHtml(line)}</div>` : "");
      }
      case "Tldr":
        return (
          `<div style="margin:0 0 12px;">` +
          `<div style="font-weight:600;margin:0 0 6px;color:${TEXT};">${escapeHtml(tldrFallbackLabel(attrs.label))}:</div>` +
          `${children}</div>`
        );
      // Nothing to collapse in mail: the «Mer om saken» part in full.
      case "More":
        return children;
      // The two tables as written, under the title: only the wiki reader draws a rule.
      case "TryRule": {
        const title = visibleText(attrs.title ?? "");
        return title ? `<div style="margin:0 0 6px;color:${TEXT};"><strong>${escapeHtml(title)}</strong></div>${children}` : children;
      }
      // The edge table as written: only the wiki reader draws the map.
      case "SystemMap":
      // The two tables as written: only the wiki reader draws a story.
      case "Story":
      // The table as written: only the wiki reader draws a chart.
      case "Chart":
        return children;
      // The list as written: only the wiki reader draws a rule tree.
      case "RuleTree":
        return children;
      // The list as written: only the wiki reader draws a page chain.
      case "PageChain":
        return children;
      // The list as written: only the wiki reader marks the terms.
      case "Glossary":
        return children;
      // One plain line per row, other blocks in place.
      case "StatusRows":
        return rawChildren
          .map((b) =>
            b.type === "ul" || b.type === "ol"
              ? `<div style="margin:0 0 12px;">${statusRows([b]).map((r, k) => `<div style="margin:0 0 4px;color:${TEXT};">${renderInline(r.text)}${nestedChildren(b.nested?.[k], emailRenderer, (t) => `<p style="margin:4px 0 0;">${itemEmail(t)}</p>`).join("")}</div>`).join("")}</div>`
              : renderBlocks([b], emailRenderer),
          )
          .join("\n");
      // The list as written: dates and ids stay text, labelled rows stay items.
      case "Timeline":
      case "DecisionLog":
        return children;
      case "RunChecklist": {
        // Every step list and the blocks between them, in source order.
        const parts = runChecklistBody(rawChildren);
        if (!parts.some((p) => p.kind === "steps")) return children;
        return parts
          .map((p) => (p.kind === "steps" ? checklistEmail(p.list.rows, 0, p.list.ordered, p.list.start, p.list.values, true) : renderBlocks([p.block], emailRenderer)))
          .filter((out) => out.trim() !== "")
          .join("\n");
      }
      case "FactCheck":
        // No <details> in mail — the appendix renders open, under its summary line.
        return (
          `<div style="margin:16px 0 12px;padding-top:12px;border-top:1px solid ${BORDER};">` +
          `<div style="${S.dim}margin:0 0 8px;">${factCheckSummaryHtml(attrs)}</div>${children}</div>`
        );
      case "Question":
        // A plain bordered question: its lead line, then its body. No state.
        return (
          `<div style="margin:12px 0;padding:10px 12px;border:1px solid ${BORDER};border-radius:6px;">` +
          `<div style="font-weight:600;margin:0 0 6px;color:${TEXT};">${escapeHtml(questionLeadText(attrs))}</div>${children}</div>`
        );
      case "Check":
        // Off its step's line it names no step (lint `check-placement`): a
        // paired one prints its body alone.
        return children;
      default: {
        const _exhaustive: never = name;
        return _exhaustive;
      }
    }
  },
  inlineComponent(name, attrs, text) {
    switch (name) {
      case "Verdict": {
        const value = normalizeVerdictValue(attrs.value);
        const label = text.trim() ? escapeHtml(text.trim()) : value === "yes" ? "Yes" : "No";
        return verdictSpan(value, label);
      }
      case "Pill":
        return pillSpan(normalizePillTone(attrs.tone), escapeHtml(text.trim()));
      case "Fact":
        // Reachable only via a direct call — `renderInline` intercepts `Fact` so
        // its wrapped PROSE keeps running through the inline pipeline (escaping it
        // here would render `**1.32 kg**` as literal asterisks). Marker-only.
        return factMarker(normalizeFactVerdict(attrs.v));
      case "Check":
        // Reachable only via a direct call: `renderInline` leaves a paired
        // tag's body in the stream. A step's trailing tag never gets here (`renderList`).
        return escapeHtml(text);
      default: {
        const _exhaustive: never = name;
        return _exhaustive;
      }
    }
  },
  text(lines) {
    // **One `<p>` per markdown PARAGRAPH.** A `text` block carries every line
    // between two structural blocks, blank separators included, so filtering the
    // blanks out and joining the rest with `<br>` fused a whole multi-paragraph
    // post into a single wall of text with no paragraph spacing anywhere — the
    // shape every share's Email tab is in.
    //
    // The blank line still never becomes a `<br>` of its own: `<br>` is a VISIBLE
    // line here (web joins with `\n`, which collapses), so a block that opens with
    // an empty one — as a `FactCheck` claim's evidence does — would otherwise
    // render a stray blank line under every heading. It is a SEPARATOR, and runs
    // of them collapse to one, exactly as in markdown.
    const paras: string[][] = [];
    let current: string[] = [];
    for (const line of lines) {
      if (line.trim() === "") {
        if (current.length) paras.push(current);
        current = [];
        continue;
      }
      current.push(line);
    }
    if (current.length) paras.push(current);
    return paras
      .map((p) => `<p style="${S.p}">${p.map(renderInline).join("<br>")}</p>`)
      .join("");
  },
};

function verdictSpan(value: "yes" | "no", label: string): string {
  return `<span style="color:${VERDICT_COLOR[value]};font-weight:600;">${value === "yes" ? "✅" : "❌"} ${label}</span>`;
}

function pillSpan(tone: "default" | "rec" | "warn", label: string): string {
  const color = tone === "rec" ? VERDICT_COLOR.yes : tone === "warn" ? CALLOUT_ACCENT.warn : DIM;
  return (
    `<span style="display:inline-block;padding:1px 7px;border:1px solid ${color};border-radius:10px;` +
    `color:${color};font-size:12px;">${label}</span>`
  );
}

/** The verdict glyph a `Fact` leaves behind. No chip — there is nothing on a mail
 *  page for it to expand, so the mark is the whole affordance. */
function factMarker(v: FactVerdict): string {
  return `<span style="color:${FACT_COLOR[v]};" title="${escapeHtml(FACT_VERDICT_WORD[v])}">${FACT_VERDICT_MARK[v]}</span>`;
}

/** The `FactCheck` counts line. Same digits-only rule as every other platform: an
 *  absent or garbage count is OMITTED, never rendered as a `0` nobody wrote. */
function factCheckSummaryHtml(attrs: Record<string, string>): string {
  const parts: string[] = [];
  for (const key of ["ok", "warn", "bad", "unknown"] as const) {
    const raw = attrs[key]?.trim();
    if (!raw || !/^\d+$/.test(raw)) continue;
    const n = Number(raw);
    if (Number.isSafeInteger(n)) {
      parts.push(`<span style="color:${FACT_COLOR[key]};">${FACT_VERDICT_MARK[key]} ${n} ${FACT_COUNT_WORD[key]}</span>`);
    }
  }
  const date = attrs.date?.trim();
  const lead = date ? `Fact-checked <strong>${escapeHtml(date)}</strong>` : "Fact-checked";
  return parts.length ? `${lead}: ${parts.join(", ")}` : lead;
}

/** The shared strict word-flanking italics rule, compiled once — the
 *  ENTITY-AWARE variant, because this renderer escapes before it emphasizes and
 *  a quote content-edge therefore arrives as `&quot;`. See
 *  {@link ESCAPED_EMPHASIS_SOURCES}; `u` is required by its `\p{…}` classes. */
const EMAIL_ITALIC_RE = new RegExp(ESCAPED_EMPHASIS_SOURCES.italic, "gu");

/** `***x***` → `<strong><em>x</em></strong>`, rewritten BEFORE the bold pass.
 *  Without it the non-greedy `\*\*(.+?)\*\*` claims the first two stars and the
 *  third leaks into the body as a literal `*` (`<strong>*triple</strong>*`).
 *  Same flanking guards and same edge vocabulary as the italics rule above;
 *  whatever it rejects is parked literal by `parkLeftoverStarRuns`. */
const EMAIL_TRIPLE_RE = new RegExp(ESCAPED_EMPHASIS_SOURCES.triple, "gu");

/** The two COMPOSITION shapes — `**bold *italic***` and `***italic* bold**` —
 *  rewritten BEFORE the triple rule and the park. Round 4: their `***` run is a
 *  real delimiter whose other half is a `**`, so the triple rule cannot claim it
 *  and the park used to swallow it, orphaning the `**` opener onto the NEXT bold
 *  on the line — measured, every following bold inverted and an adjoining link
 *  was swallowed. Same guards and edge vocabulary as the rules above. */
const EMAIL_BOLD_THEN_ITALIC_RE = new RegExp(ESCAPED_EMPHASIS_SOURCES.boldThenItalic, "gu");
const EMAIL_ITALIC_THEN_BOLD_RE = new RegExp(ESCAPED_EMPHASIS_SOURCES.italicThenBold, "gu");

function renderInline(text: string): string {
  const ph = new Placeholders();

  // Inline code FIRST — parking it before the component scan keeps a complete
  // component tag inside backticks literal (the sentinel carries no `<`).
  // Spans pair by the shared exact-N rule (`renderCodeSpans`).
  let result = renderCodeSpans(text, (s) => s, (code) => ph.add("INLINE", `<code style="${S.code}">${escapeHtml(code)}</code>`));

  result = scanInlineComponents(result)
    .map((seg) => {
      if (seg.kind === "text") return seg.text;
      // Off its step's line: a paired `<Check>`'s body stays in the stream as prose.
      if (seg.name === "Check") return seg.text;
      if (seg.name === "Fact") {
        // `Fact` wraps PROSE: park only the generated tags, leave the body in the
        // stream for the escape/bold/link passes below.
        const v = normalizeFactVerdict(seg.attrs.v);
        if (!seg.text) return ph.add("INLINECMP", factMarker(v));
        return (
          ph.add("INLINECMP", `<span style="border-bottom:2px solid ${FACT_COLOR[v]};">`) +
          seg.text +
          ph.add("INLINECMP", "</span>") +
          ph.add("INLINECMP", ` ${factMarker(v)}`)
        );
      }
      return ph.add("INLINECMP", emailRenderer.inlineComponent(seg.name, seg.attrs, seg.text));
    })
    .join("");

  // Slack-style angle-bracket links → markdown, before the escape hides them.
  result = result.replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, "[$2]($1)");
  result = result.replace(/<(https?:\/\/[^>]+)>/g, "[$1]($1)");

  result = escapeHtml(result);

  // Markdown links → <a>, through the SHARED linkable gate Slack uses
  // (`LINKABLE_TARGET_RE`): http/https/mailto, case-insensitive, target trimmed.
  // Spelled locally as a case-SENSITIVE `^https?://` until the review, this
  // column dropped a `mailto:` address and a `HTTPS://X.COM` link to bare label
  // text while the Slack column linked both. Everything else still degrades to
  // its label — a `javascript:` target must never become a live href, and a
  // relative target has nothing to resolve against in a mail client.
  //
  // The generated TAGS are parked, the label is not: the emphasis passes below
  // must reach a `**bold**` link label but must never reach the href. Emitted
  // unparked (as this did until the review), `[the doc](https://ex.com/a/*b*/c)`
  // came out with `<em>` inside its own href.
  result = result.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, url: string) => {
    const target = url.trim();
    return LINKABLE_TARGET_RE.test(target)
      ? ph.add("LINKOPEN", `<a href="${target}" style="${S.link}">`) + label + ph.add("LINKCLOSE", "</a>")
      : label;
  });

  // Composition FIRST — `**a *b***` / `***a* b**` mix a two-star and a three-star
  // delimiter, so neither the triple rule nor the bold pass can see them whole,
  // and the park below would claim the `***` half and orphan the `**` half.
  result = result.replace(EMAIL_BOLD_THEN_ITALIC_RE, "<strong>$1<em>$2</em></strong>");
  result = result.replace(EMAIL_ITALIC_THEN_BOLD_RE, "<strong><em>$1</em>$2</strong>");

  // Triple emphasis BEFORE the bold pass — the non-greedy bold pattern cannot see
  // `***x***` whole and leaves its third star behind.
  result = result.replace(EMAIL_TRIPLE_RE, "<strong><em>$1</em></strong>");
  // …and every 3+ star run the guarded triple rule REJECTED is parked literal
  // here, before the unguardable `\*\*(.+?)\*\*` bold pass can chew on it.
  result = parkLeftoverStarRuns(result, ph);
  result = result.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  // Italics under the shared strict word-flanking rule — the same regex source
  // Slack compiles, so the two cannot drift (`markdown-core.ts`). Telegram and web
  // keep the weaker `(?<!\w)\*([^*]+?)\*(?!\w)`, under which prose arithmetic
  // (`2 * 3 and 4 * 5`) becomes one emphasis span; the four columns are pinned
  // side by side in `markdown-all-platforms.test.ts`.
  result = result.replace(EMAIL_ITALIC_RE, "<em>$1</em>");
  result = result.replace(/(?<!\w)_([^_]+?)_(?!\w)/g, "<em>$1</em>");
  result = result.replace(/~~(.+?)~~/g, "<s>$1</s>");

  return ph.restore(result);
}
