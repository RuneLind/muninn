/** What `who-says-what.ts` leaves for a reader: one page with the kept claims, and the counts. */
import { escapeHtml } from "../src/format/markdown-core.ts";
import { RULES, type Claim, type Rule } from "./who-says-what-rules.ts";

export interface ClaimRow {
  id: string;
  status: "kept" | "dropped" | "not read yet";
  dropped: Rule[];
  claim: Claim;
  date: { when: string; knownFrom: string };
  source: { collection: string; id: string; title: string; author: string | null; url: string | null; second: number | null };
}

export interface Counts {
  question: string;
  finished: boolean;
  stoppedBy: string | null;
  documents: { found: number; summaryOnly: number; nothingNear: number; read: number; notRead: number; unreadable: number; withoutClaims: number };
  claims: { collected: number; broken: number; kept: number; dropped: number; notReadYet: number; byRule: Partial<Record<Rule, number>> };
  models: { collect: string; read: string };
  calls: { made: number; kept: number; failed: number; inputTokens: number; outputTokens: number; usd: number; usdBefore: number };
  seconds: number;
}

const clock = (s: number) => new Date(s * 1000).toISOString().slice(s < 3600 ? 14 : 11, 19);

export function renderPage(question: string, rows: ClaimRow[]): string {
  const kept = rows.filter((r) => r.status === "kept").sort((a, b) => a.claim.speaker.localeCompare(b.claim.speaker));
  const card = ({ id, claim, date, source }: ClaimRow) => {
    const place = `${source.title}${source.second === null ? "" : ` at ${clock(source.second)}`}`;
    return `<article id="${id}">
<h2>${escapeHtml(claim.speaker)} <span>${escapeHtml(claim.short)}</span></h2>
${claim.toldBy ? `<p class="by">Retold by ${escapeHtml(claim.toldBy)}</p>` : ""}
<blockquote>${escapeHtml(claim.quote)}</blockquote>
<p class="from">${source.url ? `<a href="${escapeHtml(source.url)}" rel="noopener noreferrer">${escapeHtml(place)}</a>` : escapeHtml(place)}<br>
${escapeHtml(source.author ?? "")}<br>
${escapeHtml(date.when || "No date")} (${escapeHtml(date.knownFrom)}) · ${id}</p>
</article>`;
  };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(question)}</title>
<style>
:root { color-scheme: light dark; --line: light-dark(#d8d4cc, #45423d); --soft: light-dark(#5f5a52, #b5afa5); --link: light-dark(#1f5fa8, #8ab8ee); }
body { margin: 0 auto; max-width: 84rem; padding: 2rem 1rem; font: 1rem/1.5 system-ui, sans-serif; background: light-dark(#fbfaf7, #1c1b19); color: light-dark(#24221f, #ece8e0); }
main { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(20rem, 100%), 1fr)); gap: 1rem; }
article { border: 1px solid var(--line); border-radius: .5rem; padding: 1rem; overflow-wrap: anywhere; }
h1 { font-size: 1.6rem; } h2 { font-size: 1.15rem; margin: 0; } h2 span { font-weight: 400; } p { margin: .5rem 0; }
.by, .from, .lead { color: var(--soft); font-size: .875rem; }
blockquote { margin: .75rem 0; padding-left: .75rem; border-left: 3px solid var(--line); }
a { color: var(--link); }
</style></head><body>
<h1>${escapeHtml(question)}</h1>
<p class="lead">${kept.length} claim${kept.length === 1 ? "" : "s"} from saved videos and posts, collected and checked by a program and two models. This is what has been saved, not what everybody thinks.</p>
<main>
${kept.map(card).join("\n")}
</main></body></html>
`;
}

export function renderReport(c: Counts): string {
  const rules = Object.entries(c.claims.byRule).sort((a, b) => b[1] - a[1]) as [Rule, number][];
  return `# ${c.question}

${c.finished ? "The run is finished." : `**The run is not finished: ${c.stoppedBy}** Run the same command again to go on; answers already paid for are used again.`}

## Documents
- Found by the search: ${c.documents.found}
- Left out because only a summary is saved: ${c.documents.summaryOnly}
- Left out because no part of the text is near the question: ${c.documents.nothingNear}
- Read: ${c.documents.read}, of which ${c.documents.withoutClaims} gave no claim and ${c.documents.unreadable} gave an answer that could not be read
- Not read yet: ${c.documents.notRead}

## Claims
- Collected: ${c.claims.collected}${c.claims.broken ? ` (and ${c.claims.broken} with a part missing, left out)` : ""}
- Kept: ${c.claims.kept}
- Dropped: ${c.claims.dropped}
- Waiting for the second reader: ${c.claims.notReadYet}

One claim can be dropped for more than one reason.

| Why it was dropped | Claims |
|---|---|
${rules.map(([rule, n]) => `| ${RULES[rule]} (\`${rule}\`) | ${n} |`).join("\n")}

## Calls
- Models: ${c.models.collect} collects, ${c.models.read} reads
- Paid for in this run: ${c.calls.made} (${c.calls.failed} failed). Used again from before: ${c.calls.kept}
- Tokens in this run: ${c.calls.inputTokens} in, ${c.calls.outputTokens} out
- Price: $${c.calls.usd.toFixed(2)} in this run, $${(c.calls.usd + c.calls.usdBefore).toFixed(2)} in this folder
- Time: ${Math.round(c.seconds)} seconds
`;
}
