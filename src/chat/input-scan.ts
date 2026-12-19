/**
 * Typed text is scanned before anything is stored, logged, broadcast or sent
 * to a model, when `WIKI_ANSWER_SCANNER` names a scanner (`src/wiki/answer-scanner.ts`).
 * With none set nothing is scanned, on every profile: the answer cards differ
 * (`scannerRequired`), since chat ran on a pod before there was a scanner.
 *
 * Each route calls {@link scanTypedText} before its first side effect. The
 * refusal carries the scanner's reasons, which mask the number, never the text.
 */
import type { Context } from "hono";
import { resolveWikiAnswerConfig, type Config } from "../config.ts";
import { scanAnswerText } from "../wiki/answer-scanner.ts";

/** The most characters the typed fields of one request may hold together when
 *  scanned: about a thousand lines of log. The scan is synchronous, so its
 *  length is what bounds how long the process stands still. */
export const TYPED_TEXT_MAX = 100_000;

/** As many combining marks in a row as Unicode's Stream-Safe Text Format allows. */
const MARKS_IN_A_ROW = 30;
/** U+FF9E and U+FF9F are letters that NFKC turns into marks: the only two. */
const MARK = String.raw`[\p{M}\uff9e\uff9f]`;
/** A character reference, which a scanner may decode to a mark or to nothing. */
const REF = String.raw`&#(?:\d{1,7}|[xX][0-9a-fA-F]{1,6});?|&[A-Za-z][A-Za-z0-9]{1,31};?`;
const RUN = new RegExp(`(?:${MARK}|${REF}){${MARKS_IN_A_ROW + 1},}`, "gu");
const UNIT = new RegExp(`${MARK}|${REF}`, "gu");
const IS_MARK = new RegExp(`^${MARK}$`, "u");

function isMark(unit: string): boolean {
  const ref = /^&#(?:(\d+)|[xX]([0-9a-fA-F]+))/.exec(unit);
  if (!ref) return !unit.startsWith("&");
  const cp = ref[1] ? Number(ref[1]) : parseInt(ref[2]!, 16);
  return cp <= 0x10ffff && IS_MARK.test(String.fromCodePoint(cp));
}

/** `text` with every combining mark past the 30th in a run left out. NFKC is
 *  quadratic in such a run: 100 000 marks took 9 s. No language writes one. */
export function boundMarks(text: string): string {
  return text.replace(RUN, (run) => {
    let marks = 0;
    return run.replace(UNIT, (unit) => (isMark(unit) && ++marks > MARKS_IN_A_ROW ? "" : unit));
  });
}

export interface InputRefusal {
  status: 400 | 413 | 422 | 503;
  body: { error: string; code: "bad_text" | "text_too_long" | "scanner_refused" | "scanner_unavailable"; reasons?: string[]; moreReasons?: number };
}

const scannerPath = (config: Pick<Config, "wikiAnswers">): string | null => (config.wikiAnswers ?? resolveWikiAnswerConfig()).scanner ?? null;

const NOTHING_KEPT = "Ingenting er lagret eller sendt.";
/** How many hits the sentence names: a pasted log can have one on every line. */
const REASONS_NAMED = 3;
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, " ");

/**
 * A refusal for the first field the route cannot take, or null. `fields` is
 * the typed fields by name; undefined and null are absent, and any other value
 * must be a string, with or without a scanner. A text is scanned on its own,
 * so a reason's line number is the text's.
 */
export async function scanTypedText(config: Pick<Config, "wikiAnswers">, fields: Record<string, unknown>): Promise<InputRefusal | null> {
  const texts: string[] = [];
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") return { status: 400, body: { error: `${name} must be a string`, code: "bad_text" } };
    texts.push(value);
  }
  const scanner = scannerPath(config);
  if (scanner === null) return null;
  const length = texts.reduce((n, t) => n + t.length, 0);
  if (length > TYPED_TEXT_MAX) {
    return {
      status: 413,
      body: { error: `Teksten er for lang: ${grouped(length)} tegn, og grensen er ${grouped(TYPED_TEXT_MAX)}. ${NOTHING_KEPT} Kort den ned og prøv igjen.`, code: "text_too_long" },
    };
  }
  for (const text of texts) {
    if (text === "") continue;
    const verdict = await scanAnswerText(scanner, boundMarks(text));
    if (verdict.status === "unavailable") {
      return {
        status: 503,
        body: { error: `Teksten kunne ikke kontrolleres for fødselsnummer, så den ble stoppet. ${NOTHING_KEPT} Prøv igjen om litt.`, code: "scanner_unavailable" },
      };
    }
    if (verdict.status === "refused") {
      const more = verdict.reasons.length + (verdict.omitted ?? 0) - REASONS_NAMED;
      const found = verdict.reasons.slice(0, REASONS_NAMED).join("; ") + (more > 0 ? `; og ${more} til` : "");
      return {
        status: 422,
        body: {
          error: `${found.charAt(0).toUpperCase()}${found.slice(1)}. Teksten ble stoppet, og ingenting er lagret eller sendt. Tidspunkter, kontonumre og lister med tall kan bli feiltolket. Ta bort tallene på linjen, eller skriv et ord mellom dem.`,
          code: "scanner_refused",
          reasons: verdict.reasons,
          ...(verdict.omitted ? { moreReasons: verdict.omitted } : {}),
        },
      };
    }
  }
  return null;
}

/** {@link scanTypedText} as a route's early return. */
export async function refuseTypedText(c: Context, config: Pick<Config, "wikiAnswers">, fields: Record<string, unknown>): Promise<Response | null> {
  const refusal = await scanTypedText(config, fields);
  return refusal && c.json(refusal.body, refusal.status);
}

/** The boot log's one line on it: a warning on `nais`, which colleagues use. */
export function inputScanBootLine(config: Pick<Config, "profile" | "wikiAnswers">): { level: "info" | "warn"; line: string } {
  if (scannerPath(config) !== null) {
    return { level: "info", line: "Chat input is scanned for national identity numbers (WIKI_ANSWER_SCANNER): a hit is refused, and so is every text while the scanner cannot run" };
  }
  return { level: config.profile === "nais" ? "warn" : "info", line: "Chat input is not scanned for national identity numbers: WIKI_ANSWER_SCANNER is not set" };
}
