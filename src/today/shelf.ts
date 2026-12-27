/**
 * One older page of the wiki that belongs to a day: the closest to its lead, or on a day without one, to a
 * new story of its news. The search takes far longer than the rest of the page, so an answer is kept, and a
 * page waits for a new one only so long; the search then goes on behind it, and the next page has it.
 */
import { join } from "node:path";
import { fetchKnowledgeApi } from "../ai/knowledge-api-client.ts";
import { getLog } from "../logging.ts";
import { loggedFacts } from "../observability/logged-error.ts";
import { normalizeRelPath } from "../wiki/rel-path.ts";
import { buildSimilarQuery, buildSimilarSearchPath, resolveSimilarHits, type SimilarSearchHit } from "../wiki/similar.ts";
import type { WikiIndex, WikiPageMeta } from "../wiki/store.ts";
import { addDays, createdDayOf } from "../wiki/work-map/theme-digest.ts";
import { httpUrl, inTime } from "./facts.ts";

const log = getLog("today", "shelf");

const MIN_AGE_DAYS = 60;
/** The search's numbers follow the place in its list, not the likeness, so the place decides. Further down had nothing to do with the day. */
const LEAD_PLACES = 8;
const HEADLINE_PLACES = 2;
/** Up to this place a page with a slide goes before one without. */
const SLIDE_PLACES = 3;
const MAX_HEADLINES = 3;

const KEPT_MS = 3_600_000;
/** After an error the collection is not searched for so long: a search that is away or busy slows no page meanwhile. */
const REST_MS = 300_000;
const LEAD_WAIT_MS = 1_000;
const HEADLINE_WAIT_MS = 2_000;

export interface ShelfAsk {
  botName: string;
  wikiDir: string;
  /** Where the wiki is searched, or null for nowhere. One only: of two, the search mixes the lists by place, so the
   *  second page is the best of the other collection, whatever it is about. */
  collection: string | null;
  day: string;
  /** The page of the day's lead; null on a day without one. */
  lead: string | null;
  /** The day's new stories, used when there is no lead. */
  headlines: readonly string[];
}

/** An older page as it is now. */
export interface OlderPage {
  text: string;
  slide: unknown;
}

interface Choice {
  relPath: string;
  url: string;
  /** The day it was saved. */
  saved: string;
  /** The headline it was found by. */
  because: string | null;
}

export interface ShelfSources {
  /** Rejects when the search does not answer, or answers with something else than a list. */
  search(query: string, collection: string): Promise<SimilarSearchHit[]>;
  /** The wiki as it was last read, however long ago. */
  lastIndex(wikiDir: string): WikiIndex | null;
  index(wikiDir: string): Promise<WikiIndex | null>;
  page(path: string): Promise<string | null>;
}

/** Longer than any page waits: what is late for this page is there for the next. */
const SEARCH_LIMIT_MS = 10_000;

export const wikiSearch = (baseUrl: string): ShelfSources["search"] => async (query, collection) => {
  const found: unknown = await fetchKnowledgeApi(baseUrl, `${buildSimilarSearchPath(query, [collection], 10)}&rerank=false`, { timeoutMs: SEARCH_LIMIT_MS });
  const results = (found as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) throw Object.assign(new Error("no list in the answer"), { code: "unreadable" });
  return results;
};

export type Shelf = <P extends OlderPage>(ask: ShelfAsk, read: (relPath: string, url: string) => Promise<P | null>) => Promise<(Choice & { page: P }) | null>;

const RESTS = new Error("the search rests");

