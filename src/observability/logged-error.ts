/** What a log line may say of an error or a text from a chat turn. On the shared instance others
 *  than the person asking read the log. Below every other layer, so that each can use it. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveServingProfile } from "../config.ts";

/** Set on an error whose whole text may stand in the shared log: nothing in it comes from a turn. */
export const OWN_WORDS = Symbol("own words");
/** Set on an error that holds a provider's codes under names of its own. */
export const LOG_CODES = Symbol("log codes");

export const inOwnWords = (error: unknown): boolean => error instanceof Error && OWN_WORDS in error;

/** A provider's code as one short word, or nothing. No code we know has six digits in
 *  a row, and an identity number has. */
export function shortCode(value: unknown): string {
  return /^(?!.*\d{6})[\w.-]{1,64}$/.test(typeof value === "number" ? String(value) : typeof value === "string" ? value : "") ? String(value) : "";
}

const ROOT = `${join(import.meta.dir, "../..")}/`;

/** Where in muninn's source an error was thrown and called from, each as `src/ai/failure.ts:12`. The
 *  stack begins with the name and the message, which can hold lines that look like frames: only what
 *  comes after them is read, and only a file that exists is named. */
function* placesOf({ stack, message }: Error): Generator<string> {
  if (typeof stack !== "string" || typeof message !== "string") return;
  const at = stack.indexOf(message);
  // Not found where it belongs: the text was changed after the stack was made.
  if (at < 0 || !/^[\w.]*(?:: )?$/.test(stack.slice(0, at))) return;
  for (const line of stack.slice(at + message.length).split("\n").slice(1)) {
    const root = line.indexOf(ROOT);
    const place = root < 0 ? undefined : line.slice(root + ROOT.length).match(/^(src\/(?:[\w-]+\/)*[\w.-]+\.ts):(\d{1,5}):\d+\)?$/);
    if (place && existsSync(ROOT + place[1])) yield `${place[1]}:${place[2]}`;
  }
}

/** An error's class, status, codes and place: what it says without a word of its text. */
function errorFacts(error: Error, places: number): string {
  if (inOwnWords(error)) return error.message;
  const { status, statusCode, upstreamStatus, code, [LOG_CODES]: codes } = error as { status?: unknown; statusCode?: unknown; upstreamStatus?: unknown; code?: unknown; [LOG_CODES]?: unknown[] };
  const statuses = [status, statusCode, upstreamStatus].filter((s) => typeof s === "number");
  const facts = [error.name === "Error" ? error.constructor.name : error.name, ...statuses, code, ...(codes ?? [])].map(shortCode);
  return [...new Set(facts), [...placesOf(error).take(places)].join(", ")].filter(Boolean).join(" ") || "Error";
}

/** The facts of an error and of what caused it; the error itself with up to `places` places. */
function factsWithCauses(error: unknown, places: number): string {
  const facts: string[] = [];
  for (let e = error; e instanceof Error && facts.length < 4; e = e.cause) facts.push(errorFacts(e, facts.length ? 1 : places));
  return facts.join(", caused by ") || `a thrown ${typeof error}`;
}

/** `say()`, or only the kind of `value` when that throws: a log line never does. */
function orKind(value: unknown, say: () => string): string {
  try {
    return say();
  } catch {
    return `a thrown ${typeof value}`;
  }
}

/** What a log line says of an error without a word of its text, on every instance: its class, statuses,
 *  codes and place. For an error whose text can hold a page's name or a mail's subject. One marked
 *  `OWN_WORDS` gives its message. */
export const loggedFacts = (error: unknown): string => orKind(error, () => factsWithCauses(error, 1));

/** What a log line says of an error: elsewhere `text`, its message. On the shared instance the
 *  facts, since an error's text can quote the question, a page or the answer. */
export function loggedError(error: unknown, text?: string): string {
  return orKind(error, () => resolveServingProfile() === "nais" ? loggedFacts(error) : text ?? (error instanceof Error ? error.message : String(error)));
}

let serving = false;
/** The server takes requests: from here on an error nothing caught can come from a turn. */
export const markServing = (): void => void (serving = true);

/** Whether a stack begins with the message, with or without a name before it. */
const saysMessage = (stack = "", message: string): boolean =>
  !message || [stack, stack.replace(/^[^\n:]+: /, "")].some((text) => `${text}\n`.startsWith(`${message}\n`));

/** For an error nothing caught: its stack. On the shared instance, once a turn can exist, the facts
 *  with each place of the stack in muninn's source. */
export function loggedThrow(error: unknown): string {
  return orKind(error, () => {
    if (serving && resolveServingProfile() === "nais") return factsWithCauses(error, 10);
    if (!(error instanceof Error)) return String(error);
    const { stack } = error;
    // Bun has made a stack without the message (seen in CI), and that is the reason of a failed start.
    const reason = orKind(error, () => saysMessage(stack, error.message) ? "" : `${error.name}: ${error.message}`);
    return [reason, stack].filter(Boolean).join("\n");
  });
}

/** What a log line says of a text a person wrote: elsewhere its start, with `more` after a cut one, on
 *  the shared instance how long it is. Of a value that is no text, which JSON can hold whatever its
 *  type says: elsewhere the value, on the shared instance its kind. */
export function loggedText<T>(text: T, max?: number, more = ""): T | string {
  const shared = resolveServingProfile() === "nais";
  if (typeof text !== "string") return shared ? `(no text: ${typeof text})` : text;
  if (shared) return `(${text.length} characters)`;
  return text.slice(0, max) + (max !== undefined && text.length > max ? more : "");
}

/** What a log line says of a stored row's title when it has no property for the row's id: elsewhere
 *  the title, on the shared instance the id and how long the title is. */
export function loggedTitle<T>(title: T, id: string): T | string {
  return resolveServingProfile() === "nais" ? `${typeof id === "string" ? id : loggedText(id)} ${loggedText(title)}` : title;
}

/** What a log line says of the path of a call to a service: elsewhere all of it. On the shared
 *  instance only the collections of its query, since a search holds the words searched for, and of a
 *  collection that is no short code only that there was one. */
export function loggedPath(path: string): string {
  if (typeof path !== "string" || resolveServingProfile() !== "nais") return loggedText(path);
  const [endpoint = "", query] = path.split("?", 2);
  const collections = new URLSearchParams(query).getAll("collection").map(shortCode);
  const named = collections.filter(Boolean);
  const left = collections.length - named.length;
  return `${endpoint}${named.length ? `?collection=${named.join(",")}` : ""}${left ? ` (${left} collection${left > 1 ? "s" : ""} left out)` : ""}`;
}
