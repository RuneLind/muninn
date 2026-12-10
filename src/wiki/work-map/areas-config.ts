/**
 * The `areas` kind's configuration (plan `muninn-fag-wiki-areas`, D4, D6, D7):
 * the `areas` block of the fag wiki's `.wiki-reader.json`, beside
 * `workMap: {"kind": "areas"}`. Every word list, pattern and score lives here,
 * so muninn's code holds none. The run refuses on a block that does not parse,
 * naming the first problem, rather than guessing a rule.
 */

import { z } from "zod";
import { readerJsonObject } from "./kind.ts";

const nonEmpty = z.string().trim().min(1);
const AREA_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

const areaRule = z.object({
  id: z.string().regex(AREA_ID_RE),
  name: nonEmpty,
  /** A page tag equal to one of these (case folded) places the page here. */
  tags: z.array(nonEmpty).default([]),
  /** A lower-cased title or text containing one of these places it here. */
  words: z.array(z.string().min(1)).default([]),
});

const areasBlock = z.object({
  /** The work wiki's registry name, whose `.work-map.json` holds the efforts. */
  workWiki: nonEmpty,
  /** The folders whose `.md` pages are area pages, in this order: relative to
   *  the wiki root, a trailing slash dropped; `..`, `.`, an absolute path or a
   *  duplicate refuses. */
  folders: z.array(nonEmpty).min(1),
  areas: z.array(areaRule).min(1),
  /** The area a page no rule places goes to. */
  fallback: nonEmpty,
  /** D6: effort ids shown under «Whole wiki», never inside an area. */
  wholeWiki: z.array(nonEmpty).default([]),
  /** D7: an epic whose summary matches one of these (regex source, case
   *  insensitive) is a catch-all, never a group. */
  catchAllEpics: z.array(nonEmpty).default([]),
  jira: z.object({
    projectKey: z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/),
    /** Issue types that are epics. */
    epicTypes: z.array(nonEmpty).min(1),
    /** Statuses that close an issue; any other non-empty status is open. */
    doneStatuses: z.array(nonEmpty).min(1),
    /** The reader's Jira links (P4b): an http(s) URL a key is appended to,
     *  e.g. `https://jira.example.com/browse/` or `…/Browse?key=`. Absent: keys
     *  are plain text. Display only, so a bad value is a warning, never a refusal. */
    browseUrl: z.unknown().optional(),
  }),
  /** How a fag `log.md` entry joins an effort. */
  logJoin: z.object({
    stopWords: z.array(nonEmpty).default([]),
    minTokenLength: z.number().int().min(1),
    /** A token matches by its prefix of `max(minTokenLength, length − prefixTrim)`. */
    prefixTrim: z.number().int().min(0),
    tokenScore: z.number(),
    titleKeyScore: z.number(),
    bodyKeysScore: z.number(),
    /** Shared body keys needed for `bodyKeysScore`. */
    bodyKeysMin: z.number().int().min(1),
    /** An entry joins its best effort at this score or more. */
    minScore: z.number(),
  }),
});

export interface AreasConfig {
  workWiki: string;
  folders: string[];
  areas: { id: string; name: string; tags: string[]; words: string[] }[];
  fallback: string;
  wholeWiki: string[];
  catchAllEpics: RegExp | null;
  jira: { projectKey: string; keyRe: RegExp; epicTypes: string[]; doneStatuses: Set<string>; browseUrl: string | null };
  /** What the block holds that the run drops rather than refuses (a bad browseUrl). */
  warnings: string[];
  logJoin: {
    stopWords: Set<string>;
    minTokenLength: number;
    prefixTrim: number;
    tokenScore: number;
    titleKeyScore: number;
    bodyKeysScore: number;
    bodyKeysMin: number;
    minScore: number;
  };
}

/** How tags, words, stop words and the text they are matched against compare:
 *  NFC (macOS hands back NFD), then lower case. */
export function foldText(s: string): string {
  return s.normalize("NFC").toLowerCase();
}

