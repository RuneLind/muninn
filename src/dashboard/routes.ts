import { Hono } from "hono";
import { stream } from "hono/streaming";
import { resolveServingProfile, type Config } from "../config.ts";
import { getLog } from "../logging.ts";
import { loggedFacts } from "../observability/logged-error.ts";
import { droppedRouteGroups, servesWikiReadSliceOnly, type RouteGroup } from "./route-groups.ts";
import { sessionRole } from "../auth/guard.ts";
import { HEALTH_LIVE_PATH, HEALTH_READY_PATH } from "../auth/zones.ts";
import { THEME_LAB_PATH, themeLabScript } from "./views/components/theme-lab.ts";
import { MARKED_PATH, markedFile } from "./views/components/marked-script.ts";
import { readiness } from "./health.ts";
import { selfCheck } from "./self-check.ts";
import { renderDashboardPage } from "./views/page.ts";
import { FAVICON_SVG, FAVICON_HEADERS } from "./views/favicon.ts";
import { FIND_BOX_PATH } from "./views/components/find-box.ts";
import { findBoxFile } from "./views/components/find-box-file.ts";
import { getDashboardBuildHash } from "./dashboard-build-hash.ts";
import { assembleAttention, isWatcherStale } from "./home-attention.ts";
import { dayBots } from "./day-bot.ts";
import { setHomeShowsDay } from "./home-day.ts";
import { setPageMapShown } from "./page-map-shown.ts";
import { firstWikiHasMap } from "./routes/wiki-page-map.ts";
import { renderDayPage } from "./views/day-page.ts";
import { getBotDefaultUser } from "../db/chat-preferences.ts";
import { alertRefOf, setAlertDone } from "../db/done-alerts.ts";
import { assembleDay, daySources, sharedWhileRunning } from "../today/day.ts";
import { createShelf, wikiSearch } from "../today/shelf.ts";
import { heldAlertDays } from "../scheduler/retention-cleanup.ts";
import { getAllWatchers } from "../db/watchers.ts";
import { isReadonlyWikiRoot } from "../wiki/readonly.ts";
import { findWikiByRoot, getWikiRegistry } from "../wiki/registry-memo.ts";
import { registerDataRoutes } from "./routes/data-routes.ts";
import { registerTracesRoutes } from "./routes/traces-routes.ts";
import { registerMemsearchRoutes } from "./routes/memsearch-routes.ts";
import { registerLogsRoutes } from "./routes/logs-routes.ts";
import { registerSearchRoutes } from "./routes/search-routes.ts";
import { registerResearchRoutes } from "./routes/research-routes.ts";
import { registerToolsRoutes } from "./routes/tools-routes.ts";
import { registerYouTubeRoutes } from "./routes/youtube-routes.ts";
import { registerXArticleRoutes } from "./routes/x-article-routes.ts";
import { registerTikTokRoutes } from "./routes/tiktok-routes.ts";
import { registerVimeoRoutes } from "./routes/vimeo-routes.ts";
import { registerSummariesRoutes } from "./routes/summaries-routes.ts";
import { registerAnthropicRoutes } from "./routes/anthropic-routes.ts";
import { registerArticleRoutes } from "./routes/article-routes.ts";
import { requireJsonRequest } from "./routes/json-request.ts";
import { registerSSERoutes } from "./routes/sse-routes.ts";
import { registerGraphRoutes } from "./routes/graph-routes.ts";
import { acceptsGzip, registerWikiReadRoutes, registerWikiToolRoutes } from "./routes/wiki-routes.ts";
import { registerWikiGardenerRoutes } from "./routes/wiki-gardener-routes.ts";
import { registerWikiAnswerRoutes } from "./routes/wiki-answers.ts";
import { registerWikiQuizVerdictRoutes } from "./routes/wiki-quiz.ts";
import { registerWikiStartSearchRoute, startWikiHref } from "./routes/wiki-start-search.ts";
import { registerBenchmarkRoutes } from "./routes/benchmark-routes.ts";
import { registerModelsRoutes } from "./routes/models-routes.ts";
import { registerIndexingRoutes } from "./routes/indexing-routes.ts";
import { registerAgentsRoutes } from "./routes/agents-routes.ts";
import { registerSyncRoutes } from "./routes/sync-routes.ts";
import { registerClaudeUsageRoutes } from "./routes/claude-usage-routes.ts";
import { registerPlansRoutes } from "./routes/plans-routes.ts";
import { registerJiraRoutes } from "./routes/jira-routes.ts";
import { registerUsageRoutes } from "./routes/usage-routes.ts";

