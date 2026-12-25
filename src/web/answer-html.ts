import { plainSums } from "./plain-sums.ts";
import { formatWebHtml } from "./web-format.ts";

/**
 * A bot's answer as the web chat shows it. The live answer (on a wiki page's
 * thread too), the reload, the first load and the bubble that fills while the
 * bot writes all call this, so an answer never changes its look on the way. Only that bubble passes
 * `writing`: a formula in code that is not closed yet stays as written there. Only the bot's own text belongs
 * here: on a wiki page a `$` is a price.
 */
export function formatAnswerHtml(text: string, opts: { writing?: boolean } = {}): string {
  return formatWebHtml(plainSums(text, opts), { tightHeadings: true });
}
