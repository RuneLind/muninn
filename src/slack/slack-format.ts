import {
  parseBlocks,
  scanInlineComponents,
  normalizeVerdictValue,
  normalizeFactVerdict,
  FACT_VERDICT_MARK,
  FACT_COUNT_WORD,
  parseMeterAttrs,
  parseChecklist,
  runChecklistBody,
  parseResolvedDate,
  historicLeadText,
  resolvedLeadText,
  laneFromAttrs,
  laneLeadText,
} from "../format/markdown-ast.ts";
import type { ChecklistChild, ChecklistRow } from "../format/markdown-ast.ts";
import { tldrFallbackLabel } from "../format/genre-lists.ts";
import {
  replaceAngleLinks,
  replaceAnglePipeLinks,
  replaceDelimitedOnLine,
  replaceHtmlAnchors,
  replaceMarkdownLinks,
  stripTagShapesNoNul,
} from "../format/linear-scan.ts";
import { statusRows, visibleText } from "../format/report-top.ts";
import { questionLeadText } from "../format/question.ts";
import { parseEmbedAttrs } from "../format/embed.ts";
import { blockFileLine, parseQueryAttrs, queryLead, queryResultLine, renderCodeSpans } from "../format/query-block.ts";
import { nestedChildren, ordinals, renderBlocks, textListItems, type BlockRenderer } from "../format/block-renderer.ts";
import {
  Placeholders,
  escapeHtml,
  RAW_EMPHASIS_SOURCES,
  parkLeftoverStarRuns,
  LINKABLE_TARGET_RE,
} from "../format/markdown-core.ts";

/**
 * Converts Claude's markdown output to Slack mrkdwn.
 * Walks the shared block AST via `renderBlocks`; tables become labeled bullet
 * lists and inline content runs through `renderInline` (which also accepts a
 * few HTML tags Claude occasionally emits and converts them to mrkdwn).
 */
export function formatSlackMrkdwn(text: string): string {
  const rendered = renderBlocks(parseBlocks(text), slackRenderer);
  // Empty items are blanked where they are rendered (`blankEmpty`), and a bare
  // marker line of prose in `text` below, so nothing here reads code content.
  // An empty first parent leaves its child list first: the trim keeps that
  // line's indent (`◦`, a number, a task box); any other leading whitespace goes.
  return rendered
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\s*\n/, "")
    .replace(/^[ \t]+(?=[^ \t])(?![◦☐☑] |\d{1,9}\. )/, "")
    .trimEnd();
}

/** Checklist rows as `☑`/`☐` lines, nested lists indented two spaces per level;
 *  a nested row without a task marker is a `◦` (or its number), not a `☐`. An
 *  ordered `RunChecklist` step list (`steps`) puts each step's number first. */
function checklistText(rows: ChecklistRow[], ordered = false, start = 1, values?: (number | undefined)[], steps = false): string {
  const nums = ordinals(start, rows.length, values);
  const num = (k: number) => (steps && ordered ? `${nums[k]}. ` : "");
  const markers = rows.map((r, k) => (r.plain ? (ordered ? `${nums[k]}.` : "◦") : `${num(k)}${r.checked ? "☑" : "☐"}`));
  const children = rows.map((r) => r.children?.map((c: ChecklistChild) =>
    c.type === "code_block"
      ? { kind: "code" as const, out: slackRenderer.code_block(c) }
      : c.type === "paragraph"
        ? { kind: "para" as const, text: c.text }
        : { kind: "list" as const, out: checklistText(c.rows, c.ordered, c.start, c.values) },
  ));
  return textListItems(markers, rows.map((r) => r.text), { children, depth: 0, loose: false }, renderInline);
}

