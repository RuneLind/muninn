/**
 * The one work-map cache the Your work card, the rail and the effort page
 * share, keyed on the listing's run time, the earlier list's time, a preview's
 * and the themes' stories' (any one moving fetches again), and the rail's effort index (P4) built from it.
 * DOM-free, and it imports neither the rail nor the effort controller: the rail reads it directly instead of through `RailDeps`, and
 * a repaint arrives as a callback (mimir plan muninn-wiki-browser-split,
 * follow-up). This module is the cache's only writer.
 */
import type { WorkMapGetBody } from "./wiki-work-card.ts";
import type { AnyWorkMap } from "../../../wiki/work-map/join.ts";
import { railEarlierOf, railEffortIndex, railPreviewOf, type RailEarlier, type RailEffort, type RailPreview } from "./wiki-effort-rail.ts";
import { effortUrl } from "./wiki-effort-page.ts";
import { urlWithJira, urlWithProject, type WikiFilters, type WikiListing } from "./wiki-filter.ts";
import { getWorkMapEarlierAt, getWorkMapPreviewAt, getWorkMapRunAt, getWorkMapSlim, getWorkMapStoriesAt, setWorkMapRunAt } from "./wiki-shell-state.ts";

export type WorkMapGet = { ok: boolean; status: number; body: WorkMapGetBody | null };
/** A map's identity: its run, the file times of its earlier list, of a preview
 *  and of its themes' stories, and whether it is the slim effort file's (another GET, another body). */
type MapTimes = { runAt: number; earlierAt: number | null; previewAt: number | null; storiesAt: number | null; slim: boolean };
type CachedMap = MapTimes & { body: WorkMapGetBody & { map: AnyWorkMap } };

/** The times the listing holds now, for the run `runAt`. */
const timesAt = (runAt: number): MapTimes => ({ runAt, earlierAt: getWorkMapEarlierAt(), previewAt: getWorkMapPreviewAt(), storiesAt: getWorkMapStoriesAt(), slim: getWorkMapSlim() });
const sameTimes = (a: MapTimes | null, b: MapTimes | null) =>
  a !== null && b !== null && a.runAt === b.runAt && a.earlierAt === b.earlierAt && a.previewAt === b.previewAt && a.storiesAt === b.storiesAt && a.slim === b.slim;
/** Does the listing still hold these times? */
const isCurrent = (t: MapTimes) => sameTimes(t, timesAt(getWorkMapRunAt()!));

/** The cached map, keyed on the times it was fetched for. */
let workMapCache: CachedMap | null = null;
/** The map GET in flight and the run time it was started for: a repaint while
 *  it runs (a facet change, an adopt) waits on it instead of sending another. */
let effortMapFetch: (MapTimes & { done: Promise<WorkMapGet> }) | null = null;
/** The times whose map GET failed for the rail, so a repaint does not re-fetch
 *  on every render; moved times, a reload or {@link retryFailedMap} try again. */
let railMapFailed: MapTimes | null = null;
/** The run time the rail is waiting on a map GET for (one listener per GET). */
let railMapPending: MapTimes | null = null;
/** The last effort index the rail built, and what it was built from. */
let railEffortMemo: { body: CachedMap["body"]; pages: WikiListing[]; index: Map<string, RailEffort>; earlier: RailEarlier | null; preview: RailPreview | null } | null = null;

export function getWorkMapCache(): CachedMap | null {
  return workMapCache;
}

/** The cached map when it is the one the listing holds now, or null. */
export function currentWorkMap(): CachedMap | null {
  return workMapCache && isCurrent(workMapCache) ? workMapCache : null;
}

/** The map the rail draws: the current one, or while its GET runs (or after it
 *  failed) the last one of the same run, whose earlier list or preview is then
 *  a step behind. Dropping it would take the tabs, the scroll place and the
 *  focus from a reader each time a session edits the preview. The module lives
 *  as long as the page, and another wiki is another page. */
export function drawnWorkMap(): CachedMap | null {
  // Never the other GET's body: a slim body has no prose to stand in for a full one.
  return workMapCache?.runAt === getWorkMapRunAt() && workMapCache.slim === getWorkMapSlim() ? workMapCache : null;
}

