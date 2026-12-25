/**
 * Lint check 15 — the author check (MDX component-contract plan, PR 2): a
 * component attribute the renderer silently falls back on, or drops.
 *
 *  - `component-value` — an attribute whose spec `parse` reports `fellBack`
 *    (`COMPONENT_SPEC`, `src/format/component-spec.ts`), or a missing
 *    `required` attribute (Meter `value`, Chart `kind`). An empty value reads as a missing
 *    one there, so it is reported only where missing is itself a fallback.
 *  - `component-attr` — an attribute `COMPONENT_ATTRS` does not list, which
 *    `parseAttrs` drops before any renderer sees it, or an earlier spelling of
 *    a repeated attribute, which it drops for the last one.
 *  - `check-placement` — each `<Check` outside code that is not the trailing
 *    tag (`trailingCheck`, the renderer's rule) on the first line of a list
 *    step `youListStepLines` returns (`step-done.ts`, the steps Done lists,
 *    refused ones included) in a list that is no task list. One finding per
 *    `<Check`, its message naming the case. A `<Check>` value
 *    `parseCheckAttrs` rejects, or one naming no probe, is a `component-value`
 *    finding, judged on every tag the render reads.
 *
 *  - `page-chain` — a `<PageChain>` body that is not a list of page links
 *    (`checkPageChains`): no list, a block beside the list (the reader's path
 *    draws only the list), or an item that is not exactly one link
 *    (`[[path|label]]` or `[label](path)`) with nothing nested under it. The
 *    component specs check attributes only, so the body is read here.
 *
 * Not reported: an unknown tag name (it renders as visible escaped text), the
 * `parseString` attributes, the other attributes of a component whose
 * `required` attribute is unusable (they render nothing), and a `Lane` `kind`
 * that changes nothing on the page (a lane that is not a direct lane of a
 * `NextMoves` block, with a `who` and no role: its label line reads no kind).
 *
 * **The renderer decides which tags count.** The page is rendered through the
 * reader's own `renderWikiHtml` under `observeComponentTags`, which reports
 * every tag the block parser accepts and every tag the inline scanner matches,
 * with its raw attributes. Frontmatter, fences, code spans, table cells and the
 * depth cap are therefore the renderer's own; this file masks nothing.
 *
 * **A page's data files are judged too.** The reader runs a `<CaseBoard>`
 * case's `note` and `kort` through the inline renderer, so a tag there is a
 * component on the page. The caller passes what `loadPageFiles` read (every
 * `<Query>`, `<CaseBoard>` and `<DeltaTable>` file the page names). Refs that
 * resolve to one path are one file, named by the first ref. For each file whose
 * text holds a component name, the page is rendered with that file as its only
 * file (every ref to it mapped to it); the tags that render reads beyond the
 * render with no files are judged, each distinct tag once per file. A file
 * with no component name is not rendered. Their findings have no line and say
 * `In <ref>: ` first.
 *
 * **Where a tag is** comes from a second render of the same page with a marker
 * attribute (`muninnlintmark="N"`) inserted after every `<Name` of a component
 * name in the body, except inside the quoted value of a well-formed opener. A
 * marker is a valid, unlisted attribute: it changes no tag shape the parser or
 * the scanner tests, and `parseAttrs` drops it. The marked render's reports
 * carry the marker, so each finding names the exact source offset. Its reports
 * are used only when they equal the plain render's, tag for tag; otherwise the
 * plain render's findings are returned without a line, and none is deduped.
 *
 * A page with no tag the check could judge is not rendered, and results are
 * memoized per render seam on relPath + content hash (`checkComponents`). A
 * finding judges the value the renderer read; it prints the source text only
 * for a located tag whose source reproduces that value, else `…` for each
 * parked part ({@link spellings}).
 *
 * Imports nothing that reads the environment: `scripts/wiki-check.ts` runs it
 * with no `.env`.
 */