const slackRenderer: BlockRenderer = {
  code_block: (block) => "```\n" + block.code + "\n```",
  hr: () => "",
  heading: (block) => `*${renderInline(block.content)}*`,
  blockquote: (lines) => lines.map((l) => `> ${renderInline(l)}`).join("\n"),
  ul: (items, nest) => textListItems(items.map(() => (nest.depth > 0 ? "◦" : "-")), items, nest, renderInline, true),
  ol: (items, start, nest) =>
    textListItems(ordinals(start, items.length, nest.values).map((n) => `${n}.`), items, nest, renderInline),
  table: (headers, rows) => renderTable(headers, rows),
  component(name, attrs, children, rawChildren) {
    switch (name) {
      case "Callout": {
        // Nothing collapses in mrkdwn, so a resolved callout keeps its body open
        // under a "✓ <date> · <title>" line.
        const resolved = parseResolvedDate(attrs.resolved);
        if (resolved) {
          return `${resolvedLeadText(resolved, attrs.title, (t) => `*${renderInline(t)}*`)}\n${children}`;
        }
        const title = attrs.title?.trim();
        return title ? `*${renderInline(title)}*\n${children}` : children;
      }
      case "Verdict": {
        const value = normalizeVerdictValue(attrs.value);
        const label = children.trim() || (value === "yes" ? "Yes" : "No");
        return `${value === "yes" ? "✅" : "❌"} ${label}`;
      }
      case "Pill":
        return `[${children.trim()}]`;
      case "Figure":
        return attrs.caption ? `${children}\n${renderInline(attrs.caption)}` : children;
      case "Embed":
        return `Embedded page: ${parseEmbedAttrs(attrs)?.src ?? "invalid embed"}`;
      case "FileRef":
        return children.trim() || renderInline(attrs.path ?? "");
      case "ComparisonTable":
        return children;
      case "Meter": {
        const meter = parseMeterAttrs(attrs);
        if (!meter) return children; // missing/non-numeric value → label as plain text
        return `${children}: ${meter.value}/${meter.max}`;
      }
      case "Diff":
        return children; // fence-as-is: Slack already renders the ``` code block
      case "FileTree":
        return children; // fence-as-is: the indented-path fence renders verbatim
      case "Checklist": {
        const items = parseChecklist(rawChildren);
        if (items.length === 0) return children;
        return checklistText(items);
      }
      case "AnnotatedCode":
        // file line + fence + annotation paragraphs (already in children).
        return attrs.file ? `*${renderInline(attrs.file)}*\n${children}` : children;
      case "CodeTabs":
        // Each Tab child already rendered itself as a `— label —` section.
        return children;
      case "Tab":
        return attrs.label ? `— ${renderInline(attrs.label)} —\n${children}` : children;
      case "Fact":
        // The passage itself is the content; the chip is a reader affordance with
        // no plain-text equivalent worth the noise, so only the verdict glyph rides
        // along. Never drop the passage — it is the article's own prose.
        return `${children}${children.trim() ? ` ${FACT_VERDICT_MARK[normalizeFactVerdict(attrs.v)]}` : ""}`;
      case "Fold": {
        // Nothing collapses in mrkdwn: bold run-in title (then " — summary"), body open.
        const title = attrs.title?.trim();
        const teaser = attrs.summary?.trim();
        const lead = [title ? `*${renderInline(title)}*` : "", teaser ? renderInline(teaser) : ""]
          .filter(Boolean)
          .join(" — ");
        return lead ? `${lead}\n${children}` : children;
      }
      case "Historic":
        return `${renderInline(historicLeadText(attrs))}\n${children}`;
      // No grid in mrkdwn: each lane is a bold label line (+ " — since <date>")
      // over its items, the block itself only their sequence.
      case "NextMoves":
        return children;
      case "Lane":
        // The label is the author's plain text, not markdown: escaped, never
        // run through `renderInline` (see `slackLiteral`).
        return `${laneLeadText(laneFromAttrs(attrs, rawChildren), (l) => `*${slackLiteral(l)}*`, slackLiteral)}\n${children}`;
      case "Query": {
        // No card and no file read: lead lines, the body, then the result's
        // name. Attribute text is the author's plain text (`slackLiteral`).
        // A code span keeps its backticks; inside one only `&<>` are escaped,
        // since Slack formats nothing there, and a backtick becomes U+02CB
        // (mrkdwn has no double-backtick span), as in `renderInline`.
        const q = parseQueryAttrs(attrs);
        const { head, answer } = queryLead(q);
        const inline = (s: string) =>
          renderCodeSpans(s, slackLiteral, slackCodeSpan);
        const result = queryResultLine(q);
        return [head ? `*${inline(head)}*` : "", inline(answer), children, result ? slackFileLine(result) : ""]
          .filter(Boolean)
          .join("\n");
      }
      case "CaseBoard":
      case "DeltaTable":
      case "Diagram":
      case "Steps": {
        // No file read: the body (a DeltaTable's pipe table renders as a
        // table, with no delta), then the file's name.
        const line = blockFileLine(name, attrs);
        return [children, line ? slackFileLine(line) : ""].filter(Boolean).join("\n");
      }
      case "Tldr":
        return `*${renderInline(tldrFallbackLabel(attrs.label))}:*\n${children}`;
      // Nothing to collapse here: the «Mer om saken» part in full.
      case "More":
        return children;
      // The two tables as written, under the title: only the wiki reader draws a rule.
      case "TryRule": {
        const title = visibleText(attrs.title ?? "");
        return title ? `*${slackLiteral(title)}*\n${children}` : children;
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
              ? statusRows([b])
                  .map((r, k) =>
                    [renderInline(r.text), ...nestedChildren(b.nested?.[k], slackRenderer, (t) => t.split("\n").map(renderInline).join("\n"))]
                      .map((out, i) => (i === 0 ? out : out.replace(/^(?=.)/gm, "  ")))
                      .join("\n"),
                  )
                  .join("\n")
              : renderBlocks([b], slackRenderer),
          )
          .filter((out) => out.trim() !== "")
          .join("\n\n");
      // The list as written: dates and ids stay text, labelled rows stay items.
      case "Timeline":
      case "DecisionLog":
        return children;
      case "RunChecklist": {
        // Every step list and the blocks between them, in source order.
        const parts = runChecklistBody(rawChildren);
        if (!parts.some((p) => p.kind === "steps")) return children;
        return parts
          .map((p) => (p.kind === "steps" ? checklistText(p.list.rows, p.list.ordered, p.list.start, p.list.values, true) : renderBlocks([p.block], slackRenderer)))
          .filter((out) => out.trim() !== "")
          .join("\n\n");
      }
      case "FactCheck":
        // The collapsed appendix has no fold here, so it degrades to its summary
        // line followed by the per-claim evidence.
        return `${factCheckSummaryText(attrs)}\n${children}`;
      case "Question":
        // No card and no state: a bold lead line naming the question, then its body.
        return `*${slackLiteral(questionLeadText(attrs))}*\n${children}`;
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
        const label = text.trim() || (value === "yes" ? "Yes" : "No");
        return `${value === "yes" ? "✅" : "❌"} ${label}`;
      }
      case "Pill":
        return `[${text.trim()}]`;
      case "Fact":
        return `${text}${text.trim() ? ` ${FACT_VERDICT_MARK[normalizeFactVerdict(attrs.v)]}` : ""}`;
      case "Check":
        // Off its step's line: a paired tag's body rides on as prose, a
        // self-closing one prints nothing. A step's trailing tag never gets here (`renderList`).
        return text;
      default: {
        const _exhaustive: never = name;
        return _exhaustive;
      }
    }
  },
  // A bare `-`/`*`/`•` line of prose renders as nothing, as it always has.
  text: (lines) => lines.map((l) => (/^[•\-*][ \t]*$/.test(l) ? "" : renderInline(l))).join("\n"),
};

