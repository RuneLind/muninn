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
import { replaceMarkdownLinks, replaceTagShapes } from "../format/linear-scan.ts";
import { statusRows, visibleText } from "../format/report-top.ts";
import { questionLeadText } from "../format/question.ts";
import { nestedChildren, ordinals, renderBlocks, textListItems, type BlockRenderer } from "../format/block-renderer.ts";
import { parseEmbedAttrs } from "../format/embed.ts";
import { Placeholders, escapeHtml } from "../format/markdown-core.ts";
import { blockFileLine, parseQueryAttrs, queryLead, queryResultLine, renderCodeSpans } from "../format/query-block.ts";
import { splitMessage } from "../utils/split-message.ts";

/**
 * Converts Claude's markdown output to Telegram-safe HTML.
 * Walks the shared block AST via `renderBlocks`; each block emits Telegram's
 * HTML subset and inline content runs through `renderInline`.
 */
export function formatTelegramHtml(text: string): string {
  // The two raw-tag marks (`RAW_OPEN`, `RAW_CLOSE`) never come from the source.
  const rendered = balanceTags(renderBlocks(parseBlocks(text.replace(RAW_MARKS, "\uFFFD")), telegramRenderer));
  return rendered.replace(/\n{3,}/g, "\n\n").trim();
}

/** A model-written tag body (between `<` and `>`) kept as a tag: a close, a bare open,
 *  or one of Telegram's attribute forms (`a href`, `code class="language-…"`,
 *  `tg-emoji emoji-id`, `blockquote expandable`) with either quote and optional spaces
 *  around `=` and before `>`. Anything else — another attribute, another name,
 *  comparison prose like `a<b and c>d` — is escaped. Code blocks never pass through it
 *  (the renderer writes `<code class="language-c#">`, which this would refuse). */
const TG_RAW_TAG = new RegExp(
  "^(?:/(b|i|u|s|a|code|pre|tg-spoiler|tg-emoji|blockquote)" +
    "|(b|i|u|s|code|pre|tg-spoiler|blockquote)" +
    `|a\\s+href\\s*=\\s*(?:"([^"]*)"|'([^']*)')` +
    `|code\\s+class\\s*=\\s*(?:"language-([\\w+-]+)"|'language-([\\w+-]+)')` +
    `|tg-emoji\\s+emoji-id\\s*=\\s*(?:"(\\d+)"|'(\\d+)')` +
    `|(blockquote)\\s+expandable(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[\\w-]+))?` +
    ")\\s*$",
  "i",
);

/** A raw tag body in the renderer's canonical form (`<A HREF='x' >` → `<a href="x">`),
 *  or null when it is not a tag Telegram should see. */
function canonicalRawTag(inner: string): string | null {
  const m = TG_RAW_TAG.exec(inner);
  if (!m) return null;
  const [, close, bare, hrefDq, hrefSq, langDq, langSq, emojiDq, emojiSq, expandable] = m;
  if (close) return `</${close.toLowerCase()}>`;
  if (bare) return `<${bare.toLowerCase()}>`;
  const href = hrefDq ?? hrefSq;
  if (href !== undefined) return `<a href="${href.replace(/"/g, "&quot;")}">`;
  const lang = langDq ?? langSq;
  if (lang) return `<code class="language-${lang}">`;
  const emoji = emojiDq ?? emojiSq;
  if (emoji) return `<tg-emoji emoji-id="${emoji}">`;
  return expandable ? "<blockquote expandable>" : null;
}

/** A kept model-written tag travels from `renderInline` to `balanceTags` as
 *  `RAW_OPEN + body + RAW_CLOSE`, so the balance pass tells it from a tag the
 *  renderer wrote (every literal `<` left in a render). */
const RAW_OPEN = "\uE000";
const RAW_CLOSE = "\uE001";
const RAW_MARKS = /[\uE000\uE001]/g;

/** Model-written tags in one run of inline text: a Telegram tag is marked raw, any
 *  other tag shape and every stray `<` become text. A body holding a placeholder
 *  sentinel (`<a href="`x`">`) is never a tag: its restore would put markup inside it. */
function markRawTags(text: string): string {
  return replaceTagShapes(text, (_match, inner) =>
    !inner.includes("\x00") && canonicalRawTag(inner) ? `${RAW_OPEN}${inner}${RAW_CLOSE}` : `&lt;${inner}&gt;`,
  ).replace(/</g, "&lt;");
}

