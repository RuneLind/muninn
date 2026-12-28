/**
 * The self-check: does what this instance depends on answer right now?
 * `GET /api/self-check` (admin by the zone model's default deny) runs it on
 * demand, and `startBootSelfCheck` once after boot. `/api/ready` stays a
 * `SELECT 1`: a model outage must not take the pod out of rotation.
 *
 * Three rules:
 * - It spends model calls, so one run is shared by every request that arrives
 *   while it runs, and its result is reused for {@link SELF_CHECK_REUSE_MS}.
 * - Items run at once, each under its own deadline, so the answer takes at most
 *   the longest one. The deadline and muninn's stop abort the item's signal,
 *   which ends its work. An item whose earlier work is alive all the same is
 *   not checked again until that has ended; the others are.
 * - An error's text can carry a project id or a provider body: the answer gets
 *   a sentence from {@link failureSentence}, the log gets the error. On `nais`
 *   a model call's error has already lost the provider's text
 *   (`withoutProviderText`, `loggedErrorBody`) and keeps its status and codes.
 */
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { askOnce, NoAnswerError, TokenRefusedError } from "../ai/connectors/openai-compat-check.ts";
import { asksAgain } from "../ai/connectors/openai-compat-retry.ts";
import { loadToolsForCheck } from "../ai/connectors/openai-compat-tools.ts";
import { executeOneShot } from "../ai/one-shot.ts";
import { callHaikuWithFallback, HaikuCliUnavailableError, resolveBackend, type HaikuBackend } from "../ai/haiku-direct.ts";
import { resolveVertexHaikuTarget } from "../ai/haiku-vertex.ts";
import { loadMcpConfig } from "../ai/mcp-tool-caller.ts";
import { describeFailure } from "../ai/failure.ts";
import { fetchKnowledgeApi } from "../ai/knowledge-api-client.ts";
import { pingMcpServer } from "../ai/mcp-status.ts";
import { __resetMcpShortLivedForTest, stopMcpShortLived } from "../ai/mcp-short-lived.ts";
import { discoverAllBots, type BotConfig } from "../bots/config.ts";
import { resolveServingProfile, type Config } from "../config.ts";
import { getDb } from "../db/client.ts";
import { isMigrationFilename } from "../../db/migrate.ts";
import { getLog } from "../logging.ts";
import { DEFAULT_MODEL } from "../scheduler/executor.ts";
import { allEnded, untilAborted } from "../utils/abort.ts";
import { bucketMirrorStatuses, type BucketMirrorStatus } from "../wiki/bucket-mirror-status.ts";
import { findWikiByRoot, getWikiRegistry } from "../wiki/registry-memo.ts";
import { bootRecord } from "../wiki/step-checks/boot-record.ts";

const log = getLog("dashboard", "self-check");

/** How long a finished result answers new requests: at most one run a minute. */
export const SELF_CHECK_REUSE_MS = 60_000;
/** After boot, so a wiki mirror's first poll has had time to finish. */
const BOOT_DELAY_MS = 20_000;
/** A mirror that says `ok` but last succeeded longer ago than this, or three polls, has stopped. */
const MIRROR_STALE_MS = 15 * 60_000;

/** At most this much, or a tenth, of a model item's time is kept for ending its
 *  call: a Claude process gets 2 s between SIGTERM and SIGKILL. */
const STOP_MARGIN_MS = 2_000;
const callMs = (itemMs: number) => itemMs - Math.min(STOP_MARGIN_MS, itemMs / 10);
/** How long a stop waits for the work it ended. */
const STOP_WAIT_MS = 5_000;

const PROMPT = "Reply with the single word OK.";
/** The helper call's. A ceiling, not the spend: a thinking model answers nothing when its thinking fills a small one. */
const MAX_TOKENS = 2048;

export type SelfCheckStatus = "ok" | "failed" | "skipped";
export type SelfCheckKind = "bots" | "chat-model" | "helper-model" | "mcp-server" | "wiki-mirror" | "migrations" | "ref";

interface Outcome {
  status: SelfCheckStatus;
  /** One short sentence, never an error's own text. */
  detail: string;
  /** The model id asked, as configured. */
  model?: string;
  /** The bots a shared item covers. */
  bots?: string[];
  lastSuccessAt?: number | null;
  ageMs?: number | null;
  applied?: string | null;
  shipped?: string | null;
}