/**
 * Tables become labeled bullet lists for Slack.
 *   • *Header1:* val1  *Header2:* val2
 * Single-column tables use simple bullets (• val).
 */
function renderTable(headers: string[], rows: string[][]): string {
  const renderedHeaders = headers.map(renderInline);
  const lines: string[] = [];
  for (const row of rows) {
    if (headers.length === 1) {
      const val = renderInline(row[0] ?? "");
      if (val) lines.push(`• ${val}`);
      continue;
    }
    const parts: string[] = [];
    for (let c = 0; c < headers.length; c++) {
      const val = renderInline(row[c] ?? "");
      if (val) parts.push(`*${renderedHeaders[c]!}:* ${val}`);
    }
    if (parts.length > 0) lines.push(`• ${parts.join("  ")}`);
  }
  return lines.join("\n");
}

/**
 * Markdown `*italic*` → mrkdwn `_italic_`. Slack renders a single `*` as BOLD, so
 * without this pass an italic word arrives looking like a second bold word.
 *
 * The rule itself lives in `markdown-core.ts` ({@link RAW_EMPHASIS_SOURCES}) and is
 * built from the same pieces as the email renderer's variant — one home, so the
 * two cannot drift. Slack takes the RAW variant because it escapes nothing before
 * this pass; email takes the entity-aware one. Its strictness is the whole safety
 * story: an earlier, looser version paired two unrelated asterisks across non-word
 * characters and mangled paths, SQL, regexes and bare URLs. See that constant for
 * the measured cases.
 */
const SLACK_ITALIC_RE = new RegExp(RAW_EMPHASIS_SOURCES.italic, "gu");

/** `***x***` → `*_x_*`, rewritten BEFORE both emphasis passes. Without it the
 *  non-greedy `\*\*(.+?)\*\*` bold pass claims the first two stars and leaves the
 *  third dangling. Carries the SAME flanking guards as the italics rule (round 3 —
 *  the unguarded version re-opened every protected case three stars wide), and
 *  whatever it rejects is parked literal by `parkLeftoverStarRuns` below. */
