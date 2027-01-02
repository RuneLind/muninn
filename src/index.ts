import { setupLogging, getLog } from "./logging.ts";
import { answerGroupsBootLines, ConfigError, loadConfig, machineBootWarning, parsePeers, resolveServingProfile } from "./config.ts";
import { discoverActiveBots, discoverAllBots, resolveSummarizerBot } from "./bots/config.ts";
import { initDb, closeDb } from "./db/client.ts";
import { createBot } from "./bot/index.ts";
import { startSlackApp } from "./slack/index.ts";
import { registerSlackApp, getAllSlackApps } from "./slack/registry.ts";
import { createDashboardRoutes } from "./dashboard/index.ts";
import { startBootSelfCheck, stopSelfCheck } from "./dashboard/self-check.ts";
import { constantJsonErrors } from "./dashboard/routes/json-request.ts";
import { logUncaughtRouteErrors } from "./dashboard/uncaught-route-error.ts";
import {
  NAIS_DROPPED_ROUTE_GROUPS,
  droppedRouteGroups,
  servesWikiReadSliceOnly,
  wikiToolsRegistered,
} from "./dashboard/route-groups.ts";
import { activityLog } from "./observability/activity-log.ts";
import { loggedThrow, markServing } from "./observability/logged-error.ts";
import { warmupEmbeddings } from "./ai/embeddings.ts";
import { SHUTDOWN_TICK_WAIT_MS, startScheduler, stopScheduler, waitForPendingTicks } from "./scheduler/runner.ts";
import { startSnapshotSweeper } from "./ai/snapshots.ts";
import { waitForPendingExtractions } from "./ai/extraction-tracker.ts";
import { sourceCheckQueue } from "./core/source-check.ts";
import { logResolvedHaikuBackends } from "./ai/haiku-direct.ts";
import { disconnectAll as disconnectAllMcp } from "./ai/mcp-tool-caller.ts";
import { serenaManager } from "./serena/manager.ts";
import { hivemindManager } from "./hivemind/manager.ts";
import { researchMcpServer } from "./research/mcp-server.ts";
import { inputScanBootLine } from "./chat/input-scan.ts";
import { startStaleHandoffSweep, stopStaleHandoffSweep } from "./chat/stale-sweep.ts";
import { publishAbandonedTurns } from "./chat/wiki-mirror.ts";
import { startDiscussTurnSweep, stopDiscussTurnSweep } from "./dashboard/routes/wiki-discuss.ts";
import { warnUnservedStartPages } from "./dashboard/routes/wiki-start-search.ts";
import { answerRetentionBootLines, startAnswerRetentionSweep, stopAnswerRetentionSweep } from "./wiki/answer-retention.ts";
import { chatTextRetentionWarnings, retentionCleanupBootLine, startRetentionCleanup, stopRetentionCleanup } from "./scheduler/retention-cleanup.ts";
import { startStaleConfirmLoop, stopStaleConfirmLoop } from "./wiki/stale-confirm.ts";
import { startWorkMapLoop, stopWorkMapLoop } from "./wiki/work-map/loop.ts";
import { startStatusSweepLoop, stopStatusSweepLoop } from "./wiki/status-sweep/loop.ts";
import { startSummaryPointsJob, stopSummaryPointsJob } from "./summaries/compare/job.ts";
import { askRefusal, createSummaryJudge, routerAsk } from "./summaries/compare/judge.ts";
import { createSummaryPlacer } from "./summaries/compare/place-job.ts";
import { huginnReadDeps } from "./summaries/compare/read.ts";
import { auditMcpAdapters } from "./startup/adapter-audit.ts";
import { installUncaughtBackstop } from "./startup/uncaught-backstop.ts";
import { isReadonlyWikiRoot, isWikiReadonly, refusedModelWikiRoots, WIKI_MODEL_ROOTS_ENV, WIKI_READONLY_ENV } from "./wiki/readonly.ts";
import { getWikiRegistry } from "./wiki/registry-memo.ts";
import { quizBankPlacementProblem } from "./wiki/quiz/placement.ts";
import { botWikis } from "./wiki/registry.ts";
import { AuthConfigError, resolveAuthConfig, isAuthenticatingMode, type AuthConfig } from "./auth/mode.ts";
import { createAuthMiddleware } from "./auth/middleware.ts";
import { createIntrospector } from "./auth/introspect.ts";
import { createOriginMiddleware } from "./auth/origin.ts";
import { createZoneMiddleware } from "./auth/zone-middleware.ts";
import { setAuthPolicy } from "./auth/policy.ts";
import { createWsUpgradeAuthorizer } from "./auth/ws-upgrade.ts";
import { Hono } from "hono";
import type { Bot } from "grammy";
import { killLiveProcessGroups } from "./utils/run-proc.ts";
import { startSlideTextReader } from "./summaries/slide-text.ts";
import { startBootRecord } from "./wiki/step-checks/boot-record.ts";

// The commit this process starts from (the Your work card's boot line). The
// first statement: the static imports above are already evaluated, so the
// record covers only code loaded after this point (dynamic imports, files read
// on first use): a pull landing while they load puts a newer commit on the
// record than the code they loaded. Never
// awaited: a slow git gives an unknown record, not a slow start.
void startBootRecord();

