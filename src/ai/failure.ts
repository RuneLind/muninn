/** Which kind of failure an error from a model call is. The user reads the
 *  kind's sentence (`failure-text.ts`); the error itself goes to log and trace. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { GcpCredentialError } from "../gcp/access-token.ts";
import {
  AnswerInterruptedError,
  ModelCallError,
  ModelConnectionError,
  ModelTimeoutError,
  OpenAiCompatHttpError,
  WithheldCallError,
  parsedErrorBody,
  shortCode,
} from "./connectors/openai-compat-errors.ts";
import { resolveServingProfile } from "../config.ts";
import type { Failure, FailureKind, ResetTime } from "./failure-text.ts";

/** Used up or turned off, as opposed to a rate limit that passes by itself.
 *  Vertex says "Quota exceeded" for the latter, so that is not here. Holds the
 *  Agent SDK's `USAGE_LIMIT_ERROR_PREFIXES`; `.{0,100}` keeps every read linear. */
const LIMIT_RE = /\byou['’]ve (?:hit|reached) your\b[^.·|]{0,100}(?:limit|budget)|\b(?:usage|spend) limit reached|reached your specified api usage limits|credit balance (?:is )?too low|\bout of (?:extra )?usage\b|usage credits (?:are )?required|requires usage credits|extra usage is required|seat type doesn['’]t include|usage allocation has been disabled|usage limit is set to \$0|\binsufficient_quota\b|billing_hard_limit|\b(?:no|no remaining) quota\b|\bquota_exceeded\b/i;
const TOO_LONG_RE = /(?:prompt|input) is too long|maximum context|context_length_exceeded|exceed_context_size|exceeds? (?:the )?(?:available )?context|than the context|context length of only|than the maximum model length|token count.{0,100}(?:exceeds|only supports up to)|cannot truncate prompt|context window limit|the context refilled/i;
const CUT_RE = /mid-response|partial response received/i;

/** Claude's `error` on an assistant message and Copilot's `errorType`. */
const REASON_KINDS: Readonly<Record<string, FailureKind>> = {
  authentication_failed: "login", oauth_org_not_allowed: "login", account_on_hold: "login", verification_required: "login", cloud_credential_error: "login",
  authentication: "login", authorization: "login",
  billing_error: "limit", quota: "limit",
  rate_limit: "busy",
  context_limit: "too_long",
};

