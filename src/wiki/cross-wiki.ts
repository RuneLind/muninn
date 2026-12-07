/**
 * Cross-wiki paths: a path an author wrote to a page in ANOTHER registered
 * wiki, read out of an inline code span or a `sister:` frontmatter entry.
 *
 * A `[[wikilink]]` resolves only inside the wiki its page is in, and every
 * consumer of `a.wiki-link` relies on that. Authors therefore connect two
 * wikis by path: `huginn-nav/wiki/concepts/Årsavregning.md` in backticks, or
 * an absolute path under `sister:`. This module is the one reading of those
 * paths; the renderer ({@link linkCrossWikiPaths}), the page route's twins
 * ({@link resolveTwins}) and the sweep script (`scripts/cross-wiki-sweep.ts`)
 * all call it, so they cannot disagree.
 *
 * A path is: an optional prefix ending in `/`, a ROOT SPELLING, `/`, a page
 * path ending in `.md` or `.mdx`, and (code spans only) an optional tail,
 * ` § <heading>` or `:<line>`. A wiki's root spellings are its `rootAliases`
 * (`.wiki-reader.json`) plus the tail of its registered root: its last path
 * segments, as few as make it differ from every other registered root
 * ({@link rootTails}). The alias is what makes a path written on one machine
 * resolve on another, where the root lies elsewhere.
 *
 * Only an alias takes ANY prefix. On a tail match the written text up to and
 * including the tail must be a whole-segment suffix of the registered root,
 * after a leading `~/` and any run of `./` and `../` (D8, {@link namesRoot}):
 * with two wikis registered a root `…/x/wiki` has the tail `wiki`, and
 * `src/wiki/CLAUDE.md` in a code repo linked to that wiki's `CLAUDE.md`.
 *
 * Pure: no I/O. `cross-wiki-targets.ts` builds the targets from the registry.
 */

import { escapeHtml } from "../format/markdown-core.ts";
import { inRenderedCode, renderedCodeRegions } from "../format/rendered-code.ts";
import { frontmatterKeyLine, readStringList } from "./frontmatter-lists.ts";

export const CROSS_WIKI_LINK_CLASS = "wiki-xlink";

/** A page of another wiki, as much of it as a link needs. */
export interface CrossWikiPage {
  relPath: string;
  title: string;
}

/** One wiki a path may lead into. */
export interface CrossWikiTarget {
  /** Registered wiki name, as the reader's `?wiki=` takes it. */
  wiki: string;
  /** Root spellings: `/`-separated, no leading or trailing `/`. */
  spellings: readonly string[];
  /** Set when the registered root's tail is one of `spellings` and no alias:
   *  a match on `tail` must then name `root` ({@link namesRoot}). */
  rootTail?: { tail: string; root: string };
  /** The page at a wiki-relative path, or undefined. */
  page: (rel: string) => CrossWikiPage | undefined;
}

export type CrossWikiHit =
  | { kind: "page"; wiki: string; page: CrossWikiPage; anchor?: string }
  | { kind: "dead"; wiki: string; rel: string };

/** `a/b/` → `a/b`; backslashes read as `/`; NFC, since macOS hands back NFD names. */
export function normalizeSpelling(raw: string): string {
  return raw.normalize("NFC").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").replace(/\/{2,}/g, "/");
}

/**
 * Each root's tail: its last path segments, as few as make the run differ from
 * the same-length run of every other root. Two entries on one root (a bot wiki
 * and a `WIKI_EXTRA` naming the same directory) share the whole path; both
 * keep it, and the first registered wins the match.
 */
export function rootTails(roots: readonly { name: string; root: string }[]): Map<string, string> {
  const segs = roots.map((r) => normalizeSpelling(r.root).split("/").filter(Boolean));
  const out = new Map<string, string>();
  roots.forEach((r, i) => {
    const mine = segs[i]!;
    let k = 1;
    const tail = (s: string[], n: number) => s.slice(-n).join("/");
    while (k < mine.length && segs.some((other, j) => j !== i && tail(other, k) === tail(mine, k))) k++;
    out.set(r.name, tail(mine, k));
  });
  return out;
}

// A page path, then nothing, ` § heading` or `:line[s]`. Lazy, so the path ends
// at the first `.md`/`.mdx` the tail rule accepts (`a.md § b.md` reads `a.md`).
const SPAN_RE = /^(.+?\.mdx?)(?:\s+§\s*(\S.*)|:\d[\d\s,:\-–]*)?$/u;

/** A code span's text as a path and its `§` anchor, or null when it is not one. */
export function splitPathSpan(text: string): { path: string; anchor?: string } | null {
  const m = SPAN_RE.exec(text.trim());
  if (!m) return null;
  const anchor = m[2]?.trim();
  return { path: m[1]!, ...(anchor ? { anchor } : {}) };
}

