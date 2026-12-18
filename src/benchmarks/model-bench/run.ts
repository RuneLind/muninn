/**
 * One benchmark round: every question of a question file, put to every arm
 * through `processMessage` in process, as the bot runs on muninn main.
 *
 * Before any question is sent it checks the bench folder against the env, the
 * Copilot login against the cleared one, every Copilot arm's id against
 * `listModels()`, and the Vertex endpoint. Each arm then gets one unscored
 * warm-up call, and each run a fresh user and thread with extraction skipped.
 * Output, all under `outDir` (outside every repo): `round.json`, `runs.jsonl`,
 * `report.md`, and the blind pair `blind-review.md` / `blind-key.md`.
 */

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { processMessage } from "../../core/message-processor.ts";
import { discoverAllBots, type BotConfig } from "../../bots/config.ts";
import { loadConfig, type Config } from "../../config.ts";
import { setupLogging } from "../../logging.ts";
import { ensureUser } from "../../db/users.ts";
import { createThread } from "../../db/threads.ts";
import { saveMessage } from "../../db/messages.ts";
import { closeDb, initDb } from "../../db/client.ts";
import { getCopilotClient } from "../../ai/connectors/copilot-sdk.ts";
import { assertVertexEndpointAllowed, isVertexEndpoint, vertexTokens } from "../../ai/vertex-access.ts";
import {
  armBotConfig, parseArmsFile, parseQuestionFile, refuseUnknownCopilotArms, runFailure, runPlan,
  type BenchArm, type BenchQuestion,
} from "./spec.ts";
import { checkBenchFolder, gitState, MAIN_BOT, REFUSED_BOT, refuseInsideRepo, type BenchSource } from "./bench-folder.ts";
import { CaptureTracer, SpanCapture, instrumentCopilotClient } from "./capture.ts";
import { armRows, armTable, measureRun, normaliseToolName, type RunMeasures, type ScoredRun } from "./measures.ts";
import { billedOutputTokens, startVertexProxy, wasCutOff, type ProxyRecord, type VertexProxy } from "./vertex-proxy.ts";
import { buildBlindFiles } from "./blind.ts";
import { buildTurn, finishAnswer } from "./turn.ts";
import type { JiraMarkdownFlag } from "../../jira/wire.ts";
import { runProc } from "../../utils/run-proc.ts";

const MUNINN_ROOT = resolve(import.meta.dir, "../../..");
/** Env names that, when set, authenticate the Copilot runtime ahead of the CLI login. */
export const COPILOT_TOKEN_ENV = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const;

export interface RoundOptions {
  benchDir: string;
  questionsPath: string;
  armsPath: string;
  outDir: string;
  /** The GitHub login cleared for this round; the run refuses any other. */
  copilotLogin?: string;
  /** The Vertex openapi base (`…/locations/<region>/endpoints/openapi`) the proxy forwards to. */
  vertexBaseUrl?: string;
  /** A muninn ref to state the distance from (prod's), e.g. 829da60d. */
  prodRef?: string;
  seed?: number;
  warmup?: boolean;
}

export interface RunRecord {
  arm: string;
  connector: string;
  model: string;
  questionId: string;
  kind: BenchQuestion["kind"];
  run: number;
  warmup: boolean;
  folder: string;
  dateDependent: boolean;
  startedAt: string;
  traceId: string | null;
  failed: boolean;
  failure?: string;
  reportedModels: string[];
  answer: string;
  totalMs: number;
  setupMs: number;
  modelMs: number;
  measures: RunMeasures | null;
  /** A Jira draft's constructs that would not paste cleanly into Jira. */
  markdownFlags?: JiraMarkdownFlag[];
  toolCalls: Array<{ name: string; input?: string; durationMs: number }>;
  cutOff: boolean;
  inputTokens: number;
  outputTokens: number;
  /** Copilot's output count may or may not include reasoning; Vertex's (from the proxy) does. */
  outputTokensIncludeReasoning: boolean | "unknown";
  costUsd: number | null;
  proxyRecords?: ProxyRecord[];
}