/** Every tag in a render: a marked raw tag (group 1, its body) or a renderer tag
 *  (group 2 `/` or empty, group 3 its name). */
const RENDER_TOKEN = /\uE000([^\uE000\uE001]*)\uE001|<(\/?)([a-z][a-z-]*)[^<>]*>/g;

type TagToken = { at: number; end: number; close: boolean; name: string; raw: boolean; text: string; source: string };

/** Pops a repair may spend, per tag, before every raw tag goes out as text instead:
 *  each crossing closes and reopens what lies above it, so `<b>`×N `<i>`×N `</b>`×N
 *  would cost N². The renderer's own crossings stay within its four emphasis tags. */
const REPAIR_BUDGET_PER_TAG = 8;

/**
 * Balance by construction, over the whole render (a raw span may cross lines).
 * A render that already nests, tag by tag on name alone, goes out byte-identically.
 * Any other:
 * 1. Pair: a close pairs with the nearest unpaired open of its name and origin
 *    (renderer or model-written). An unpaired raw tag goes out as text (`<b>unclosed`,
 *    `**Note <i> here**`); the renderer's own tags always pair.
 * 2. Nest: a close whose open is not on top closes the tags above it, closes, and
 *    reopens them (HTML's adoption agency). The renderer's `***x***` gives
 *    `<b><i>x</b></i>`, sent as `<b><i>x</i></b>`; a raw tag crossing a markdown one
 *    (`**a <i>b** c</i>`) is split around it. A reopened tag that wraps nothing is dropped.
 * No tag the renderer wrote is ever escaped.
 */
function balanceTags(html: string): string {
  const tokens: TagToken[] = [];
  for (const m of html.matchAll(RENDER_TOKEN)) {
    const end = m.index + m[0].length;
    if (m[1] === undefined) {
      tokens.push({ at: m.index, end, close: m[2] === "/", name: m[3]!, raw: false, text: m[0], source: m[0] });
      continue;
    }
    const text = canonicalRawTag(m[1])!;
    const name = /^<\/?([a-z-]+)/.exec(text)![1]!;
    tokens.push({ at: m.index, end, close: text[1] === "/", name, raw: true, text, source: text.replace(/</g, "&lt;").replace(/>/g, "&gt;") });
  }
  if (nestsAsWritten(tokens)) return html.replace(RENDER_TOKEN, (tag, body?: string) => (body === undefined ? tag : canonicalRawTag(body)!));
  const pair = pairTags(tokens);
  return (
    nestTags(html, tokens, pair, tokens.length * REPAIR_BUDGET_PER_TAG) ??
    nestTags(html, tokens, pair.map((p, k) => (tokens[k]!.raw ? -1 : p)), Infinity)!
  );
}

/** Every close closes the open on top, by name alone, and nothing stays open: the
 *  render goes out as written, whichever origin each tag has. */
function nestsAsWritten(tokens: TagToken[]): boolean {
  const stack: string[] = [];
  for (const t of tokens) {
    if (!t.close) stack.push(t.name);
    else if (stack.pop() !== t.name) return false;
  }
  return stack.length === 0;
}

/** Each token's pair id (its open's index), or -1 when it pairs with nothing. */
function pairTags(tokens: TagToken[]): number[] {
  const pair = tokens.map(() => -1);
  const opens = new Map<string, number[]>();
  for (const [k, t] of tokens.entries()) {
    const key = `${t.raw ? "raw" : "own"} ${t.name}`;
    let stack = opens.get(key);
    if (!stack) opens.set(key, (stack = []));
    if (!t.close) stack.push(k);
    else if (stack.length > 0) pair[k] = pair[stack.at(-1)!] = stack.pop()!;
  }
  return pair;
}

/** The render with every paired tag nested and every unpaired raw one as text (an
 *  unpaired renderer tag, never produced, is dropped). Null once `budget` pops run out. */