export interface SelfCheckItem extends Outcome {
  kind: SelfCheckKind;
  name: string;
  durationMs: number;
}

export interface SelfCheckResult {
  /** No item failed. A skipped item does not count against it. */
  ok: boolean;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  /** The release tag or commit this process runs, or null when it does not know. */
  ref: string | null;
  items: SelfCheckItem[];
}

interface Check {
  kind: SelfCheckKind;
  name: string;
  timeoutMs: number;
  /** On the item whatever the outcome, a thrown error included. */
  about?: Pick<Outcome, "model" | "bots">;
  /** What the check did not cover, added to the item's sentence whatever the outcome. */
  note?: string;
  run: (timeoutMs: number, signal: AbortSignal) => Promise<Outcome>;
}

interface Limits {
  modelMs: number;
  mcpMs: number;
  /** After a server has listed its tools: what the service behind it gets to answer, as in the dashboard's status panel. */
  collectionsMs: number;
  localMs: number;
  reuseMs: number;
}
const DEFAULT_LIMITS: Limits = { modelMs: 30_000, mcpMs: 10_000, collectionsMs: 15_000, localMs: 5_000, reuseMs: SELF_CHECK_REUSE_MS };
let limits = DEFAULT_LIMITS;

let running: Promise<SelfCheckResult> | null = null;
let last: SelfCheckResult | null = null;
/** Aborted by {@link stopSelfCheck}. */
let stop = new AbortController();
/** By item, its work that has not ended: some of it goes on after the item was answered. */
let alive = new Map<string, Promise<void>>();

/** Test-only: shorter limits (null restores them), and no running or kept result. */
export function __resetSelfCheckForTest(override: Partial<Limits> | null = null): void {
  limits = { ...DEFAULT_LIMITS, ...override };
  running = null;
  last = null;
  stop = new AbortController();
  alive = new Map();
  __resetMcpShortLivedForTest();
}