const SLACK_TRIPLE_RE = new RegExp(RAW_EMPHASIS_SOURCES.triple, "gu");

/** The two COMPOSITION shapes, rewritten BEFORE the triple rule and the park —
 *  `**bold *italic***` → `*bold _italic_*` and `***italic* bold**` → `*_italic_ bold*`.
 *  Round 4: their `***` run is a real delimiter with a `**` on its other side, so
 *  the triple rule can't claim it and the park used to swallow it, orphaning the
 *  `**` opener onto the NEXT bold on the line (measured — every following bold
 *  inverted). Same guards as the rules above; see `markdown-core.ts`. */
const SLACK_BOLD_THEN_ITALIC_RE = new RegExp(RAW_EMPHASIS_SOURCES.boldThenItalic, "gu");
const SLACK_ITALIC_THEN_BOLD_RE = new RegExp(RAW_EMPHASIS_SOURCES.italicThenBold, "gu");

/** `&`, `<` and `>` as the three entities Slack decodes, so `<!channel>` is text, not a mention. */
export function escapeSlackText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** `text` in a code span, where Slack formats nothing. mrkdwn has no double-backtick span, so a backtick becomes U+02CB. */
export function slackCodeSpan(text: string): string {
  return `\`${escapeSlackText(text).replace(/`/g, "\u02CB")}\``;
}

/**
 * Free text as LITERAL mrkdwn: `&`, `<` and `>` as the three entities Slack
 * decodes (so `<!channel>` is text, not a mention, and `Rune & <Co>` survives),
 * and the four emphasis/code delimiters swapped for look-alikes that are not
 * delimiters — mrkdwn has no backslash escape, so a literal `*and*` inside a
 * bold label would otherwise close the bold early. The rule the other three
 * targets apply with `escapeHtml`, for a lane label.
 */