import { ATTR_RE, componentBlocks, observeComponentTags, parseBlocks, readerFencedLines, type ObservedComponentTag } from "../format/markdown-ast.ts";
import { WIKILINK_WITH_LABEL_RE } from "./decision-text.ts";
import { COMPONENT_ATTRS, COMPONENT_NAMES, COMPONENT_SPEC, type AttrSpec, type ComponentName, type ComponentSpec } from "../format/component-spec.ts";
import { COMPONENT_DOCS, attrAliasFor, attrDoc, hintFor, suggestFor, type ComponentDoc } from "../format/component-docs.ts";
import { normalizeRoleKey } from "../format/lane-roles.ts";
import { resolveEmbedRelPath } from "../format/embed.ts";
import { parseCheckAttrs } from "../format/check-tag.ts";
import { trailingCheck } from "../format/check-trailing.ts";
import { youListStepLines } from "../format/step-done.ts";
import { lineCodeSpanRanges } from "../format/code-spans.ts";
import { renderWikiHtml } from "./render.ts";
import { splitFrontmatter } from "./page-text.ts";
import { extractMarkdownLinks, resolveMarkdownTargets } from "./store.ts";
import { parkLinksThenCodeSpans } from "./park-links.ts";
import type { PageFileResult, PageFiles } from "../format/query-block.ts";
import type { LintFinding } from "./lint.ts";

export const COMPONENT_LINT_CHECKS = ["component-value", "component-attr", "check-placement", "page-chain"] as const;

const SPEC: Readonly<Record<ComponentName, ComponentSpec>> = COMPONENT_SPEC;

/** The marker attribute's name. Not a spec attribute of any component. */
export const LINT_MARK_ATTR = "muninnlintmark";
const MARK_RE = new RegExp(`^\\s+${LINT_MARK_ATTR}="(\\d+)"`);
const NAME_RE = new RegExp(`<(${COMPONENT_NAMES.join("|")})(?=[\\s/>])`, "g");

/** One observed tag, with the 1-based line and offset of its `<` when known.
 *  `sourceAttrs` is the attribute run as written at that offset. */
interface Tag {
  name: ComponentName;
  attrs: string;
  inNextMoves?: true;
  sourceAttrs?: string;
  line?: number;
  offset?: number;
}

/** A parked wikilink or code span (`\u0000WIKIPAGELINK0\u0000`, `\u0000INLINE0\u0001`:
 *  a `Placeholders` sentinel closes on U+0001). */
const SENTINEL_RE = /\u0000[A-Z]+\d+[\u0000\u0001]/g;

const attrList = (attrs: string): [string, string][] => {
  const out: [string, string][] = [];
  ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ATTR_RE.exec(attrs)) !== null) out.push([m[1]!, m[2]!]);
  return out;
};

/** One attribute spelling: its key, the value the renderer read, and the
 *  value a finding prints. */
interface Spelling {
  key: string;
  value: string;
  shown: string;
}

/** `value` with each wikilink and code-span sentinel's index dropped. */
const sentinelShape = (value: string) => value.replace(/\u0000(WIKIPAGELINK|INLINE)\d+[\u0000\u0001]/g, "\u0000$1\u0000");

/** `written` parked the way the renderer parks it: wikilinks (the whole body,
 *  first), then, with `code`, code spans (`renderInline`, over the parked text). */
function parkedShape(written: string, code: boolean): string {
  return parkLinksThenCodeSpans(written, () => "\u0000WIKIPAGELINK\u0000", code ? "\u0000INLINE\u0000" : null).text;
}

/**
 * Every attribute spelling of a tag, in source order, repeats included. The
 * renderer reads a value after parking its wikilinks and code spans, so the
 * judged value can hold a sentinel. A located tag prints the value as written
 * in the source only when its source attributes line up with the renderer's key
 * for key AND that value, parked the renderer's way, gives the renderer's value.
 * A parked span holding a `"` ends the source value early (`tone="[[a"b]]"`
 * reads `[[a`); parking a prefix of a value never gives the whole value's
 * spans, so the check refuses it. Otherwise each sentinel prints as `…`.
 */
function spellings(tag: Tag): Spelling[] {
  const read = attrList(tag.attrs);
  const written = tag.sourceAttrs === undefined ? [] : attrList(tag.sourceAttrs);
  const aligned = written.length === read.length && written.every(([k], i) => k === read[i]![0]);
  const reproduces = (i: number) => {
    const want = sentinelShape(read[i]![1]);
    const src = written[i]![1];
    return parkedShape(src, false) === want || parkedShape(src, true) === want;
  };
  return read.map(([key, value], i) => ({
    key,
    value,
    shown: !value.includes("\u0000") ? value : aligned && reproduces(i) ? written[i]![1] : value.replace(SENTINEL_RE, "…").replace(/[\u0000\u0001]/g, ""),
  }));
}

const isBlank = (raw: string | undefined) => raw === undefined || raw.trim() === "";

/** The accepted values an attribute's detail line names. */
function acceptedText(name: ComponentName, attr: string, spec: AttrSpec): string {
  const doc = attrDoc(name, attr);
  if (spec.enum) return doc?.alsoAccepts ? `${spec.enum.join("|")} or ${doc.alsoAccepts.join(" ")}` : spec.enum.join("|");
  return doc?.accepts ?? "see the component reference";
}

