/**
 * Lint check 31, `cross-wiki-dead-path`, and check 32, `sister-one-way`
 * (both warnings): paths into another registered wiki (`cross-wiki.ts`, D6 of
 * the cross-wiki-links plan).
 *
 * - `cross-wiki-dead-path`: an inline code span (`detail: "span"`) or a
 *   `sister:` entry (`detail: "sister"`) that carries another registered
 *   wiki's root spelling and names no page there. One finding per occurrence,
 *   on the page that wrote it.
 * - `sister-one-way`: page A's `sister:` leads to page B in another wiki, and
 *   B's `sister:` leads to no page A. Compared as RESOLVED pages, each side
 *   read against its own wiki's targets, so B naming A by an absolute path
 *   and A naming B by an alias is two-way. One finding per pair, on A.
 *
 * Both read through `cross-wiki.ts` and nothing else: a span is what the render
 * pass reads ({@link crossWikiSpans}, collected through `renderWikiHtml`'s
 * `onCrossWikiSpans`), so a span in a fence, inside the author's own link or in
 * any other rendered code is never a finding, exactly as it is never a link.
 * A `sister:` entry is what `resolveTwins` reads.
 *
 * Silent without a registry, and when no other registered wiki is readable:
 * with no targets every path reads as plain text. `sister-one-way` is also
 * silent when the linted wiki is not in the registry, since no other wiki can
 * then name it. A path into the page's own wiki is not a target (as in the
 * renderer), so it is neither checked nor a finding.
 *
 * Scope: the caller's registry, the whole of it, not a request's read slice:
 * the lint runs server-side for the wiki's owner.
 */

import path from "node:path";
import { readSisters, resolveCrossWikiPath, resolveTwins, type CrossWikiSpan, type CrossWikiTarget } from "./cross-wiki.ts";
import { crossWikiTargets, type CrossWikiRegistryEntry } from "./cross-wiki-targets.ts";
import { sameWikiRoot } from "./readonly.ts";
import { readerBodyLines, renderWikiHtml } from "./render.ts";
import { codeSpanContent, lineCodeSpanRanges } from "../format/code-spans.ts";
import { frontmatterBodyLine } from "../format/frontmatter-fence.ts";
import { readerFencedLines } from "../format/markdown-ast.ts";
import { getWikiIndex, normalizeRelPath, type WikiIndex, type WikiPageMeta } from "./store.ts";
import type { LintFinding } from "./lint.ts";
import { getLog } from "../logging.ts";

const log = getLog("wiki", "lint-cross-wiki");

export const CROSS_WIKI_LINT_CHECKS = ["cross-wiki-dead-path", "sister-one-way"] as const;

/** `lintWiki`'s `crossWiki` dep: the registry the paths may lead into. */
export interface CrossWikiLintDeps {
  registry: readonly CrossWikiRegistryEntry[];
  /** For tests; defaults to the store's cached index. */
  getIndex?: (root: string) => Promise<WikiIndex | null>;
}

/** An inline code span of the source as the reader reads it: its 1-based
 *  file line and its content. */
interface SourceSpan {
  line: number;
  text: string;
}

/** The ranges of one line no span the render pass reads can start in: a
 *  `[[wikilink]]` (parked before code spans pair, so its backticks are text)
 *  and the author's own `[text](url)` (read with code spans blanked). */
function notSpanRanges(line: string): { start: number; end: number }[] {
  const ranges = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  let masked = line;
  for (const r of lineCodeSpanRanges(line)) masked = masked.slice(0, r.start) + "x".repeat(r.end - r.start) + masked.slice(r.end);
  return [...ranges(line, /\[\[[^\]\n]*\]\]/g), ...ranges(masked, /\[[^\]\n]*\]\([^)\n]*\)/g)];
}

/**
 * Every inline code span of the page's body in document order, read as the
 * renderer reads the source: the body `renderWikiHtml` renders (frontmatter,
 * sentinel lines and a repeated title gone, `readerBodyLines`), its fences
 * skipped (`readerFencedLines`: backticks only, so a `~~~` block is prose and
 * its spans render), spans paired by the exact-N rule (`lineCodeSpanRanges`).
 * An HTML comment renders as text, so its spans count. Still read here and
 * not by the renderer: a span in a component's attribute. The renderer's span
 * list carries HTML offsets only, so a span's line is found by matching it,
 * in order, to these.
 */
function sourceSpans(content: string, title: string): SourceSpan[] {
  const { body, fileLine } = readerBodyLines(content, title);
  const fenced = readerFencedLines(body);
  const out: SourceSpan[] = [];
  body.split("\n").forEach((line, k) => {
    if (fenced[k] || line.indexOf("`") === -1) return;
    const skip = notSpanRanges(line);
    for (const r of lineCodeSpanRanges(line)) {
      if (skip.some((l) => r.start >= l.start && r.start < l.end)) continue;
      out.push({ line: fileLine(k), text: codeSpanContent(line, r) });
    }
  });
  return out;
}

