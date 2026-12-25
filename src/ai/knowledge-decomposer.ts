import { callHaikuWithFallback, type HaikuBackend } from "./haiku-direct.ts";
import { extractJson } from "../utils/json-extract.ts";
import { loggedText } from "./failure.ts";
import { getLog } from "../logging.ts";
import type { ConnectorType } from "../bots/config.ts";
import type { Tracer } from "../tracing/index.ts";
import { fillTemplate } from "../utils/fill-template.ts";

const log = getLog("ai", "knowledge-decomposer");

export interface DecomposeOptions {
  question: string;
  botName: string;
  /** Bot's main connector — drives the connector-derived Haiku default. */
  connector?: ConnectorType;
  /** Per-bot override from `BotConfig.haikuBackend`. */
  haikuBackend?: HaikuBackend;
  /**
   * Optional caller trace (the research_knowledge root span). Threaded into the
   * Haiku router so the `knowledge-decompose` haiku_usage row ties back to this
   * trace — NULL without it, which is why every decomposer row was untraced.
   */
  tracer?: Tracer;
}

/**
 * WHY a result is a passthrough that nobody asked for.
 *
 * `decomposeQuestion` has exactly six outcomes: a fan-out, the one-sub-question
 * passthrough the prompt PREFERS for a simple lookup, and four degradation SITES
 * carrying the THREE kinds below — and a consumer has to tell the first two from
 * the rest. It cannot do that from `passthrough` (the valid cheap path sets it)
 * nor from `rationale`, which on the two `malformed` sites is whatever the MODEL
 * wrote whenever it supplied anything, which is nearly always. Two rounds of
 * regex over that field in `scripts/smoke-vertex.ts` each
 * closed one door and left the others open; this is the enumeration instead.
 *
 *  - `call-failed`  — the router threw (no backend ran to completion).
 *  - `unparseable`  — a model answered, and the answer was not JSON.
 *  - `malformed`    — it was JSON, and carried no usable `subQuestions`.
 */
export type DecomposeDegradation = "call-failed" | "unparseable" | "malformed";

export interface DecomposeResult {
  /** 1 entry = passthrough (no decomposition needed). 2–4 entries = fan-out. */
  subQuestions: string[];
  rationale: string;
  /** Wall time of the Haiku call (ms) — useful for tracing. */
  haikuMs: number;
  /** True when the model decided this is a passthrough, false when it fanned out. */
  passthrough: boolean;
  /**
   * The Haiku backend that ACTUALLY ran, when one did — `undefined` on a
   * passthrough produced without a model call.
   *
   * The decomposer is otherwise the one router caller whose backend is
   * unobservable from its result: the router falls back to the Claude CLI on any
   * failure and this function swallows a failure into a passthrough, so
   * "it returned sub-questions" says nothing about WHERE the question was sent.
   * That is the question this path exists to answer on a deployment whose model
   * calls must stay on one endpoint — the decomposer carries the user's question
   * to a model before every knowledge lookup.
   */
  backend?: HaikuBackend;
  /**
   * Set when this result is a passthrough because something FAILED — absent on
   * both valid outcomes. See {@link DecomposeDegradation}.
   */
  degraded?: DecomposeDegradation;
}

const MIN_SUB_QUESTIONS = 1;
const MAX_SUB_QUESTIONS = 4;

