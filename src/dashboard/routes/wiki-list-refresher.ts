/**
 * The one that reads the wikis again when the questions have stopped
 * (`src/wiki/list-refresh.ts`), shared by the box that finds pages and the page
 * map: with one each, the map's reading held up the server while someone typed.
 */

import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";
import { createListRefresher, type ListRefresher } from "../../wiki/list-refresh.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { CACHE_TTL_MS, getWikiIndex, lastWikiIndex } from "../../wiki/store.ts";
import { uniqueWikiRoots } from "./wiki-find-everywhere.ts";

const log = getLog("dashboard", "wiki-lists");

/** One with a clock of its own, for a test. */
export function createWikiListRefresher(pauseMs?: number): ListRefresher {
  return createListRefresher({
    roots: () => uniqueWikiRoots(getWikiRegistry()).map((w) => w.root),
    readAt: (root) => lastWikiIndex(root)?.scannedAt ?? null,
    read: (root, fresh) => getWikiIndex({ root, refresh: fresh }),
    failed: (root, err) => log.warn("The wiki at {path} could not be read again, and its old list is kept: {error}", { path: root, error: loggedError(err) }),
    staleMs: CACHE_TTL_MS,
    pauseMs,
  });
}

export const wikiListRefresher: ListRefresher = createWikiListRefresher();