/** What a rejected `raw` does, from `component-docs.ts`. A value that names
 *  another enum value in another case or with padding says which one it is
 *  not (`Verdict value="NO" renders as yes, not no`); one that names the
 *  default is no fallback (`readEnum`). */
function fallbackPhrase(name: ComponentName, attr: string, spec: AttrSpec, raw: string, known: Readonly<Record<string, string>>): string {
  const doc = attrDoc(name, attr);
  const when = doc?.onFallbackWhen;
  if (when) {
    const other = SPEC[name].attrs[when.attr];
    const value = known[when.attr];
    if (other && !isBlank(value) && !other.parse(value).fellBack) return when.message;
  }
  if (doc?.onFallback) return doc.onFallback.replace("{default}", String(spec.default));
  const shown = String(spec.parse(undefined).value);
  const folded = raw.trim().toLowerCase();
  const meant = spec.enum?.includes(folded) ? `, not ${folded}` : "";
  return `renders as ${shown}${meant}`;
}

/**
 * The phrase for a rejected Lane `kind`, or null when the kind changes nothing.
 * A direct lane of a `NextMoves` block takes a waiting lane's look; whether it
 * counts depends on where the block sits, so the message does not say. Any
 * other lane renders only its label line, which reads the kind only when the
 * label is derived (a role, or a blank `who`): `laneFromAttrs`.
 */
function laneKindPhrase(tag: Tag, known: Readonly<Record<string, string>>): string | null | undefined {
  if (tag.name !== "Lane" || tag.inNextMoves) return undefined;
  if (normalizeRoleKey(known.role) === null && !isBlank(known.who)) return null;
  return attrDoc("Lane", "kind")?.onFallbackStray;
}

/** The accepted value `raw` most likely meant: the docs' suggestion, else the
 *  enum value `raw` spells in another case or with padding. */
function suggestion(name: ComponentName, attr: string, raw: string, spec: AttrSpec): string | undefined {
  const s = suggestFor(name, attr, raw);
  if (s !== undefined) return s;
  const folded = raw.trim().toLowerCase();
  return spec.enum?.find((v) => v === folded);
}

function valueDetail(name: ComponentName, attr: string, raw: string, spec: AttrSpec): string {
  const parts = [`Accepted: ${acceptedText(name, attr, spec)}.`];
  const s = suggestion(name, attr, raw, spec);
  if (s !== undefined) parts.push(`Did you mean ${s}?`);
  const h = hintFor(name, attr, raw);
  if (h !== undefined) parts.push(`${h}.`);
  return parts.join(" ");
}

/** `raw` is the value the renderer read; `shown` the one the finding prints. */
function attrDetail(name: ComponentName, attr: string, raw: string, shown: string): string {
  const listed = COMPONENT_ATTRS[name];
  const parts = [listed.length > 0 ? `${name} takes ${listed.join(", ")}.` : `${name} takes no attributes.`];
  const alias = attrAliasFor(name, attr);
  if (alias !== undefined) {
    const spec = SPEC[name].attrs[alias];
    const v = spec ? (spec.parse(raw).fellBack ? suggestion(name, alias, shown, spec) : shown) : undefined;
    parts.push(v !== undefined ? `Did you mean ${alias}=${JSON.stringify(v)}?` : `Did you mean ${alias}?`);
  }
  return parts.join(" ");
}

/** The findings for one tag. `parseAttrs` keeps the last spelling of a
 *  repeated attribute, so that one is judged and each earlier one is reported
 *  as dropped: one finding per earlier spelling, identical spellings included.
 *  Judging reads the value the renderer read; the message prints the value
 *  {@link spellings} shows. */