function nestTags(html: string, tokens: TagToken[], pair: number[], budget: number): string | null {
  type Open = { id: number; open: string; close: string; outAt: number; textMark: number; reopened: boolean };
  const out: string[] = [];
  const stack: Open[] = [];
  let texts = 0; // text pieces written so far: a reopen with none after it wraps nothing
  const text = (s: string) => {
    if (s === "") return;
    out.push(s);
    texts++;
  };
  const push = (o: Pick<Open, "id" | "open" | "close" | "reopened">) => {
    stack.push({ ...o, outAt: out.length, textMark: texts });
    out.push(o.open);
  };
  const closeTop = () => {
    const o = stack.pop()!;
    if (o.reopened && o.textMark === texts) out[o.outAt] = "";
    else out.push(o.close);
    return o;
  };
  let at = 0;
  for (const [k, t] of tokens.entries()) {
    text(html.slice(at, t.at));
    at = t.end;
    const id = pair[k]!;
    if (id < 0) {
      if (t.raw) text(t.source);
    } else if (!t.close) {
      push({ id, open: t.text, close: `</${t.name}>`, reopened: false });
    } else {
      let j = stack.length - 1;
      while (stack[j]!.id !== id) j--;
      if ((budget -= stack.length - 1 - j) < 0) return null;
      const above: Open[] = [];
      while (stack.length - 1 > j) above.push(closeTop());
      closeTop();
      for (const o of above.reverse()) push({ ...o, reopened: true });
    }
  }
  text(html.slice(at));
  return out.join("");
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
      ? { kind: "code" as const, out: telegramRenderer.code_block(c) }
      : c.type === "paragraph"
        ? { kind: "para" as const, text: c.text }
        : { kind: "list" as const, out: checklistText(c.rows, c.ordered, c.start, c.values) },
  ));
  return textListItems(markers, rows.map((r) => r.text), { children, depth: 0, loose: false }, renderInline);
}

