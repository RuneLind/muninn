/**
 * The quiz's text normaliser (plan muninn-fag-quiz, D5): what a `rests_on`
 * quote is matched with, and what the question hash (D8) is taken over.
 *
 * Three steps, applied to the quote and the page alike:
 *  1. every wikilink becomes the text the pod copy flattens it to — huginn-nav's
 *     `lenketekst` in `scripts/wiki/bygg-fagwiki-kopi.py`: the alias after `|`,
 *     else the target's last path segment; `[[#h]]` becomes the heading text.
 *     The copy flattens only a link that does not resolve, so flattening every
 *     link on both sides makes the match the same on the laptop and on the pod;
 *  2. emphasis markers go (`*`, `**`, `~~`, and `_`/`__` at a word edge, so a
 *     `snake_case` name keeps its underscore);
 *  3. white space folds to one space, trimmed.
 *
 * Step 1 is pinned against the Python by a committed table
 * (`quiz-lenketekst-table.json`, written by `scripts/quiz-lenketekst-table.py`).
 * No asset rewrite: a quote may hold no asset reference (D5), and the lint
 * warns on one.
 */

/** JavaScript's `trim` set, which huginn-nav's `js_trim` spells out. */
const trim = (s: string) => s.trim();

/** The pod copy's wikilink match (`WIKILENKE` in `fagwiki_lenker.py`): an
 *  optional `!`, `[[`, anything but `]` and a newline, `]]`. */
const WIKILINK = /(!?)\[\[([^\]\n]*?)\]\]/g;

/** `lenkemål`: the target before `|`, without `\` and `#heading`; null for a
 *  bare `[[#heading]]` or an empty target. */
function linkTarget(inner: string): string | null {
  const target = trim(inner.split("|")[0]!.replaceAll("\\", ""));
  if (target.startsWith("#")) return null;
  return trim(target.split("#")[0]!) || null;
}

/** `lenketekst`: the text a wikilink's inner part shows once flattened. */
export function linkText(inner: string): string {
  const m = /\\?\|/.exec(inner);
  if (m) {
    const alias = trim(inner.slice(m.index + m[0].length));
    if (alias) return alias;
  }
  const head = m ? inner.slice(0, m.index) : inner;
  const target = linkTarget(inner);
  if (target === null) return trim(trim(head.replaceAll("\\", "")).replace(/^#+/, ""));
  return target.slice(target.lastIndexOf("/") + 1);
}

/** Every wikilink (embeds too) replaced by {@link linkText}: the copy's flattening. */
export function flattenWikilinks(text: string): string {
  return text.replace(WIKILINK, (_all, _bang: string, inner: string) => linkText(inner));
}

/** Emphasis markers out: `*`, `~~`, and `_` at a word edge. */
function stripEmphasis(text: string): string {
  return text
    .replace(/\*+/g, "")
    .replace(/~~/g, "")
    .replace(/(^|[^\p{L}\p{N}_])_+|_+(?=[^\p{L}\p{N}_]|$)/gu, "$1");
}

/** D5's normal form: links flattened, emphasis stripped, white space folded. */
export function normaliseQuizText(text: string): string {
  return stripEmphasis(flattenWikilinks(text)).replace(/\s+/g, " ").trim();
}

/** Does `quote` occur in `page`, both normalised? An empty quote never does. */
export function quoteOccurs(quote: string, page: string): boolean {
  const q = normaliseQuizText(quote);
  return q !== "" && normaliseQuizText(page).includes(q);
}

/** A markdown link or image `[t](url "title")`, captured as its text. */
const MD_LINK = /!?\[([^\]\n]*)\]\([^)\s]*(?:\s+"[^"\n]*")?\)/g;

/** Paired emphasis only — a lone `*` or `_` (as in `5 * 2`) is text. */
function stripPairedEmphasis(text: string): string {
  return text
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "$1")
    .replace(/\*(?=\S)([^*\n]+?)(?<=\S)\*/g, "$1")
    .replace(/(^|[^\p{L}\p{N}_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, "$1$2");
}

/**
 * A quote as plain text for display («Hviler på»), not for matching: the D5
 * form above deletes every `*` and keeps markdown links and code raw. Here
 * `[t](url)` shows as `t`, a code span as its content, a wikilink as its text,
 * paired emphasis loses its markers, and white space folds. The caller escapes.
 */
export function quoteDisplayText(text: string): string {
  return flattenWikilinks(text)
    .replace(MD_LINK, "$1")
    .split(/(`+)([^`]*?)\1/)
    .map((part, i) => (i % 3 === 0 ? stripPairedEmphasis(part) : i % 3 === 2 ? part : ""))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}
