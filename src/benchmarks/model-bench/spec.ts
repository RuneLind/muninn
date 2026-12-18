/**
 * The model benchmark's inputs: a question file, an arms file, and the bot
 * config each arm runs under. Pure, so the tests pin what the runner controls.
 *
 * The question and arms files live outside the repo (RuneLind/muninn is
 * public; the real questions are about NAV's fag wiki).
 */

import type { BotConfig } from "../../bots/config.ts";
import type { McpToolsSurface } from "../../ai/tool-surface.ts";
import type { JiraDepth } from "../../jira/wire.ts";
import type { ProxyRecord } from "./vertex-proxy.ts";

/** Which bench bot folder a question runs from: the 120-page copy, or the one whose wiki-sok root is refused (P3). */
export type BenchFolder = "main" | "refused";

/**
 * How a question is put to the bot: as typed in chat, as the pod's Jira
 * analysis prompt around `text`, or as a Jira draft turn (🧾) in a thread where
 * `text` is the user's message and `draft.analysis` the bot's reply.
 */
export const BENCH_KINDS = ["question", "analysis", "jira-draft"] as const;
export type BenchKind = (typeof BENCH_KINDS)[number];

export interface BenchDraft {
  analysis: string;
  template: string;
  /** Not "full": the pod refuses it without the `code` MCP server, which the bench bots do not have. */
  depth: Exclude<JiraDepth, "full">;
}

export interface BenchQuestion {
  id: string;
  text: string;
  kind: BenchKind;
  /** Set exactly when `kind` is "jira-draft". */
  draft?: BenchDraft;
  /** The points an answer is graded on, listed in the blind review file. */
  findings: string[];
  runs: number;
  /** The answer depends on today's date (Q10): scored apart, since openai-compat sends no date. */
  dateDependent: boolean;
  folder: BenchFolder;
}

export type ArmConnector = "openai-compat" | "copilot-sdk";

export interface BenchArm {
  id: string;
  connector: ArmConnector;
  model: string;
  /** Vertex list price per million tokens, for the cents column. Copilot arms bill the seat and leave it out. */
  usdPerMTok?: { input: number; output: number };
}

/** The two wiki-sok tools, the only tools a Copilot arm's session may hold. */
export const WIKI_SOK_SURFACE: McpToolsSurface = { mcpTools: { "wiki-sok": ["fagwiki_sok", "fagwiki_les"] } };

function fail(file: string, msg: string): never {
  throw new Error(`${file}: ${msg}`);
}

export function parseQuestionFile(raw: unknown, file = "question file"): BenchQuestion[] {
  const list = (raw as { questions?: unknown })?.questions;
  if (!Array.isArray(list) || list.length === 0) fail(file, "needs a non-empty `questions` array");
  const seen = new Set<string>();
  return list.map((q, i) => {
    const o = (q ?? {}) as Record<string, unknown>;
    const where = `question ${i + 1}`;
    if (typeof o.id !== "string" || !o.id.trim()) fail(file, `${where} has no id`);
    if (seen.has(o.id)) fail(file, `question id ${o.id} appears twice`);
    seen.add(o.id);
    if (typeof o.text !== "string" || !o.text.trim()) fail(file, `${o.id} has no text`);
    const runs = o.runs ?? 1;
    if (!Number.isInteger(runs) || (runs as number) < 1) fail(file, `${o.id}: runs must be a whole number ≥ 1`);
    const folder = o.folder ?? "main";
    if (folder !== "main" && folder !== "refused") fail(file, `${o.id}: folder must be "main" or "refused"`);
    if (o.dateDependent !== undefined && typeof o.dateDependent !== "boolean") fail(file, `${o.id}: dateDependent must be true or false`);
    const kind = o.kind ?? "question";
    if (kind !== "question" && kind !== "analysis" && kind !== "jira-draft") fail(file, `${o.id}: kind must be "question", "analysis" or "jira-draft"`);
    const findings = o.findings ?? [];
    if (!Array.isArray(findings) || findings.some((f) => typeof f !== "string" || !f.trim())) fail(file, `${o.id}: findings must be a list of texts`);
    const draft = parseDraft(o.draft, kind, o.id, file);
    return {
      id: o.id, text: o.text, kind, ...(draft ? { draft } : {}), findings: findings as string[],
      runs: runs as number, dateDependent: o.dateDependent === true, folder,
    };
  });
}

function parseDraft(raw: unknown, kind: BenchKind, id: string, file: string): BenchDraft | undefined {
  if (kind !== "jira-draft") {
    if (raw !== undefined) fail(file, `${id}: draft is only for kind "jira-draft"`);
    return undefined;
  }
  const d = (raw ?? {}) as Record<string, unknown>;
  if (typeof d.analysis !== "string" || !d.analysis.trim()) fail(file, `${id}: draft.analysis is missing`);
  if (typeof d.template !== "string" || !d.template.trim()) fail(file, `${id}: draft.template is missing`);
  if (d.depth !== "ingen" && d.depth !== "skisse") fail(file, `${id}: draft.depth must be "ingen" or "skisse"`);
  return { analysis: d.analysis, template: d.template.trim(), depth: d.depth };
}