/** The run time whose GET failed, while the listing still holds its times. */
export function getRailMapFailedAt(): number | null {
  return railMapFailed && isCurrent(railMapFailed) ? railMapFailed.runAt : null;
}

/** A check that the listing still holds the times it holds now. */
export function workMapTimesHeld(): () => boolean {
  const times = timesAt(getWorkMapRunAt()!);
  return () => isCurrent(times);
}

/** The map GET: the work-map route, or on a slim marker the read slice's
 *  `GET /api/wiki/efforts`, which answers in the same shape. */
export function getWorkMap(withWiki: (url: string) => string): Promise<WorkMapGet> {
  return fetch(withWiki(getWorkMapSlim() ? "/api/wiki/efforts" : "/api/wiki/work-map")).then(async (r) => ({
    ok: r.ok,
    status: r.status,
    body: (await r.json().catch(() => null)) as WorkMapGetBody | null,
  }));
}

/** The map for one run time and the earlier time the listing holds with it:
 *  the cache, else the GET in flight, else a new GET whose map lands in the
 *  cache. A failed GET is not cached. */
export function workMapFetchFor(runAt: number, withWiki: (url: string) => string): Promise<WorkMapGet> {
  const times = timesAt(runAt);
  if (sameTimes(workMapCache, times)) return Promise.resolve({ ok: true, status: 200, body: workMapCache!.body });
  if (!sameTimes(effortMapFetch, times)) {
    const done = getWorkMap(withWiki).then((r) => {
      if (r.ok && r.body?.map && isCurrent(times)) workMapCache = { ...times, body: r.body as CachedMap["body"] };
      return r;
    });
    const entry = { ...times, done };
    effortMapFetch = entry;
    const clear = () => {
      if (effortMapFetch === entry) effortMapFetch = null;
    };
    done.then(clear, clear);
  }
  return effortMapFetch!.done;
}

/** The work map for `runAt` for the article's effort card (D11 in mimir
 *  `plans/muninn-wiki-page-header-more`): the same GET as the rail's
 *  (`workMapFetchFor`), and a failure is the rail's failure too
 *  (`railMapFailed`), so neither asks again before {@link retryFailedMap} clears
 *  it at a later listing. Null when it fails. */
export function effortMapFor(runAt: number, withWiki: (url: string) => string): Promise<AnyWorkMap | null> {
  const times = timesAt(runAt);
  const failed = (): null => {
    if (isCurrent(times)) railMapFailed = times;
    return null;
  };
  return workMapFetchFor(runAt, withWiki).then((r) => (r.ok && r.body?.map ? r.body.map : failed()), failed);
}

/** The head card's map: the cached map of the listing's run, or null.
 *  On null it starts (or joins) that run's GET unless the run failed, and
 *  calls `landed` when a map arrives; the caller re-asks, so a run that moved
 *  meanwhile is fetched in its turn (PR 942 fix round 1). */
export function headCardMap(withWiki: (url: string) => string, landed: () => void): AnyWorkMap | null {
  const runAt = getWorkMapRunAt();
  if (runAt === null) return null;
  const cached = drawnWorkMap();
  // A slim file's pages move with its time at the same run (a publish filters
  // it anew), so there the earlier time is part of the map, as the run is on the laptop.
  if (cached && !(cached.slim && cached.earlierAt !== getWorkMapEarlierAt())) return cached.body.map;
  if (getRailMapFailedAt() !== runAt) void effortMapFor(runAt, withWiki).then((m) => m && landed());
  return null;
}

/** A map newer than the listing's run becomes the run time and the cache, with
 *  the other times its own GET carried; `false` (nothing changed) for an
 *  older or same run, or no listing run yet. */
