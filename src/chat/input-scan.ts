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

/** The most UTF-16 units the typed fields of one request may hold together when
 *  scanned. The scan is synchronous: log lines of this length take 1.5 ms, the slowest
 *  made-up run of combining marks 2.2 s, and NFKC is quadratic in such a run (laptop). */
export const TYPED_TEXT_MAX = 20_000;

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
      body: { error: `Teksten er for lang: ${grouped(length)} tegn. Grensen er ${grouped(TYPED_TEXT_MAX)} tegn, omtrent seks fulle sider. ${NOTHING_KEPT} Del teksten opp, og send én del om gangen.`, code: "text_too_long" },
    };
  }
  for (const text of texts) {
    if (text === "") continue;
    const verdict = await scanAnswerText(scanner, text);
    if (verdict.status === "unavailable") {
      return {
        status: 503,
        body: { error: `Teksten kunne ikke kontrolleres for fødselsnummer, så den ble stoppet. ${NOTHING_KEPT} Prøv igjen om litt.`, code: "scanner_unavailable" },
      };
    }
    if (verdict.status === "refused") {
      const more = verdict.reasons.length + (verdict.omitted ?? 0) - REASONS_NAMED;
      // Two hits on one line are still one line to look at.
      const several = new Set(verdict.reasons.map((r) => r.split(":")[0])).size > 1;
      const found = verdict.reasons.slice(0, REASONS_NAMED).join("; ") + (more > 0 ? `; og ${more} til` : "");
      return {
        status: 422,
        body: {
          error: `${found.charAt(0).toUpperCase()}${found.slice(1)}. Teksten ble stoppet, og ingenting er lagret eller sendt. ${several ? "Fødselsnumre, D-numre og H-numre" : "Et fødselsnummer, D-nummer eller H-nummer"} må tas ut av teksten. Tidspunkter, kontonumre og lister med tall kan ved en feil bli lest som et slikt nummer. Er det tilfellet her, kan du fjerne tallene på ${several ? "linjene" : "linjen"} eller skrive dem på en annen måte.`,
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