export function parseArmsFile(raw: unknown, file = "arms file"): BenchArm[] {
  const list = (raw as { arms?: unknown })?.arms;
  if (!Array.isArray(list) || list.length === 0) fail(file, "needs a non-empty `arms` array");
  const seen = new Set<string>();
  return list.map((a, i) => {
    const o = (a ?? {}) as Record<string, unknown>;
    if (typeof o.id !== "string" || !/^[a-z0-9][a-z0-9.-]*$/.test(o.id)) fail(file, `arm ${i + 1}: id must be lower-case letters, digits, dots and hyphens`);
    if (seen.has(o.id)) fail(file, `arm id ${o.id} appears twice`);
    seen.add(o.id);
    if (o.connector !== "openai-compat" && o.connector !== "copilot-sdk") fail(file, `${o.id}: connector must be "openai-compat" or "copilot-sdk"`);
    if (typeof o.model !== "string" || !o.model.trim()) fail(file, `${o.id} has no model`);
    const price = o.usdPerMTok as { input?: unknown; output?: unknown } | undefined;
    if (price !== undefined && (typeof price?.input !== "number" || typeof price?.output !== "number")) {
      fail(file, `${o.id}: usdPerMTok needs numeric input and output`);
    }
    return {
      id: o.id,
      connector: o.connector,
      model: o.model,
      ...(price ? { usdPerMTok: { input: price.input as number, output: price.output as number } } : {}),
    };
  });
}

/**
 * The bot config one arm runs under. The runner, not a `config.json` key, sets
 * connector, model, `baseUrl` and, for a Copilot arm only, the `{ mcpTools }`
 * surface: `copilot-sdk` then takes its fenced session path, and
 * `openai-compat` refuses any surface, so a Vertex arm carries none.
 */
export function armBotConfig(base: BotConfig, arm: BenchArm, opts: { vertexProxyUrl: string | null }): BotConfig {
  const { toolSurface: _drop, ...rest } = base;
  if (arm.connector === "copilot-sdk") {
    return { ...rest, connector: "copilot-sdk", model: arm.model, toolSurface: WIKI_SOK_SURFACE };
  }
  if (!opts.vertexProxyUrl) throw new Error(`arm ${arm.id}: an openai-compat arm needs the Vertex logging proxy`);
  return { ...rest, connector: "openai-compat", model: arm.model, baseUrl: opts.vertexProxyUrl };
}

/**
 * Refuse every Copilot arm whose id is not in the catalog `listModels()`
 * returned. Copilot answers an unknown id with its default model and only
 * logs it (`copilot-sdk.ts`, `resolveModelForRequest`), so a typo would
 * benchmark the wrong model under the right name. Exact match: the runtime's
 * dash-to-dot mapping is not applied here.
 */
export function refuseUnknownCopilotArms(arms: BenchArm[], catalog: string[]): void {
  const unknown = arms.filter((a) => a.connector === "copilot-sdk" && !catalog.includes(a.model));
  if (unknown.length > 0) {
    throw new Error(
      `Copilot arms not in the catalog: ${unknown.map((a) => `${a.id} (${a.model})`).join(", ")}. ` +
        `listModels() returned: ${catalog.join(", ")}`,
    );
  }
}

/**
 * Whether every model call of a run reported the arm's model. Copilot reports
 * its own id on each `assistant.usage`, compared exactly. Vertex may or may not
 * keep the `google/` publisher prefix, so one leading `<publisher>/` is dropped
 * on both sides. A run with no report fails: then nothing shows which model
 * answered.
 */
export function reportedModelsMatch(arm: BenchArm, reported: string[]): boolean {
  if (reported.length === 0) return false;
  if (arm.connector === "copilot-sdk") return reported.every((m) => m === arm.model);
  const bare = (m: string) => m.replace(/^[a-z0-9-]+\//i, "");
  return reported.every((m) => bare(m) === bare(arm.model));
}

/** The failure of a run, or `undefined`. Order: no answer, a refused or failed request, the wrong model. */
export function runFailure(args: {
  arm: BenchArm;
  answered: boolean;
  answer: string;
  sayOutput: string;
  reportedModels: string[];
  proxyRecords: ProxyRecord[];
}): string | undefined {
  if (!args.answered) return `processMessage gave no result: ${args.sayOutput.slice(0, 500) || "(nothing said)"}`;
  const bad = args.proxyRecords.find((r) => r.status !== 200 || r.error);
  if (bad) return `a Vertex request failed (${bad.status}): ${bad.error ?? ""}`.trim();
  if (!args.answer.trim()) return "empty answer";
  // openai-compat's whole answer when its last request, at OPENAI_COMPAT_MAX_TOOL_TURNS, brought no answer.
  if (args.answer.trim() === "(Exceeded maximum tool call turns)") return "the tool loop hit the tool-turn limit";
  if (!reportedModelsMatch(args.arm, args.reportedModels)) {
    return `reported model ${args.reportedModels.length ? args.reportedModels.join(", ") : "(none)"} is not the arm's ${args.arm.model}`;
  }
  return undefined;
}

export interface PlanStep {
  q: BenchQuestion;
  /** 1-based; 0 for a warm-up. */
  run: number;
  warmup: boolean;
}

/**
 * One arm's calls, in order: an unscored warm-up per bench folder in use, then
 * every question's runs. Each folder is its own bot name, and openai-compat
 * loads tools and connects MCP per bot name, so a folder without a warm-up
 * would put wiki-sok's cold start into its first scored run's model time.
 */
export function runPlan(questions: BenchQuestion[], warmup: boolean): PlanStep[] {
  const plan: PlanStep[] = [];
  for (const folder of ["main", "refused"] as const) {
    const first = questions.find((q) => q.folder === folder);
    if (warmup && first) plan.push({ q: first, run: 0, warmup: true });
  }
  for (const q of questions) for (let r = 1; r <= q.runs; r++) plan.push({ q, run: r, warmup: false });
  return plan;
}