const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`;
const ok = (detail: string, rest: Partial<Outcome> = {}): Outcome => ({ status: "ok", detail, ...rest });
const failed = (detail: string, rest: Partial<Outcome> = {}): Outcome => ({ status: "failed", detail, ...rest });
const skipped = (detail: string, rest: Partial<Outcome> = {}): Outcome => ({ status: "skipped", detail, ...rest });

class DeadlineError extends Error {}
class StoppedError extends Error {}
/** The server answers and what it depends on does not. The message is the item's sentence, the cause what the log gets. */
class ServiceBehindError extends Error {}

/** The error and its causes, outermost first. */
function causeChain(err: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let e = err; e != null && chain.length < 5 && !chain.includes(e); e = (e as { cause?: unknown }).cause) chain.push(e);
  return chain;
}

/** What the log gets: every message in the chain. */
const fullError = (err: unknown): string =>
  causeChain(err).map((e) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e))).join(" <- ");

/** `OpenAiCompatHttpError` and the Anthropic SDK carry `status`, the MCP SDK's HTTP error `code`. */
function httpStatus(err: unknown): number | null {
  for (const e of causeChain(err)) {
    const { status, code } = e as { status?: unknown; code?: unknown };
    for (const n of [status, code]) if (typeof n === "number" && n >= 400 && n < 600) return n;
  }
  return null;
}

/** The sentence a client may read: fixed text plus at most an HTTP status and a time. */
export function failureSentence(kind: SelfCheckKind, err: unknown, timeoutMs: number): string {
  if (err instanceof NoAnswerError || err instanceof ServiceBehindError || err instanceof StoppedError) return err.message;
  if (err instanceof DeadlineError) return `No answer within ${seconds(timeoutMs)}.`;
  const status = httpStatus(err);
  if (status === 401 || status === 403) return `The service refused the credential or the caller (HTTP ${status}).`;
  if (status === 404 && kind !== "mcp-server") return "The service does not offer this model at this endpoint or region (HTTP 404).";
  if (status === 429) return "The service is refusing calls over a rate or quota limit (HTTP 429).";
  if (status !== null) return `The service answered HTTP ${status}.`;
  if (err instanceof HaikuCliUnavailableError && err.cause === undefined) return "No helper backend that can run here is configured.";
  // A model call without a status: what the turns' own classifier reads out of it.
  const failures = kind === "chat-model" || kind === "helper-model" ? causeChain(err).map(describeFailure) : [];
  if (failures.some((f) => f.noMessage)) return "The service answered HTTP 200, with something else than an answer.";
  const said = failures.find((f) => f.kind !== "other")?.kind;
  if (said === "login") return "The service refused the credential or the caller.";
  if (said === "limit" || said === "busy") return "The service is refusing calls over a rate or quota limit.";
  const text = fullError(err);
  if (/timed out|time-?out|share of the deadline/i.test(text)) return "No answer before the time limit.";
  if (/ECONNREFUSED|ConnectionRefused|Unable to connect|ENOTFOUND|fetch failed/i.test(text)) return "Could not connect to the service.";
  return "The check failed; the log has the error.";
}

// ── The checks ───────────────────────────────────────────────────────────────

/** A model id as configured; a full resource name is cut to its last part, since it names the project. */
const shownModel = (model: string) => (model.includes("projects/") ? model.split("/").at(-1)! : model);

/**
 * On `openai-compat`, the first request of a chat turn with the bot's persona,
 * tools and token limit, sent once. The tools load in time of their own, so a slow
 * tool server is not taken for a slow model. The other connectors run their own
 * loop, so they get one tool-less turn, and the item says so.
 */
function chatModelCheck(config: Config, bot: BotConfig): Check {
  const ownRequest = bot.connector === "openai-compat";
  const { mcpMs, modelMs } = limits;
  const check: Check = {
    kind: "chat-model", name: bot.name, timeoutMs: ownRequest ? mcpMs + modelMs : modelMs, about: { model: shownModel(bot.model ?? config.claudeModel) },
    run: async (timeoutMs, signal) => {
      if (!ownRequest) {
        check.note = "Not tested with this connector: the bot's tools and system prompt.";
        const result = await executeOneShot(PROMPT, config, bot, { toolSurface: "none", timeoutMs: callMs(timeoutMs), signal });
        return result.result.trim() ? ok("The model answered.") : failed("The model answered with no text.");
      }
      const tools = await loadToolsForCheck(bot, mcpMs, signal);
      if (!tools) check.note = "Tools were not sent: the bot's .mcp.json cannot be read.";
      else if (tools.failedServers.length > 0) check.note = `Tools were not sent: ${tools.failedServers.join(", ")} could not be reached.`;
      const offered = tools ?? { openaiTools: [], toolServerMap: new Map(), failedServers: [] };
      return ok(await askOnce(PROMPT, config, bot, bot.persona, offered, modelMs, signal).catch((err) => {
        const again = err instanceof TokenRefusedError ? "with a new token" : asksAgain(err) && "after this failure";
        if (again) check.note = [`This was one try; a chat turn tries again ${again}.`, check.note].filter(Boolean).join(" ");
        throw err;
      }));
    },
  };
  return check;
}

function helperModelId(backend: HaikuBackend): string | undefined {
  if (backend === "copilot") return undefined;
  if (backend !== "vertex") return DEFAULT_MODEL;
  const target = resolveVertexHaikuTarget();
  return target.ok ? shownModel(target.target.model) : undefined;
}

/** One call per helper backend in use, not per bot: the bots on one backend share its model and credential. */
function helperModelChecks(bots: readonly BotConfig[]): Check[] {
  const byBackend = new Map<HaikuBackend, BotConfig[]>();
  for (const bot of bots) {
    const backend = resolveBackend(bot);
    byBackend.set(backend, [...(byBackend.get(backend) ?? []), bot]);
  }
  return [...byBackend].map(([backend, users]) => ({
    kind: "helper-model" as const, name: backend, timeoutMs: limits.modelMs,
    about: { model: helperModelId(backend), bots: users.map((b) => b.name).sort() },
    run: async (itemMs, signal) => {
      const timeoutMs = callMs(itemMs);
      const bot = users[0]!;
      const result = await callHaikuWithFallback(PROMPT, {
        source: "self-check", botName: bot.name, connector: bot.connector, haikuBackend: bot.haikuBackend,
        maxTokens: MAX_TOKENS, timeoutMs, deadlineAt: Date.now() + timeoutMs, backendMayUseAll: true, signal,
      });
      // The router hides a dead backend behind the Claude CLI where there is one.
      return (result.backend ?? "cli") === backend
        ? ok("The model answered.")
        : failed(`The ${backend} backend did not answer; helper calls fall back to the Claude CLI.`);
    },
  }));
}

async function mcpChecks(config: Config, bot: BotConfig): Promise<Check[]> {
  const check = (name: string, run: Check["run"]): Check =>
    ({ kind: "mcp-server", name: `${bot.name}/${name}`, timeoutMs: limits.mcpMs + limits.collectionsMs, run });
  if (!existsSync(join(bot.dir, ".mcp.json"))) return [check("-", async () => skipped("The bot has no MCP servers."))];
  const mcpConfig = await loadMcpConfig(bot.dir);
  if (!mcpConfig) return [check("-", async () => failed("The bot's .mcp.json cannot be read."))];
  const servers = Object.entries(mcpConfig.mcpServers ?? {});
  if (servers.length === 0) return [check("-", async () => skipped("The bot has no MCP servers."))];
  return servers.map(([name, entry]) => check(name, async (_ms, signal) => {
    const { tools, collectionsError } = await pingMcpServer(entry, bot.dir, limits.mcpMs, bot.connector, limits.collectionsMs, signal);
    if (tools.length === 0) return failed("Connected, but the server lists no tools.");
    if (collectionsError) throw new ServiceBehindError("Connected, but the server cannot list its collections.", { cause: collectionsError });
    // Muninn's own research server has no `list_collections`: ask the service it searches.
    if (tools.includes("research_knowledge")) {
      await fetchKnowledgeApi(config.knowledgeApiUrl, "/api/collections", { timeoutMs: limits.collectionsMs, signal }).catch((cause) => {
        throw new ServiceBehindError("Connected, but the knowledge service behind it does not answer.", { cause });
      });
    }
    return ok(`Connected; ${tools.length} tools.`);
  }));
}

/** @param intervalMs the mirrors' poll interval. */
export function mirrorOutcome(status: BucketMirrorStatus, intervalMs: number, now: number): Outcome {
  const { lastSuccessAt, health } = status;
  const ageMs = lastSuccessAt === null ? null : Math.max(0, now - lastSuccessAt);
  const rest = { lastSuccessAt, ageMs };
  const age = ageMs === null ? "it has never been complete" : `last complete ${seconds(ageMs)} ago`;
  if (health === "starting") return skipped("The first copy is not finished yet.", rest);
  if (health === "refused") return failed(`The mirror stopped and will not update; ${age}.`, rest);
  if (health === "failing") return failed(`The last ${status.consecutiveFailures} polls failed; ${age}.`, rest);
  if (health === "degraded") return failed(`The last poll did not bring every file in (${status.failedObjects} failed); ${age}.`, rest);
  if (ageMs === null || ageMs > Math.max(MIRROR_STALE_MS, 3 * intervalMs)) return failed(`The mirror has stopped polling; ${age}.`, rest);
  return ok(`Up to date; ${age}.`, rest);
}

function mirrorChecks(config: Config): Check[] {
  const check = (name: string, run: () => Outcome): Check =>
    ({ kind: "wiki-mirror", name, timeoutMs: limits.localMs, run: async () => run() });
  const cfg = config.wikiBucketMirrors;
  const configured = cfg ? cfg.mirrors.length + cfg.refused.length : 0;
  const mirrors = bucketMirrorStatuses();
  let wikis: ReturnType<typeof getWikiRegistry> = [];
  try {
    if (mirrors.length > 0) wikis = getWikiRegistry();
  } catch {
    // The names fall back to a number below.
  }
  const checks = mirrors.map(({ root, status }, i) =>
    check(findWikiByRoot(wikis, root)?.name ?? `mirror ${i + 1}`, () => mirrorOutcome(status, cfg?.intervalMs ?? 0, Date.now())));
  if (configured > mirrors.length) {
    checks.push(check("not started", () => failed(`${configured - mirrors.length} of ${configured} configured mirrors did not start.`)));
  } else if (checks.length === 0) {
    checks.push(check("-", () => skipped("No wiki mirror is configured.")));
  }
  return checks;
}

/** The ledger against the migration files in this image. */
export function migrationOutcome(applied: readonly string[], shipped: readonly string[]): Outcome {
  const have = new Set(applied);
  const pending = shipped.filter((v) => !have.has(v));
  const newest = { applied: [...applied].sort().at(-1) ?? null, shipped: [...shipped].sort().at(-1) ?? null };
  if (shipped.length === 0) return failed("This image has no migration files.", newest);
  if (pending.length > 0) return failed(`Not applied: ${pending.length} of this image's ${shipped.length} migrations, first ${pending[0]}.`, newest);
  if (newest.applied! > newest.shipped!) return ok("Every migration is applied; the database is newer than this image.", newest);
  return ok("Every migration in this image is applied.", newest);
}