function checkTag(relPath: string, tag: Tag): LintFinding[] {
  const out: LintFinding[] = [];
  const at = tag.line === undefined ? { relPath } : { relPath, line: tag.line };
  const listed = COMPONENT_ATTRS[tag.name];
  const all = spellings(tag);
  const last = new Map<string, Spelling>();
  const times = new Map<string, number>();
  for (const sp of all) {
    last.set(sp.key, sp);
    times.set(sp.key, (times.get(sp.key) ?? 0) + 1);
  }
  const known: Record<string, string> = {};
  const shownOf: Record<string, string> = {};
  for (const sp of last.values()) {
    if (!listed.includes(sp.key)) continue;
    known[sp.key] = sp.value;
    shownOf[sp.key] = sp.shown;
  }
  for (const sp of all) {
    const { key, value, shown } = sp;
    if (!listed.includes(key)) {
      out.push({
        check: "component-attr",
        ...at,
        message: `${tag.name} ${key}=${JSON.stringify(shown)} is not a ${tag.name} attribute; the renderer drops it`,
        detail: attrDetail(tag.name, key, value, shown),
      });
    } else if (last.get(key) !== sp) {
      const n = times.get(key)!;
      out.push({
        check: "component-attr",
        ...at,
        message: `${tag.name} ${key}=${JSON.stringify(shown)} is given ${n === 2 ? "twice" : `${n} times`}; the last one, ${key}=${JSON.stringify(last.get(key)!.shown)}, wins`,
        detail: `Write ${key} once.`,
      });
    }
  }
  if (tag.name === "Check") return [...out, ...checkFindings(at, known)];
  const attrs = Object.entries(SPEC[tag.name].attrs);
  const doc = COMPONENT_DOCS[tag.name] as ComponentDoc;
  const valueFinding = (attr: string, spec: AttrSpec, phrase: string): LintFinding => ({
    check: "component-value",
    ...at,
    message: `${tag.name} ${attr}=${JSON.stringify(shownOf[attr])} ${phrase}`,
    detail: valueDetail(tag.name, attr, shownOf[attr]!, spec),
  });
  // A required attribute that is missing or rejected: the component renders
  // without the others, so that finding is the only true one.
  for (const [attr, spec] of attrs) {
    if (!spec.required) continue;
    const raw = known[attr];
    if (isBlank(raw)) {
      out.push({
        check: "component-value",
        ...at,
        message: `${tag.name} has no ${attr}; ${doc.onMissingRequired ?? fallbackPhrase(tag.name, attr, spec, "", known)}`,
        detail: `Accepted: ${acceptedText(tag.name, attr, spec)}.`,
      });
      return out;
    }
    if (spec.parse(raw).fellBack) {
      out.push(valueFinding(attr, spec, fallbackPhrase(tag.name, attr, spec, raw!, known)));
      return out;
    }
  }
  for (const [attr, spec] of attrs) {
    const raw = known[attr];
    if (raw === undefined || !spec.parse(raw).fellBack) continue;
    const lane = attr === "kind" ? laneKindPhrase(tag, known) : undefined;
    if (lane === null) continue;
    out.push(valueFinding(attr, spec, lane ?? fallbackPhrase(tag.name, attr, spec, raw, known)));
  }
  return out;
}

const CHECK_EXAMPLE = '`1. **Add the key.** <Check env="KEY" on="laptop" />`';

/** A `<Check>`'s value problems. Where it sits is {@link checkPlacement}'s. */
function checkFindings(at: { relPath: string; line?: number }, known: Readonly<Record<string, string>>): LintFinding[] {
  return parseCheckAttrs(known).problems.map((problem) => ({
    check: "component-value",
    ...at,
    message: `Check ${problem}`,
    detail: `Check takes ${COMPONENT_ATTRS.Check.join(", ")}.`,
  }));
}

/** Renders a page the way the reader does, with the files it reads beside
 *  itself when given. A seam, so a test can make the two renders disagree. */
export type PageRender = (content: string, files?: PageFiles) => unknown;
const readerRender: PageRender = (content, files) => renderWikiHtml(content, () => undefined, files ? { files } : undefined);

function observe(render: PageRender, content: string, files?: PageFiles): ObservedComponentTag[] {
  const seen: ObservedComponentTag[] = [];
  observeComponentTags((t) => seen.push(t), () => render(content, files));
  return seen;
}

/** The components on a page as the reader parses it: a tag in code is none. */
export function componentsInPage(content: string): ComponentName[] {
  return observe(readerRender, content).map((t) => t.name);
}

/** What `loadPageFiles` read for a page: each ref as written → its result. */
export type LoadedPageFiles = ReadonlyMap<string, PageFileResult>;

/**
 * The tags each read file adds to the page: the render with that file alone,
 * minus the render with none, tag for tag. The reader runs a `<CaseBoard>`
 * case's `note` and `kort` through the inline renderer, so a tag there is a
 * component on the page. Only those tags come from a file; a tag in a file has
 * no page line. Refs that resolve to one path (`c.yaml`, `./c.yaml`, two
 * boards on one file) are one file: rendered once with all of them, each
 * distinct tag judged once, named by the first ref in source order.
 */
