import { claimsOf } from "../format/claims.ts";
import { withoutSentinelDelimiters } from "../format/markdown-core.ts";
import { restoreParkedSentinels } from "../format/rendered-code.ts";
import { plainSums } from "./plain-sums.ts";
import { formatWebHtml } from "./web-format.ts";

/** The empty place after claim number n, which the page fills with its mark.
 *  Found by its order: the chat's sanitizer strips every attribute but `class`. */
export const SOURCE_SLOT_HTML = '<span class="src-slot"></span>';

export interface AnswerHtmlOptions {
  /** Only for the bubble that fills while the bot writes: a formula in code that is not closed yet stays as written. */
  writing?: boolean;
  /** Put a {@link SOURCE_SLOT_HTML} after each claim, and change nothing else, but that a claim
   *  that ends in an empty component keeps the space before it. Only for a bot whose answers are checked. */
  sourceSlots?: boolean;
}

/**
 * A bot's answer as the web chat shows it. The live answer (on a wiki page's
 * thread too), the reload, the first load and the bubble that fills while the
 * bot writes all call this, so an answer never changes its look on the way.
 * Only the bot's own text belongs here: on a wiki page a `$` is a price.
 */
export function formatAnswerHtml(text: string, opts: AnswerHtmlOptions = {}): string {
  const markdown = plainSums(text, opts);
  if (!opts.sourceSlots) return formatWebHtml(markdown, { tightHeadings: true });
  return withSourceSlots(markdown);
}

/** The claims a check of this answer reads, cut from the text the page shows. */
export const answerClaims = (text: string) => claimsOf(plainSums(text));

function withSourceSlots(markdown: string): string {
  // A NUL in the answer could forge a marker.
  const clean = withoutSentinelDelimiters(markdown);
  const claims = claimsOf(clean);
  let marked = "";
  let from = 0;
  for (const [n, claim] of claims.entries()) {
    // Not behind a place where the line may break (U+200B), or the slot could stand alone on the next.
    const end = from + clean.slice(from, claim.end).replace(/\u200b+$/, "").length;
    marked += clean.slice(from, end) + `\x00SRCSLOT${n}\x00`;
    from = end;
  }
  const html = formatWebHtml(marked + clean.slice(from), { tightHeadings: true });
  return restoreParkedSentinels(html, "SRCSLOT", claims.map(() => SOURCE_SLOT_HTML), []);
}