// `loadConfig()` throws on every fail-closed config condition — a missing
// DATABASE_URL, an unrecognised MUNINN_PROFILE, a `global` Vertex region. It has
// to run before `setupLogging`, which needs `logDir` from it, so there is no
// logger yet and an uncaught throw prints a Bun stack trace. In a nais pod that
// reaches the shared aggregator as an unhandled exception rather than as the one
// legible line the message already is. Same shape as the auth refusal below,
// minus the logger it cannot have yet.
let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (err) {
  // A deliberate refusal is one line — its message is the whole diagnosis, and
  // in a container a stack reaches the log aggregator as an unhandled
  // exception. Anything else is a BUG in the config layer and keeps its stack,
  // or it becomes a context-free sentence with no file and no line number.
  if (err instanceof ConfigError) {
    console.error(`Refusing to start: ${err.message}`);
    process.exit(1);
  }
  throw err;
}
// The pod's console is read by a log platform, so it gets one JSON object per line.
await setupLogging(config.logDir, { jsonConsole: config.profile === "nais" });
const log = getLog("core");

// The auth contract, resolved before anything is STARTED — no DB pool, no bot
// processes, no MCP children — so a fail-closed refusal costs nothing. (Not
// before `loadConfig()` above, which is what demands `DATABASE_URL`: an instance
// missing that reports it first. Logging is already configured, so the refusal
// is never lost.) `resolveAuthConfig` throws on every fail-closed condition
// (nais without an authenticating mode, `entra` before the zone model lands, an
// authenticating mode missing its own config); the message is the whole
// diagnosis, so it is printed without a stack.
let auth: AuthConfig;
try {
  auth = resolveAuthConfig();
} catch (err) {
  if (err instanceof AuthConfigError) {
    log.error("Refusing to start: {message}", { message: err.message });
    process.exit(1);
  }
  throw err;
}
// Published to the two readers that live outside the request path and so cannot
// read the identity off a Hono context: `src/db/memories.ts`'s `scope='shared'`
// branch, the CORS sites across seven route files, and `getBotDefaultUser`'s
// pinned-identity fallback. Immediately
// after `resolveAuthConfig()` and before anything is started, because the
// default is `off` and a later call would leave a window in which the CORS echo
// ignores the configured allowlist and port, and a cross-user shared-memory
// read is still live.
// `src/auth/wiring.test.ts` pins this call site.
setAuthPolicy(auth, config.dashboardPort);

// Backstop for promise rejections that escape a fire-and-forget path (e.g. a
// throw inside an extraction `onResult` callback). Bun would otherwise log and
// continue with the process in an indeterminate state; we log it explicitly at
// error level with a stable category so it is searchable, and keep running —
// a single background failure must never take down the bot.
process.on("unhandledRejection", (reason) => {
  log.error("Unhandled promise rejection: {reason}", { reason: loggedThrow(reason) });
});
// Its sibling for synchronous throws (a timer, an event or abort listener): the
// same keep-running policy once boot is complete (the end of the scheduler-start timer),
// and exit 1 before that, so a boot that throws still stops the process.
const uncaughtBackstop = installUncaughtBackstop(log);

// Surface any MCP adapter processes that survived `predev: cleanup:kill`. Stale
// adapters captured a different HUGINN_TRACE_* env at module-load and silently
// skip trace marker emission; this audit names them in the log so intermittent
// search-trace failures stop being mysterious.
await auditMcpAdapters();
// Discover all bots with CLAUDE.md (dashboard/chat page needs all bots)
const allBotConfigs = discoverAllBots();
// For platform startup: only bots with Telegram/Slack tokens
const botConfigs = discoverActiveBots();

if (allBotConfigs.length === 0) {
  log.error("No bots discovered. Ensure bots/<name>/CLAUDE.md exists.");
  process.exit(1);
}
if (botConfigs.length === 0) {
  log.warn("No bots have platform tokens — only dashboard + /chat will be available. Set TELEGRAM_BOT_TOKEN_<NAME> or SLACK_BOT_TOKEN_<NAME> + SLACK_APP_TOKEN_<NAME> for live bots.");
}

// Surface the effective Haiku backend (+ the precedence rule that chose it) per
// bot, so a mis-resolved backend is visible at boot rather than via the trace.
logResolvedHaikuBackends(allBotConfigs);

// Module-level references for shutdown handler
const telegramBotMap = new Map<string, Bot>();

// Discover Serena instances from bot configs (lazy — doesn't start them)
serenaManager.init();

// Initialize database
initDb(config);

// Pre-load embedding model (fire-and-forget)
warmupEmbeddings();

// Sweep the read-and-search snapshots now and every 15 minutes: one unused for
// an hour, or a build a crash left half-done, is removed (`src/ai/snapshots.ts`).
startSnapshotSweeper();