function fileTags(render: PageRender, relPath: string, content: string, files: LoadedPageFiles, plain: readonly ObservedComponentTag[]): [string, Tag[]][] {
  const byPath = new Map<string, [string, PageFileResult][]>();
  for (const [ref, result] of files) {
    if (!result.ok) continue;
    const key = resolveEmbedRelPath(relPath.replace(/\\/g, "/"), ref) ?? ref;
    const group = byPath.get(key);
    if (group === undefined) byPath.set(key, [[ref, result]]);
    else group.push([ref, result]);
  }
  const out: [string, Tag[]][] = [];
  for (const group of byPath.values()) {
    const [name, first] = group[0]!;
    // A file with no component name in it adds no tag: no render.
    NAME_RE.lastIndex = 0;
    if (!first.ok || !NAME_RE.test(first.text)) continue;
    const left = new Map<string, number>();
    for (const t of plain) left.set(tagKey(t), (left.get(tagKey(t)) ?? 0) + 1);
    const seen = new Set<string>();
    const added: Tag[] = [];
    for (const t of observe(render, content, new Map(group))) {
      const key = tagKey(t);
      const n = left.get(key) ?? 0;
      if (n > 0) left.set(key, n - 1);
      else if (!seen.has(key)) {
        seen.add(key);
        added.push({ name: t.name, attrs: t.rawAttrs, ...nmOf(t) });
      }
    }
    if (added.length > 0) out.push([name, added]);
  }
  return out;
}

/** An attribute run in the parser's attribute shape after a tag name, followed
 *  by a `>` or `/>`, on one line: `COMPONENT_OPEN_RE` and the inline scanner
 *  each read one line, so a run that closes only on a later line is no opener. */
const OPENER_RUN_RE = /(?:[^\S\n]+[A-Za-z][\w-]*="[^"\n]*")*(?=[^\S\n]*\/?>)/y;
/** The attribute run after a tag name in the source, closed or not, on one line. */
const SOURCE_RUN_RE = /(?:[^\S\n]+[A-Za-z][\w-]*="[^"\n]*")*/y;

/**
 * `content` with a marker after every `<Name` in the body, and each marker's
 * offset in `content`. Frontmatter is left byte for byte. A `<Name` inside the
 * quoted attribute value of a well-formed opener gets no marker: the marker's
 * quotes would close that value early and change the opener's shape. A tag
 * there carries no attribute (the value holds no `"`) and never starts a line
 * (the value holds no newline), so it has no possible finding.
 */
function markBody(content: string): { marked: string; offsets: number[] } {
  const bodyAt = content.length - splitFrontmatter(content).body.length;
  const body = content.slice(bodyAt);
  const offsets: number[] = [];
  let out = "";
  let last = 0;
  NAME_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NAME_RE.exec(body)) !== null) {
    const end = m.index + m[0].length;
    offsets.push(bodyAt + m.index);
    out += `${body.slice(last, end)} ${LINT_MARK_ATTR}="${offsets.length - 1}"`;
    last = end;
    OPENER_RUN_RE.lastIndex = end;
    const run = OPENER_RUN_RE.exec(body);
    if (run !== null && run[0].length > 0) NAME_RE.lastIndex = end + run[0].length;
  }
  return { marked: content.slice(0, bodyAt) + out + body.slice(last), offsets };
}

const tagKey = (t: ObservedComponentTag) => `${t.name}\u0000${t.inline}\u0000${t.inNextMoves ?? ""}\u0000${t.rawAttrs}`;
const nmOf = (t: ObservedComponentTag): { inNextMoves?: true } => (t.inNextMoves ? { inNextMoves: true } : {});

/** The marked render's tags with their source offsets, or null when they are
 *  not, tag for tag, the plain render's. A tag read with no marker has none. */
function locate(render: PageRender, content: string, plain: readonly ObservedComponentTag[]): Tag[] | null {
  const { marked, offsets } = markBody(content);
  const tags: Tag[] = [];
  const keys: string[] = [];
  for (const t of observe(render, marked)) {
    const mark = MARK_RE.exec(t.rawAttrs);
    if (mark === null) {
      keys.push(tagKey(t));
      tags.push({ name: t.name, attrs: t.rawAttrs, ...nmOf(t) });
      continue;
    }
    const offset = offsets[Number(mark[1])];
    if (offset === undefined) return null;
    const attrs = t.rawAttrs.slice(mark[0].length);
    keys.push(tagKey({ ...t, rawAttrs: attrs }));
    SOURCE_RUN_RE.lastIndex = offset + 1 + t.name.length;
    const sourceAttrs = SOURCE_RUN_RE.exec(content)?.[0] ?? "";
    tags.push({ name: t.name, attrs, ...nmOf(t), sourceAttrs, offset, line: lineAt(content, offset) });
  }
  const want = plain.map(tagKey).sort();
  keys.sort();
  if (want.length !== keys.length || want.some((k, i) => k !== keys[i])) return null;
  return tags;
}

