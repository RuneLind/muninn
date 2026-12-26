/** What `who-says-what.ts` leaves for a reader: one page with the kept claims, and the counts. */
import { escapeHtml } from "../src/format/markdown-core.ts";
import { formatTimestamp } from "../src/vimeo/vtt.ts";
import { RULES, type Claim, type Rule } from "./who-says-what-rules.ts";

export interface ClaimRow {
  id: string;
  status: "kept" | "dropped" | "waiting";
  dropped: Rule[];
  claim: Claim;
  day: string;
  source: { collection: string; id: string; title: string; author: string; url: string | null; second: number | null };
  /** The readers' answers as they came, first and last. */
  readers: string[];
}
/** One reason a run is not finished, and what helps, each in whole sentences. */
export interface Reason {
  why: string;
  helps: string;
}
export interface Counts {
  question: string;
  /** Every reason the run is not finished; null when it is. */
  stoppedBy: Reason[] | null;
  models: { collect: string; last: string };
  /** Each found document is in exactly one of the counts after `found`. */
  documents: { found: number; noTranscript: number; missing: number; sameAddress: number; nothingNear: number; overLimit: number; withClaims: number; withoutClaims: number; unreadable: number; notRead: number };
  /** `collected` is `kept`, `dropped` and `waiting` together; `broken` had a part missing and is not among them. */
  claims: { collected: number; kept: number; dropped: number; waiting: number; broken: number; byRule: Partial<Record<Rule, number>> };
  /** `--documents` as this run was given it, and how many documents it was to read. */
  documentsOption: { given: number; used: number };
  characters: number;
  money: { calls: number; withoutPrice: number; overThought: number; usd: number; usdThisRun: number; maxUsd: number; limitReached: boolean };
  seconds: number;
}

const NAMES = "A name is spelled as the transcript, the title or the channel spells it. Transcripts are often made by a machine, so a name can be wrong or only half, or be the channel's and not the person's.";
export const many = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
/** Said when a run reads more than it was asked to; else nothing. */
export const raised = ({ given, used }: Counts["documentsOption"]) => (given < used ? `This folder holds answers up to document ${used} of its list. This run was given \`--documents ${given}\` and used ${used}, so that no claim is lost.` : "");
const are = (n: number, noun: string) => `${many(n, noun)} ${n === 1 ? "is" : "are"}`;

export function renderPage(c: Counts, rows: ClaimRow[]): string {
  const kept = rows.filter((r) => r.status === "kept").sort((a, b) => a.claim.speaker.localeCompare(b.claim.speaker));
  const card = ({ id, claim, day, source }: ClaimRow) => {
    const place = escapeHtml(`${source.title}${source.second === null ? "" : ` at ${formatTimestamp(source.second)}`}`);
    // `day` stands in the readers' prompt as well, so it is made whole here.
    const about = `The video ${day.startsWith("saved") ? "was " : ""}${day}.${source.url && source.second === null ? " Its transcript gives no time for the quote, so the link does not lead to it." : ""}`;
    return `<article id="${id}">
<h2>${escapeHtml(claim.speaker)} <span>${escapeHtml(claim.short)}</span></h2>
<blockquote>${escapeHtml(claim.quote)}</blockquote>
<p class="from">${source.url ? `<a href="${escapeHtml(source.url)}" rel="noopener noreferrer">${place}</a>` : place}<br>${escapeHtml(source.author)}<br>${escapeHtml(about)}</p>
</article>`;
  };
  const d = c.documents;
  const left = [d.notRead && `${are(d.notRead, "document")} not read yet`, c.claims.waiting && `${are(c.claims.waiting, "claim")} not checked yet`].filter(Boolean).join(", and ");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(c.question)}</title>
