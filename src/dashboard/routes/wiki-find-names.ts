/**
 * `GET /api/wiki/find-names?q=<text>&wiki=<the open wiki>` — the names half of
 * the find palette on every page but the reader. The reader ranks the one list
 * it holds; here the server ranks the pages of all the wikis, by the same
 * `rankFind`, with a head start for the wiki the browser opened last.
 *
 * It answers from the lists as they were last read (`lastWikiIndex`), however
 * old, and says how old. A wiki that has not been read since muninn started is
 * waited for under one bound and then named in `lists.loading`. Reading them
 * again is `src/wiki/list-refresh.ts`; `again=1` is the box asking the same
 * question once more and starts no clock, `read=1` reads every wiki now.
 *
 * `GET /api/wiki/find-card?wiki=&relPath=` is what the panel tells about one page:
 * the reader's own list has no first lines, which most pages have for a summary, and
 * of a page opened last the browser keeps only what lasts, not how the page stands.
 *
 * In the `wiki` route group, so a nais pod has neither. It asks neither huginn
 * nor claude-usage.
 */

import type { Hono } from "hono";
import { compress } from "hono/compress";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";
import { INDEX_TIMEOUT_MS, QUERY_MAX_CHARS } from "../../wiki/find-everywhere.ts";
import { createListRefresher, type ListRefresher } from "../../wiki/list-refresh.ts";
import { sameWikiRoot } from "../../wiki/readonly.ts";
import { findWiki } from "../../wiki/registry.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { CACHE_TTL_MS, getWikiIndex, lastWikiIndex, type WikiIndex } from "../../wiki/store.ts";
import { FIND_TABS, drawnResult, rankFind, type FindLists, type FindNamesResponse, type FindPage } from "../views/components/wiki-find.ts";
import { drawnFrom, moreOf } from "./find-page-card.ts";
import { uniqueWikiRoots } from "./wiki-find-everywhere.ts";

const log = getLog("dashboard", "find-names");

export const FIND_NAMES_PATH = "/api/wiki/find-names";
export const FIND_CARD_PATH = "/api/wiki/find-card";
/** The box asks with nothing typed as it opens, to say how old the lists are. Nobody waits for rows then. */
const EMPTY_WAIT_MS = 100;

interface Loaded {
  name: string;
  index: WikiIndex;
}

const refresher: ListRefresher = createListRefresher({
  roots: () => uniqueWikiRoots(getWikiRegistry()).map((w) => w.root),
  readAt: (root) => lastWikiIndex(root)?.scannedAt ?? null,
  read: (root, fresh) => getWikiIndex({ root, refresh: fresh }),
  failed: (root, err) => log.warn("The wiki at {path} could not be read again, and its old list is kept: {error}", { path: root, error: loggedError(err) }),
  staleMs: CACHE_TTL_MS,
});
let testRefresher: ListRefresher | null = null;

/** Test seam: what reads the wikis again. No argument restores the server's own. */
export function __setFindNamesRefresherForTest(r?: ListRefresher): void {
  testRefresher = r ?? null;
}

/** Every wiki's list as it is, the ones never read waited for under one bound. */
async function loadLists(waitMs: number): Promise<{ loaded: Loaded[]; loading: string[]; missing: string[] }> {
  const wikis = uniqueWikiRoots(getWikiRegistry());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), waitMs)));
  const found = await Promise.all(
    wikis.map(({ root }) => lastWikiIndex(root) ?? Promise.race([getWikiIndex({ root }).catch(() => null), late])),
  );
  clearTimeout(timer);
  const loaded: Loaded[] = [], loading: string[] = [], missing: string[] = [];
  wikis.forEach(({ name }, i) => {
    const index = found[i]!;
    if (index === "late") loading.push(name);
    else if (index) loaded.push({ name, index });
    else missing.push(name);
  });
  return { loaded, loading, missing };
}

/** The pages of all the wikis in one list, each with its wiki's name: kept until one of them is read again, since the
 *  ranker keeps the series' names for as long as the list is the same one. */
let merged: { of: Loaded[]; pages: FindPage[] } | null = null;

function mergedPages(loaded: Loaded[]): FindPage[] {
  if (merged && merged.of.length === loaded.length && merged.of.every((o, i) => o.index === loaded[i]!.index && o.name === loaded[i]!.name)) return merged.pages;
  const pages = loaded.flatMap(({ name, index }) => index.pages.map((p): FindPage => ({ ...p, wiki: name, linkCount: 0, backlinkCount: 0 })));
  merged = { of: loaded, pages };
  return pages;
}

/** The name the lists carry for the wiki asked for: the first one registered for its folder. */
function openWikiName(asked: string | undefined): string | undefined {
  const registry = getWikiRegistry();
  const entry = findWiki(registry, asked);
  return entry && registry.find((e) => sameWikiRoot(e.root, entry.root))?.name;
}

export function registerWikiFindNamesRoute(app: Hono): void {
  app.get(FIND_NAMES_PATH, compress({ encoding: "gzip" }), async (c) => {
    const q = Array.from((c.req.query("q") ?? "").trim()).slice(0, QUERY_MAX_CHARS).join("");
    const refresh = testRefresher ?? refresher;
    const { loaded, loading, missing } = await loadLists(q ? INDEX_TIMEOUT_MS : EMPTY_WAIT_MS);
    if (c.req.query("read") === "1") refresh.readAll();
    else if (c.req.query("again") !== "1") refresh.asked();
    const now = Date.now(), tab = FIND_TABS.find((t) => t === c.req.query("tab"));
    const r = rankFind(mergedPages(loaded), q, { now, openWiki: openWikiName(c.req.query("wiki")), tab });
    const lists: FindLists = {
      at: loaded.length ? Math.min(...loaded.map((l) => l.index.scannedAt)) : null,
      reading: refresh.busy(),
      loading,
      missing,
    };
    const of = new Map(loaded.map((l) => [l.name, l.index]));
    const body: FindNamesResponse = { ...drawnResult(r, now, (p) => moreOf(of.get(p.wiki!)!, p)), lists };
    c.header("Cache-Control", "no-store");
    return c.json(body);
  });

  app.get(FIND_CARD_PATH, (c) => {
    c.header("Cache-Control", "no-store");
    const wiki = c.req.query("wiki"), entry = findWiki(getWikiRegistry(), wiki), index = entry && lastWikiIndex(entry.root);
    const page = index && drawnFrom(index, wiki!, c.req.query("relPath") ?? "");
    return page ? c.json({ page }) : c.json({ error: "no such page in the lists" }, 404);
  });
}