function lineAt(content: string, offset: number): number {
  let line = 1;
  for (let i = content.indexOf("\n"); i !== -1 && i < offset; i = content.indexOf("\n", i + 1)) line++;
  return line;
}

/** Components with a `required` attribute (Meter, Chart): a bare `<Meter>` or
 *  `<Chart>` is a finding. So is a bare `<Check />`: it names no probe. */
const REQUIRED_NAMES = [...COMPONENT_NAMES.filter((n) => Object.values(SPEC[n].attrs).some((a) => a.required)), "Check"];
/**
 * A tag this check could judge: a component name followed by an attribute, or
 * a component with a required attribute in any form. A page with neither has
 * no finding, so it is not rendered.
 */
const JUDGEABLE_RE = new RegExp(
  `<(?:${COMPONENT_NAMES.join("|")})\\s+[^\\s/>]` + (REQUIRED_NAMES.length > 0 ? `|<(?:${REQUIRED_NAMES.join("|")})(?=[\\s/>])` : ""),
);

/** A `<Check` that is not a longer name (`<Checklist`). */
const CHECK_MENTION_RE = /<Check(?![\w-])/;

/** Results per render seam, keyed on relPath, content length and a content
 *  hash, least recently used evicted past the cap. A lint run repeats on every
 *  `/wiki/gardener` load over pages that rarely change. */
export const COMPONENT_MEMO_MAX = 2000;
const memos = new WeakMap<PageRender, Map<string, LintFinding[]>>();

/**
 * Every component finding on one page, located ones in source order, then the
 * unlocated. Pure apart from the render; `lintWiki` calls it on `.mdx` pages
 * and `scripts/wiki-check.ts` on the files it walks. The observer reports each
 * tag the emitted render reads once (`component-observer.ts`); located tags are
 * also deduped on their exact source offset, unlocated ones are not deduped.
 * Results are memoized per render seam (`COMPONENT_MEMO_MAX` entries; a hit
 * makes its entry the newest, and past the cap the least recently used goes).
 */
export function checkComponents(
  relPath: string,
  content: string,
  render: PageRender = readerRender,
  files: LoadedPageFiles = new Map(),
): LintFinding[] {
  if (!JUDGEABLE_RE.test(content) && !CHECK_MENTION_RE.test(content)) return [];
  let memo = memos.get(render);
  if (memo === undefined) memos.set(render, (memo = new Map()));
  const read = [...files].filter((e): e is [string, { ok: true; text: string }] => e[1].ok);
  const filesKey = read.map(([ref, r]) => `${ref}\u0000${r.text.length}\u0000${Bun.hash(r.text)}`).join("\u0000");
  const key = `${relPath}\u0000${content.length}\u0000${Bun.hash(content)}\u0000${filesKey}`;
  let found = memo.get(key);
  if (found !== undefined) memo.delete(key);
  else found = findComponents(relPath, content, render, new Map(read));
  memo.set(key, found);
  if (memo.size > COMPONENT_MEMO_MAX) memo.delete(memo.keys().next().value!);
  return found.map((f) => ({ ...f }));
}

function findComponents(relPath: string, content: string, render: PageRender, files: LoadedPageFiles): LintFinding[] {
  const plain = observe(render, content);
  const fromFiles = fileTags(render, relPath, content, files, plain).flatMap(([ref, tags]) =>
    tags.flatMap((t) => checkTag(relPath, t)).map((f) => ({ ...f, message: `In ${ref}: ${f.message}` })),
  );
  return [...pageFindings(relPath, content, render, plain), ...fromFiles];
}

