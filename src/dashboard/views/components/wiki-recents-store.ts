/// <reference lib="dom" />
/**
 * The localStorage half of the /wiki rail's pins. The pin rules live in
 * `wiki-recents.ts`; this file reads, writes and swallows — and owns the one
 * rule of its own, the recents purge below.
 *
 * Storage is best-effort, the same settlement `wiki-rail-resize.ts` and the
 * Ask-session persistence make: in a private window or a browser with site data
 * blocked, every accessor throws, and the rail then works for the session and
 * forgets on reload rather than taking the page down. That is why each function
 * returns the list it decided on even when the write failed — the caller renders
 * from the return value, not from a re-read.
 *
 * The key is per WIKI — the caller passes the canonical name (`""` for the
 * default one; `wiki-browser.ts` resolves it once at boot through
 * `readActiveWikiName`), so a browser that reads two wikis keeps two lists.
 */
import {
  FOLDS_READ_MAX,
  capFolds,
  PINS_MAX,
  RECENTS_KEY_PREFIX,
  foldsKey,
  parseRelatedOrder,
  parseRelPathList,
  parseThreadPin,
  pinsKey,
  railTabKey,
  relatedOrderKey,
  type RelatedOrder,
  serializeRelPathList,
  sortKey,
  threadPinKey,
  togglePin,
  toggleFold,
} from "./wiki-recents.ts";
import { parseWikiSortMode, type WikiSortMode } from "./wiki-filter.ts";
import { parseRailTab, type RailTab } from "./wiki-effort-rail.ts";
import { readWorkGroupRecord, serializeWorkGroupRecord, workGroupKey, type WorkGroupRecord } from "./wiki-work-group-record.ts";

/** The slice of `Storage` the purge below needs, so a unit test can hand it a
 *  fake instead of a browser. */
export interface RecentsPurgeStorage {
  readonly length: number;
  key(index: number): string | null;
  removeItem(key: string): void;
}

function read(key: string, max: number): string[] {
  try {
    return parseRelPathList(localStorage.getItem(key), max);
  } catch {
    return [];
  }
}

function write(key: string, list: string[]): void {
  try {
    if (list.length) localStorage.setItem(key, serializeRelPathList(list));
    else localStorage.removeItem(key);
  } catch {
    /* best-effort */
  }
}

export function readPins(wiki: string): string[] {
  return read(pinsKey(wiki), PINS_MAX);
}

/** Flip one page's pin and return the new list. */
export function togglePinned(wiki: string, relPath: string): string[] {
  const next = togglePin(readPins(wiki), relPath);
  write(pinsKey(wiki), next);
  return next;
}

/**
 * The groups this reader has OPENED on this wiki. Default is CLOSED, so an
 * unreadable or absent key is simply "everything closed" — the state the rail is
 * designed around, which is why this degrades to the rail still working rather
 * than to a rail that hides things it should not.
 *
 * Entries are the flat fold-key namespace (`wiki-recents.ts`): a parent page's
 * normalized relPath, or a `section:` sentinel. `parseRelPathList` is reused
 * verbatim — it normalizes, dedupes and caps the same way for both kinds, and
 * the sentinels are unchanged by its normalization.
 */
export function readFolds(wiki: string): string[] {
  return capFolds(read(foldsKey(wiki), FOLDS_READ_MAX));
}

/** Flip one group open/closed and return the new list. */
export function toggleFolded(wiki: string, key: string): string[] {
  const next = toggleFold(readFolds(wiki), key);
  write(foldsKey(wiki), next);
  return next;
}

/** The sort this reader picked on this wiki, or `null` for "never picked" (and
 *  for a stored value no build knows). */
export function readSort(wiki: string): WikiSortMode | null {
  try {
    return parseWikiSortMode(localStorage.getItem(sortKey(wiki)));
  } catch {
    return null;
  }
}

export function writeSort(wiki: string, mode: WikiSortMode): void {
  try {
    localStorage.setItem(sortKey(wiki), mode);
  } catch {
    /* best-effort */
  }
}