// Warm the WORKED-on ledger memo for every registered wiki (fire-and-forget,
// beside the embeddings warm-up and for the same reason). The index folds in
// whatever is warm and never waits, and it is itself TTL-cached at 5 minutes —
// so without this kick the first reader of a cold process gets the axis-less
// listing for up to a TTL rather than for one request. A wiki registered on an
// instance with no `CLAUDE_USAGE_URL` fetches nothing: the kick returns at its
// `urlConfigured` gate. See `src/wiki/worked-ledger.ts`.
//
// Skipped whole under a profile that drops the `wiki` route group: a nais pod
// serves only the read slice over a read-only mirror no agent session wrote, so
// it has no worked-on axis to warm, and the claude-usage this would dial is a
// launchd service on another machine's loopback (`wikiToolsRegistered`).
if (wikiToolsRegistered(config.profile ?? resolveServingProfile())) {
  try {
    const { getWikiRegistry } = await import("./wiki/registry-memo.ts");
    const { kickWorkedLedgerRefresh } = await import("./wiki/worked-ledger.ts");
    for (const entry of getWikiRegistry()) kickWorkedLedgerRefresh(entry.root);
  } catch (err) {
    log.warn("Failed to warm the worked-on ledger: {error}", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  // Its own try: a failure here must not skip the ledger kicks above, nor be
  // logged as theirs.
  try {
    const { getWikiRegistry } = await import("./wiki/registry-memo.ts");
    const { kickWorkSessionsRefresh } = await import("./wiki/work-sessions.ts");
    for (const entry of getWikiRegistry()) kickWorkSessionsRefresh(entry.root);
  } catch (err) {
    log.warn("Failed to warm the work-sessions memo: {error}", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// Discuss turns whose process died (no heartbeat) are closed as `abandoned`,
// now and every minute; the route lives in the `wiki` group, so only where it
// is served (`src/dashboard/routes/wiki-discuss.ts`).
if (wikiToolsRegistered(config.profile ?? resolveServingProfile())) {
  startDiscussTurnSweep(publishAbandonedTurns);
}

// GCS bucket mirrors feeding read-only wiki roots (fire-and-forget; every
// profile, when `WIKI_BUCKET_MIRRORS` is set). The loop never blocks boot and
// never throws — a refused root or a failed poll is a warn.
let wikiBucketMirrors: { stop(): Promise<void> } | null = null;
if (
  config.wikiBucketMirrors.mirrors.length + config.wikiBucketMirrors.refused.length > 0 ||
  config.wikiBucketMirrors.intervalRefused
) {
  try {
    const { startWikiBucketMirrors } = await import("./wiki/bucket-mirror.ts");
    wikiBucketMirrors = startWikiBucketMirrors(config.wikiBucketMirrors);
  } catch (err) {
    log.warn("Failed to start the wiki bucket mirrors: {error}", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// A refused `WIKI_MODEL_ROOTS` entry is left out of the model-allowed set; say
// so at boot with the reason, as the bucket mirror does for its roots.
for (const { root, reason } of refusedModelWikiRoots()) {
  log.warn("{env} entry {root} refused: {reason}", { env: WIKI_MODEL_ROOTS_ENV, root, reason });
}

// Pre-build browser bundles so the first /traces and /chat request doesn't
// pay Bun.build latency. The accessors memoize, so this just primes the cache;
// any build error will resurface on the actual request.
import("./dashboard/views/components/helpers-client.ts").then((m) => m.helpersClientScript()).catch(() => {});
import("./dashboard/views/components/traces-waterfall-client.ts").then((m) => m.tracesWaterfallClientScript()).catch(() => {});
import("./chat/views/components/web-format-client.ts").then((m) => m.webFormatClientScript()).catch(() => {});

// Seed connector entries from bot configs (first run only)
try {
  const { seedConnectorsFromBotConfigs } = await import("./db/connectors.ts");
  const seeded = await seedConnectorsFromBotConfigs(allBotConfigs);
  if (seeded > 0) {
    log.info("Seeded {count} connectors from bot configs", { count: seeded });
  }
} catch (err) {
  log.warn("Failed to seed connectors: {error}", { error: err instanceof Error ? err.message : String(err) });
}

// Load persisted activity events from DB
await activityLog.loadFromDb();

// Prime the role-override snapshot so the sync resolvers see DB overrides.
try {
  const { loadRoleOverrides } = await import("./db/role-overrides.ts");
  await loadRoleOverrides();
} catch (err) {
  log.warn("Failed to load role overrides: {error}", { error: err instanceof Error ? err.message : String(err) });
}

// Migrate chat.config.json to DB (one-time, best-effort)
try {
  const { migrateChatConfigFile } = await import("./chat/chat-config.ts");
  const migrated = await migrateChatConfigFile();
  if (migrated > 0) {
    log.info("Migrated {count} users from chat.config.json to DB", { count: migrated });
  }
} catch (err) {
  log.warn("Failed to migrate chat config: {error}", { error: err instanceof Error ? err.message : String(err) });
}

// Move the pre-seam Vimeo frames root under the shared one (one-time,
// best-effort). HERE and not at module load or route registration, so it runs
// once per PROCESS BOOT rather than once per test file or per registered app.
// A unit test never loads this module at all; an e2e-spawned server does run
// it, under the developer's real $HOME. The move is safe there because it is
// idempotent and a no-op once done, not because it is unreachable from a test.
// A no-op unless the old root exists and its new place does not, and skipped
// before any $HOME probe on `nais`, where no capture vertical is registered.
// Then clear what stopped deletes left there, before the server takes a new one.
// A second muninn that starts on the same machine can clear a folder the first
// is just emptying: at worst one false warning, or one delete that reports an
// error though the folder is gone.
try {
  const { migrateLegacyVimeoFramesRoot, removeLeftFrameFolders } = await import("./summaries/frames.ts");
  const { resolveServingProfile } = await import("./config.ts");
  const profile = config.profile ?? resolveServingProfile();
  await migrateLegacyVimeoFramesRoot(profile);
  await removeLeftFrameFolders(profile);
} catch (err) {
  log.warn("Failed to migrate or clean the frames root: {error}", {
    error: err instanceof Error ? err.message : String(err),
  });
}

// The text on slides a capture keeps (`src/summaries/slide-text.ts`): only a Mac
// has the reader, and only a profile with the capture routes keeps slides.
const stopSlideTextReader =
  process.platform === "darwin" && !droppedRouteGroups(config.profile ?? resolveServingProfile()).has("summaries")
    ? startSlideTextReader()
    : null;

// Hydrate chat conversations from DB (best-effort — don't block startup)
try {
  const { chatState } = await import("./chat/state.ts");
  const hydratedCount = await chatState.hydrateFromDb(new Set(allBotConfigs.filter((b) => b.answerSources).map((b) => b.name)));
  if (hydratedCount > 0) {
    log.info("Hydrated {count} conversations from DB", { count: hydratedCount });
  }
} catch (err) {
  log.warn("Failed to hydrate chat conversations: {error}", { error: err instanceof Error ? err.message : String(err) });
}

// Start hivemind manager (peers, MCP server). Best-effort — never blocks boot.
hivemindManager.start(allBotConfigs, config).catch((err) => {
  log.warn("Hivemind manager failed to start: {error}", { error: err instanceof Error ? err.message : String(err) });
});

// Periodic stale-handoff sweep (spec-driven dev loop, Phase 5): nudges open chat
// tabs so a run parked on a dead/silent peer surfaces its re-send affordance.
startStaleHandoffSweep();

// Answer retention (D17): hourly, on every profile, off when both windows are
// unset. The config's refusals are logged here: it was loaded before logging.
const answerRetentionLines = answerRetentionBootLines(config.wikiAnswerRetention);
for (const line of answerRetentionLines.warnings) log.warn("{line}", { line });
if (startAnswerRetentionSweep(config.wikiAnswerRetention)) {
  log.info("{line}", { line: answerRetentionLines.info });
}

// Answer groups (`WIKI_ANSWER_GROUPS`): names and member counts only — the
// idents are personal data. Dropped entries are warned about by position.
const answerGroupLines = answerGroupsBootLines(config.wikiAnswers);
for (const line of answerGroupLines.warnings) log.warn("{line}", { line });
if (answerGroupLines.info) log.info("{line}", { line: answerGroupLines.info });

const inputScan = inputScanBootLine(config);
log[inputScan.level]("{line}", { line: inputScan.line });

// `WIKI_DEFAULT_LENS`: entries the parse dropped, by position.
for (const line of config.wikiDefaultLens.warnings) log.warn("{line}", { line });
// `WIKI_QUIZ_BANKS`: entries the parse dropped, by position.
for (const line of config.wikiQuizBanks.warnings) log.warn("{line}", { line });
// D4: a bank inside a registered wiki root. The GET refuses it per request;
// this is the operator's early notice.
if (config.wikiQuizBanks.byWiki.size) {
  try {
    const roots = getWikiRegistry().map((e) => e.root);
    for (const [wiki, dir] of config.wikiQuizBanks.byWiki) {
      const problem = quizBankPlacementProblem(dir, roots, config.wikiBucketMirrors.mirrors.map((m) => m.root));
      if (problem) log.warn("WIKI_QUIZ_BANKS {wiki}: {problem}; the quiz is not served", { wiki, problem });
    }
  } catch (err) {
    log.warn("WIKI_QUIZ_BANKS placement not checked: {error}", { error: err instanceof Error ? err.message : String(err) });
  }
}

// A bot's `startPage` for a wiki that is not served: its box would show nowhere.
try {
  warnUnservedStartPages(servesWikiReadSliceOnly(config.profile ?? resolveServingProfile()));
} catch (err) {
  log.warn("startPage wikis not checked: {error}", { error: err instanceof Error ? err.message : String(err) });
}

// `MUNINN_MACHINE` set to something that is not a machine name: the parse logs nothing.
const machineLine = machineBootWarning();
if (machineLine) log.warn("{line}", { line: machineLine });
// `MUNINN_PEERS`: entries the parse dropped, by position, and the one line saying the list goes unused until MUNINN_MACHINE is set.
for (const line of parsePeers().warnings) log.warn("{line}", { line });

// Trace, prompt-snapshot, thread-citation and chat-text retention: hourly, process-wide, on
// every profile — not inside the per-bot scheduler, which needs a Telegram bot.
if (startRetentionCleanup(config)) {
  log.info("{line}", { line: retentionCleanupBootLine(config) });
}
for (const line of chatTextRetentionWarnings(config, config.schedulerEnabled)) log.warn("{line}", { line });

// The Stale check's confirm loop (D16): beside the retention cleanup, on the
// write owner only — off with SCHEDULER_ENABLED=false, on a readonly instance,
// under MUNINN_PROFILE=nais and when WIKI_STALE_CONFIRM_WIKIS names no wiki it
// can cover (each such name logs a warning).
const staleConfirmWikis = startStaleConfirmLoop(config);
if (staleConfirmWikis.length) {
  log.info("Stale confirm loop on (every 5 min after a run ends): {wikis}", { wikis: staleConfirmWikis.join(", ") });
}

// The work map's nightly organize (`src/wiki/work-map/`): beside the stale
// loop, on the write owner only, for the wikis WORK_MAP_WIKIS names.
const workMapWikis = startWorkMapLoop(config);
if (workMapWikis.length) {
  log.info("Work map loop on (daily from {hour}:00 Europe/Oslo): {wikis}", {
    hour: config.workMapHour,
    wikis: workMapWikis.join(", "),
  });
}

// The status run (`src/wiki/status-sweep/`): the plan-status-sweep script over
// each STATUS_SWEEP_WIKIS wiki's open plans, daily, on the write owner only.
const statusSweepWikis = startStatusSweepLoop(config);
if (statusSweepWikis.length) {
  log.info("Status run loop on (daily from {hour}:00 Europe/Oslo): {wikis}", {
    hour: config.workMapHour,
    wikis: statusSweepWikis.join(", "),
  });
}

// The points of every saved summary, and which of them the reader had before
// (`src/summaries/compare/`): off unless the summarizer bot has `"summaryCompare": true`.
const summarizerBot = resolveSummarizerBot(allBotConfigs);
const askSummarizer = { ask: routerAsk(summarizerBot), refusal: () => askRefusal(summarizerBot), now: Date.now, botName: summarizerBot?.name };
const judge = createSummaryJudge(askSummarizer);
const place = createSummaryPlacer({ ...huginnReadDeps(config.knowledgeApiUrl), ...askSummarizer });
if (startSummaryPointsJob(config, summarizerBot, { judge, place })) {
  log.info("Summary points job on (hourly, and within minutes of a save)");
}

// Start research_knowledge MCP server. Bots opt in by adding the server to their
// .mcp.json — bots without it just don't see the tool.
try {
  researchMcpServer.start();
  // The wiki read tools' wikis per bot; a registry that fails to build gives
  // every bot none rather than stopping the research tool.
  let wikiRegistry: ReturnType<typeof getWikiRegistry> = [];
  try {
    wikiRegistry = getWikiRegistry();
  } catch (err) {
    log.warn("Wiki registry unavailable; no bot gets wiki read tools: {error}", { error: err instanceof Error ? err.message : String(err) });
  }
  for (const bot of allBotConfigs) {
    researchMcpServer.registerBot({
      botName: bot.name,
      knowledgeApiUrl: config.knowledgeApiUrl,
      defaultCollections: bot.defaultKnowledgeCollections,
      connector: bot.connector,
      haikuBackend: bot.haikuBackend,
      wikis: botWikis(wikiRegistry, bot.name, isReadonlyWikiRoot),
    });
  }
} catch (err) {
  log.warn("Research MCP server failed to start: {error}", { error: err instanceof Error ? err.message : String(err) });
}

// Build the combined Hono app
const dashboard = createDashboardRoutes(config);
const app = new Hono();
// Before everything: no handler may print or log a parse error that quotes the body.
app.use("*", constantJsonErrors);
logUncaughtRouteErrors(app);
// Registered BEFORE any route: Hono matches handlers in registration order, so
// a `use` added after `route` would never run for those routes. With auth off
// only the origin guard runs, in its `off` shape (`src/auth/origin.ts`).
// ONE introspector per process, shared by the HTTP middleware and the WebSocket
// upgrade below. Not a tidiness choice: in `entra` mode it holds the Texas
// introspection cache AND is the DB-provisioning path, so a second instance
// means the chat page's socket upgrade misses the cache its own HTTP request
// just filled (the pair the cache exists for, milliseconds apart) and two
// provisioning transactions race on a colleague's first login. Null with auth
// off, where neither consumer is mounted.
const introspector = createIntrospector(auth);
if (isAuthenticatingMode(auth.mode)) {
  app.use("*", createAuthMiddleware(auth, introspector));
  // AFTER the auth middleware, so a request with no credential is answered 401
  // by identity rather than 403 by origin — a scripted client must be able to
  // tell "you are not logged in" from "your origin is refused".
  app.use("*", createOriginMiddleware(auth.allowedOrigins, config.dashboardPort));
  // LAST of the three, and on the TOP-LEVEL app: it decides ROLE, so it must
  // run after identity exists (or every request is 403 before it can be 401)
  // and after the origin check (or a cross-origin side effect is judged by role
  // rather than refused). Mounting it inside `createDashboardRoutes` would
  // leave the `/chat` sub-app — the second `app.route` below — uncovered.
  // The wiki read slice's GET paths join the user zone only when that slice is
  // the whole wiki surface served (the nais profile).
  app.use("*", createZoneMiddleware(auth, { wikiReadSlice: servesWikiReadSliceOnly(config.profile ?? resolveServingProfile()) }));
} else {
  // No session to ride, but any page the user visits can POST to
  // `localhost:3010` and spend model turns or write state. The `off` shape
  // admits the unpinned Chrome extensions and the dashboard's own pages
  // (loopback, a plain-http LAN address via `Host`, an https proxy via
  // `Sec-Fetch-Site`) unconfigured.
  app.use("*", createOriginMiddleware(auth.allowedOrigins, config.dashboardPort, "off"));
}
app.route("/", dashboard);

// Always mount chat routes — uses ALL bots (not just those with platform tokens)
const chat = await import("./chat/index.ts");
const chatRoutes = chat.createChatRoutes(allBotConfigs, config);
app.route("/chat", chatRoutes);
// Redirect old /simulator paths for bookmarks/compat
app.all("/simulator/*", (c) => c.redirect(c.req.path.replace("/simulator", "/chat"), 301));
app.all("/simulator", (c) => c.redirect("/chat", 301));

// Start server — with WebSocket support for chat
// Built once at boot, like the Hono middlewares. With auth off it resolves no
// identity but still applies the `off` origin rule, as the HTTP guard does.
const authorizeWsUpgrade = createWsUpgradeAuthorizer(auth, config.dashboardPort, introspector);

const server = Bun.serve<import("./chat/index.ts").ChatWsData>({
  port: config.dashboardPort,
  // Bind loopback-only by default — with MUNINN_AUTH=off (the default) the
  // dashboard + chat expose MCP tools, logs, traces and full CRUD with no auth,
  // so they must not be reachable from the LAN.
  // Set DASHBOARD_HOST=0.0.0.0 to deliberately expose it (e.g. trusted home net).
  // `||` (not `??`) so a blank `DASHBOARD_HOST=` in .env or docker-compose
  // shorthand also falls through to the safe loopback default — empty-string
  // hostname is undocumented in Bun and a future release could treat it as
  // "bind everywhere", silently re-opening the very hole this default closes.
  hostname: process.env.DASHBOARD_HOST || "127.0.0.1",
  idleTimeout: 255, // max value, needed for SSE connections
  // `async` for the upgrade branch below, which must await introspection before
  // deciding. Measured on Bun 1.3.14 (`src/auth/ws-upgrade.test.ts`, acceptance
  // 13): `server.upgrade` still returns `true` after an `await` inside `fetch`,
  // and the socket delivers frames — the bundled Bun docs and types show only
  // the synchronous form and say nothing either way, and this plan does not
  // build on "very likely".
  async fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === "/chat/ws" || url.pathname === "/simulator/ws") {
      // The one surface no Hono middleware can see: this runs before
      // `app.fetch`. Identity AND origin are decided here, by the same two
      // functions the HTTP path uses.
      const decision = await authorizeWsUpgrade(req, server.requestIP(req)?.address);
      if (!decision.ok) return decision.response;
      // `wsDataFor` rather than a literal: see its doc comment — a slip there is
      // an unfiltered socket that typechecks.
      const upgraded = server.upgrade(req, { data: chat.wsDataFor(decision) });
      if (upgraded) return undefined;
      return new Response("WebSocket upgrade failed", { status: 500 });
    }
    // `server` is passed as Hono's env so `hono/bun`'s getConnInfo can read the
    // peer address — which is what the auth middleware's loopback bypass turns
    // on. Without it that bypass is inert and a wrong secret is a lockout.
    return app.fetch(req, server);
  },
  websocket: chat.chatWebSocket,
});
markServing();

log.info("Dashboard: http://localhost:{port}", { port: server.port });
activityLog.push("system", `Dashboard running on http://localhost:${server.port}`);

// An authenticating mode is invisible from the outside until a request is
// refused, and its two LIMITS are invisible entirely — so both are said once, at
// boot, rather than left for the mode's presence to imply a boundary it does not
// have yet.
if (isAuthenticatingMode(auth.mode)) {
  log.info(
    "MUNINN_AUTH={mode} — HTTP requests and the /chat/ws upgrade require a credential. Resource guards, " +
    "the socket's owner filter and the ZONE model are all in place: role `user` reaches /chat and the " +
    "routes that page calls, and every other route — /traces, /models, /plans, /agents, /logs, " +
    "/api/prompts/:traceId, the unfiltered collection reads — answers 403. GET / redirects a `user` to " +
    "/chat (/wiki under MUNINN_PROFILE=nais). Only /api/live and /api/ready are reachable with no credential.",
    { mode: auth.mode },
  );
  // ⚠️ The next two lines are about the PINNED identity and the LOOPBACK
  // BYPASS, and both are `local`-mode mechanisms. In `entra` there is no pinned
  // identity for the bypass to hand out (`config.local` is null, so
  // `resolveRequestIdentity` cannot take that branch at all) and
  // MUNINN_LOCAL_ROLE is not even parsed — so printing them there described a
  // mechanism the running process does not have, at the one moment an operator
  // reads the log to learn what it does.
  if (auth.local) {
    log.info(
      "MUNINN_AUTH={mode}, MUNINN_LOCAL_ROLE={localRole} — a `local` identity resolves to that role ONLY " +
      "when its identity came from a credential channel. A DIRECT-LOOPBACK request with no credential is " +
      "always role `user`, and a BROWSER running on this host stays `user` even with MUNINN_LOCAL_ROLE=admin: " +
      "the login redirect strips the token, so the browser's cookie-only request takes the loopback bypass " +
      "(the identity is filled before the cookie is read) and never reaches the cookie branch. So a browser " +
      "on the host cannot reach the operator surface at all. Two ways in: front muninn with an HTTP proxy that " +
      "stamps x-forwarded-* (removing the bypass, so the session cookie is honoured and the browser gets " +
      "admin), or use `curl -H \"x-muninn-token: <secret>\"` from the host.",
      { mode: auth.mode, localRole: auth.localRole },
    );
    log.info(
      "MUNINN_AUTH={mode} — the loopback bypass trusts the PEER ADDRESS, so it is only sound behind an HTTP " +
      "proxy that stamps forwarding headers (e.g. `tailscale serve` in HTTP mode). An L4 forward — " +
      "`tailscale serve --tcp`, an nginx `stream` block, `ssh -L`, `socat`, `kubectl port-forward` — or a bare " +
      "`proxy_pass` with no `proxy_set_header` adds no headers, and every client through one is granted the " +
      "pinned identity with NO credential — at role `user`, which is why the bypass is not promotable. " +
      "See src/auth/CLAUDE.md.",
      { mode: auth.mode },
    );
  }
  if (auth.entra) {
    log.info(
      "MUNINN_AUTH=entra — every credential is an Entra access token on `Authorization: Bearer`, " +
      "introspected against {endpoint} (tenant {tenant}). There is NO loopback bypass and no pinned " +
      "identity: a request without a valid Bearer token is 401 wherever it comes from, this host " +
      "included. muninn mints no session cookie — wonderwall owns the session — and MUNINN_LOCAL_ROLE is " +
      "not read: role comes from MUNINN_ADMIN_IDENTS, matched against each token's own NAVident/oid. " +
      "A credential muninn cannot INTROSPECT (Texas unreachable, non-200, unparseable body) is answered " +
      "503, not 401, so clients retry instead of reloading through the sidecar.",
      { endpoint: auth.entra.introspectionEndpoint, tenant: auth.entra.tenant },
    );
  }
  activityLog.push(
    "system",
    auth.local ? `Auth mode: ${auth.mode} (local role: ${auth.localRole})` : `Auth mode: ${auth.mode}`,
  );
}

// The SERVING profile, same rule as the wiki-readonly line below: env-only,
// invisible from the outside, and every symptom it causes (a 404 on /wiki, a
// missing nav link, a typed Haiku refusal) reads as a bug until you know which
// profile is running. Announced only when it is not `default`.
if (config.profile === "nais") {
  log.info(
    "MUNINN_PROFILE=nais — serving profile: {dropped} route groups are NOT REGISTERED ({groups}), so they answer 404 " +
    "with no handler; the nav omits their links; the inbound-message preview log line drops to debug; and the HAIKU " +
    "spawns (spawnHaiku — the Haiku router's CLI fallback, plus the watchers, which call it directly) refuse with " +
    "HaikuCliUnavailableError (the image is built WITH_CLI=false). NOT covered: the claude-cli CHAT connector and the " +
    "executeOneShot family, which spawn the CLI on their own path — every bot on this deployment must be pinned to a " +
    "non-CLI connector. /chat, the DB/huginn-bound operator routes and both health paths are unchanged, and the wiki " +
    "READ slice (wiki-read: /wiki, the page listing, page, provenance, explainer HTML and graph reads) stays registered.",
    { dropped: NAIS_DROPPED_ROUTE_GROUPS.length, groups: NAIS_DROPPED_ROUTE_GROUPS.join(", ") },
  );
}

// The instance profile is env-only and otherwise invisible until two instances
// write one wiki, so the non-owner says so at boot. Announced only when ON: a
// line on every start of the write owner is noise, and the whole question here is
// "which machine am I looking at?".
if (isWikiReadonly()) {
  log.info(
    "{env}=1 — this instance is NOT the wiki write owner: programmatic wiki page writes are refused (git commits are still allowed). Profile is visible on /models.",
    { env: WIKI_READONLY_ENV },
  );
  activityLog.push("system", `Wiki-readonly instance (${WIKI_READONLY_ENV}=1) — no wiki page writes`);
}

// Start real Telegram/Slack bots + scheduler
for (const botConfig of botConfigs) {
  // Start Telegram if token is available
  if (botConfig.telegramBotToken) {
    const bot = createBot(config, botConfig);
    telegramBotMap.set(botConfig.name, bot);

    activityLog.push("system", `Starting ${botConfig.name} Telegram bot...`);

    bot.start({
      // grammy omits message_reaction from the default allowed_updates, so it must
      // be listed explicitly for reaction-based feedback to be delivered. Listing
      // allowed_updates opts out of the default, so "message" (commands + text +
      // voice) is enumerated too.
      allowed_updates: ["message", "message_reaction"],
      onStart: (botInfo) => {
        activityLog.push("system", `${botConfig.name} Telegram connected as @${botInfo.username}`);
        log.info("{botName} Telegram is live — bot: @{botUsername}, dashboard: http://localhost:{port}", { botName: botConfig.name, botUsername: botInfo.username, port: server.port });
      },
    }).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      log.error("{botName} Telegram failed to start: {error} — check TELEGRAM_BOT_TOKEN_{env}", { botName: botConfig.name, error: msg, env: botConfig.name.toUpperCase() });
      activityLog.push("error", `${botConfig.name} Telegram failed: ${msg} — is the bot token valid?`);
      telegramBotMap.delete(botConfig.name);
    });
  }

  // Start Slack if tokens are available
  if (botConfig.slackBotToken && botConfig.slackAppToken) {
    activityLog.push("system", `Starting ${botConfig.name} Slack app...`);

    startSlackApp(config, botConfig, (reason, turnedOff) => {
      if (turnedOff) {
        log.warn("The Slack account is turned off at Slack (account_inactive); the app connects if it is turned on again", { botName: botConfig.name });
        activityLog.push("system", `${botConfig.name} Slack account is turned off at Slack`);
        return;
      }
      log.error("Slack app is not connected, still trying: {error}", { botName: botConfig.name, error: reason });
      activityLog.push("error", `${botConfig.name} Slack app is not connected, still trying: ${reason}`);
    })
      .then((app) => {
        registerSlackApp(botConfig.name, app);
        activityLog.push("system", `${botConfig.name} Slack app connected`);
      })
      .catch((err) => log.error("The Slack start ended without an app: {error}", { botName: botConfig.name, error: err.message }));
  }
}

// One self-check after boot (`SELF_CHECK_AT_BOOT`, on for nais): arms a timer
// and returns, so it delays neither boot nor `/api/ready`.
const cancelBootSelfCheck = startBootSelfCheck(config);

// Start per-bot schedulers after bots are connected (10s delay for stability)
// Scheduler uses Telegram API — only start for bots with Telegram tokens
// This timer is armed on every boot and is the last boot step: a throw in it
// exits 1 so the supervisor restarts muninn, rather than leaving it up with no
// scheduler. Boot is complete at its end, the only `markBooted()` (pinned by
// `src/startup/uncaught-backstop.test.ts`).
setTimeout(() => {
  for (const botCfg of botConfigs) {
    if (!botCfg.telegramBotToken) continue;

    const telegramBot = telegramBotMap.get(botCfg.name);
    if (telegramBot) {
      startScheduler(telegramBot.api, config, botCfg);
    }
  }
  // From here an uncaught throw is logged and survived.
  uncaughtBackstop.markBooted();
}, 10_000);

// Graceful shutdown
async function shutdown() {
  log.info("Shutting down...");
  // Before the kill below, so that the next video in line starts no new reader.
  stopSlideTextReader?.();
  // Media children run in their own process groups, out of reach of the
  // terminal's Ctrl-C: kill them before the waits below.
  killLiveProcessGroups();
  const selfCheckStopped = stopSelfCheck();
  stopScheduler();
  stopStaleHandoffSweep();
  cancelBootSelfCheck();
  stopDiscussTurnSweep();
  // Not awaited: a check may need two minutes, and an answer without one reads «not checked».
  sourceCheckQueue.stop();
  const answerRetentionStopped = stopAnswerRetentionSweep();
  const retentionCleanupStopped = stopRetentionCleanup();
  const staleConfirmStopped = stopStaleConfirmLoop();
  const workMapStopped = stopWorkMapLoop();
  const statusSweepStopped = stopStatusSweepLoop();
  const summaryPointsStopped = stopSummaryPointsJob();
  await wikiBucketMirrors?.stop();
  await waitForPendingTicks(SHUTDOWN_TICK_WAIT_MS);
  // Let in-flight memory/goal/schedule extractions finish their DB writes
  // before the pool closes below — otherwise their writes race closeDb().
  await waitForPendingExtractions(10_000);
  // A sweep in flight finishes its DB writes before the pool closes below.
  await answerRetentionStopped;
  await retentionCleanupStopped;
  await staleConfirmStopped;
  await workMapStopped;
  await statusSweepStopped;
  await summaryPointsStopped;
  await selfCheckStopped;

  for (const bot of telegramBotMap.values()) {
    bot.stop();
  }

  for (const app of getAllSlackApps()) {
    await app.stop().catch(() => {});
  }

  server.stop();
  await hivemindManager.stop();
  await researchMcpServer.stop();
  await serenaManager.stopAll();
  await disconnectAllMcp();
  // Bounded: a statement still blocked on a lock is terminated, not awaited.
  await closeDb({ timeoutSeconds: 5 });
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