const log = getLog("dashboard", "day");

/**
 * Every dashboard route, minus whatever the serving profile drops (the drop
 * list and its rationale: `./route-groups.ts`).
 *
 * The INLINE routes below (`/`, `/status`, the two health paths, the self-check, the favicons, the theme
 * lab script, marked, the build hash, `/api/attention`) are profile-independent and always present —
 * they are the instance itself, not a feature. So is the `/chat` slice, which
 * is mounted separately in `src/index.ts` and is therefore not filterable here
 * at all.
 *
 * The profile is `config.profile ?? resolveServingProfile()` — the field where
 * a `Config` carries one, the same parse's env getter where it does not, which
 * is what keeps the unit tests that hand-build a `{} as Config` on today's full
 * surface. There is no options channel: a second way to say which profile this
 * is, is a second answer.
 */
export function createDashboardRoutes(config: Config): Hono {
  const app = new Hono();
  const profile = config.profile ?? resolveServingProfile();
  const dropped = droppedRouteGroups(profile);

  // Who gets which page at `/`. With auth off: the day, where the summaries are
  // served and the bot that saves has a wiki (`dayBots`), else the old page. An
  // admin gets the old page. A role `user` may read neither, and `/` is the
  // address people type, so they are sent to the surface they DO have rather
  // than 403'd at their own bookmark. The branch lives here rather than in the
  // zone middleware because it is a product decision about one route, not a
  // boundary. Where the read slice is in the user zone (the pod), the wiki is
  // that surface: the one with a start block, by name, since a bare `/wiki`
  // opens the wiki that browser read last.
  const userLanding = servesWikiReadSliceOnly(profile) ? "/wiki" : "/chat";
  const dayBot = dayBots(profile);
  setHomeShowsDay(() => dayBot() !== null);
  setPageMapShown(firstWikiHasMap());
  const shelf = createShelf({ ...daySources, search: wikiSearch(config.knowledgeApiUrl) });
  const lateWatchers = sharedWhileRunning(async () => (await getAllWatchers()).filter((w) => isWatcherStale(w, Date.now())).length);
  app.get("/", async (c) => {
    if (sessionRole(c) === "user") return c.redirect(startWikiHref(profile) ?? userLanding, 302);
    const asked = c.req.query("bot");
    const bot = dayBot(asked);
    if (!bot) return c.html(await renderDashboardPage());
    const entry = findWikiByRoot(getWikiRegistry(), bot.wikiDir);
    // As the reader's «Similar» does: a closed wiki is not searched.
    const collection = (entry && !isReadonlyWikiRoot(entry.root) && entry.collections?.[0]) || null;
    const day = await assembleDay(
      { bot, collection, wanted: c.req.query("day"), now: Date.now(), newsDays: heldAlertDays(config) },
      { ...daySources, shelf, lateWatchers },
    );
    const { first, rest } = renderDayPage(day, { wiki: entry?.name ?? bot.name, owner: bot.name, bot: bot.name === asked ? asked : undefined });
    // Drawn before the first byte is sent, so an error in what needs no shelf is an ordinary error page.
    const without = rest(null);
    const second = day.shelf.then(rest).catch((err) => {
      log.warn("The page from the shelf could not be drawn: {kind}", { botName: bot.name, kind: loggedFacts(err) });
      return without;
    });
    c.header("Content-Type", "text/html; charset=UTF-8");
    // Else Back can show a mail that is marked as done: with `no-cache` too, Chromium takes the page it has.
    c.header("Cache-Control", "no-store");
    return stream(c, async (out) => {
      await out.write(first);
      await out.write(await second);
    });
  });
  // «Done» and «Undo» on what waits. Only what was held for or sent to the bot's owner can be marked.
  app.post("/api/day/done", async (c) => {
    const notJson = requireJsonRequest(c);
    if (notJson) return notJson;
    const body = await c.req.json().catch(() => null);
    const ref = alertRefOf(body?.ref);
    if (!ref || typeof body.bot !== "string" || typeof body.done !== "boolean") return c.json({ error: "bot, ref and done are needed" }, 400);
    const bot = dayBot(body.bot);
    const userId = bot?.name === body.bot ? await getBotDefaultUser(body.bot) : null;
    if (userId === null || !(await setAlertDone(body.bot, userId, ref, body.done))) return c.json({ error: "no such alert" }, 404);
    return c.json({ ok: true });
  });
  // The old first page: at `/` too, where that does not show the day.
  app.get("/status", async (c) => c.html(await renderDashboardPage()));

  /**
   * The open zone: the only two routes an authenticating instance answers with
   * NO credential (`AUTH_EXCLUDED_PATHS`). Registered inline here, beside the
   * other instance-level routes, and deliberately carrying nothing but a
   * verdict — see `src/dashboard/health.ts`.
   */
  app.get(HEALTH_LIVE_PATH, (c) => c.json({ status: "ok" }));
  app.get(HEALTH_READY_PATH, async (c) => {
    const result = await readiness();
    return c.json(result, result.ready ? 200 : 503);
  });

  // The self-check: on every profile, admin by the zone model's default deny.
  // 200 either way: the body's `ok` is the verdict, and no probe may key on it.
  app.get("/api/self-check", async (c) => {
    return c.json(await selfCheck(config), 200, { "Cache-Control": "no-store" });
  });

  // Brand favicon. Both paths serve the same SVG — browsers auto-fetch
  // /favicon.ico on every page (so all pages get the icon with no markup),
  // while the app shells also <link> /favicon.svg explicitly.
  const serveFavicon = (c: import("hono").Context) =>
    c.body(FAVICON_SVG, 200, FAVICON_HEADERS);
  app.get("/favicon.svg", serveFavicon);
  app.get("/favicon.ico", serveFavicon);

  // The theme lab, loaded only when a reader opens it (theme-lab.ts). Like the
  // favicons it needs an identity but no role: it is client-only and writes
  // nothing but the viewer's own localStorage.
  // The ETag makes each navigation with the lab open a 304, not a 24 KB download.
  const themeLabEtag = `"${Bun.hash(themeLabScript()).toString(36)}"`;
  app.get(THEME_LAB_PATH, (c) => {
    if (c.req.header("If-None-Match") === themeLabEtag) return c.body(null, 304, { ETag: themeLabEtag });
    return c.body(themeLabScript(), 200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", ETag: themeLabEtag });
  });

  // The find box, but for the small piece in every header (find-box.ts), which loads this at the first press. Not where
  // its routes are not. It is in no zone list, so role `user`, which has no box, is refused it.
  if (!dropped.has("wiki")) {
    app.get(FIND_BOX_PATH, async (c) => {
      const file = await findBoxFile();
      const headers = { "Cache-Control": "no-cache", ETag: file.etag, Vary: "Accept-Encoding" };
      if (c.req.header("If-None-Match") === file.etag) return c.body(null, 304, headers);
      const gzip = acceptsGzip(c.req.header("Accept-Encoding"));
      return c.body(gzip ? file.gzip : file.body, 200, { ...headers, "Content-Type": "text/javascript; charset=utf-8", ...(gzip ? { "Content-Encoding": "gzip" } : {}) });
    });
  }

  // marked for the pages that draw markdown in the browser (marked-script.ts). The
  // version names the bytes, so a hit is kept for a year; `private` as in wiki-routes.ts.
  app.get(MARKED_PATH, (c) => {
    const file = markedFile(c.req.query("v"));
    if (!file) return c.text("Not found", 404, { "Cache-Control": "no-store" });
    const gzip = acceptsGzip(c.req.header("Accept-Encoding"));
    return c.body(gzip ? file.gzip : file.body, 200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "private, max-age=31536000, immutable",
      Vary: "Accept-Encoding",
      ...(gzip ? { "Content-Encoding": "gzip" } : {}),
    });
  });

  // Build hash of the inlined browser bundles — the visibility-change watcher
  // in helpers-browser.ts compares this against the meta tag the page was
  // rendered with and shows a "Muninn was restarted" banner on mismatch.
  app.get("/api/dashboard-build-hash", async (c) => {
    return c.json({ hash: await getDashboardBuildHash() });
  });

  // Home "Attention" surface — stale watchers, pending gardener drafts, failed
  // recent runs. Assembly is the pure, injectable `home-attention.ts`; never 5xx
  // (degraded sources land in `errors[]`).
  app.get("/api/attention", async (c) => {
    return c.json(await assembleAttention());
  });

  // The register* list, wrapped UNIFORMLY first (the two arities are why —
  // filtering a list that mixes `f(app)` and `f(app, config)` invites the drop
  // to be written per-call and drift) and only then filtered. Registration
  // order is preserved exactly as it was.
  const groups = [
    ["data", (a) => registerDataRoutes(a)],
    ["traces", (a) => registerTracesRoutes(a)],
    ["memsearch", (a) => registerMemsearchRoutes(a)],
    ["logs", (a) => registerLogsRoutes(a, config)],
    ["search", (a) => registerSearchRoutes(a, config)],
    ["research", (a) => registerResearchRoutes(a, config)],
    ["tools", (a) => registerToolsRoutes(a)],
    ["summaries", (a) => registerSummariesRoutes(a, config)],
    ["anthropic", (a) => registerAnthropicRoutes(a, config)],
    ["article", (a) => registerArticleRoutes(a, config)],
    ["youtube", (a) => registerYouTubeRoutes(a, config)],
    ["x-article", (a) => registerXArticleRoutes(a, config)],
    ["tiktok", (a) => registerTikTokRoutes(a, config)],
    ["vimeo", (a) => registerVimeoRoutes(a, config)],
    ["sse", (a) => registerSSERoutes(a)],
    ["graph", (a) => registerGraphRoutes(a, config)],
    ["wiki-read", (a) => registerWikiReadRoutes(a, config)],
    ["wiki", (a) => registerWikiToolRoutes(a, config)],
    // The fag quiz's verdict POST, export and confirm write the DB, not a wiki: kept on nais with the answers.
    ["wiki-answers", (a) => { registerWikiAnswerRoutes(a, config); registerWikiQuizVerdictRoutes(a, config); registerWikiStartSearchRoute(a, config); }],
    ["wiki-gardener", (a) => registerWikiGardenerRoutes(a)],
    ["benchmark", (a) => registerBenchmarkRoutes(a)],
    ["models", (a) => registerModelsRoutes(a)],
    ["indexing", (a) => registerIndexingRoutes(a, config)],
    ["agents", (a) => registerAgentsRoutes(a)],
    ["sync", (a) => registerSyncRoutes(a, config)],
    ["claude-usage", (a) => registerClaudeUsageRoutes(a, config)],
    ["plans", (a) => registerPlansRoutes(a, config)],
    ["jira", (a) => registerJiraRoutes(a, config)],
    ["usage", (a) => registerUsageRoutes(a, config)],
  ] as const satisfies readonly (readonly [RouteGroup, (a: Hono) => void])[];

  // Exhaustiveness tie: a group named in `ROUTE_GROUPS` but never registered
  // above is unreachable on EVERY profile, and nothing else would say so. When
  // the two agree this type is `never` and the line compiles; when they don't,
  // it fails to compile naming the missing group.
  type Unregistered = Exclude<RouteGroup, (typeof groups)[number][0]>;
  const _allGroupsRegistered: Unregistered extends never ? true : Unregistered = true;
  void _allGroupsRegistered;

  for (const [name, register] of groups) {
    if (dropped.has(name)) continue;
    register(app);
  }

  return app;
}