const MIGRATIONS_DIR = join(import.meta.dir, "../../db/migrations");

async function checkMigrations(): Promise<Outcome> {
  const [rows, files] = await Promise.all([getDb()`SELECT version FROM schema_migrations`, readdir(MIGRATIONS_DIR)]);
  return migrationOutcome(rows.map((r) => String(r.version)), files.filter(isMigrationFilename).map((f) => f.slice(0, 3)).sort());
}

/** nais sets `NAIS_APP_IMAGE` to the image with its tag. Only the tag: the registry path names a project. */
export function imageTag(image: string | undefined): string | null {
  const name = (image ?? "").trim().split("/").at(-1)!.split("@")[0]!;
  return /:(\w[\w.-]{0,127})$/.exec(name)?.[1] ?? null;
}

async function runningRef(): Promise<string | null> {
  const tag = imageTag(process.env.NAIS_APP_IMAGE);
  if (tag) return tag;
  const record = await bootRecord();
  return record.known ? record.commit : null;
}

async function buildChecks(config: Config): Promise<Check[]> {
  let bots: BotConfig[] = [];
  let botsCheck: Check | null = null;
  const check = (run: Check["run"]): Check => ({ kind: "bots", name: "discovery", timeoutMs: limits.localMs, run });
  try {
    // Every bot with a folder, as /chat serves them: a pod's bots have no
    // platform token, so `discoverActiveBots` would leave nothing to check.
    bots = discoverAllBots();
    if (bots.length === 0) botsCheck = check(async () => failed("No bots were found."));
  } catch (err) {
    botsCheck = check(async () => { throw err; });
  }
  return [
    ...(botsCheck ? [botsCheck] : []),
    ...bots.map((bot) => chatModelCheck(config, bot)),
    ...helperModelChecks(bots),
    ...(await Promise.all(bots.map((bot) => mcpChecks(config, bot)))).flat(),
    ...mirrorChecks(config),
    { kind: "migrations", name: "database", timeoutMs: limits.localMs, run: checkMigrations },
  ];
}