async function muninnDistance(prodRef: string | undefined): Promise<number | null> {
  if (!prodRef) return null;
  const r = await runProc(["git", "-C", MUNINN_ROOT, "rev-list", "--count", `${prodRef}..HEAD`], 15_000, "model-bench git", { processGroup: true });
  return r.exitCode === 0 ? Number(r.stdout.trim()) : null;
}

function findBenchBot(name: string): BotConfig {
  const bot = discoverAllBots().find((b) => b.name === name);
  if (!bot) throw new Error(`bench bot ${name} not found under MUNINN_BOTS_DIR=${process.env.MUNINN_BOTS_DIR}`);
  return bot;
}

export async function runRound(opts: RoundOptions): Promise<{ roundDir: string }> {
  const loaded = loadConfig();
  await setupLogging(loaded.logDir);
  // fagwiki_sok's output names the pages found; the trace keeps tool outputs only with this on.
  const config: Config = { ...loaded, tracingCaptureToolOutputs: true };

  const questions = parseQuestionFile(JSON.parse(readFileSync(opts.questionsPath, "utf8")), opts.questionsPath);
  const arms = parseArmsFile(JSON.parse(readFileSync(opts.armsPath, "utf8")), opts.armsPath);
  await refuseInsideRepo(opts.questionsPath);
  await refuseInsideRepo(opts.armsPath);
  await refuseInsideRepo(opts.outDir);
  const source: BenchSource = checkBenchFolder(opts.benchDir, process.env);

  process.env.MUNINN_BOTS_DIR = join(resolve(opts.benchDir), "bots");
  const mainBot = findBenchBot(MAIN_BOT);
  const refusedBot = findBenchBot(REFUSED_BOT);
  // An unknown Jira template stops the round here, before any question is sent.
  for (const q of questions) buildTurn(q, (q.folder === "main" ? mainBot : refusedBot).prompts);

  let current: SpanCapture | null = null;
  const copilotArms = arms.filter((a) => a.connector === "copilot-sdk");
  let copilot: { login: string; authType: string | undefined; tokenEnvSet: string[]; catalog: string[] } | null = null;
  if (copilotArms.length > 0) {
    if (!opts.copilotLogin) throw new Error("Copilot arms need --copilot-login: the GitHub login cleared for this round");
    const cl = await getCopilotClient();
    const auth = await cl.getAuthStatus();
    const tokenEnvSet = COPILOT_TOKEN_ENV.filter((n) => process.env[n]);
    if (!auth.isAuthenticated || auth.login !== opts.copilotLogin) {
      throw new Error(
        `Copilot is authenticated as ${auth.login ?? "(nobody)"} (${auth.authType ?? "unknown"}), not the cleared ${opts.copilotLogin}` +
          (tokenEnvSet.length ? `; ${tokenEnvSet.join(", ")} in the environment takes priority over the CLI login` : ""),
      );
    }
    const catalog = (await cl.listModels()).map((m) => m.id);
    refuseUnknownCopilotArms(arms, catalog);
    instrumentCopilotClient(cl, () => {
      if (current) current.sessionReady = performance.now();
    });
    copilot = { login: auth.login, authType: auth.authType, tokenEnvSet, catalog };
  }

  let proxy: VertexProxy | null = null;
  if (arms.some((a) => a.connector === "openai-compat")) {
    const base = opts.vertexBaseUrl;
    if (!base || !isVertexEndpoint(base)) throw new Error("openai-compat arms need --vertex-base-url, a Vertex …/endpoints/openapi URL");
    assertVertexEndpointAllowed(base, "model-bench");
    proxy = startVertexProxy({ upstreamBase: base, getToken: async () => (await vertexTokens.acquire()).token });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const roundDir = join(resolve(opts.outDir), `${stamp}-round`);
  mkdirSync(roundDir, { recursive: true });
  const seed = opts.seed ?? Math.floor(Math.random() * 2 ** 31);
  const muninn = await gitState(MUNINN_ROOT);
  const header = {
    startedAt: new Date().toISOString(),
    muninnCommit: muninn.commit,
    muninnDirty: muninn.dirty,
    prodRef: opts.prodRef ?? null,
    commitsAheadOfProd: await muninnDistance(opts.prodRef),
    profile: config.profile,
    benchSource: source,
    copilot,
    vertexBaseUrl: opts.vertexBaseUrl ?? null,
    arms,
    questions: questions.map(({ id, kind, runs, dateDependent, folder }) => ({ id, kind, runs, dateDependent, folder })),
    seed,
  };
  writeFileSync(join(roundDir, "round.json"), `${JSON.stringify(header, null, 2)}\n`);
  const jsonl = join(roundDir, "runs.jsonl");

  const records: RunRecord[] = [];
  initDb(config);
  try {
    for (const arm of arms) {
      const bots = {
        main: armBotConfig(mainBot, arm, { vertexProxyUrl: proxy?.url ?? null }),
        refused: armBotConfig(refusedBot, arm, { vertexProxyUrl: proxy?.url ?? null }),
      };
      for (const step of runPlan(questions, opts.warmup !== false)) {
        const capture = new SpanCapture();
        current = capture;
        const rec = await runOne({ arm, step, bot: bots[step.q.folder], config, capture, proxy, stagingRoot: source.wikiRoot });
        current = null;
        records.push(rec);
        appendFileSync(jsonl, `${JSON.stringify(rec)}\n`);
      }
    }
  } finally {
    await proxy?.stop();
    // A Tracer's last root update is chained on its insert and cannot be awaited;
    // closing at once ended the pool under it (measured: CONNECTION_ENDED).
    await Bun.sleep(1_000);
    await closeDb({ timeoutSeconds: 5 });
  }

  const scored: ScoredRun[] = records.filter((r) => !r.warmup).map((r) => ({
    arm: r.arm, questionId: r.questionId, dateDependent: r.dateDependent, failed: r.failed,
    totalMs: r.totalMs, setupMs: r.setupMs, modelMs: r.modelMs, measures: r.measures, cutOff: r.cutOff,
    inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd,
  }));
  writeFileSync(join(roundDir, "report.md"), reportMarkdown(header, armTable(armRows(scored)), records));

  const byId = new Map(questions.map((q) => [q.id, q]));
  const blind = buildBlindFiles(
    records.filter((r) => !r.warmup && r.run === 1).map((r) => ({
      questionId: r.questionId, questionText: byId.get(r.questionId)!.text, findings: byId.get(r.questionId)!.findings, arm: r.arm, answer: r.answer, failed: r.failed,
    })),
    seed,
  );
  writeFileSync(join(roundDir, "blind-review.md"), blind.review);
  writeFileSync(join(roundDir, "blind-key.md"), blind.key);
  return { roundDir };
}

async function runOne(args: {
  arm: BenchArm;
  step: { q: BenchQuestion; run: number; warmup: boolean };
  bot: BotConfig;
  config: Config;
  capture: SpanCapture;
  proxy: VertexProxy | null;
  stagingRoot: string;
}): Promise<RunRecord> {
  const { arm, step, bot, config, capture, proxy } = args;
  const tag = `${arm.id}/${step.q.id}/${step.warmup ? "warmup" : step.run}/${Date.now()}`;
  const userId = `modelbench-${arm.id}-${step.q.id}-${step.warmup ? "w" : step.run}-${Date.now()}`;
  await ensureUser({ id: userId, username: userId, platform: "web" });
  const thread = await createThread(userId, bot.name, "main");
  const tracer = new CaptureTracer(capture, "model_bench", { botName: bot.name, userId, username: userId, platform: "web" });
  const turn = buildTurn(step.q, bot.prompts);
  for (const m of turn.history) {
    await saveMessage({ userId, botName: bot.name, username: userId, role: m.role, content: m.content, platform: "web", threadId: thread.id });
  }
  proxy?.setTag(tag);

  const said: string[] = [];
  const usageModels: string[] = [];
  const startedAt = new Date().toISOString();
  let result: Awaited<ReturnType<typeof processMessage>>;
  try {
    result = await processMessage({
      text: turn.text,
      ...(turn.turnInstruction ? { turnInstruction: turn.turnInstruction } : {}),
      userId,
      username: userId,
      platform: "web",
      botConfig: bot,
      config,
      say: async (m) => void said.push(m),
      setStatus: async () => {},
      threadId: thread.id,
      onUsageProgress: (u) => {
        if (u.model && !usageModels.includes(u.model)) usageModels.push(u.model);
      },
      tracer,
      skipExtractions: true,
    });
    tracer.finish(result ? "ok" : "error");
  } catch (err) {
    tracer.error(err instanceof Error ? err : new Error(String(err)));
    result = undefined;
    said.push(err instanceof Error ? err.message : String(err));
  }

  const proxyRecords = proxy ? await proxy.recordsFor(tag) : [];
  const reportedModels = arm.connector === "openai-compat" ? [...new Set(proxyRecords.flatMap((r) => r.models))] : usageModels;
  const { answer, markdownFlags } = finishAnswer(step.q, result?.responseText ?? "");
  const failure = runFailure({ arm, answered: !!result, answer, sayOutput: said.join("\n"), reportedModels, proxyRecords });
  const { totalMs, setupMs, modelMs } = capture.timings();

  const vertex = arm.connector === "openai-compat";
  const inputTokens = vertex ? proxyRecords.reduce((s, r) => s + (r.promptTokens ?? 0), 0) : (result?.inputTokens ?? 0);
  const outputTokens = vertex ? proxyRecords.reduce((s, r) => s + billedOutputTokens(r), 0) : (result?.outputTokens ?? 0);
  const costUsd = vertex && arm.usdPerMTok ? (inputTokens * arm.usdPerMTok.input + outputTokens * arm.usdPerMTok.output) / 1e6 : null;

  return {
    arm: arm.id,
    connector: arm.connector,
    model: arm.model,
    questionId: step.q.id,
    kind: step.q.kind,
    run: step.run,
    warmup: step.warmup,
    folder: step.q.folder,
    dateDependent: step.q.dateDependent,
    startedAt,
    traceId: result?.traceId ?? tracer.traceId,
    failed: failure !== undefined,
    ...(failure ? { failure } : {}),
    reportedModels,
    answer,
    totalMs: Math.round(totalMs),
    setupMs: Math.round(setupMs),
    modelMs: Math.round(modelMs),
    measures: result ? measureRun({ question: [step.q.text, ...turn.history.map((m) => m.content)].join("\n"), answer, toolCalls: capture.toolCalls, stagingRoot: args.stagingRoot }) : null,
    ...(markdownFlags ? { markdownFlags } : {}),
    toolCalls: capture.toolCalls.map((t) => ({ name: normaliseToolName(t.name), ...(t.input ? { input: t.input } : {}), durationMs: t.durationMs })),
    cutOff: proxyRecords.some(wasCutOff),
    inputTokens,
    outputTokens,
    outputTokensIncludeReasoning: vertex ? true : "unknown",
    costUsd,
    ...(vertex ? { proxyRecords } : {}),
  };
}

function reportMarkdown(header: Record<string, unknown> & { benchSource: BenchSource }, table: string, records: RunRecord[]): string {
  const failed = records.filter((r) => r.failed && !r.warmup);
  return [
    "# Model benchmark round",
    "",
    `- muninn ${header.muninnCommit}${header.muninnDirty ? " (dirty)" : ""}` +
      (header.prodRef ? `, ${header.commitsAheadOfProd ?? "?"} commits ahead of ${header.prodRef}` : ""),
    `- profile ${header.profile}`,
    `- bench files from melosys-muninn ${header.benchSource.melosysMuninnCommit}${header.benchSource.melosysMuninnDirty ? " (dirty)" : ""}, content hash ${header.benchSource.contentHash}`,
    `- shuffle seed ${header.seed}`,
    "",
    "Seconds and setup are compared across connectors only as model time: setup on a Copilot arm is model check, MCP preflight, session creation and read-back.",
    "Tokens compare within a connector only. Vertex output counts thinking; Copilot's output may or may not include reasoning.",
    "«Cut off» is a Vertex-only measure: copilot-sdk sets no token cap.",
    "",
    table,
    "",
    failed.length ? "## Failed runs\n\n" + failed.map((r) => `- ${r.arm} ${r.questionId} run ${r.run}: ${r.failure}`).join("\n") : "No failed runs.",
    "",
  ].join("\n");
}
