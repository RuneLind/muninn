/**
 * The page map's page and what it asks (`src/wiki/work-map/page-map-types.ts`
 * has the addresses and the answers). It needs only the file `.page-map.json`, not
 * `WIKI_PAGE_MAPS`, so a machine that never places a page answers the same.
 *
 *  - `GET /wiki/map?wiki=`: the page, or one that says why there is no map.
 *  - `GET /api/wiki/page-map?wiki=`: 404 when the wiki has no map, 503 when the
 *    map cannot be read. Kept until the file, the index or the day changes.
 *  - `GET /api/wiki/page-map/card?wiki=&relPath=`: a page that is on the map, and
 *    no other. The picture only for a viewer who may see slides.
 *  - `POST /api/wiki/page-map/opened`: one line in the count of openings, for a
 *    wiki the body names and whose map can be read. Under `WIKI_DIR` the one wiki
 *    has no name, and "" is it. A body is at most 4 KB.
 *
 * Reading a wiki again holds up the whole server for more than a second, so
 * both GETs answer from the index as it was last read, however old, and it is
 * read again when the questions to the map and to the box that finds pages have
 * stopped (`src/wiki/list-refresh.ts`). They wait for a reading only:
 *  - with no index, for at most `FIRST_INDEX_TIMEOUT_MS`; then 503 with `loading`;
 *  - with an index begun before the file was saved that lacks a page the map has,
 *    once for each version of the file and for at most `INDEX_TIMEOUT_MS`; then
 *    the index there is answers.
 * An answer can come later than its limit, since a reading holds up the server.
 *
 * In the `wiki` route group, so a nais pod has none.
 */

import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { resolveServingProfile, type Config } from "../../config.ts";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";
import { framesRootDir } from "../../summaries/frames.ts";
import { savedVideo } from "../../today/saves.ts";
import { appendOpened, openedLogDir } from "../../utils/opened-log.ts";
import { INDEX_TIMEOUT_MS } from "../../wiki/find-everywhere.ts";
import { resolveWikiRequest } from "../../wiki/registry.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { getWikiIndex, lastWikiIndex, readWikiPage, resolveWikiRoot, type WikiIndex } from "../../wiki/store.ts";
import { readFileState } from "../../wiki/work-map/earlier.ts";
import { osloDay } from "../../wiki/work-map/ids.ts";
import { firstLines, missesPages, pageMapAnswer, pageOnMap } from "../../wiki/work-map/page-map-answer.ts";
import { PAGE_MAP_CARD_PATH, PAGE_MAP_OPENED_PATH, PAGE_MAP_PATH, type PageMapCard, type PageMapError, type PageMapOpened } from "../../wiki/work-map/page-map-types.ts";
import { PAGE_MAP_FILE, parsePageMap, type PageMap } from "../../wiki/work-map/page-map.ts";
import { bestSlideOf } from "../../wiki/work-map/theme-pictures.ts";
import { wikiToolsRegistered } from "../route-groups.ts";
import { renderWikiMapPage } from "../views/wiki-map-page.ts";
import { requireJsonRequest } from "./json-request.ts";
import { slidesShown } from "./slides-shown.ts";
import { createWikiListRefresher, wikiListRefresher } from "./wiki-list-refresher.ts";

const log = getLog("dashboard", "page-map");
const NOT_ON_MAP = "No page with that path is on the map.";
const NO_WIKI = "No wiki is configured for that name.";
const NO_MAP = "This wiki has no map.";
const MAP_UNREADABLE = "The map of this wiki cannot be read.";
/** Of 435 readings of large wikis in one machine's log, 56 took longer than `INDEX_TIMEOUT_MS`. */
const FIRST_INDEX_TIMEOUT_MS = 20_000;
/** Where the openings are counted; read once at load. `e2eEnv()` and the `bun test`
 *  preload point it at a temp dir. */
export const WIKI_PAGE_MAP_LOG_DIR = openedLogDir(process.env.WIKI_PAGE_MAP_LOG_DIR, "page-map");
/** Room for any wiki's name, and no more. */
const openedLimit = bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: "The body is too large." }, 413) });

/** The oldest the menu's answer can be. */
const MENU_ASKS_EVERY_MS = 10_000;
/** Whether the wiki that `/wiki` opens has a map, for the menu, which asks on
 *  every page: from memory, and of the disk when that answer is too old. */
export function firstWikiHasMap(everyMs = MENU_ASKS_EVERY_MS): () => boolean {
  let last: { file: string; has: boolean; at: number } | null = null;
  return () => {
    const root = resolveWikiRoot(resolveWikiRequest(getWikiRegistry(), undefined, undefined, process.env.WIKI_DIR).entry?.root);
    const file = path.join(root, PAGE_MAP_FILE);
    if (last?.file !== file || Date.now() - last.at >= everyMs) last = { file, has: existsSync(file), at: Date.now() };
    return last.has;
  };
}