/** The `areas` block of a parsed `.wiki-reader.json`, or why it is unusable. */
export function parseAreasConfig(raw: unknown): { ok: true; config: AreasConfig } | { ok: false; reason: string } {
  if (raw === undefined) return { ok: false, reason: ".wiki-reader.json has no areas block" };
  const parsed = areasBlock.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return { ok: false, reason: `.wiki-reader.json areas.${issue.path.join(".")}: ${issue.message}` };
  }
  const b = parsed.data;
  const folders: string[] = [];
  for (const raw of b.folders) {
    // A trailing slash is dropped: `concepts/` would give `concepts//a.md`, which no link resolves.
    const f = raw.replace(/\/+$/, "");
    if (f === "" || f.includes("\\") || f.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) {
      return { ok: false, reason: `.wiki-reader.json areas.folders: ${raw} is not a folder inside the wiki` };
    }
    // Folded: macOS matches case and Unicode form, so `topics`/`Topics` is one folder there.
    if (folders.some((g) => foldText(g) === foldText(f))) return { ok: false, reason: `.wiki-reader.json areas.folders: the folder ${f} is listed twice` };
    folders.push(f);
  }
  const ids = b.areas.map((a) => a.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) return { ok: false, reason: `.wiki-reader.json areas: the id ${dup} is listed twice` };
  if (!ids.includes(b.fallback)) return { ok: false, reason: `.wiki-reader.json areas.fallback ${b.fallback} is not an area id` };
  let catchAll: RegExp | null = null;
  if (b.catchAllEpics.length) {
    try {
      catchAll = new RegExp(b.catchAllEpics.join("|"), "i");
    } catch (err) {
      return { ok: false, reason: `.wiki-reader.json areas.catchAllEpics is not a valid pattern: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  const warnings: string[] = [];
  const browseUrl = browseUrlOf(b.jira.browseUrl);
  if (browseUrl === undefined) warnings.push(".wiki-reader.json areas.jira.browseUrl is not an http(s) URL; Jira keys are shown without links.");
  return {
    ok: true,
    config: {
      workWiki: b.workWiki,
      folders,
      areas: b.areas.map((a) => ({ ...a, tags: a.tags.map(foldText), words: a.words.map(foldText) })),
      fallback: b.fallback,
      wholeWiki: [...new Set(b.wholeWiki)],
      catchAllEpics: catchAll,
      jira: {
        projectKey: b.jira.projectKey,
        // The prototype's key shape, two to five digits, with the lint's edges
        // (`lint-state.ts` jiraKeyRe): `XPROJ-101` and `PROJ-123456` are no keys.
        keyRe: new RegExp(`(?<![\\p{L}\\p{N}_-])${b.jira.projectKey}-\\d{2,5}(?![\\p{L}\\p{N}_]|-\\d)`, "gu"),
        epicTypes: b.jira.epicTypes,
        doneStatuses: new Set(b.jira.doneStatuses),
        browseUrl: browseUrl ?? null,
      },
      logJoin: { ...b.logJoin, stopWords: new Set(b.logJoin.stopWords.map(foldText)) },
      warnings,
    },
  };
}

/** The browse URL a key is appended to: null when absent, undefined when it
 *  is no http(s) URL. Edge whitespace is trimmed; a value then ending in `=`,
 *  `?` or `#` (a query or fragment form) is kept as is; any other gets exactly
 *  one trailing slash. */
function browseUrlOf(raw: unknown): string | null | undefined {
  if (raw === undefined) return null;
  if (typeof raw !== "string") return undefined;
  // Trimmed first: `URL.canParse` ignores edge whitespace, so "…/browse " passed and linked `…/browse%20/KEY`.
  const url = raw.trim();
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) return undefined;
  return /[=?#]$/.test(url) ? url : url.replace(/\/+$/, "") + "/";
}

/** The `areas` block from `.wiki-reader.json`'s text. */
export function areasConfigFromReaderText(text: string | null): ReturnType<typeof parseAreasConfig> {
  if (text === null) return { ok: false, reason: "the wiki has no .wiki-reader.json" };
  const read = readerJsonObject(text);
  return read.ok ? parseAreasConfig(read.obj.areas) : read;
}

/** The configured Jira browse URL, as the run reads the block; null when the
 *  wiki names none or its areas block does not parse. */
export function jiraBrowseUrlFromReaderText(text: string | null): string | null {
  const parsed = areasConfigFromReaderText(text);
  return parsed.ok ? parsed.config.jira.browseUrl : null;
}
