/**
 * The work map's routes (`src/wiki/work-map/`). All but the areas and efforts
 * GETs are in the `wiki` tool group, so `MUNINN_PROFILE=nais` drops them with the rest of the
 * filesystem-bound wiki surface; the areas GET is in `wiki-read` (P6a,
 * {@link registerWikiAreasRoute}).
 *
 *  - `GET /api/wiki/work-map?wiki=` reads `.work-map.json` (a work or themes
 *    map; an `areas` map answers `map: null`, as no work map) and adds
 *    `organizable` (this instance runs the loop for this wiki) and, on that
 *    instance, the last attempt and its error from the state file. A work map
 *    also carries the earlier list (`earlier`, from `.work-map-earlier.json` or
 *    its copy; left out when it has neither an entry nor the mark) and that file's time (`earlierAt`), or `earlierError` when neither
 *    can be used; the map is served either way. Beside a list with the mark, a
 *    preview of the run over the rest is sent as `earlierPreview` (what it would
 *    add to this list and map, `previewAdditions`) or `earlierPreviewError`, with
 *    the file's time (`previewAt`). A themes map carries `pictures`, a slide
 *    for each theme that has one (`work-map/theme-pictures.ts`), when the
 *    viewer may see slides, and `stories`, for each theme that has one its story
 *    from `.theme-stories.json`, with the file's time (`storiesAt`). A local
 *    read: no model call, no spawn.
 *  - `POST /api/wiki/work-map/refresh?wiki=[&force=1]` starts a run, or joins
 *    the one in flight, and answers 202 at once — a run can outlast Bun's 255 s
 *    `idleTimeout`, so the card polls the GET. It refuses with 403, before any
 *    model call, unless the `organizable` predicate holds here (the per-wiki
 *    egress guard alone checks only readonly roots), and with 429 when the last
 *    success, or the newest post-model failure, is under 10 minutes old and
 *    the request does not say `force=1`. The 429 is not recorded as an
 *    attempt, so it never touches the loop's retry gate.
 *  - `GET /api/wiki/work-map/checks?wiki=` is the card's GitHub check
 *    (`work-map/gh-check.ts`). It spawns `gh`, so it is on `SIDE_EFFECTING_GETS`.
 *  - `GET /api/wiki/theme-facts?wiki=&id=[&again=1]` tells what each source of
 *    a theme found, with the slides kept of its video (`work-map/theme-facts.ts`),
 *    and how many show their opening because the saved summary did not come.
 *    `turns` has the slide beside each turn of the theme's story. A viewer who
 *    may see no slides gets neither.
 *    A page that is open and asks again says `again=1`, so that one opening is
 *    one log line. Reads only.
 *    Without `id` it logs that the start page of a themes wiki was opened, and
 *    answers `{}`: its card asks once for each time the browser loads the page.
 *  - `GET /api/wiki/areas?wiki=` serves an `areas` map (plan
 *    `muninn-fag-wiki-areas`, P3) and one field more, `withoutMe`: the name in
 *    `WIKI_ANSWER_OWNER` with its `(IDENT)` stripped, computed here so no name
 *    is committed, and `mapError` when the file is there but reads as no map of
 *    any kind (as the work-map GET), and `jiraBrowseUrl` from the wiki's
 *    `.wiki-reader.json` (P4b; config, not stored in the map, which holds no
 *    href). Nothing else: no `organizable`, no run state. A local read. On
 *    the read slice it drops `withoutMe` (P6a).
 *  - `GET /api/wiki/efforts?wiki=` serves the pod's slim effort file
 *    (`.efforts.json`, plan `muninn-wiki-rail-tabs` slice 5) in the shape of
 *    the work-map GET, so the rail, the head card and the effort page read it
 *    as they read a map ({@link registerWikiEffortsRoute}). In `wiki-read`.
 */