const telegramRenderer: BlockRenderer = {
  code_block(block) {
    const openTag = block.lang ? `<code class="language-${block.lang}">` : "<code>";
    return `<pre>${openTag}${escapeHtml(block.code)}</code></pre>`;
  },
  hr: () => "",
  heading: (block) => `<b>${renderInline(block.content)}</b>`,
  blockquote: (lines) => lines.map((l) => `> ${renderInline(l)}`).join("\n"),
  ul: (items, nest) => textListItems(items.map(() => (nest.depth > 0 ? "◦" : "-")), items, nest, renderInline),
  ol: (items, start, nest) =>
    textListItems(ordinals(start, items.length, nest.values).map((n) => `${n}.`), items, nest, renderInline),
  table(headers, rows) {
    const headerRow = `| ${headers.map(renderInline).join(" | ")} |`;
    const sepRow = "|" + headers.map(() => "---").join("|") + "|";
    const dataRows = rows.map((row) => `| ${row.map(renderInline).join(" | ")} |`);
    return [headerRow, sepRow, ...dataRows].join("\n");
  },
  component(name, attrs, children, rawChildren) {
    switch (name) {
      case "Callout": {
        // Nothing collapses in a Telegram message, so a resolved callout keeps
        // its body open under a "✓ <date> · <title>" line.
        const resolved = parseResolvedDate(attrs.resolved);
        if (resolved) {
          return `${resolvedLeadText(resolved, attrs.title, (t) => `<b>${escapeHtml(t)}</b>`)}\n${children}`;
        }
        const title = attrs.title?.trim();
        return title ? `<b>${escapeHtml(title)}</b>\n${children}` : children;
      }
      case "Verdict": {
        const value = normalizeVerdictValue(attrs.value);
        const label = children.trim() || (value === "yes" ? "Yes" : "No");
        return `${value === "yes" ? "✅" : "❌"} ${label}`;
      }
      case "Pill":
        return `[${children.trim()}]`;
      case "Figure":
        return attrs.caption ? `${children}\n${escapeHtml(attrs.caption)}` : children;
      case "Embed":
        return `Embedded page: ${escapeHtml(parseEmbedAttrs(attrs)?.src ?? "invalid embed")}`;
      case "FileRef":
        return children.trim() || escapeHtml(attrs.path ?? "");
      case "ComparisonTable":
        return children;
      case "Meter": {
        const meter = parseMeterAttrs(attrs);
        if (!meter) return children; // missing/non-numeric value → label as plain text
        return `${children}: ${meter.value}/${meter.max}`;
      }
      case "Diff":
        return children; // fence-as-is: Telegram already renders the ```diff block
      case "FileTree":
        return children; // fence-as-is: the indented-path fence renders verbatim
      case "Checklist": {
        const items = parseChecklist(rawChildren);
        if (items.length === 0) return children;
        return checklistText(items);
      }
      case "AnnotatedCode":
        // file line + fence + annotation paragraphs (already in children).
        return attrs.file ? `<b>${escapeHtml(attrs.file)}</b>\n${children}` : children;
      case "CodeTabs":
        // Each Tab child already rendered itself as a `— label —` section, so the
        // sequential fallback is just the rendered body.
        return children;
      case "Tab":
        return attrs.label ? `— ${escapeHtml(attrs.label)} —\n${children}` : children;
      case "Fact":
        // The passage itself is the content; the chip is a reader affordance with
        // no plain-text equivalent worth the noise, so only the verdict glyph rides
        // along. Never drop the passage — it is the article's own prose.
        return `${children}${children.trim() ? ` ${FACT_VERDICT_MARK[normalizeFactVerdict(attrs.v)]}` : ""}`;
      case "Fold": {
        // Nothing collapses in a Telegram message: bold run-in title (then
        // " — summary"), body open.
        const title = attrs.title?.trim();
        const teaser = attrs.summary?.trim();
        const lead = [title ? `<b>${escapeHtml(title)}</b>` : "", teaser ? escapeHtml(teaser) : ""]
          .filter(Boolean)
          .join(" — ");
        return lead ? `${lead}\n${children}` : children;
      }
      case "Historic":
        return `<i>${escapeHtml(historicLeadText(attrs))}</i>\n${children}`;
      // No grid in a message: each lane is a bold label line (+ " — since
      // <date>") over its items, the block itself only their sequence.
      case "NextMoves":
        return children;
      case "Lane":
        return `${laneLeadText(laneFromAttrs(attrs, rawChildren), (l) => `<b>${escapeHtml(l)}</b>`, escapeHtml)}\n${children}`;
      case "Query": {
        // No card and no file read: lead lines, the body, then the result's name.
        const q = parseQueryAttrs(attrs);
        const { head, answer } = queryLead(q);
        const inline = (s: string) => renderCodeSpans(s, escapeHtml, (c) => `<code>${escapeHtml(c)}</code>`);
        const result = queryResultLine(q);
        return [head ? `<b>${inline(head)}</b>` : "", inline(answer), children, result ? escapeHtml(result) : ""]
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
        return [children, line ? escapeHtml(line) : ""].filter(Boolean).join("\n");
      }
      case "Tldr":
        return `<b>${escapeHtml(tldrFallbackLabel(attrs.label))}:</b>\n${children}`;
      // Nothing to collapse here: the «Mer om saken» part in full.
      case "More":
        return children;
      // The two tables as written, under the title: only the wiki reader draws a rule.
      case "TryRule": {
        const title = visibleText(attrs.title ?? "");
        return title ? `<b>${escapeHtml(title)}</b>\n${children}` : children;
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
                    [renderInline(r.text), ...nestedChildren(b.nested?.[k], telegramRenderer, (t) => t.split("\n").map(renderInline).join("\n"))]
                      .map((out, i) => (i === 0 ? out : out.replace(/^(?=.)/gm, "  ")))
                      .join("\n"),
                  )
                  .join("\n")
              : renderBlocks([b], telegramRenderer),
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
          .map((p) => (p.kind === "steps" ? checklistText(p.list.rows, p.list.ordered, p.list.start, p.list.values, true) : renderBlocks([p.block], telegramRenderer)))
          .filter((out) => out.trim() !== "")
          .join("\n\n");
      }
      case "FactCheck":
        // The collapsed appendix has no fold here, so it degrades to its summary
        // line followed by the per-claim evidence.
        return `${factCheckSummaryText(attrs)}\n${children}`;
      case "Question":
        // No card and no state: a bold lead line naming the question, then its body.
        return `<b>${escapeHtml(questionLeadText(attrs))}</b>\n${children}`;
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
  text: (lines) => lines.map(renderInline).join("\n"),
};

function renderInline(text: string): string {
  const ph = new Placeholders();

  // Inline code FIRST — park it before the component scan so a complete
  // component tag inside backticks stays literal code instead of being
  // interpreted (the parked sentinel carries no `<`, shielding it from the scan).
  // Spans pair by the shared exact-N rule (`renderCodeSpans`).
  let result = renderCodeSpans(text, (s) => s, (code) => ph.add("INLINE", `<code>${escapeHtml(code)}</code>`));

  // Inline components (Verdict, Pill) on the code-shielded text: substitute each
  // occurrence with its plain-text fallback (✅/❌ + label, or [label]) directly
  // into the string. No parking needed — the fallback is plain text, so the label
  // rides through the ampersand + tag-escape passes below exactly like prose.
  result = scanInlineComponents(result)
    .map((seg) =>
      seg.kind === "text" ? seg.text : telegramRenderer.inlineComponent(seg.name, seg.attrs, seg.text),
    )
    .join("");

  // Selective ampersand escape — preserve existing entities verbatim.
  result = result.replace(/&(?!amp;|lt;|gt;|quot;)/g, "&amp;");

  // Link text is NOT inline-processed — prevents nested-tag tangles like
  // <a><i>...</a></i> that Telegram rejects.
  // The href's `<`, `>` and `"` are escaped so the `<a>` stays one tag shape below.
  const href = (url: string) => url.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  result = replaceMarkdownLinks(result, (_m, label, url) => ph.add("LINK", `<a href="${href(url)}">${markRawTags(label)}</a>`));

  // The renderer's own tags are parked too (a sentinel `\x00…\x01` is as non-word as
  // the `<`/`>` it stands for), so the raw-tag pass sees only model-written tags.
  const tag = (name: string) => (_m: string, inner: string) => `${ph.add("TAG", `<${name}>`)}${inner}${ph.add("TAG", `</${name}>`)}`;
  result = result.replace(/\*\*(.+?)\*\*/g, tag("b"));
  result = result.replace(/(?<!\w)\*([^*]+?)\*(?!\w)/g, tag("i"));
  result = result.replace(/(?<!\w)_([^_]+?)_(?!\w)/g, tag("i"));
  result = result.replace(/~~(.+?)~~/g, tag("s"));

  // Telegram only renders a fixed set of HTML tags; anything else must be
  // escaped or it returns a 400. A tag shape holds no `<` before its `>`, so a
  // stray `x<y` never swallows the next real tag; every `<` left over afterwards
  // opens nothing and is escaped too (a raw one makes Telegram refuse the message).
  // `balanceTags` then pairs and nests every tag over the whole render.
  return ph.restore(markRawTags(result));
}

/** Telegram's sendMessage cap; a longer text is refused with 400 "message is too long". */
export const TELEGRAM_MAX_MESSAGE = 4096;

/** The tags formatTelegramHtml emits. Telegram parses a few more (strong, em, ins, del,
 *  strike, span) that this renderer never writes. */
const TG_TAG = /<\/?(?:b|i|u|s|code|pre|a|tg-spoiler|tg-emoji|blockquote)\b[^<>]*>/gi;

/** The length Telegram's cap counts: the text after tags and entities are parsed. */
export function visibleLength(html: string): number {
  return html.replace(TG_TAG, "").replace(/&(?:#\d+|#x[\da-f]+|[a-z]+);/gi, "x").length;
}

/** Tag depth after `html`, and the depth-0 space offsets where a cut closes nothing. */
function tagWalk(html: string): { depth: number; spaces: number[] } {
  const spaces: number[] = [];
  let depth = 0;
  let at = 0;
  const text = (end: number) => {
    for (let i = html.indexOf(" ", at); i >= 0 && i < end && depth === 0; i = html.indexOf(" ", i + 1)) spaces.push(i);
  };
  for (const m of html.matchAll(TG_TAG)) {
    text(m.index);
    depth += m[0][1] === "/" ? -1 : 1;
    at = m.index + m[0].length;
  }
  text(html.length);
  return { depth, spaces };
}

const plainPieces = (html: string, max: number) => splitMessage(stripHtml(html), max).map(escapeHtml);

/** One unit over `max`: a code block is re-wrapped per run of lines; anything else is
 *  cut at depth-0 spaces; with no such space it goes as escaped plain text. */
function cutUnit(unit: string, max: number): string[] {
  if (visibleLength(unit) <= max) return [unit];
  const pre = /^(<pre>(?:<code[^>]*>)?)([^<]*)((?:<\/code>)?<\/pre>)$/.exec(unit);
  if (pre) {
    const [, open, body, close] = pre;
    const lines = body!.split("\n").flatMap((l) => (visibleLength(l) > max ? plainPieces(l, max) : [l]));
    return pack(lines, max).map((b) => `${open}${b}${close}`);
  }
  const { spaces } = tagWalk(unit);
  // vis[k]: visible chars before spaces[k], summed segment by segment so the whole
  // walk stays linear (re-measuring from the cut to every later space took 12.7 s
  // on a 120k line).
  const vis: number[] = [];
  let acc = 0;
  for (const [k, sp] of spaces.entries()) vis.push((acc += visibleLength(unit.slice(k > 0 ? spaces[k - 1] : 0, sp))));
  const total = visibleLength(unit);
  const pieces: string[] = [];
  let start = 0;
  let startVis = 0;
  let k = 0;
  while (total - startVis > max) {
    let fit = -1;
    for (; k < spaces.length && vis[k]! - startVis <= max; k++) if (spaces[k]! > start) fit = k;
    if (fit < 0) return [...pieces, ...plainPieces(unit.slice(start), max)];
    pieces.push(unit.slice(start, spaces[fit]));
    start = spaces[fit]! + 1;
    startVis = vis[fit]! + 1; // the space the cut drops
  }
  return [...pieces, unit.slice(start)];
}

/** Join pieces with newlines into messages of at most `max` visible chars. */
function pack(pieces: string[], max: number): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let curVis = 0; // pieces are whole units: on well-formed HTML no tag spans a join
  for (const piece of pieces) {
    const v = visibleLength(piece);
    if (cur.length > 0 && curVis + 1 + v > max) {
      out.push(cur.join("\n"));
      cur = [];
      curVis = 0;
    }
    curVis += (cur.length > 0 ? 1 : 0) + v;
    cur.push(piece);
  }
  if (cur.length > 0) out.push(cur.join("\n"));
  return out;
}

/**
 * Markdown → Telegram HTML messages of at most `max` visible chars (the text Telegram
 * counts; hrefs and tags do not). Splits the RENDERED html between lines where every
 * tag is closed, so no cut opens a span or a `<pre>`, and no second markdown parser
 * can disagree with the renderer about where a construct ends.
 */
export function formatTelegramHtmlChunks(markdown: string, max = TELEGRAM_MAX_MESSAGE): string[] {
  const units: string[] = [];
  let open: string[] = [];
  let depth = 0;
  for (const line of formatTelegramHtml(markdown).split("\n")) {
    open.push(line);
    depth += tagWalk(line).depth;
    if (depth <= 0) {
      units.push(open.join("\n"));
      open = [];
      depth = 0;
    }
  }
  if (open.length > 0) units.push(open.join("\n"));
  return pack(units.flatMap((u) => cutUnit(u, max)), max).map((c) => c.trim()).filter(Boolean);
}

/**
 * Strip all HTML tags for plain-text fallback when Telegram rejects the HTML.
 */
export function stripHtml(text: string): string {
  return decodeEscapes(
    text
      .replace(/<br\s*\/?>/gi, "\n")
      // A real tag: a name right after `<` and no `<` before its `>`, so the text
      // after a stray `x<y` survives.
      .replace(/<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?>/gi, ""),
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** What a reader sees as text. Not among it: characters without a picture (U+2800 is an empty braille
 *  cell), and the marks of markdown and of our own lists and quotes, which say nothing alone. */
const VISIBLE = /[^\s\p{Cc}\p{Default_Ignorable_Code_Point}\u2800`~#>*_-]/u;

/** Whether `markdown` gives a Telegram message in which the reader sees nothing, or no message at all. */
export function showsNothing(markdown: string): boolean {
  return !formatTelegramHtmlChunks(markdown).some((html) => VISIBLE.test(stripHtml(html)));
}

const ESCAPES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };

/** {@link escapeHtml} reversed exactly once: `&amp;lt;` is the text `&lt;`, not `<`. */
function decodeEscapes(text: string): string {
  return text.replace(/&(amp|lt|gt|quot);/g, (_m, name: string) => ESCAPES[name]!);
}

/** Plain-text counts line for the `FactCheck` appendix — the platforms with no
 *  disclosure widget render this instead of a collapsed summary strip. Absent or
 *  non-numeric counts are omitted, never rendered as a misleading `0`.
 *
 *  Counts are DIGITS-ONLY (`Number` alone would read `1e5` as 100000 and `0x10`
 *  as 16), and the date rides `escapeHtml` like every other attr — an unescaped
 *  `date="2026 <b>x"` would emit an unbalanced tag and Telegram 400s the whole
 *  message. */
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