export const DECOMPOSE_PROMPT = `You decompose a single user question into the smallest set of focused sub-questions needed to answer it well.

Rules:
- Return 1 sub-question when the input is a simple lookup (one topic, one fact). This is the cheap path — prefer it.
- Return 2–4 sub-questions only when the input asks for a comparison, has distinct parts ("X and Y"), or chains facts across topics.
- Never return 0 or more than 4. If you would, return 1 with the original question verbatim.
- Each sub-question stands alone: a downstream knowledge-base search must be able to answer it without the others.
- Keep sub-questions tight — they will be sent to a retrieval service, not back to a person.

Respond with ONLY valid JSON (no markdown fences, no commentary):
{"subQuestions": ["..."], "rationale": "short reason for the choice"}

Examples:

Input: "What is BUC 02?"
Output: {"subQuestions": ["What is BUC 02?"], "rationale": "Single lookup."}

Input: "How does A001 differ from A002, and what triggers each?"
Output: {"subQuestions": ["What is A001 and what triggers it?", "What is A002 and what triggers it?", "Concrete differences between A001 and A002"], "rationale": "Comparison plus trigger conditions — three focused queries serve this better than one."}

Question to decompose:
"""
{QUESTION}
"""`;

interface RawResult {
  subQuestions?: unknown;
  rationale?: unknown;
}

export async function decomposeQuestion(opts: DecomposeOptions): Promise<DecomposeResult> {
  const { question, botName, connector, haikuBackend, tracer } = opts;
  const prompt = fillTemplate(DECOMPOSE_PROMPT, { QUESTION: question });

  const t0 = performance.now();
  let raw: string;
  let backend: HaikuBackend | undefined;
  try {
    const haiku = await callHaikuWithFallback(prompt, {
      source: "knowledge-decompose",
      entrypoint: "knowledge-decomposer",
      botName,
      connector,
      haikuBackend,
      tracer,
    });
    raw = haiku.result;
    backend = haiku.backend;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.warn("decompose_haiku_failed botName={botName} error={error} — falling back to passthrough", { botName, error: message });
    return passthrough(question, "haiku call failed", performance.now() - t0, "call-failed");
  }
  const haikuMs = performance.now() - t0;

  let parsed: RawResult;
  try {
    parsed = extractJson<RawResult>(raw);
  } catch {
    log.warn("decompose_parse_failed botName={botName} raw={raw} — falling back to passthrough", { botName, raw: loggedText(raw, 200) });
    return { ...passthrough(question, "could not parse decomposer response", haikuMs, "unparseable"), backend };
  }

  // Spread rather than threaded into `normalize`: that function is also called
  // directly (and unit-tested) on a raw payload with no call behind it, so the
  // backend belongs to THIS function, which made the call.
  return { ...normalize(parsed, question, haikuMs), backend };
}

export function normalize(raw: RawResult, originalQuestion: string, haikuMs: number): DecomposeResult {
  const rationaleRaw = typeof raw.rationale === "string" ? raw.rationale.trim() : "";

  if (!Array.isArray(raw.subQuestions)) {
    return passthrough(originalQuestion, rationaleRaw || "decomposer omitted subQuestions", haikuMs, "malformed");
  }

  const cleaned: string[] = [];
  for (const item of raw.subQuestions) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length === 0) continue;
    cleaned.push(trimmed);
  }

  if (cleaned.length < MIN_SUB_QUESTIONS) {
    return passthrough(originalQuestion, rationaleRaw || "decomposer returned no usable sub-questions", haikuMs, "malformed");
  }

  const clamped = cleaned.slice(0, MAX_SUB_QUESTIONS);
  const subQuestions = clamped.length === 1 ? [clamped[0]!] : clamped;

  return {
    subQuestions,
    rationale: rationaleRaw || (subQuestions.length === 1 ? "single sub-question" : `${subQuestions.length} sub-questions`),
    haikuMs,
    passthrough: subQuestions.length === 1,
  };
}

/**
 * The degraded passthrough — every caller of THIS helper is one, which is why
 * `degraded` is a required parameter rather than an option: a degradation site
 * added later cannot forget to classify itself. The two VALID outcomes build
 * their result inline in `normalize` and never come through here.
 */
function passthrough(
  question: string,
  rationale: string,
  haikuMs: number,
  degraded: DecomposeDegradation,
): DecomposeResult {
  return {
    subQuestions: [question],
    rationale,
    haikuMs,
    passthrough: true,
    degraded,
  };
}