import type { Context, Hono } from "hono";
import path from "node:path";
import { resolveServingProfile, type Config } from "../../config.ts";
import { getLog } from "../../logging.ts";
import { loggedError } from "../../observability/logged-error.ts";
import { isReadonlyWikiRoot, wikiNoEgressReason } from "../../wiki/readonly.ts";
import { getWikiRegistry } from "../../wiki/registry-memo.ts";
import { resolveWikiRequest } from "../../wiki/registry.ts";
import { checkWorkMapPrs, disabledChecksBody } from "../../wiki/work-map/gh-check.ts";
import { workMapRunDepsFor } from "../../wiki/work-map/loop.ts";
import { startWorkMapRun, storedReader, WIKI_READER_FILE, workMapOrganizable, workMapRunInFlight, type WorkMapRunDeps } from "../../wiki/work-map/run.ts";
import { jiraBrowseUrlFromReaderText } from "../../wiki/work-map/areas-config.ts";
import { readEarlierList, type EarlierList } from "../../wiki/work-map/earlier.ts";
import { previewAdditions, readPreview } from "../../wiki/work-map/earlier-preview.ts";
import { earlierTimeOf, effortsTimeOf, previewTimeOf, storiesTimeOf } from "../../wiki/work-map/listing.ts";
import { EFFORTS_FILE, effortsGetBody, parseEffortsFile } from "../../wiki/work-map/efforts-file.ts";
import { readMapFile } from "../../wiki/work-map/map-file.ts";
import { WORK_SURFACE_KINDS } from "../../wiki/work-map/kind.ts";
import { parseQuestionTarget } from "../../utils/config-parsers.ts";
import { joinWorkMap } from "../../wiki/work-map/join.ts";
import { createSourceFacts, sourceFactsDeps, turnSlides, type SourceFactsDeps } from "../../wiki/work-map/theme-facts.ts";
import { themesInOrder } from "../../wiki/work-map/theme-order.ts";
import { themePictures, type ThemePictures } from "../../wiki/work-map/theme-pictures.ts";
import type { ThemeMap } from "../../wiki/work-map/theme-schema.ts";
import { parseThemeStories, shownStory, THEME_STORIES_FILE, type ShownStory } from "../../wiki/work-map/theme-story-schema.ts";
import { WORK_MAP_FILE } from "../../wiki/work-map/write.ts";
import { framesRootDir } from "../../summaries/frames.ts";
import { getWikiIndex, lastWikiIndex } from "../../wiki/store.ts";
import { wikiToolsRegistered } from "../route-groups.ts";
import { requireJsonRequest } from "./json-request.ts";
import { slidesShown } from "./slides-shown.ts";
import { readonlyRefusal } from "./route-utils.ts";

const log = getLog("dashboard", "wiki-work-map");

/** The ↻ cooldown: a POST under this long after the last success, or after
 *  the START of the last post-model failure (an attempt's `at` is its start),
 *  needs `force=1`. */
export const WORK_MAP_REFRESH_COOLDOWN_MS = 10 * 60_000;

function resolve(c: Context, deps: WorkMapRunDeps) {
  const { entry } = resolveWikiRequest([...deps.registry()], c.req.query("wiki"), c.req.query("bot"), undefined);
  return entry;
}

/** The list without the edges of an effort that has no entry: the run keeps
 *  them, and nothing draws them. */
function drawnEarlier(list: EarlierList): EarlierList {
  const ids = new Set(list.entries.map((e) => e.id));
  return { ...list, edges: list.edges.filter((e) => ids.has(e.id)) };
}

