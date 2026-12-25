/**
 * `POST /api/wiki/start-search {wiki, q}`: the box on a wiki's first page
 * (a bot's `startPage`, `src/bots/start-page.ts`). A read, sent as a POST
 * because a proxy writes addresses to its log, so it is registered with the
 * quiz's verdict POST and not with the GET-only read group. The text is scanned
 * as the chat scans it, and never logged.
 *
 * Answers: `{state: "ready", pages}` with at most four pages, or
 * `{state: "building"}` while the first index is built. 404 for a wiki that is
 * not served here and for one no start block names.
 */
import type { Context, Hono } from "hono";
import type { AuthRole } from "../../auth/role.ts";
import { decideZone } from "../../auth/zones.ts";
import { startPageFor, startPages } from "../../bots/start-page-lookup.ts";
import { START_QUESTION_MAX } from "../../bots/start-page.ts";
import { refuseTypedText } from "../../chat/input-scan.ts";
import { resolveServingProfile, type Config } from "../../config.ts";
import { codePointLength } from "../../format/question.ts";
import { getLog } from "../../logging.ts";
import type { WikiRegistryEntry } from "../../wiki/registry.ts";
import { startIndexFor, startSearch } from "../../wiki/start-search-service.ts";
import { getWikiIndex } from "../../wiki/store.ts";
import { servesWikiReadSliceOnly } from "../route-groups.ts";
import type { WikiStartBox } from "../views/components/wiki-start-box-model.ts";
import { requireJsonRequest } from "./json-request.ts";
import { answerBodyLimit } from "./wiki-answers.ts";
import { readScopeRegistry, resolveReadRequest } from "./wiki-read-scope.ts";

const log = getLog("dashboard", "wiki-start-search");

export const WIKI_START_SEARCH_PATH = "/api/wiki/start-search";

const err = (c: Context, status: 400 | 404 | 503, code: string, error: string) => c.json({ error, code }, status);

/** The first served wiki that has a start block, for a role `user` at `/`; null
 *  when there is none, and where that role does not read wikis. */
export function startWikiHref(profile: Config["profile"]): string | null {
  if (!servesWikiReadSliceOnly(profile ?? resolveServingProfile())) return null;
  const served = readScopeRegistry(true);
  for (const wiki of startPages().keys()) {
    const entry = served.find((e) => e.name.toLowerCase() === wiki);
    if (entry) return `/wiki?wiki=${encodeURIComponent(entry.name)}`;
  }
  return null;
}

/** What the page needs to draw the box, or null for a wiki without one. `bot`
 *  is null for a viewer who may not open the chat: the box then only searches. */
export function startBoxFor(entry: WikiRegistryEntry | undefined, role: AuthRole | null): WikiStartBox | null {
  const hit = startPageFor(entry?.name);
  if (!hit) return null;
  const { heading, note, examples } = hit.page;
  return { heading, note, examples, bot: decideZone({ method: "GET", path: "/chat", role }).allowed ? hit.bot : null };
}

/** Somebody opened the first page: have the index ready before they type. */
export async function warmStartSearch(root: string, folders: readonly string[]): Promise<void> {
  try {
    const index = await getWikiIndex({ root });
    if (index) startIndexFor(index, folders);
  } catch (e) {
    log.warn("start search not warmed: {error}", { error: e instanceof Error ? e.message : String(e) });
  }
}

export function registerWikiStartSearchRoute(app: Hono, config: Config): void {
  const readSliceOnly = servesWikiReadSliceOnly(config.profile ?? resolveServingProfile());

  app.post(WIKI_START_SEARCH_PATH, answerBodyLimit, async (c) => {
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return err(c, 400, "bad_request", "body is not JSON");
    }
    const { wiki, q } = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (typeof wiki !== "string" || !wiki || typeof q !== "string") return err(c, 400, "bad_request", "wiki and q required");
    if (codePointLength(q) > START_QUESTION_MAX) return err(c, 400, "too_long", `q is over ${START_QUESTION_MAX} characters`);
    const refused = await refuseTypedText(c, config, { q });
    if (refused) return refused;

    const { entry, unknownWiki } = resolveReadRequest(readSliceOnly, wiki, undefined);
    if (unknownWiki || !entry) return err(c, 404, "no_wiki", "no wiki configured for that name");
    const start = startPageFor(entry.name);
    if (!start) return err(c, 404, "no_start_page", `no bot has a startPage for wiki "${entry.name}"`);
    const index = await getWikiIndex({ root: entry.root });
    if (!index) return err(c, 503, "wiki_unavailable", "wiki directory not found");
    const answer = startSearch(index, start.page.folders, q);
    return answer.state === "failed" ? err(c, 503, "search_unavailable", "the pages could not be read") : c.json(answer);
  });
}