<style>
:root { color-scheme: light dark; --line: light-dark(#d8d4cc, #45423d); --soft: light-dark(#5f5a52, #b5afa5); }
body { margin: 0 auto; max-width: 84rem; padding: 2rem 1rem; font: 1rem/1.5 system-ui, sans-serif; background: light-dark(#fbfaf7, #1c1b19); color: light-dark(#24221f, #ece8e0); }
main { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(20rem, 100%), 1fr)); gap: 1rem; }
article, .stop { border: 1px solid var(--line); border-radius: .5rem; padding: 1rem; overflow-wrap: anywhere; }
h1 { font-size: 1.6rem; } h2 { font-size: 1.15rem; margin: 0; } h2 span { font-weight: 400; } p { margin: .5rem 0; }
.from, .lead { color: var(--soft); font-size: .875rem; }
blockquote { margin: .75rem 0; padding-left: .75rem; border-left: 3px solid var(--line); }
a { color: light-dark(#1f5fa8, #8ab8ee); }
</style></head><body>
<h1>${escapeHtml(c.question)}</h1>
${c.stoppedBy ? `<p class="stop"><strong>This run is not finished.</strong> ${escapeHtml(c.stoppedBy.map((r) => r.why).join(" "))}${left && ` ${left}.`}</p>\n` : ""}<p class="lead">This is a trial. ${escapeHtml(c.models.collect)} picked out what people say in ${many(d.withClaims + d.withoutClaims, "saved video")}${d.unreadable ? `; its answer about ${d.unreadable} more could not be used` : ""}. Claims collected: ${c.claims.collected}. Kept: ${kept.length}. A claim is kept only when its quote stands in the transcript, and first ${escapeHtml(c.models.collect)} and then ${escapeHtml(c.models.last)} find the card fair, each from the title, the opening and the text around the quote.${kept.length ? ` A kept claim can still be wrong: follow the link before you use one. ${NAMES}` : ""} This is what has been saved, not what everybody thinks.</p>
<main>
${kept.map(card).join("\n")}
</main></body></html>
`;
}

/** The report while a run goes on. It holds no numbers: none of them would be true for long. */
export function renderStart(question: string, began: Date, hasPage: boolean): string {
  return `# ${question}

**A run began here at ${began.toISOString().slice(0, 16).replace("T", " ")} UTC.** If it is still going on, wait for it: a second one is refused. If it was cut off, run the same command again: answers already paid for are used again.
${hasPage ? "\n`page.html` and `claims.json` are from the last run that ended.\n" : ""}`;
}

export function renderReport(c: Counts): string {
  const { documents: d, documentsOption: n, claims: k, money: m } = c;
  const rules = (Object.entries(k.byRule) as [Rule, number][]).sort((a, b) => b[1] - a[1]);
  return `# ${c.question}

${c.stoppedBy ? `**The run is not finished.**\n\n${c.stoppedBy.map((r) => `- ${r.why} ${r.helps}`).join("\n")}` : "The run is finished."}

## Documents
- Found by the search: ${d.found}
- Left out because no transcript is saved: ${d.noTranscript}
- Left out because the file is missing or cannot be read: ${d.missing}
- Left out because the same address is there twice: ${d.sameAddress}
- Left out because nothing in the text is near the question: ${d.nothingNear}
- Left out because more were found than \`--documents\`: ${d.overLimit}
- Read, with claims: ${d.withClaims}
- Read, without a claim: ${d.withoutClaims}
- Read, but the answer could not be used: ${d.unreadable}
- Not read yet: ${d.notRead}
${raised(n) && `\n${raised(n)}\n`}
Characters read: ${c.characters}

## Claims
- Collected: ${k.collected}${k.broken ? ` (${k.broken} more had a part missing and are left out)` : ""}
- Kept: ${k.kept}
- Dropped: ${k.dropped}
- Not checked yet: ${k.waiting}

${NAMES}
${rules.length ? `
One claim can be dropped for more than one reason.

| Why it was dropped | Claims |
|---|---|
${rules.map(([rule, n]) => `| ${RULES[rule]} (\`${rule}\`) | ${n} |`).join("\n")}
` : ""}
## Money and time
- Models: ${c.models.collect} collects and reads first, ${c.models.last} reads last
- Used in this folder: $${m.usd.toFixed(2)} of $${m.maxUsd.toFixed(2)}, in ${many(m.calls, "call")}. In this run: $${m.usdThisRun.toFixed(2)}
- Calls with no known price, counted as the most they were thought to cost: ${m.withoutPrice}
- Calls that cost more than they were thought to: ${m.overThought}
- Time of this run: ${Math.round(c.seconds)} seconds
`;
}