export function adoptIfNewer(body: WorkMapGetBody): boolean {
  const runAt = getWorkMapRunAt();
  if (!body.map || runAt === null || body.map.runAtMs <= runAt) return false;
  const earlierAt = body.earlierAt ?? null;
  const previewAt = body.previewAt ?? null;
  const storiesAt = body.storiesAt ?? null;
  // The body came from the GET the current flag chose, so the flag stays.
  const slim = getWorkMapSlim();
  setWorkMapRunAt(body.map.runAtMs, earlierAt, previewAt, slim, storiesAt);
  workMapCache = { runAt: body.map.runAtMs, earlierAt, previewAt, storiesAt, slim, body: body as CachedMap["body"] };
  return true;
}

/** Send (or join) the rail's GET for `times`, one listener per GET. It repaints
 *  when it lands or fails, unless the listing has left those times. */
function fetchForRail(times: MapTimes, withWiki: (url: string) => string, repaint: () => void): void {
  if (sameTimes(railMapPending, times)) return;
  railMapPending = times;
  const settle = () => {
    if (railMapPending === times) railMapPending = null;
  };
  workMapFetchFor(times.runAt, withWiki)
    .then((r) => {
      settle();
      if (!isCurrent(times)) return;
      // X1: a failed GET repaints too. With no body of this run to draw, the rail
      // then stops waiting and draws Work threads; else it keeps that body.
      if (!r.ok || !r.body?.map) railMapFailed = times;
      repaint();
    })
    .catch(() => {
      settle();
      if (!isCurrent(times)) return;
      railMapFailed = times;
      repaint();
    });
}

/**
 * The rail's effort index (P4), or null: no map on this wiki, or none of this
 * run loaded (the GET starts here and `repaint` runs when it lands, so Activity
 * draws plain until then) or its GET failed. When only the earlier list or the
 * preview moved, the GET starts the same way and {@link drawnWorkMap} is drawn.
 * `pages` is compared by identity for the memo, so pass the listing array
 * itself, not a copy.
 */
export function railEffortsIndex(
  now: number,
  pages: WikiListing[],
  withWiki: (url: string) => string,
  repaint: () => void,
): Map<string, RailEffort> | null {
  const runAt = getWorkMapRunAt();
  if (runAt === null) return null;
  if (!currentWorkMap() && getRailMapFailedAt() !== runAt) fetchForRail(timesAt(runAt), withWiki, repaint);
  const body = drawnWorkMap()?.body;
  if (!body) return null;
  if (railEffortMemo?.body !== body || railEffortMemo.pages !== pages) {
    railEffortMemo = {
      body,
      pages,
      index: railEffortIndex(body.map, pages, now, { folders: true }),
      earlier: body.earlier ? railEarlierOf(body.map, pages, now, body.earlier) : null,
      preview: body.earlierPreview ? railPreviewOf(body.earlierPreview.efforts, pages) : null,
    };
  }
  return railEffortMemo.index;
}

/** For each listing response: when the rail draws a body whose newer one failed
 *  to load, ask once more, or draw the newer one if another reader of the cache
 *  has loaded it since. No repaint calls this, so a GET that keeps failing is
 *  sent once per refresh. With no body of this run the failure stands. */
export function retryFailedMap(withWiki: (url: string) => string, repaint: () => void): void {
  const runAt = getWorkMapRunAt();
  if (runAt === null || getRailMapFailedAt() !== runAt || !drawnWorkMap()) return;
  railMapFailed = null;
  if (currentWorkMap()) repaint();
  else fetchForRail(timesAt(runAt), withWiki, repaint);
}

/** What the tabs draw of the earlier list, beside the index the last
 *  {@link railEffortsIndex} call returned for `pages`; null without a list. */
export function railEarlierNow(pages: WikiListing[]): RailEarlier | null {
  return railEffortMemo?.pages === pages && railEffortMemo.body === drawnWorkMap()?.body ? railEffortMemo.earlier : null;
}

/** The preview beside that list; null without one. */
export function railPreviewNow(pages: WikiListing[]): RailPreview | null {
  return railEffortMemo?.pages === pages && railEffortMemo.body === drawnWorkMap()?.body ? railEffortMemo.preview : null;
}

/** An effort's reader URL, carrying the facets an article URL carries. */
export function effortHrefFor(wiki: string, filters: WikiFilters, id: string): string {
  return urlWithJira(urlWithProject(effortUrl(wiki, id), filters.project), filters.jira);
}