function pageFindings(relPath: string, content: string, render: PageRender, plain: readonly ObservedComponentTag[]): LintFinding[] {
  let read: Tag[] | null | undefined;
  const locatedTags = () => (read === undefined ? (read = locate(render, content, plain)) : read);
  // An opener is the paired form only where the render read it as a Check;
  // a render that read no Check pairs none, with no second render.
  let checks: Set<number | undefined> | undefined;
  const paired = () =>
    (checks ??= new Set(plain.some((t) => t.name === "Check") ? (locatedTags() ?? []).map((t) => t.offset) : []));
  const placement = CHECK_MENTION_RE.test(content) ? checkPlacement(relPath, content, paired) : [];
  const unlocated = plain.flatMap((t) => checkTag(relPath, { name: t.name, attrs: t.rawAttrs, ...nmOf(t) }));
  if (unlocated.length === 0) return placement;
  const tags = locatedTags();
  if (tags === null) return [...placement, ...unlocated];
  const located = tags.filter((t) => t.offset !== undefined).sort((a, b) => a.offset! - b.offset!);
  const once = located.filter((t, i) => i === 0 || t.offset !== located[i - 1]!.offset);
  // An unmarked `<Check>` sits inside another tag's quoted value: its
  // placement finding is its whole report.
  const found = [...once, ...tags.filter((t) => t.offset === undefined && t.name !== "Check")].flatMap((t) => checkTag(relPath, t));
  return placement.length ? [...placement, ...found].sort(byLine) : found;
}

/** Located findings in line order (stable), then the unlocated. */
const byLine = (a: LintFinding, b: LintFinding) => (a.line ?? Infinity) - (b.line ?? Infinity);

/** Each `<Check` the body spells outside fences and code spans: its 1-based
 *  line, its index on that line, the line and its page offset. Frontmatter is
 *  skipped. */
function checkMentions(content: string): { line: number; at: number; text: string; offset: number }[] {
  const lines = content.split("\n");
  const first = content.slice(0, content.length - splitFrontmatter(content).body.length).split("\n").length;
  const fenced = readerFencedLines(content);
  const out: { line: number; at: number; text: string; offset: number }[] = [];
  let lineStart = 0;
  for (let k = 0; k < lines.length; lineStart += lines[k]!.length + 1, k++) {
    const line = lines[k]!;
    if (k < first - 1 || fenced[k] || !CHECK_MENTION_RE.test(line)) continue;
    const code = lineCodeSpanRanges(line);
    for (const m of line.matchAll(new RegExp(CHECK_MENTION_RE, "g"))) {
      if (!code.some((r) => m.index >= r.start && m.index < r.end)) out.push({ line: k + 1, at: m.index, text: line, offset: lineStart + m.index });
    }
  }
  return out;
}

/** A tag where `lastIndex` points, in the inline scanner's attribute shape:
 *  `[1]` is "/" when it is self-closing. Sticky, so a line with many `<Check`
 *  is not copied once per mention. */
const CHECK_TAG_AT = /<Check(?:\s+[A-Za-z][\w-]*="[^"]*")*\s*(\/?)>/y;

const PLACEMENT: Record<"unread" | "paired" | "steps" | "off-step" | "task-list" | "not-last", string> = {
  unread: "<Check here is read as no tag (not a well-formed tag on one line: wrapped, unclosed or single-quoted); it names no step",
  paired: "Check here is the paired form (<Check …>…</Check>); only the self-closing tag names a step, and the body renders as if the tag were absent",
  steps: "Check names no step: this page's you steps could not be read (its lanes parse differently than the index reads them)",
  "off-step": "Check is not on the first line of an open step (an item of a list directly inside <Lane kind=\"you\"> inside <NextMoves> that is not a done [x] row); it names no step",
  "task-list": "Check is on a row of a task list (a list with a [ ] or [x] row), which the reader draws without a check; it names no step",
  "not-last": "Check is on a step's first line but does not end it after the step's text; it names no step there",
};

/**
 * One `check-placement` per `<Check` outside code that is not a step's check.
 * A check is the trailing tag (`trailingCheck`, as the renderer reads it) on
 * the first line of a list step `youListStepLines` returns, in a list that is
 * no task list: the steps Done lists and PR 2 keys on. On such a line the last
 * `<Check` is that tag; every other `<Check` is judged by its own shape.
 */
function checkPlacement(relPath: string, content: string, paired: () => ReadonlySet<number | undefined>): LintFinding[] {
  return placementKinds(content, paired).map(({ line, kind }) => ({
    check: "check-placement",
    relPath,
    line,
    message: PLACEMENT[kind],
    detail: `Write one self-closing tag, double-quoted attributes, as the last thing on a you step's first line, after its sentence: ${CHECK_EXAMPLE}.`,
  }));
}

/** The 1-based line of each `<Check` that {@link checkPlacement} reports, one
 *  entry per mention: the step-checks answer keeps a step holding one from
 *  `ok`. No render: whether a tag is the paired form only names the case. */
export function misplacedCheckLines(content: string): number[] {
  return CHECK_MENTION_RE.test(content) ? placementKinds(content, () => new Set()).map((k) => k.line) : [];
}