/**
 * Does `written` (a path's text up to and including a root tail) name `root`:
 * after a leading `~/` and any run of `./` and `../`, is it a suffix of the
 * root in whole segments? A leading `/` and doubled slashes are dropped, so an
 * absolute path is held to the same suffix rule. NFC on both sides.
 */
export function namesRoot(written: string, root: string): boolean {
  const segs = written.normalize("NFC").replace(/\\/g, "/").split("/").filter(Boolean);
  if (segs[0] === "~") segs.shift();
  while (segs[0] === "." || segs[0] === "..") segs.shift();
  const rootSegs = normalizeSpelling(root).split("/").filter(Boolean);
  if (segs.length === 0 || segs.length > rootSegs.length) return false;
  const off = rootSegs.length - segs.length;
  return segs.every((s, i) => s === rootSegs[off + i]);
}

/** Is `rel` a plain forward path: no empty, `.` or `..` segment. */
function plainRel(rel: string): boolean {
  return rel !== "" && rel.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

/**
 * Where `path` leads: the first target, longest spelling first and rightmost
 * occurrence first, whose page exists. With no page anywhere, the first
 * candidate is reported `dead` (the lint's finding; the renderer draws
 * nothing). Null when the path carries no target's spelling at a segment
 * boundary (a root tail only where the text before it names the root).
 */
export function resolveCrossWikiPath(path: string, targets: readonly CrossWikiTarget[]): CrossWikiHit | null {
  const p = path.normalize("NFC").replace(/\\/g, "/");
  if (!/\.mdx?$/.test(p)) return null;
  const candidates: { wiki: string; rel: string; len: number; at: number; page: CrossWikiTarget["page"] }[] = [];
  for (const t of targets) {
    const tail = t.rootTail ? normalizeSpelling(t.rootTail.tail) : null;
    for (const raw of t.spellings) {
      const s = normalizeSpelling(raw);
      if (!s) continue;
      const needle = `${s}/`;
      for (let at = p.indexOf(needle); at !== -1; at = p.indexOf(needle, at + 1)) {
        if (at > 0 && p[at - 1] !== "/") continue;
        if (s === tail && !namesRoot(p.slice(0, at + s.length), t.rootTail!.root)) continue;
        const rel = p.slice(at + needle.length);
        if (plainRel(rel)) candidates.push({ wiki: t.wiki, rel, len: s.length, at, page: t.page });
      }
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.len - a.len || b.at - a.at);
  for (const c of candidates) {
    // The index keys on the name as the filesystem gave it: NFC or NFD.
    const page = c.page(c.rel) ?? c.page(c.rel.normalize("NFD"));
    if (page) return { kind: "page", wiki: c.wiki, page };
  }
  const first = candidates[0]!;
  return { kind: "dead", wiki: first.wiki, rel: first.rel };
}

/** A code span's text resolved: {@link splitPathSpan}, then the path. */
export function resolveCrossWikiSpan(text: string, targets: readonly CrossWikiTarget[]): CrossWikiHit | null {
  const span = splitPathSpan(text);
  if (!span) return null;
  const hit = resolveCrossWikiPath(span.path, targets);
  return hit?.kind === "page" && span.anchor ? { ...hit, anchor: span.anchor } : hit;
}

/** The reader URL of a page in another wiki. `anchor` rides the fragment as
 *  written: the reader resolves it against the ids the page has. */
export function crossWikiHref(wiki: string, relPath: string, anchor?: string): string {
  const hash = anchor ? `#${encodeURIComponent(anchor)}` : "";
  return `/wiki?wiki=${encodeURIComponent(wiki)}&relPath=${encodeURIComponent(relPath)}${hash}`;
}

// ── sister: ──────────────────────────────────────────────────────────────

const SISTER_LINE_RE = /^sister\s*:/;

/**
 * The page's `sister:` entries as written: a scalar or a list (block, inline
 * or flow over several lines), read by the YAML parser the index's `owns:`
 * reader uses, so comments, quotes, CRLF and any indent read as YAML reads
 * them. A value that is not a string is ignored.
 */
export function readSisters(markdown: string): string[] {
  return readStringList(markdown, "sister", SISTER_LINE_RE);
}

/** The 1-based line of the last `sister:` key, the one {@link readSisters}
 *  reads, or undefined. */
export function sisterKeyLine(markdown: string): number | undefined {
  return frontmatterKeyLine(markdown, SISTER_LINE_RE);
}

/** A twin as the page response carries it. */
export interface WikiTwin {
  wiki: string;
  relPath: string;
  title: string;
  /** The reader URL, built here so the client needs no part of this module. */
  href: string;
}

/** The page's `sister:` entries that lead to a page in a target wiki, in the
 *  order written, each page once. An entry with no page gives nothing here;
 *  the lint reports it. */
export function resolveTwins(markdown: string, targets: readonly CrossWikiTarget[]): WikiTwin[] {
  const out: WikiTwin[] = [];
  for (const entry of readSisters(markdown)) {
    const hit = resolveCrossWikiPath(entry, targets);
    if (hit?.kind !== "page") continue;
    if (out.some((t) => t.wiki === hit.wiki && t.relPath === hit.page.relPath)) continue;
    out.push({ wiki: hit.wiki, relPath: hit.page.relPath, title: hit.page.title, href: crossWikiHref(hit.wiki, hit.page.relPath) });
  }
  return out;
}

// ── The render pass ──────────────────────────────────────────────────────

// renderInline's inline-code shape: no attributes, escaped text.
const CODE_RE = /<code>([^<]*)<\/code>/g;
const ANCHOR_TAG_RE = /<a\b[^>]*>|<\/a>/g;

/** `[start, end)` spans of rendered HTML inside an `<a>`. Anchors do not nest. */
function anchorRegions(html: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let open = -1;
  for (const m of html.matchAll(ANCHOR_TAG_RE)) {
    if (m[0] === "</a>") {
      if (open >= 0) out.push({ start: open, end: m.index });
      open = -1;
    } else if (open < 0) open = m.index + m[0].length;
  }
  if (open >= 0) out.push({ start: open, end: html.length });
  return out;
}

/** `escapeHtml`, undone: what the span's source text was. */
function unescapeCodeText(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

/** An inline code span of rendered HTML that is a cross-wiki path, as the
 *  render pass reads it: where it stands, its source text and where it leads. */
export interface CrossWikiSpan {
  /** Offset of the `<code>` in the HTML the pass read. */
  at: number;
  /** The `<code>…</code>` as rendered. */
  html: string;
  /** The span's source text (escaping undone). */
  text: string;
  hit: CrossWikiHit;
}

/**
 * Every inline code span in rendered `html` that is a path into one of
 * `targets`, linked or dead, in document order. Skipped, as the render pass
 * skips them: a span inside a fence or other rendered code, and one inside the
 * author's own link. The one reading of which spans count: the render pass
 * links the `page` hits, and the lint (`lint-cross-wiki.ts`) reports the
 * `dead` ones off the same list, collected through `renderWikiHtml`'s
 * `onCrossWikiSpans`.
 */
export function crossWikiSpans(html: string, targets: readonly CrossWikiTarget[]): CrossWikiSpan[] {
  if (targets.length === 0 || html.indexOf("<code>") === -1) return [];
  const regions = renderedCodeRegions(html);
  const anchors = anchorRegions(html);
  const out: CrossWikiSpan[] = [];
  for (const m of html.matchAll(CODE_RE)) {
    const at = m.index;
    if (html.slice(Math.max(0, at - 5), at) === "<pre>" || inRenderedCode(regions, at)) continue;
    if (anchors.some((r) => at >= r.start && at < r.end)) continue;
    const text = unescapeCodeText(m[1]!);
    const hit = resolveCrossWikiSpan(text, targets);
    if (hit) out.push({ at, html: m[0], text, hit });
  }
  return out;
}

/**
 * Wrap each inline code span that is a path to a page in another wiki in a
 * link to that page ({@link crossWikiSpans} picks the spans). Runs before
 * `chipLineRefs`, whose pattern takes only a bare `<code>`: a `…/X.md:69`
 * span is then chipped inside this link.
 *
 * The link is NOT a `wiki-link` and carries no `data-relpath`: the shell's
 * click delegate, cross-refs and the stale marks read those as a page of the
 * wiki on screen. A click is an ordinary navigation to the other wiki.
 * `onSpans` receives every span read, dead ones included.
 */
export function linkCrossWikiPaths(
  html: string,
  targets: readonly CrossWikiTarget[],
  onSpans?: (spans: CrossWikiSpan[]) => void,
): string {
  const spans = crossWikiSpans(html, targets);
  onSpans?.(spans);
  let out = "";
  let from = 0;
  for (const s of spans) {
    if (s.hit.kind !== "page") continue;
    const href = escapeHtml(crossWikiHref(s.hit.wiki, s.hit.page.relPath, s.hit.anchor));
    const title = escapeHtml(`${s.hit.wiki} · ${s.hit.page.title}`);
    out += html.slice(from, s.at);
    out += `<a class="${CROSS_WIKI_LINK_CLASS}" href="${href}" data-xwiki="${escapeHtml(s.hit.wiki)}" title="${title}">${s.html}</a>`;
    from = s.at + s.html.length;
  }
  return from === 0 ? html : out + html.slice(from);
}