/** The rail tab this reader chose on this wiki (plan `muninn-wiki-rail-tabs`,
 *  PR 1); Efforts when never chosen, unreadable or unknown. */
export function readRailTab(wiki: string): RailTab {
  try {
    return parseRailTab(localStorage.getItem(railTabKey(wiki)));
  } catch {
    return "efforts";
  }
}

export function writeRailTab(wiki: string, tab: RailTab): void {
  try {
    localStorage.setItem(railTabKey(wiki), tab);
  } catch {
    /* best-effort */
  }
}

/** The Related work order this reader picked on this wiki; `strongest` when
 *  never picked, unreadable or unknown. */
export function readRelatedOrder(wiki: string): RelatedOrder {
  try {
    return parseRelatedOrder(localStorage.getItem(relatedOrderKey(wiki)));
  } catch {
    return "strongest";
  }
}

export function writeRelatedOrder(wiki: string, order: RelatedOrder): void {
  try {
    localStorage.setItem(relatedOrderKey(wiki), order);
  } catch {
    /* best-effort */
  }
}

/** The reader's pinned work thread on this wiki (D7) as stored: one page
 *  relPath, `null` when none (or blank), `undefined` when the read threw — a
 *  value the pin's state table tells apart from "none" (`threadPinStep`). */
export function readThreadPin(wiki: string): string | null | undefined {
  try {
    return parseThreadPin(localStorage.getItem(threadPinKey(wiki)));
  } catch {
    return undefined;
  }
}

/** Store the thread pin: a page relPath pins the thread holding it, `null`
 *  clears it. Answers whether storage took the write, which is what
 *  `threadPinSettle` needs: a failed write leaves the tab's pin in memory. */
export function writeThreadPin(wiki: string, relPath: string | null): boolean {
  const next = relPath === null ? null : parseThreadPin(relPath);
  try {
    if (next) localStorage.setItem(threadPinKey(wiki), next);
    else localStorage.removeItem(threadPinKey(wiki));
    return true;
  } catch {
    return false;
  }
}

/** The work-thread grouping record (D17): the record as stored (a later
 *  build's version included, which reads as D1), null for none (an absent or
 *  malformed value — D1 applies), or `undefined` when storage cannot be read. */
export function readWorkGroup(wiki: string): WorkGroupRecord | null | undefined {
  try {
    return readWorkGroupRecord(localStorage.getItem(workGroupKey(wiki)));
  } catch {
    return undefined;
  }
}

/** Store the record. Answers whether storage took it (`workGroupRecordSettle`):
 *  a refused write keeps the record in this tab only. */
export function writeWorkGroup(wiki: string, record: WorkGroupRecord): boolean {
  try {
    localStorage.setItem(workGroupKey(wiki), serializeWorkGroupRecord(record));
    return true;
  } catch {
    return false;
  }
}

/**
 * Drop every `muninn.wiki.recents.v1:*` key left behind by the removed
 * `Recently opened` section. Runs on every rail boot, for good: it is a walk
 * over the origin's keys and idempotent, so no "have I run this?" flag is
 * needed — which is the point, since such a flag would itself be a key nothing
 * ever removes.
 *
 * **The prefix is the whole contract.** `muninn.wiki.pins.v1:*` is the feature
 * that replaces the section and `muninn.wiki.last.v1` is what makes a bare
 * `/wiki` open the wiki last read, so a looser match — `muninn.wiki.` — would
 * silently destroy both.
 *
 * Iterating BACKWARDS matters: `removeItem` re-indexes the store, so a forward
 * walk skips the key that slides into the index just removed.
 *
 * Wrapped like every other accessor here: in a private window, or a browser with
 * site data blocked, `localStorage` itself throws, and a boot must not take the
 * rail down over a cleanup.
 */
export function purgeRecentsKeys(store?: RecentsPurgeStorage): void {
  try {
    const s = store ?? localStorage;
    for (let i = s.length - 1; i >= 0; i--) {
      const key = s.key(i);
      if (key && key.startsWith(RECENTS_KEY_PREFIX)) s.removeItem(key);
    }
  } catch {
    /* best-effort */
  }
}