export function registerWikiWorkMapRoutes(
  app: Hono,
  config: Config,
  depsFor: () => WorkMapRunDeps = () => workMapRunDepsFor(config),
  /** A TEST MUST pass both, as for the frames route. */
  { facts = sourceFactsDeps(config.knowledgeApiUrl), framesRoot = framesRootDir() }: { facts?: SourceFactsDeps; framesRoot?: string } = {},
): void {
  const sourceFacts = createSourceFacts(facts);
  const tools = wikiToolsRegistered(config.profile ?? resolveServingProfile());

  /** A picture for each theme, from the page index that is there, however old. The map is answered without them when they fail. */
  const picturesOf = async ({ name, root }: { name: string; root: string }, map: ThemeMap, now: number): Promise<ThemePictures | null> => {
    try {
      const index = lastWikiIndex(root) ?? (await getWikiIndex({ root }));
      return await themePictures(themesInOrder(joinWorkMap(map, index?.pages ?? [], now).efforts).all, framesRoot);
    } catch (err) {
      log.warn("The pictures for the themes of {wiki} could not be picked: {error}", { wiki: name, error: loggedError(err) });
      return null;
    }
  };

  /** The files that could not be read, so that each is told of once and not at every page. */
  const told = new Set<string>();

  /** The story of each theme in the map that has one, by its id, and the file's time. The time is read first: a file read here is at most newer. */
  const storiesOf = async ({ name, root }: { name: string; root: string }, map: ThemeMap, readText: WorkMapRunDeps["readText"]): Promise<{ stories?: Record<string, ShownStory>; storiesAt?: number }> => {
    const storiesAt = await storiesTimeOf(root);
    if (storiesAt === null) return {};
    const text = await readText(path.join(root, THEME_STORIES_FILE));
    const file = text === null ? null : parseThemeStories(text);
    if (!file) {
      const version = `${root}\n${storiesAt}`;
      if (!told.has(version)) log.warn("The themes of {wiki} are shown without their stories: {file} could not be read", { wiki: name, file: THEME_STORIES_FILE });
      told.add(version);
      return { storiesAt };
    }
    const inMap = new Set(map.efforts.map(({ id }) => id));
    return { storiesAt, stories: Object.fromEntries(Object.entries(file.stories).flatMap(([id, story]) => (inMap.has(id) ? [[id, shownStory(story)]] : []))) };
  };

  app.get("/api/wiki/theme-facts", async (c) => {
    const deps = depsFor();
    const id = c.req.query("id")?.trim();
    if (!c.req.query("wiki")?.trim() || id === "") return c.json({ error: "wiki is required, and id cannot be empty" }, 400);
    const entry = resolve(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    const text = await deps.readText(path.join(entry.root, WORK_MAP_FILE));
    const stored = text === null ? null : readMapFile(text);
    if (id === undefined) {
      if (!stored || stored.kind !== "themes") return c.json({ error: "this wiki has no themes" }, 404);
      log.info("The start page of the themes wiki {wiki} was opened", { wiki: entry.name });
      return c.json({});
    }
    const index = stored?.kind === "themes" && stored.map.efforts.some((e) => e.id === id) ? await getWikiIndex({ root: entry.root }) : null;
    // Joined as the reader joins it: a page can name its theme itself.
    const theme = index && stored?.kind === "themes" ? joinWorkMap(stored.map, index.pages, deps.now()).efforts.find((e) => e.id === id) : null;
    if (!theme) return c.json({ error: "no such theme in this wiki" }, 404);
    if (c.req.query("again") !== "1") log.info("The page of theme {theme} in {wiki} was opened", { wiki: entry.name, theme: id });
    const slidesFrom = slidesShown(c, tools) ? framesRoot : null;
    const turnsOf = async () => {
      const { stories } = slidesFrom === null || stored?.kind !== "themes" ? {} : await storiesOf(entry, stored.map, deps.readText);
      const turns = new Map(Object.entries(stories ?? {})).get(id)?.turns;
      // From all the wiki's pages: a source can have left the map and still be in the wiki.
      return turns?.length ? { turns: await turnSlides(turns, index!.pages, slidesFrom!) } : {};
    };
    const [facts, turns] = await Promise.all([sourceFacts(entry, theme.pages.map((p) => p.page), slidesFrom), turnsOf()]);
    return c.json({ ...facts, ...turns });
  });

  app.get("/api/wiki/work-map", async (c) => {
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const entry = resolve(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    // Before the map: the run writes the list first, so a list read here is at
    // most older than the map, and the next listing's time then fetches again.
    const earlierAt = await earlierTimeOf(entry.root);
    const previewAt = await previewTimeOf(entry.root);
    const earlier = await readEarlierList(entry.root, storedReader(deps));
    const preview = earlier.ok && earlier.list.placed ? await readPreview(entry.root, storedReader(deps)) : null;
    const text = await deps.readText(path.join(entry.root, WORK_MAP_FILE));
    const stored = text === null ? null : readMapFile(text);
    // An areas map is no work map here: the card, rail and effort page read this GET.
    const map = stored && WORK_SURFACE_KINDS.includes(stored.kind) ? stored.map : null;
    const pictures = stored?.kind === "themes" && slidesShown(c, tools) ? await picturesOf(entry, stored.map, deps.now()) : null;
    const org = workMapOrganizable(entry.name, deps);
    const body: Record<string, unknown> = {
      wiki: entry.name,
      map,
      ...(text !== null && stored === null ? { mapError: `${WORK_MAP_FILE} could not be read as a work map` } : {}),
      ...(stored?.kind === "work"
        ? {
            ...(earlierAt !== null ? { earlierAt } : {}),
            ...(!earlier.ok ? { earlierError: earlier.reason } : earlier.list.entries.length || earlier.list.placed ? { earlier: drawnEarlier(earlier.list) } : {}),
            ...(previewAt !== null ? { previewAt } : {}),
            ...(earlier.ok && preview?.kind === "ok" ? { earlierPreview: { efforts: previewAdditions(earlier.list, stored.map, preview.preview).efforts } } : {}),
            ...(preview?.kind === "broken" ? { earlierPreviewError: preview.reason } : {}),
          }
        : {}),
      ...(pictures ? { pictures } : {}),
      ...(stored?.kind === "themes" ? await storiesOf(entry, stored.map, deps.readText) : {}),
      organizable: org.ok,
    };
    if (!org.ok) body.organizableReason = org.reason;
    else {
      const state = await deps.state.read(entry.name);
      const last = state?.attempts[0];
      if (last) body.lastAttempt = last;
      if (state?.lastSuccessAt !== undefined) body.lastSuccessAt = state.lastSuccessAt;
      const running = workMapRunInFlight(entry.name);
      if (running) body.running = running;
    }
    return c.json(body);
  });

  // The card's GitHub check, outside `workMapCache`, so the map GET stays a file
  // read for every surface that shares it. A wiki with no work map, a themes map
  // or a read-only root never reaches `gh`.
  app.get("/api/wiki/work-map/checks", async (c) => {
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const entry = resolve(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    const text = await deps.readText(path.join(entry.root, WORK_MAP_FILE));
    const stored = text === null ? null : readMapFile(text);
    if (!stored || stored.kind !== "work") return c.json({ error: "this wiki has no work map to check" }, 404);
    if (!deps.ghCheck || (deps.isReadonlyRoot ?? isReadonlyWikiRoot)(entry.root)) return c.json(disabledChecksBody(deps.now()));
    try {
      return c.json(await checkWorkMapPrs({ wiki: entry.name, root: entry.root, map: stored.map }, deps.ghCheck, deps.now));
    } catch (err) {
      log.warn("The GitHub check for {wiki} failed: {error}", { wiki: entry.name, error: err instanceof Error ? err.message : String(err) });
      return c.json({ error: "the GitHub check failed" }, 500);
    }
  });

  app.post("/api/wiki/work-map/refresh", async (c) => {
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    const readonly = readonlyRefusal(c, log);
    if (readonly) return readonly;
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const entry = resolve(c, deps);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    // The per-wiki egress prologue, before anything else touches the wiki.
    if ((deps.isReadonlyRoot ?? isReadonlyWikiRoot)(entry.root)) {
      log.info("Read-only wiki {wiki} refused POST /api/wiki/work-map/refresh (no model calls)", { wiki: entry.name });
      return c.json({ error: wikiNoEgressReason(entry.name, entry.root), readonly: true }, 403);
    }
    const org = workMapOrganizable(entry.name, deps);
    if (!org.ok) return c.json({ error: org.reason, organizable: false }, 403);
    const running = workMapRunInFlight(entry.name);
    if (running) return c.json({ joined: true, startedAt: running.startedAt }, 202);
    const force = c.req.query("force") === "1";
    if (!force) {
      const state = await deps.state.read(entry.name);
      const last = state?.lastSuccessAt;
      const now = deps.now();
      if (last !== undefined && now - last < WORK_MAP_REFRESH_COOLDOWN_MS) {
        return c.json(
          {
            error: "the work map ran less than 10 minutes ago",
            lastSuccessAt: last,
            retryAfterMs: WORK_MAP_REFRESH_COOLDOWN_MS - (now - last),
          },
          429,
        );
      }
      const failedAt = state?.attempts.find((a) => a.outcome === "failed")?.at;
      if (failedAt !== undefined && now - failedAt < WORK_MAP_REFRESH_COOLDOWN_MS) {
        return c.json(
          {
            error: "a work map run that failed started less than 10 minutes ago",
            lastFailedAt: failedAt,
            retryAfterMs: WORK_MAP_REFRESH_COOLDOWN_MS - (now - failedAt),
          },
          429,
        );
      }
    }
    const run = startWorkMapRun(entry.name, deps);
    run.promise.catch(() => {});
    return c.json({ joined: run.joined, startedAt: run.startedAt }, 202);
  });
}

/**
 * `GET /api/wiki/areas?wiki=` — in the `wiki-read` group (P6a), so the `nais`
 * pod serves it beside the reader, and in `WIKI_READ_SLICE_PATHS`.
 *
 * The kind is the map's own (`readMapFile`), never the reader config's: the
 * pod's fag wiki has no `.wiki-reader.json`. A work or themes map is never
 * served here (`map: null`). On the read slice (`readSliceOnly`) only a
 * read-only root resolves, as on every read route (`wiki-read-scope.ts`), and
 * the owner-derived `withoutMe` is left out; `jiraBrowseUrl` is read from the
 * root's `.wiki-reader.json` as elsewhere, so it is null on the pod.
 */
export function registerWikiAreasRoute(
  app: Hono,
  config: Config,
  readSliceOnly: boolean,
  depsFor: () => WorkMapRunDeps = () => workMapRunDepsFor(config),
): void {
  app.get("/api/wiki/areas", async (c) => {
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const isReadonlyRoot = deps.isReadonlyRoot ?? isReadonlyWikiRoot;
    const registry = readSliceOnly ? deps.registry().filter((e) => isReadonlyRoot(e.root)) : [...deps.registry()];
    const { entry } = resolveWikiRequest(registry, c.req.query("wiki"), c.req.query("bot"), undefined);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    const text = await deps.readText(path.join(entry.root, WORK_MAP_FILE));
    const stored = text === null ? null : readMapFile(text);
    const owner = config.wikiAnswers?.owner;
    return c.json({
      map: stored?.kind === "areas" ? stored.map : null,
      ...(readSliceOnly ? {} : { withoutMe: owner ? (parseQuestionTarget(owner)?.name ?? null) : null }),
      jiraBrowseUrl: jiraBrowseUrlFromReaderText(await deps.readText(path.join(entry.root, WIKI_READER_FILE))),
      ...(text !== null && stored === null ? { mapError: `${WORK_MAP_FILE} could not be read` } : {}),
    });
  });
}

/**
 * `GET /api/wiki/efforts?wiki=` — in the `wiki-read` group and in
 * `WIKI_READ_SLICE_PATHS`, beside the areas GET. It parses `.efforts.json` with
 * the schema muninn writes it by and answers in the work-map GET's shape
 * (`effortsGetBody`): a map with every prose field empty and no needs-you item,
 * the earlier list with its mark and each entry's `lastWork`, the file's time
 * as `earlierAt`, and `organizable: false`. No file is `map: null`; a file that
 * does not parse is `map: null` with `mapError`, as an unreadable map is; a
 * root whose `.work-map.json` is an areas map answers `map: null`, since the
 * areas marker wins there. On the read slice only a read-only root resolves.
 * A local read: no model call, no spawn.
 */
export function registerWikiEffortsRoute(
  app: Hono,
  config: Config,
  readSliceOnly: boolean,
  depsFor: () => WorkMapRunDeps = () => workMapRunDepsFor(config),
): void {
  app.get("/api/wiki/efforts", async (c) => {
    const deps = depsFor();
    if (!c.req.query("wiki")?.trim()) return c.json({ error: "wiki is required" }, 400);
    const isReadonlyRoot = deps.isReadonlyRoot ?? isReadonlyWikiRoot;
    const registry = readSliceOnly ? deps.registry().filter((e) => isReadonlyRoot(e.root)) : [...deps.registry()];
    const { entry } = resolveWikiRequest(registry, c.req.query("wiki"), c.req.query("bot"), undefined);
    if (!entry) return c.json({ error: "no wiki configured for that name" }, 404);
    const mapText = await deps.readText(path.join(entry.root, WORK_MAP_FILE));
    if (mapText !== null && readMapFile(mapText)?.kind === "areas") return c.json({ wiki: entry.name, map: null, organizable: false });
    // The time before the file: a file read here is at most newer than its time,
    // and the next listing's time then fetches again.
    const at = await effortsTimeOf(entry.root);
    const text = await deps.readText(path.join(entry.root, EFFORTS_FILE));
    if (text === null) return c.json({ wiki: entry.name, map: null, organizable: false });
    const file = parseEffortsFile(text);
    if (!file) return c.json({ wiki: entry.name, map: null, mapError: `${EFFORTS_FILE} could not be read`, organizable: false });
    return c.json(effortsGetBody(entry.name, file, at));
  });
}
