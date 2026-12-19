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

export interface InputRefusal {
  status: 422 | 503;
  body: { error: string; code: "scanner_refused" | "scanner_unavailable"; reasons?: string[]; moreReasons?: number };
}

const scannerPath = (config: Pick<Config, "wikiAnswers">): string | null => (config.wikiAnswers ?? resolveWikiAnswerConfig()).scanner ?? null;

const NOTHING_KEPT = "Ingenting er lagret eller sendt.";

/** A refusal for the first text the scanner stops, or null. A text is scanned on its own, so a reason's line number is the text's. */
export async function scanTypedText(config: Pick<Config, "wikiAnswers">, ...texts: unknown[]): Promise<InputRefusal | null> {
  const scanner = scannerPath(config);
  if (scanner === null) return null;
  for (const raw of texts) {
    if (raw === undefined || raw === null || raw === "") continue;
    const verdict = await scanAnswerText(scanner, typeof raw === "string" ? raw : JSON.stringify(raw));
    if (verdict.status === "unavailable") {
      return {
        status: 503,
        body: { error: `Teksten kunne ikke kontrolleres for fødselsnummer, så den ble stoppet. ${NOTHING_KEPT} Prøv igjen om litt.`, code: "scanner_unavailable" },
      };
    }
    if (verdict.status === "refused") {
      const found = verdict.reasons.join("; ") + (verdict.omitted ? `; og ${verdict.omitted} til` : "");
      return {
        status: 422,
        body: {
          error: `Teksten ble stoppet fordi den ser ut til å inneholde et fødselsnummer, D-nummer eller H-nummer (${found}). ${NOTHING_KEPT} Ta bort nummeret og prøv igjen. En liste med tall kan bli feiltolket; skriv i så fall ord mellom tallene.`,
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
export async function refuseTypedText(c: Context, config: Pick<Config, "wikiAnswers">, ...texts: unknown[]): Promise<Response | null> {
  const refusal = await scanTypedText(config, ...texts);
  return refusal && c.json(refusal.body, refusal.status);
}

/** The boot log's one line on it. */
export function inputScanBootLine(config: Pick<Config, "wikiAnswers">): string {
  return scannerPath(config) === null
    ? "Chat input is not scanned for national identity numbers: WIKI_ANSWER_SCANNER is not set"
    : "Chat input is scanned for national identity numbers (WIKI_ANSWER_SCANNER): a hit is refused, and so is every text while the scanner cannot run";
}