/** Match each item, in order, to the first candidate after the previous
 *  match whose key equals it, else to the first such candidate anywhere; the
 *  candidate's index or -1. */
function matchInOrder<T>(items: readonly string[], candidates: readonly T[], key: (c: T) => string | null): number[] {
  let cursor = 0;
  return items.map((item) => {
    let i = candidates.findIndex((c, j) => j >= cursor && key(c) === item);
    if (i < 0) i = candidates.findIndex((c) => key(c) === item);
    else cursor = i + 1;
    return i;
  });
}

/** A YAML scalar as written (`'…'`, `"…"` or plain), read as YAML reads it;
 *  null when it is not a string. */
function yamlScalar(raw: string): string | null {
  try {
    const v: unknown = (Bun.YAML.parse(`v: ${raw}`) as Record<string, unknown> | null)?.v;
    return typeof v === "string" && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

/** The items of a flow list (`[a, 'b',\n "c"]`) whose `[` opens `text`, each
 *  as written and with the line `lineAt` gives its first character. A quote
 *  opens a quoted item only at the item's start, as in YAML. */
function flowItems(text: string, lineAt: (offset: number) => number): { raw: string; line: number }[] {
  const out: { raw: string; line: number }[] = [];
  let depth = 0;
  let quote = "";
  let start = -1;
  const push = (end: number) => {
    const raw = text.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    if (raw.trim()) out.push({ raw: raw.trim(), line: lineAt(start + lead) });
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (quote === '"' && ch === "\\") i++;
      else if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") i++;
        else quote = "";
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && depth === 1 && !text.slice(start, i).trim()) quote = ch;
    else if (ch === "[" || ch === "{") {
      if (++depth === 1) start = i + 1;
    } else if (ch === "]" || ch === "}") {
      if (--depth === 0) {
        push(i);
        break;
      }
    } else if (ch === "," && depth === 1) {
      push(i);
      start = i + 1;
    } else if (ch === "#" && /\s/.test(text[i - 1] ?? "")) {
      // A comment runs to the line's end.
      const nl = text.indexOf("\n", i);
      if (nl === -1) break;
      i = nl;
    }
  }
  return out;
}

const SISTER_KEY_RE = /^sister\s*:/;
/** A line that starts a new top-level key: column 0, not a comment or a list item. */
const TOP_LEVEL_RE = /^[^\s#-]/;

/**
 * The 1-based line of each `sister:` entry (`entries`, as `readSisters` read
 * them): the entries written in the frontmatter's last `sister:` block (a
 * scalar, an inline list, a block list), each read as YAML reads it, matched
 * whole and in order. An entry the block does not spell (a YAML alias, a
 * block scalar) takes the key's line.
 */
function sisterLines(content: string, entries: readonly string[]): (number | undefined)[] {
  const folded = content.replace(/\r\n/g, "\n");
  const end = frontmatterBodyLine(folded);
  const lines = folded.split("\n");
  let key = -1;
  for (let i = 1; i < end - 1; i++) if (SISTER_KEY_RE.test(lines[i]!)) key = i;
  if (key < 0) return entries.map(() => undefined);
  let stop = key + 1;
  while (stop < end - 1 && !TOP_LEVEL_RE.test(lines[stop]!)) stop++;
  const written: { value: string | null; line: number }[] = [];
  const rest = lines[key]!.replace(SISTER_KEY_RE, "");
  if (rest.trimStart().startsWith("[")) {
    const text = [rest, ...lines.slice(key + 1, stop)].join("\n");
    const lineAt = (offset: number) => key + text.slice(0, offset).split("\n").length;
    for (const it of flowItems(text, lineAt)) written.push({ value: yamlScalar(it.raw), line: it.line });
  } else if (rest.trim() && !rest.trim().startsWith("#")) {
    written.push({ value: yamlScalar(rest.trim()), line: key + 1 });
  }
  for (let i = key + 1; i < stop; i++) {
    const m = /^\s*-\s+(.*)$/.exec(lines[i]!);
    if (m) written.push({ value: yamlScalar(m[1]!), line: i + 1 });
  }
  return matchInOrder(entries, written, (w) => w.value).map((i) => (i >= 0 ? written[i]!.line : key + 1));
}

/** Does `text` carry one of the targets' spellings before a `/`: the
 *  page can hold a cross-wiki path at all. The gate `crossWikiTargets` uses. */
function namesATarget(text: string, targets: readonly CrossWikiTarget[]): boolean {
  const t = text.normalize("NFC").replace(/\\/g, "/");
  return targets.some((x) => x.spellings.some((s) => t.includes(`${s}/`)));
}

/** A twin as the one-way check holds it. */
interface Twin {
  wiki: string;
  root: string;
  relPath: string;
}

/**
 * The checks' state over one lint pass: `page` reads one page and returns its
 * dead paths, `finish` reads every twin's own `sister:` and returns the
 * one-way pairs. Null when the registry leaves no other wiki to lead into.
 */
export async function crossWikiLint(
  index: WikiIndex,
  deps: CrossWikiLintDeps,
  readFile: (absPath: string) => Promise<string | null>,
): Promise<{ page: (page: WikiPageMeta, content: string) => LintFinding[]; finish: () => Promise<LintFinding[]> } | null> {
  const getIndex = deps.getIndex ?? ((root: string) => getWikiIndex({ root }));
  const targets = await crossWikiTargets({ registry: deps.registry, ownRoot: index.root, text: null, getIndex });
  if (targets.length === 0) return null;
  const own = deps.registry.find((e) => sameWikiRoot(e.root, index.root));
  const rootOf = new Map(deps.registry.map((e) => [e.name, e.root]));
  const twinsOf = new Map<string, Twin[]>();

  const page = (meta: WikiPageMeta, content: string): LintFinding[] => {
    const out: LintFinding[] = [];
    if (!namesATarget(content, targets)) return out;
    let spans: CrossWikiSpan[] = [];
    try {
      renderWikiHtml(content, index.resolve, { stripTitle: meta.title, crossWiki: targets, onCrossWikiSpans: (s) => (spans = s) });
    } catch (err) {
      log.warn("cross-wiki lint: rendering {relPath} failed; its spans are not checked: {error}", {
        relPath: meta.relPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    if (spans.some((s) => s.hit.kind === "dead")) {
      const source = sourceSpans(content, meta.title);
      const at = matchInOrder(
        spans.map((s) => s.text),
        source,
        (c) => c.text,
      );
      spans.forEach((s, i) => {
        if (s.hit.kind !== "dead") return;
        const line = at[i]! >= 0 ? source[at[i]!]!.line : undefined;
        out.push({
          check: "cross-wiki-dead-path",
          relPath: meta.relPath,
          message: `\`${s.text}\` names no page in ${s.hit.wiki} (${s.hit.rel})`,
          detail: "span",
          ...(line ? { line } : {}),
        });
      });
    }
    const twins: Twin[] = [];
    const entries = readSisters(content);
    let entryLines: (number | undefined)[] | null = null;
    entries.forEach((entry, i) => {
      const hit = resolveCrossWikiPath(entry, targets);
      if (!hit) return;
      if (hit.kind === "dead") {
        const line = (entryLines ??= sisterLines(content, entries))[i];
        out.push({
          check: "cross-wiki-dead-path",
          relPath: meta.relPath,
          message: `sister: ${entry} names no page in ${hit.wiki} (${hit.rel})`,
          detail: "sister",
          ...(line ? { line } : {}),
        });
        return;
      }
      const root = rootOf.get(hit.wiki);
      if (root && !twins.some((t) => t.wiki === hit.wiki && t.relPath === hit.page.relPath)) twins.push({ wiki: hit.wiki, root, relPath: hit.page.relPath });
    });
    if (twins.length) twinsOf.set(meta.relPath, twins);
    return out;
  };

  const finish = async (): Promise<LintFinding[]> => {
    if (!own || twinsOf.size === 0) return [];
    const out: LintFinding[] = [];
    // Each twin wiki's own targets, built once: B's `sister:` is read as B's wiki reads it.
    const theirTargets = new Map<string, Promise<CrossWikiTarget[]>>();
    const theirIndex = new Map<string, Promise<WikiIndex | null>>();
    const targetsFor = (t: Twin) => {
      let p = theirTargets.get(t.wiki);
      if (!p) theirTargets.set(t.wiki, (p = crossWikiTargets({ registry: deps.registry, ownRoot: t.root, text: null, getIndex })));
      return p;
    };
    const indexFor = (t: Twin) => {
      let p = theirIndex.get(t.wiki);
      if (!p) theirIndex.set(t.wiki, (p = getIndex(t.root).catch(() => null)));
      return p;
    };
    for (const [relPath, twins] of twinsOf) {
      for (const t of twins) {
        const other = await indexFor(t);
        const meta = other?.resolveRelPath(t.relPath);
        const content = meta ? await readFile(path.join(t.root, meta.relPath)) : null;
        if (content === null) continue; // unreadable: no verdict
        const back = resolveTwins(content, await targetsFor(t));
        const home = back.filter((b) => {
          const r = rootOf.get(b.wiki);
          return r !== undefined && sameWikiRoot(r, own.root);
        });
        if (home.some((b) => normalizeRelPath(b.relPath) === normalizeRelPath(relPath))) continue;
        const instead = home.length ? `; it names ${home.map((b) => b.relPath).join(", ")} here instead` : "";
        out.push({
          check: "sister-one-way",
          relPath,
          message: `sister: names ${t.wiki}: ${t.relPath}, whose sister: does not name this page${instead}`,
          detail: `${t.wiki}:${t.relPath}`,
        });
      }
    }
    return out;
  };

  return { page, finish };
}