// ── The run ──────────────────────────────────────────────────────────────────

async function runCheck(check: Check, errors: Record<string, string>): Promise<SelfCheckItem> {
  const key = `${check.kind} ${check.name}`;
  if (alive.has(key)) {
    return { kind: check.kind, name: check.name, ...check.about, ...failed("Not checked again: a call from an earlier check has not ended."), durationMs: 0 };
  }
  const start = performance.now();
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new DeadlineError(`no answer within ${check.timeoutMs} ms`)), check.timeoutMs);
  const signal = AbortSignal.any([stop.signal, deadline.signal]);
  let outcome: Outcome;
  try {
    signal.throwIfAborted();
    const work = check.run(check.timeoutMs, signal);
    const from = alive; // a test's reset starts a new map
    from.set(key, work.then(() => {}, () => {}).then(() => allEnded(signal)).then(() => void from.delete(key)));
    outcome = await untilAborted(work, signal);
  } catch (err) {
    outcome = failed(failureSentence(check.kind, err, check.timeoutMs));
    errors[key] = fullError(err);
  } finally {
    clearTimeout(timer);
  }
  if (check.note) outcome.detail += ` ${check.note}`;
  return { kind: check.kind, name: check.name, ...check.about, ...outcome, durationMs: Math.round(performance.now() - start) };
}

/** Why a run happened, for its log line. */
export type SelfCheckTrigger = "boot" | "request";