/** For an error with neither a type nor a status. First match wins. */
const TEXT_KINDS: readonly (readonly [RegExp, FailureKind])[] = [
  [/^(?:Claude|Claude Agent SDK|Copilot SDK|OpenAI-compat request) timed out after|^Timeout after \d+ms waiting for session|^(?:API Error: )?Request timed out\b/im, "timeout"],
  [/\boverloaded\b|\brate[ _-]?limit|too many requests|temporarily limiting requests|experiencing high (?:load|demand)/i, "busy"],
  [/\boauth token\b.{0,100}\b(?:expired|revoked)|login expired|please run \/login|\bnot logged in\b|\bnot authenticated\b|failed to authenticate|authentication_(?:failed|error)|invalid api key|disabled api key authentication/i, "login"],
  [/unable to connect to api|^API Error: .*(?:connection (?:to the api was lost|refused|reset|error|lost|dropped|closed)|connection was closed|can't reach the api)|^(?:TypeError: )?fetch failed|^(?:connect|read|write|getaddrinfo) E(?:CONNREFUSED|CONNRESET|NOTFOUND|AI_AGAIN|TIMEDOUT|PIPE)\b(?!.*(?:127\.0\.0\.1|localhost|::1))/im, "down"],
];

/** The connectors' own words before the model service's. */
const WRAPPER_RE = /^(?:Claude error|Claude Agent SDK error|Claude Code returned an error result|Claude exited with code \d+): /;
/** A line of a CLI's text about an MCP server says nothing about the model service. */
const MCP_LINE_RE = /^(?!.*\bAPI Error\b).*\bmcp(?:\b|_).*$/gim;
/** How many characters of an error body are read. */
const READ_CHARS = 2_000;
const TEXT_STATUS_RE = /\bAPI Error:? ([45]\d\d)\b|^([45]\d\d) (?=[A-Z{])/m;

function kindOfStatus(status: number): FailureKind {
  if (status === 402) return "limit";
  if (status === 429 || status === 529) return "busy";
  if (status === 401 || status === 403) return "login";
  if (status === 413) return "too_long";
  return status >= 500 ? "down" : "other";
}

function kindOfCall(text: string, status?: number, reason?: string): FailureKind {
  if (LIMIT_RE.test(text)) return "limit";
  if (CUT_RE.test(text)) return "interrupted";
  const inText = text.match(TEXT_STATUS_RE);
  const httpStatus = status ?? (inText ? Number(inText[1] ?? inText[2]) : undefined);
  if (httpStatus !== 429 && TOO_LONG_RE.test(text)) return "too_long";
  const byReason = reason === undefined ? undefined : REASON_KINDS[reason];
  if (byReason) return byReason;
  if (httpStatus !== undefined) return kindOfStatus(httpStatus);
  return TEXT_KINDS.find(([re]) => re.test(text))?.[1] ?? (reason === "server_error" ? "down" : "other");
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const RESET_RE = new RegExp(
  `\\bresets (?:at )?(?:(${MONTHS.join("|")}) (\\d{1,2})(?:, (\\d{4}))?,? (?:at )?)?(\\d{1,2})(?::(\\d{2}))?([ap]m)(?: \\((?:((?:Etc/)?UTC)|[\\w/+-]+)\\))?(?=$|[\\s.,·"])`,
  "i",
);
const REGAIN_RE = /\bregain access on (\d{4})-(\d{2})-(\d{2}) at (\d{2}):(\d{2}) UTC\b/;

/** When the limit resets, as numbers read out of one of the two forms Claude
 *  writes it in, so that nothing else of the text can follow along. */
function resetTime(text: string): ResetTime | undefined {
  const r = text.match(RESET_RE);
  const g = text.match(REGAIN_RE);
  const time: ResetTime | undefined = r
    ? {
        ...(r[1] ? { month: MONTHS.indexOf(r[1].toLowerCase()), day: Number(r[2]) } : {}),
        ...(r[3] ? { year: Number(r[3]) } : {}),
        // 13pm and the like become an hour the check below refuses.
        hour: Number(r[4]) < 1 || Number(r[4]) > 12 ? 24 : (Number(r[4]) % 12) + (r[6]!.toLowerCase() === "pm" ? 12 : 0),
        minute: Number(r[5] ?? 0),
        utc: r[7] !== undefined,
      }
    : g
      ? { year: Number(g[1]), month: Number(g[2]) - 1, day: Number(g[3]), hour: Number(g[4]), minute: Number(g[5]), utc: true }
      : undefined;
  if (!time || time.hour > 23 || time.minute > 59) return undefined;
  if (time.month !== undefined && (time.month < 0 || time.month > 11 || time.day! < 1 || time.day! > 31)) return undefined;
  return time;
}

function failureOfCall(text: string, status?: number, reason?: string): Failure {
  const kind = kindOfCall(text, status, reason);
  const resets = kind === "limit" ? resetTime(text) : undefined;
  return { kind, ...(resets ? { resets } : {}) };
}

/** For an HTTP error: from the message and the codes of its body, or from the
 *  head of a body without them. The error itself keeps less than that. */
export function httpFailure(status: number, body: string): Failure {
  const error = parsedErrorBody(body);
  const said = typeof error === "string" ? error : error?.message;
  const text = typeof said === "string" ? [said.slice(0, READ_CHARS), ...[error.code, error.status, error.type].map(shortCode)].join("\n") : body.slice(0, READ_CHARS);
  return failureOfCall(text, status);
}

export function describeFailure(error: unknown): Failure {
  if (error instanceof AnswerInterruptedError) return { kind: error.cause instanceof ModelTimeoutError ? "timeout" : "interrupted" };
  if (error instanceof ModelTimeoutError) return { kind: "timeout" };
  if (error instanceof ModelConnectionError) return { kind: "down" };
  if (error instanceof GcpCredentialError) return { kind: "login" };
  if (error instanceof OpenAiCompatHttpError) return error.failure ?? httpFailure(error.status, error.bodyHead);
  if (error instanceof ModelCallError && error.failure) return error.failure;
  const message = (error instanceof Error ? error.message : String(error)).replace(WRAPPER_RE, "");
  const { status, reason } = error instanceof ModelCallError ? error : {};
  return failureOfCall(status === undefined ? message.replace(MCP_LINE_RE, "") : message, status, reason);
}

export const classifyFailure = (error: unknown): FailureKind => describeFailure(error).kind;

/** Errors whose whole text is muninn's own, with no part of the turn in it. */
const inOwnWords = (error: unknown): boolean =>
  error instanceof ModelTimeoutError || error instanceof GcpCredentialError || error instanceof WithheldCallError;

/** On the shared instance: the error as `loggedError` says it, for the trace too, since the
 *  text a CLI, an SDK or a provider reports can quote the prompt. Its kind is read first. */
export function withoutProviderText(error: unknown, connector: string): unknown {
  if (resolveServingProfile() !== "nais" || inOwnWords(error)) return error;
  const said = (error as { status?: unknown } | null | undefined)?.status;
  const status = typeof said === "number" ? said : undefined;
  const reason = error instanceof ModelCallError ? shortCode(error.reason) : "";
  return new WithheldCallError(`${connector} call failed: ${loggedError(error)}`, status, reason || undefined, describeFailure(error));
}

const ROOT = `${join(import.meta.dir, "../..")}/`;

/** Where in muninn's source an error was thrown, as `src/ai/failure.ts:12`, or nothing. The stack
 *  begins with the name and the message, which can hold lines that look like frames: only what
 *  comes after them is read, and only a file that exists is named. */
function placeOf({ stack, message }: Error): string {
  if (typeof stack !== "string" || typeof message !== "string") return "";
  const at = stack.indexOf(message);
  // Not found where it belongs: the text was changed after the stack was made.
  if (at < 0 || !/^[\w.]*(?:: )?$/.test(stack.slice(0, at))) return "";
  for (const line of stack.slice(at + message.length).split("\n").slice(1)) {
    const root = line.indexOf(ROOT);
    const place = root < 0 ? undefined : line.slice(root + ROOT.length).match(/^(src\/(?:[\w-]+\/)*[\w.-]+\.ts):(\d{1,5}):\d+\)?$/);
    if (place && existsSync(ROOT + place[1])) return `${place[1]}:${place[2]}`;
  }
  return "";
}

/** An error's class, status, codes and place: what it says without a word of its text. */
function errorFacts(error: Error): string {
  if (inOwnWords(error)) return error.message;
  const { status, statusCode, upstreamStatus, code } = error as { status?: unknown; statusCode?: unknown; upstreamStatus?: unknown; code?: unknown };
  const statuses = [status, statusCode, upstreamStatus].filter((s) => typeof s === "number");
  const codes = error instanceof OpenAiCompatHttpError ? error.codes.split(" ") : error instanceof ModelCallError ? [error.reason] : [];
  const facts = [error.name === "Error" ? error.constructor.name : error.name, ...statuses, code, ...codes].map(shortCode);
  return [...new Set(facts), placeOf(error)].filter(Boolean).join(" ") || "Error";
}

/** What a log line says of an error: elsewhere `text`, its message. Others than the asker
 *  read the shared instance's log, and an error's text can quote the question, a page or the
 *  answer, so there it is the facts of the error and of what caused it. */
export function loggedError(error: unknown, text = error instanceof Error ? error.message : String(error)): string {
  if (resolveServingProfile() !== "nais") return text;
  const facts: string[] = [];
  for (let e = error; e instanceof Error && facts.length < 4; e = e.cause) facts.push(errorFacts(e));
  return facts.join(", caused by ") || `a thrown ${typeof error}`;
}

/** What a log line says of a text from a turn: elsewhere its start, on the shared instance how long it is. */
export function loggedText(text: string, max = text.length): string {
  return resolveServingProfile() === "nais" ? `(${text.length} characters)` : text.slice(0, max);
}
