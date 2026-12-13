/**
 * The current half of a Status row's page reads (mimir plan
 * `muninn-wiki-status-loop`, PR 3): the content hash and the decoded
 * `status_note`, ported from claude-skills `plan-status-sweep/scripts/sweep-lib.ts`
 * (`contentHashText`, `statusNote`) by the rules in its `SKILL.md` («The content
 * hash», «The JSON contract» → `status_note`). Both sides must give the same
 * value for the same page: `page-hash.test.ts` runs the skill's fixture pages
 * (`src/wiki/__fixtures__/content-hash*.mdx`, copies) against their hashes.
 *
 * Server-only: `Bun.CryptoHasher` and `Bun.YAML`.
 */

/** The three keys the content hash leaves out. */
const HASH_SKIP_RE = /^(?:plan_status|status_date|status_note)[ \t]*:/;
/** A top-level frontmatter line: not empty, and its first character is not an
 *  ASCII space, a tab, `#` or `-`. ASCII only, never `\s` (U+00A0 is top-level). */
const HASH_TOP_LEVEL = /^[^ \t#-]/;

/** A page file's text as the sweep reads it: one leading U+FEFF dropped (a
 *  `Bun.file().text()` read has dropped it already), CRLF read as LF. */
export function pageText(raw: string): string {
  return (raw.startsWith("﻿") ? raw.slice(1) : raw).replace(/\r\n/g, "\n");
}

/** The text the hash is taken over: the frontmatter's status keys and their continuation lines removed. */
export function contentHashText(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") return lines.join("\n");
  const close = lines.indexOf("---", 1);
  if (close < 0) return lines.join("\n");
  const kept: string[] = [lines[0]];
  for (let i = 1; i < close; i++) {
    if (!HASH_SKIP_RE.test(lines[i]!)) {
      kept.push(lines[i]!);
      continue;
    }
    while (i + 1 < close && !HASH_TOP_LEVEL.test(lines[i + 1]!)) i++;
  }
  return [...kept, ...lines.slice(close)].join("\n");
}

/** Lower-case sha256 hex of {@link contentHashText} over {@link pageText}. */
export function contentHash(raw: string): string {
  return new Bun.CryptoHasher("sha256").update(contentHashText(pageText(raw))).digest("hex");
}

function yamlMap(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = Bun.YAML.parse(text);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The page's `status_note` as the sweep's row carries it: the frontmatter
 * (bounded as the hash bounds it) parsed as YAML; a string as is, null as
 * `""`, a number or boolean its `String()`. Any other value, or a frontmatter
 * that is not a YAML map: the last raw `status_note:` line, trimmed, one pair
 * of `"` removed. undefined when there is none.
 */
export function decodedStatusNote(raw: string): string | undefined {
  const lines = pageText(raw).split("\n");
  if (lines[0] !== "---") return undefined;
  const close = lines.indexOf("---", 1);
  if (close < 0) return undefined;
  const fm = lines.slice(1, close);
  const map = yamlMap(fm.join("\n"));
  if (map) {
    if (!Object.hasOwn(map, "status_note")) return undefined;
    const v = map.status_note;
    if (typeof v === "string") return v;
    if (v === null) return "";
    if (typeof v === "number" || typeof v === "boolean") return String(v);
  }
  const line = fm.findLast((l) => l.startsWith("status_note:"));
  return line === undefined ? undefined : line.slice("status_note:".length).trim().replace(/^"(.*)"$/, "$1");
}