/** The map as one version of the file has it; null when that cannot be read. */
interface StoredMap {
  version: string;
  /** When it was saved, or first seen when the file has a time that has not come. */
  savedAt: number;
  map: PageMap | null;
}

interface KeptAnswer {
  version: string;
  /** Weak, so that a reading that is over can be freed. */
  index: WeakRef<WikiIndex>;
  day: string;
  body: Promise<string>;
}

export interface PageMapRouteDeps {
  framesRoot?: string;
  now?: () => number;
  /** How long the questions must have stopped before a wiki is read again. With this
   *  the routes have a clock of their own; without it, the one the find box has too. */
  pauseMs?: number;
  append?: (opened: PageMapOpened, nowMs: number) => Promise<void>;
  readMapFile?: typeof readFileState;
}

/** A TEST MUST pass `framesRoot`: the default is under the home folder. */
export function registerWikiPageMapRoutes(
  app: Hono,
  config: Pick<Config, "profile">,
  { framesRoot = framesRootDir(), now = Date.now, pauseMs, append = (opened, nowMs) => appendOpened(WIKI_PAGE_MAP_LOG_DIR, { ...opened }, nowMs), readMapFile = readFileState }: PageMapRouteDeps = {},
): void {
  const tools = wikiToolsRegistered(config.profile ?? resolveServingProfile());
  const stored = new Map<string, StoredMap>();
  const kept = new Map<string, KeptAnswer>();
  /** The one wait each version of a file may ask for. */
  const waits = new Map<string, { version: string; done: Promise<boolean> }>();
  /** The wait for a wiki with no index, until its reading has ended. */
  const firstWaits = new Map<string, Promise<boolean>>();
  const refresher = pauseMs === undefined ? wikiListRefresher : createWikiListRefresher(pauseMs);

  const wikiOf = (wiki: string | undefined) => {
    const { wiki: name, entry, unknownWiki } = resolveWikiRequest(getWikiRegistry(), wiki, undefined, process.env.WIKI_DIR);
    return unknownWiki ? null : { name, root: resolveWikiRoot(entry?.root) };
  };

  /** The map of a wiki; null without a file. A file that was read and did not change is not read again. */
  const readMap = async (root: string): Promise<StoredMap | null> => {
    const file = path.join(root, PAGE_MAP_FILE);
    // The stat goes first, so a file that changes in between is read again next time.
    const st = await stat(file).catch((err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? null : err));
    if (st === null) return null;
    if (st instanceof Error) return { version: "", savedAt: 0, map: null };
    const version = [st.mtimeMs, st.ctimeMs, st.size, st.ino].join(" ");
    const last = stored.get(root);
    if (last?.version === version) return last;
    const read = await readMapFile(file);
    if (read.kind === "missing") return null;
    const map = read.kind === "text" ? parsePageMap(read.text) : null;
    if (!map) log.warn("The page map at {path} cannot be read", { path: file });
    const found = { version, savedAt: Math.min(st.mtimeMs, Date.now()), map };
    if (read.kind === "text") stored.set(root, found);
    return found;
  };

  /** Reads a wiki. True when that has ended, false when the time was out first. It gives
   *  no index, since the promise is kept and would hold the whole list in memory. */
  const readAndWait = (root: string, refresh: boolean, limitMs: number, ended?: () => void): Promise<boolean> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), limitMs);
      void getWikiIndex({ root, refresh })
        .catch((err) => log.warn(refresh ? "The wiki at {path} could not be read again, and its old list is kept: {error}" : "The wiki at {path} could not be read: {error}", { path: root, error: loggedError(err) }))
        .then(() => {
          clearTimeout(timer);
          ended?.();
          resolve(true);
        });
    });

  /** The index to answer from; without one, `loading` while the wiki is being read and null when that failed. */
  const indexFor = async (root: string, { version, savedAt }: StoredMap, map: PageMap): Promise<WikiIndex | "loading" | null> => {
    let last = lastWikiIndex(root);
    if (!last) {
      const first = firstWaits.get(root) ?? readAndWait(root, false, FIRST_INDEX_TIMEOUT_MS, () => firstWaits.delete(root));
      firstWaits.set(root, first);
      const ended = await first;
      last = lastWikiIndex(root);
      if (!last) return ended ? null : "loading";
    }
    // Also after the first wait: that reading can have been going on when the file was saved.
    if ((last.startedAt ?? last.scannedAt) >= savedAt || !missesPages(map, last)) return last;
    let wait = waits.get(root);
    if (wait?.version !== version) {
      wait = { version, done: readAndWait(root, true, INDEX_TIMEOUT_MS) };
      waits.set(root, wait);
    }
    await wait.done;
    return lastWikiIndex(root) ?? last;
  };

  /** The wiki a GET asks about with its map and index, or the answer that says why not. */
  const open = async (c: Context) => {
    const wiki = wikiOf(c.req.query("wiki"));
    if (!wiki) return c.json({ error: NO_WIKI }, 404);
    const file = await readMap(wiki.root);
    if (!file) return c.json({ error: NO_MAP }, 404);
    if (!file.map) return c.json({ error: MAP_UNREADABLE }, 503);
    refresher.asked([wiki.root]);
    const index = await indexFor(wiki.root, file, file.map);
    if (index === "loading") return c.json({ error: "The wiki is still being read.", loading: true } satisfies PageMapError, 503);
    if (!index) return c.json({ error: "The pages of this wiki cannot be read." }, 503);
    return { ...wiki, map: file.map, version: file.version, index };
  };

  app.get("/wiki/map", async (c) => {
    const asked = c.req.query("wiki"), wiki = wikiOf(asked);
    if (!wiki) return c.html(await renderWikiMapPage({ wiki: asked ?? "", refusal: NO_WIKI }), 404);
    const file = await readMap(wiki.root);
    if (!file) return c.html(await renderWikiMapPage({ wiki: wiki.name, refusal: NO_MAP }), 404);
    if (!file.map) return c.html(await renderWikiMapPage({ wiki: wiki.name, refusal: MAP_UNREADABLE }), 503);
    return c.html(await renderWikiMapPage({ wiki: wiki.name }));
  });

  app.get(PAGE_MAP_PATH, compress({ encoding: "gzip" }), async (c) => {
    const got = await open(c);
    if (got instanceof Response) return got;
    const { name, root, map, version, index } = got;
    const day = osloDay(now());
    const key = `${name}\n${root}`;
    let answer = kept.get(key);
    if (answer?.version !== version || answer.index.deref() !== index || answer.day !== day) {
      answer = { version, index: new WeakRef(index), day, body: pageMapAnswer(name, map, index, day).then((a) => JSON.stringify(a)) };
      kept.set(key, answer);
    }
    try {
      const body = await answer.body;
      return c.body(body, 200, { "Content-Type": "application/json; charset=UTF-8", "Cache-Control": "no-store" });
    } catch (err) {
      if (kept.get(key) === answer) kept.delete(key);
      log.warn("The page map of {wiki} could not be drawn: {error}", { wiki: name, error: loggedError(err) });
      return c.json({ error: "The map could not be drawn." }, 500);
    }
  });

  app.get(PAGE_MAP_CARD_PATH, async (c) => {
    const relPath = c.req.query("relPath")?.trim();
    if (!relPath) return c.json({ error: "relPath is required" }, 400);
    const got = await open(c);
    if (got instanceof Response) return got;
    const { name, root, map, index } = got;
    const page = pageOnMap(map, index, relPath);
    if (!page) return c.json({ error: NOT_ON_MAP }, 404);
    const video = slidesShown(c, tools) ? savedVideo(page.url ?? "") : null;
    const [text, slide] = await Promise.all([
      readWikiPage(index, page),
      video && bestSlideOf(video, framesRoot).catch((err) => void log.warn("The picture for a page on the map of {wiki} could not be picked: {error}", { wiki: name, error: loggedError(err) })),
    ]);
    // The list can be older than the page's end.
    if (text === null) return c.json({ error: NOT_ON_MAP }, 404);
    const card: PageMapCard = { path: page.relPath, first: firstLines(text), ...(slide ? { picture: slide.picture } : {}) };
    return c.json(card);
  });

  app.post(PAGE_MAP_OPENED_PATH, openedLimit, async (c) => {
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    const body: unknown = await c.req.json().catch(() => null);
    const named = body && typeof body === "object" && "wiki" in body && typeof body.wiki === "string" ? body.wiki.trim() : null;
    const wiki = named || (named === "" && process.env.WIKI_DIR?.trim()) ? wikiOf(named) : null;
    if (!wiki) return c.json({ error: "The body must name a wiki." }, 400);
    const file = await readMap(wiki.root);
    if (!file) return c.json({ error: NO_MAP }, 404);
    if (!file.map) return c.json({ error: MAP_UNREADABLE }, 503);
    try {
      await append({ wiki: wiki.name }, now());
      return c.body(null, 204);
    } catch (err) {
      log.warn("An opening of the page map could not be counted: {error}", { error: loggedError(err) });
      return c.json({ error: "The opening could not be counted." }, 500);
    }
  });
}