async function run(config: Config, trigger: SelfCheckTrigger): Promise<SelfCheckResult> {
  const startedAt = Date.now();
  const start = performance.now();
  const errors: Record<string, string> = {};
  const checks = await buildChecks(config);
  const [items, ref] = await Promise.all([
    Promise.all(checks.map((c) => runCheck(c, errors))),
    untilAborted(runningRef(), AbortSignal.timeout(limits.localMs)).catch(() => null),
  ]);
  items.push({
    kind: "ref", name: "running ref", durationMs: 0,
    ...(ref ? ok(`Running ${ref}.`) : skipped("This instance does not know which ref it runs.")),
  });
  const result: SelfCheckResult = {
    ok: items.every((i) => i.status !== "failed"),
    startedAt, finishedAt: Date.now(), durationMs: Math.round(performance.now() - start), ref, items,
  };
  if (!stop.signal.aborted) logResult(result, trigger, errors); // what a shutdown cut off is no failure to report
  return result;
}

/** One line per run. The full errors are in its `errors` field: the log file and the nais console carry it. */
function logResult(result: SelfCheckResult, trigger: SelfCheckTrigger, errors: Record<string, string>): void {
  const of = (status: SelfCheckStatus) => result.items.filter((i) => i.status === status);
  const bad = of("failed");
  const counts = { trigger, okCount: of("ok").length, skippedCount: of("skipped").length, durationMs: result.durationMs, ref: result.ref };
  if (bad.length === 0) {
    log.info("Self-check ({trigger}): {okCount} ok, {skippedCount} skipped, none failed, in {durationMs}ms", counts);
    return;
  }
  log.error("Self-check ({trigger}): {failedCount} failed, {okCount} ok, {skippedCount} skipped: {failures}", {
    ...counts, failedCount: bad.length, errors,
    failures: bad.map((i) => `${i.kind} ${i.name}${i.model ? ` (${i.model})` : ""}: ${i.detail}`).join(" "),
  });
}

/** Run the check, join the run in progress, or reuse a result younger than {@link SELF_CHECK_REUSE_MS}. */
export function selfCheck(config: Config, trigger: SelfCheckTrigger = "request"): Promise<SelfCheckResult> {
  if (stop.signal.aborted) return Promise.reject(stop.signal.reason);
  if (running) return running;
  if (last && Date.now() - last.finishedAt < limits.reuseMs) return Promise.resolve(last);
  const current = run(config, trigger).then((result) => {
    if (running === current) last = result;
    return result;
  }).finally(() => {
    if (running === current) running = null;
  });
  running = current;
  return current;
}

/** For shutdown: no new run, and the work of a running one ends. Resolves when it has, or after {@link STOP_WAIT_MS}. */
export async function stopSelfCheck(): Promise<void> {
  stop.abort(new StoppedError("muninn is shutting down."));
  const closed = stopMcpShortLived();
  await Promise.race([Promise.all(alive.values()), Bun.sleep(STOP_WAIT_MS)]);
  await closed;
}

// ── After boot ───────────────────────────────────────────────────────────────

/** `SELF_CHECK_AT_BOOT`: 1/true, 0/false, or unset for the profile's default (on for `nais` only). */
export function selfCheckAtBoot(env: Record<string, string | undefined> = process.env, profile = resolveServingProfile(env)): { on: boolean; warning: string | null } {
  const raw = (env.SELF_CHECK_AT_BOOT ?? "").trim().toLowerCase();
  const byProfile = profile === "nais";
  if (raw === "1" || raw === "true") return { on: true, warning: null };
  if (raw === "0" || raw === "false") return { on: false, warning: null };
  return { on: byProfile, warning: raw === "" ? null : `SELF_CHECK_AT_BOOT="${raw}" is not 1, true, 0 or false; the profile's default applies (${byProfile ? "on" : "off"})` };
}

/** Arm the one check after boot. Returns at once and never throws; the returned function cancels it. */
export function startBootSelfCheck(config: Config, opts: { env?: Record<string, string | undefined>; delayMs?: number } = {}): () => void {
  const { on, warning } = selfCheckAtBoot(opts.env, config.profile);
  if (warning) log.warn("{line}", { line: warning });
  if (!on) return () => {};
  const timer = setTimeout(() => {
    selfCheck(config, "boot").catch((err) => {
      log.error("Self-check (boot) could not run: {error}", { error: fullError(err) });
    });
  }, opts.delayMs ?? BOOT_DELAY_MS);
  timer.unref();
  return () => clearTimeout(timer);
}