/** A shelf with a memory of its own. It never rejects. */
export function createShelf({ search, lastIndex, index, page: textOf }: ShelfSources): Shelf {
  const kept = new Map<string, { at: number; pick: Promise<Choice | null> }>();
  const failedAt = new Map<string, number>();
  let last: Promise<unknown> = Promise.resolve();
  const resting = (collection: string) => Date.now() - (failedAt.get(collection) ?? -Infinity) < REST_MS;

  /** One search at a time, whatever page asks. */
  const inTurn: ShelfSources["search"] = (query, collection) => {
    const next = last.then(() => {
      if (resting(collection)) throw RESTS;
      return search(query, collection).catch((err) => {
        failedAt.set(collection, Date.now());
        throw err;
      });
    });
    last = next.catch(() => {});
    return next;
  };

  return async function find<P extends OlderPage>(ask: ShelfAsk, read: (relPath: string, url: string) => Promise<P | null>): Promise<(Choice & { page: P }) | null> {
    const { botName, wikiDir, collection, day, lead } = ask;
    const headlines = lead === null ? ask.headlines.slice(0, MAX_HEADLINES) : [];
    if (collection === null || (lead === null && headlines.length === 0)) return null;
    for (const [key, { at }] of kept) if (Date.now() - at >= KEPT_MS) kept.delete(key);
    const key = JSON.stringify([wikiDir, day, lead, headlines]);
    const lastRead = lastIndex(wikiDir);
    /** The wiki, when it has been read since the lead came. */
    const known = lastRead && (lead === null || lastRead.resolveRelPath(lead)) ? lastRead : null;

    const look = async (): Promise<Choice | null> => {
      const wiki = known ?? (await index(wikiDir));
      const leadPage = (lead !== null && wiki?.resolveRelPath(lead)) || null;
      if (!wiki || (lead !== null && !leadPage)) {
        // The wiki has not been read since the page came, so there is nothing to keep yet.
        kept.delete(key);
        return null;
      }
      if (leadPage) return choose(await inTurn(buildSimilarQuery(leadPage, (await textOf(join(wikiDir, leadPage.relPath))) ?? ""), collection), wiki, leadPage, LEAD_PLACES);
      for (const headline of headlines) {
        const pick = await choose(await inTurn(headline, collection), wiki, null, HEADLINE_PLACES);
        if (pick) return { ...pick, because: headline };
      }
      return null;
    };

    const choose = async (hits: SimilarSearchHit[], wiki: WikiIndex, leadPage: WikiPageMeta | null, places: number): Promise<Choice | null> => {
      const linked = new Set(leadPage ? wiki.outgoing.get(normalizeRelPath(leadPage.relPath)) : []);
      let first: Choice | null = null;
      for (const [place, { relPath }] of resolveSimilarHits(hits, wiki, leadPage, places).entries()) {
        if (first && place >= SLIDE_PLACES) break;
        const meta = wiki.resolveRelPath(relPath);
        const saved = meta && createdDayOf(meta);
        const url = httpUrl(meta?.url);
        if (meta?.type !== "source" || !url || !saved || saved > addDays(day, -MIN_AGE_DAYS)) continue;
        // The part of the wiki that is searched may not be the lead's own; the same thing saved again says nothing new.
        if (leadPage && (meta.domain !== leadPage.domain || url === httpUrl(leadPage.url) || linked.has(normalizeRelPath(relPath)))) continue;
        const page = await read(relPath, url);
        if (!page?.text) continue;
        const pick = { relPath, url, saved, because: null };
        if (page.slide && place < SLIDE_PLACES) return pick;
        first ??= pick;
      }
      return first;
    };

    let entry = kept.get(key);
    if (!entry) {
      if (resting(collection)) return null;
      const pick = look().catch((err) => {
        kept.delete(key);
        if (err !== RESTS) log.warn("The page from the shelf could not be looked for: {kind}", { botName, kind: loggedFacts(err) });
        return null;
      });
      kept.set(key, (entry = { at: Date.now(), pick }));
    }
    // No page waits for the wiki to be read. A search's time runs from when it was asked for: a second page does not wait anew.
    const left = known ? Math.max(0, entry.at + (lead === null ? HEADLINE_WAIT_MS : LEAD_WAIT_MS) - Date.now()) : 0;
    const pick = await inTime(entry.pick, left).catch(() => null);
    if (!pick) return null;
    // Read again for every page: it can have been taken away since, and then the next load looks for another.
    const page = await read(pick.relPath, pick.url);
    if (page?.text) return { ...pick, page };
    if (kept.get(key) === entry) kept.delete(key);
    return null;
  };
}
