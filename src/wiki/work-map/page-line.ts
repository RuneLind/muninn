/**
 * A fag page's line under its title (plan `muninn-fag-wiki-areas`, P5): the
 * efforts whose fag links include the page, «Whole wiki» ones left out (D6),
 * and the open issues the map's page → Jira table holds for it, whatever their
 * age. Read from the stored areas map only (D10), through a stat cache like
 * `listing.ts`'s: `GET /api/wiki/page` pays two `stat` calls while neither
 * `.work-map.json` nor `.wiki-reader.json` has changed, and parses a file only
 * after it has. An absent, unreadable or other-kind map gives no line.
 */

import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseAreasMap, type AreasEffort, type AreasIssue, type AreasMap } from "./areas-schema.ts";
import { jiraBrowseUrlFromReaderText } from "./areas-config.ts";
import { WIKI_READER_FILE } from "./run.ts";
import { WORK_MAP_FILE } from "./write.ts";

export type PageLineEffort = Pick<AreasEffort, "id" | "name" | "state">;

/** The `areas` field of `GET /api/wiki/page`. */
export interface AreasPageLine {
  /** The work wiki the efforts live in: the client links an effort there only
   *  when the reader registers that wiki (as P4 does). */
  workWiki: string;
  /** Map order: areas in order, each area's efforts in order. */
  efforts: PageLineEffort[];
  /** Newest `updated` first, an undated issue last (the prototype's order). */
  issues: AreasIssue[];
  /** The configured browse URL, or null: keys are then not Jira links. */
  jiraBrowseUrl: string | null;
}

/** What one map yields for every page, keyed by NFC relPath. */
interface Derived {
  workWiki: string;
  efforts: Map<string, PageLineEffort[]>;
  issues: Map<string, AreasIssue[]>;
}

interface StatKey {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
}

const sameStat = (a: StatKey, b: StatKey) => a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.size === b.size && a.ino === b.ino;

const readUtf8 = (file: string) => readFile(file, "utf8");
let readText: (file: string) => Promise<string> = readUtf8;

/** One file's parsed value, re-read only when its stat moves. */
function statCached<T>(parse: (text: string) => T, absent: T) {
  const cache = new Map<string, StatKey & { value: T }>();
  return {
    async read(file: string): Promise<T> {
      let st;
      try {
        st = await stat(file);
      } catch {
        cache.delete(file);
        return absent;
      }
      const key = { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino };
      const hit = cache.get(file);
      if (hit && sameStat(hit, key)) return hit.value;
      let text: string;
      try {
        text = await readText(file);
      } catch {
        // A read failure (EMFILE, a race) may not recur: cache only what was read.
        cache.delete(file);
        return absent;
      }
      let value = absent;
      try {
        value = parse(text);
      } catch {
        value = absent;
      }
      cache.set(file, { ...key, value });
      return value;
    },
    clear: () => cache.clear(),
  };
}

const nfc = (relPath: string) => relPath.normalize("NFC");

/** Every page's efforts and open issues, once per map. */
export function derivePageLines(map: AreasMap): Derived {
  const whole = new Set(map.wholeWiki.map((e) => e.id));
  const efforts = new Map<string, PageLineEffort[]>();
  for (const area of map.areas) {
    for (const e of area.efforts) {
      if (whole.has(e.id)) continue;
      for (const p of e.pages) {
        const rel = nfc(p.relPath);
        const list = efforts.get(rel) ?? [];
        if (!list.some((x) => x.id === e.id)) list.push({ id: e.id, name: e.name, state: e.state });
        efforts.set(rel, list);
      }
    }
  }
  const issues = new Map<string, AreasIssue[]>();
  for (const [rel, list] of Object.entries(map.pageJira)) {
    // ISO `…Z` stamps sort as text; a stable sort keeps the map's order on a tie.
    const sorted = [...list].sort((a, b) => (a.updated === b.updated ? 0 : a.updated === undefined ? 1 : b.updated === undefined ? -1 : a.updated < b.updated ? 1 : -1));
    issues.set(nfc(rel), [...(issues.get(nfc(rel)) ?? []), ...sorted]);
  }
  return { workWiki: map.workWiki.name, efforts, issues };
}

let parses = 0;
const maps = statCached<Derived | null>((text) => {
  parses++;
  const map = parseAreasMap(text);
  return map ? derivePageLines(map) : null;
}, null);
const browseUrls = statCached<string | null>(jiraBrowseUrlFromReaderText, null);

/** The page's line, or null when the wiki has no areas map or the page has
 *  neither an effort nor an open issue. Never throws. */
export async function areasPageLine(root: string, relPath: string): Promise<AreasPageLine | null> {
  try {
    const derived = await maps.read(path.join(root, WORK_MAP_FILE));
    if (!derived) return null;
    const rel = nfc(relPath);
    const efforts = derived.efforts.get(rel) ?? [];
    const issues = derived.issues.get(rel) ?? [];
    if (!efforts.length && !issues.length) return null;
    return { workWiki: derived.workWiki, efforts, issues, jiraBrowseUrl: await browseUrls.read(path.join(root, WIKI_READER_FILE)) };
  } catch {
    return null;
  }
}

export function __resetAreasPageLineCacheForTest(): void {
  maps.clear();
  browseUrls.clear();
}

/** Swaps the file reader (the read-failure test's seam); no argument restores it. */
export function __setAreasPageLineReaderForTest(read?: (file: string) => Promise<string>): void {
  readText = read ?? readUtf8;
}

/** How many times a map file has been parsed: the cache test's probe. */
export function __areasPageLineParsesForTest(): number {
  return parses;
}