function placementKinds(content: string, paired: () => ReadonlySet<number | undefined>): { line: number; kind: keyof typeof PLACEMENT }[] {
  const steps = youListStepLines(content);
  const firstLines = new Map((steps ?? []).map((s) => [s.line, { trailing: trailingCheck(s.text.split("\n")[0]!) !== undefined, taskList: s.taskList }]));
  const mentions = checkMentions(content);
  const out: { line: number; kind: keyof typeof PLACEMENT }[] = [];
  mentions.forEach((m, k) => {
    const lastOnLine = mentions[k + 1]?.line !== m.line;
    CHECK_TAG_AT.lastIndex = m.at;
    const tag = CHECK_TAG_AT.exec(m.text);
    const step = firstLines.get(m.line);
    let kind: keyof typeof PLACEMENT | null;
    if (!tag) kind = "unread";
    else if (tag[1] !== "/") kind = paired().has(m.offset) ? "paired" : "unread";
    else if (steps === null) kind = "steps";
    else if (!step) kind = "off-step";
    else if (step.taskList) kind = "task-list";
    else kind = step.trailing && lastOnLine ? null : "not-last";
    if (kind !== null) out.push({ line: m.line, kind });
  });
  return out;
}

// ── page-chain ──────────────────────────────────────────────────────────────

/** An item wrapped whole in emphasis (`**[[a|A]]**`): the painter reads the
 *  link inside, so lint does too. */
const EMPHASIS_WRAP_RE = /^(\*\*|__|\*|_)([\s\S]+)\1$/;
const PATH_ITEM_RE = /^\[([^\]\n|]+)\]\(([^()\n]*)\)$/;

/** One page link and nothing else, as the painter draws it: a parked wikilink
 *  with a target (an empty label reads as the target), or `[label](path)` whose path the index graph
 *  reads as a page (a relative `.md`/`.mdx` path inside the wiki, resolved
 *  from the page by `resolveMarkdownTargets`, as `renderWikiHtml` resolves it). */
function isChainItem(item: string, relPath: string): boolean {
  let t = item.trim();
  const wrapped = EMPHASIS_WRAP_RE.exec(t);
  if (wrapped) t = wrapped[2]!.trim();
  if (/^\x00L\d+\x00$/.test(t)) return true;
  const m = PATH_ITEM_RE.exec(t);
  if (!m || !m[1]!.trim()) return false;
  const target = extractMarkdownLinks(t)[0];
  if (!target || /\.html$/i.test(target)) return false;
  return resolveMarkdownTargets(relPath, [target]).length > 0;
}

/**
 * What a `<PageChain>` cannot draw as a path. Warnings, one per item or block,
 * at the tag's line. Reads the page text only (`checkPageText`).
 */
export function checkPageChains(relPath: string, rawContent: string): LintFinding[] {
  if (!rawContent.includes("<PageChain")) return [];
  const { body } = splitFrontmatter(rawContent);
  const bodyAt = rawContent.slice(0, rawContent.length - body.length).split("\n").length - 1;
  // A wikilink with an empty target stays as written: no page link. An empty
  // label reads as the target, as everywhere in the wiki (`wikiLinkText`).
  const parked = body.replace(WIKILINK_WITH_LABEL_RE, (w: string, t: string) => (t.trim() ? "\x00L0\x00" : w));
  const findings: LintFinding[] = [];
  for (const block of componentBlocks(parseBlocks(parked), "PageChain")) {
    const at = block.line === undefined ? {} : { line: bodyAt + block.line + 1 };
    const say = (message: string) => findings.push({ check: "page-chain", relPath, message: `<PageChain> ${message}`, ...at });
    const lists = block.children.filter((b) => b.type === "ul" || b.type === "ol");
    const other = block.children.filter((b) => b.type !== "ul" && b.type !== "ol" && !(b.type === "text" && b.lines.join("").trim() === ""));
    if (lists.length === 0) {
      say("holds no list of page links: the reader prints it as written");
      continue;
    }
    if (other.length) say(`holds ${other.length === 1 ? "a block" : `${other.length} blocks`} beside its list: the path draws only the list`);
    let n = 0;
    for (const list of lists) {
      list.items.forEach((item, k) => {
        n++;
        const nested = (list.nested?.[k] ?? []).length > 0;
        if (isChainItem(item, relPath) && !nested) return;
        const shown = item.replace(/\x00L\d+\x00/g, "[[…]]").replace(/\s+/g, " ").trim().slice(0, 60);
        say(`item ${n} is not one page link${nested ? " (something is nested under it)" : ""}: «${shown}»`);
      });
    }
  }
  return findings;
}