export function slackLiteral(text: string): string {
  return escapeSlackText(text)
    .replace(/\*/g, "\u2217")
    .replace(/_/g, "\uFF3F")
    .replace(/~/g, "\u223C")
    .replace(/`/g, "\u02CB");
}

/**
 * A `Label: file.csv` line (`Resultat:`, `Cases:`, `Table:`): the label as
 * {@link slackLiteral}, the file name in a code span, where Slack formats
 * nothing — so `a_b*.csv` stays `a_b*.csv` instead of look-alike glyphs a
 * reader would copy. A name holding a backtick cannot sit in a span and falls
 * back to the literal line; so does a line with no `: `.
 */
function slackFileLine(line: string): string {
  const k = line.indexOf(": ");
  const name = k === -1 ? "" : line.slice(k + 2);
  if (!name || name.includes("`")) return slackLiteral(line);
  return `${slackLiteral(line.slice(0, k + 2))}${slackCodeSpan(name)}`;
}

function renderInline(text: string): string {
  const ph = new Placeholders();

  // Inline code FIRST — park it before the component scan so a complete
  // component tag inside backticks stays literal code (backticked) instead of
  // being interpreted. The parked sentinel carries no `<`, shielding the code
  // content from the scan below and from the trailing tag-strip.
  // Spans pair by the shared exact-N rule (`renderCodeSpans`). mrkdwn has no
  // double-backtick span, so a backtick in the content becomes U+02CB, the
  // look-alike `slackLiteral` uses, and the span stays one span.
  let result = renderCodeSpans(text, (s) => s, (code) => ph.add("INLINE", `\`${code.replace(/`/g, "\u02CB")}\``));

  // Inline components (Verdict, Pill) on the code-shielded text: substitute each
  // occurrence with its plain-text fallback (✅/❌ + label, or [label]) directly
  // into the string. No parking needed — the fallback is plain mrkdwn, so the
  // label rides through the passes below (the trailing tag-strip neutralizes any
  // tag in the label text).
  result = scanInlineComponents(result)
    .map((seg) =>
      seg.kind === "text" ? seg.text : slackRenderer.inlineComponent(seg.name, seg.attrs, seg.text),
    )
    .join("");

  // Markdown links BEFORE the emphasis passes. Slack's link rewrite used to run
  // last, which meant the `**bold**` pass ran over raw link URLs — `[docs](https://
  // ex.com/a**b**c)` came out with a rewritten URL. Only the generated `<url|`
  // and `>` delimiters are parked (sentinels carry no `<`/`>`, so the trailing
  // tag-strip leaves them alone); the LABEL stays in the stream so bold/italics
  // still render inside link text, as they did when this pass ran last.
  result = replaceMarkdownLinks(result, (_m, label, url) => {
    const target = url.trim();
    if (!LINKABLE_TARGET_RE.test(target)) return label;
    return ph.add("LINKOPEN", `<${target}|`) + label + ph.add("LINKCLOSE", ">");
  });

  // Composition FIRST — `**a *b***` / `***a* b**` mix a two-star and a three-star
  // delimiter, so neither the triple rule nor the bold pass can see them whole,
  // and the park below would claim the `***` half and orphan the `**` half.
  result = result.replace(SLACK_BOLD_THEN_ITALIC_RE, "*$1_$2_*");
  result = result.replace(SLACK_ITALIC_THEN_BOLD_RE, "*_$1_$2*");

  // Triple emphasis BEFORE either single pass — neither can see `***x***` whole.
  result = result.replace(SLACK_TRIPLE_RE, "*_$1_*");

  // …and every 3+ star run the guarded triple rule REJECTED is parked literal
  // here, before the unguardable `\*\*(.+?)\*\*` bold pass can chew on it.
  result = parkLeftoverStarRuns(result, ph);

  // Italics BEFORE the bold rewrite, and both guards are load-bearing (measured on
  // `**b** and *i*`): placed AFTER the bold rewrite, even the `(?<!\*)…(?!\*)`
  // guarded pattern re-reads the just-produced `*b*` and inverts the emphasis.
  result = result.replace(SLACK_ITALIC_RE, "_$1_");
  result = result.replace(/\*\*(.+?)\*\*/g, "*$1*");
  result = result.replace(/~~(.+?)~~/g, "~$1~");

  // Claude occasionally emits raw HTML tags; convert the recognised ones to
  // mrkdwn before the catch-all strip below removes them.
  // Each of these, and the link parks and the strip below, is a linear matcher
  // for the regex it names (F30: `<b>(.*?)<\/b>` and the rest rescanned the
  // line from every unclosed opener).
  result = replaceDelimitedOnLine(result, "<b>", "</b>", (_m, t) => `*${t}*`);
  result = replaceDelimitedOnLine(result, "<i>", "</i>", (_m, t) => `_${t}_`);
  result = replaceDelimitedOnLine(result, "<s>", "</s>", (_m, t) => `~${t}~`);
  result = replaceDelimitedOnLine(result, "<code>", "</code>", (_m, t) => `\`${t}\``);
  result = replaceHtmlAnchors(result, (_m, href, label) => `<${href}|${label}>`);

  // Park Slack-style links so the next pass doesn't strip them.
  result = replaceAnglePipeLinks(result, (_m, url, label) => ph.add("LINK", `<${url}|${label}>`));
  result = replaceAngleLinks(result, (_m, url) => ph.add("LINK", `<${url}>`));

  // Catch-all strip for whatever tag-shaped text is left. `[^>\x00]` is
  // load-bearing: without the NUL exclusion the "tag" body runs THROUGH a
  // placeholder sentinel, so a `<` in a link LABEL swallows the parked `>` and
  // every character up to the next `>` in the document — measured on
  // `[a<b](https://x.com) then more > text`, which lost its trailing prose.
  result = stripTagShapesNoNul(result);

  return ph.restore(result);
}

/** Plain-text counts line for the `FactCheck` appendix — the platforms with no
 *  disclosure widget render this instead of a collapsed summary strip. Absent or
 *  non-numeric counts are omitted, never rendered as a misleading `0`.
 *
 *  Kept byte-identical to the Telegram twin: counts are DIGITS-ONLY (`Number`
 *  alone reads `1e5` as 100000) and the date is escaped (cosmetic here, but the
 *  two formatters must not drift). */
function factCheckSummaryText(attrs: Record<string, string>): string {
  const parts: string[] = [];
  for (const key of ["ok", "warn", "bad", "unknown"] as const) {
    const raw = attrs[key]?.trim();
    if (!raw || !/^\d+$/.test(raw)) continue;
    const n = Number(raw);
    if (Number.isSafeInteger(n)) parts.push(`${n} ${FACT_COUNT_WORD[key]}`);
  }
  const date = attrs.date?.trim();
  const lead = date ? `Fact-checked ${escapeHtml(date)}` : "Fact-checked";
  return parts.length ? `${lead}: ${parts.join(", ")}` : lead;
}
