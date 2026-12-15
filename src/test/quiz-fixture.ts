/**
 * A synthetic fag-quiz bank and the wiki page it rests on, for the quiz's
 * tests and spec. Invented content only: muninn is a public repo.
 */

/** The page every fixture question rests on, at `concepts/Harbour fees.md`. */
export const QUIZ_FIXTURE_PAGE_REL = "concepts/Harbour fees.md";
export const QUIZ_FIXTURE_PAGE =
  "---\ntitle: Harbour fees\ntype: concept\n---\n# Harbour fees\n\n" +
  "A **ferry** that docks for less than six hours pays the short-stay fee, as set out in [[entities/Port office|the port office]] rules.\n\n" +
  "Cargo ships always pay the full fee.\n";

/** The sentence the confirmed question quotes, as the page reads once flattened. */
export const QUIZ_FIXTURE_QUOTE = "A ferry that docks for less than six hours pays the short-stay fee, as set out in the port office rules.";

export interface QuizBlockOpts {
  id: string;
  audience?: "fag" | "utvikler";
  quote?: string;
  page?: string;
  fagDecides?: boolean;
  confirmedHash?: string;
  objectionHash?: string;
  question?: string;
  codeNote?: string;
  extra?: string;
  /** Defaults: `Harbour`, `utdatert` (the quote below is the one utdatert needs). */
  topic?: string;
  confluenceStatus?: "stemmer" | "utdatert" | "uenig med koden" | "ikke omtalt";
}

/** One fenced `quiz` block. */
export function quizBlock(o: QuizBlockOpts): string {
  const right = o.fagDecides ? "" : "\n    right: true";
  return [
    "```quiz",
    `id: ${o.id}`,
    `topic: ${o.topic ?? "Harbour"}`,
    `audience: ${o.audience ?? "fag"}`,
    `question: ${o.question ?? "Which fee does a ferry pay for a four-hour stay?"}`,
    "options:",
    "  - text: The full fee",
    `  - text: The short-stay fee${right}`,
    "    note: Ferries under six hours.",
    "  - text: No fee",
    "explanation: |",
    "  A ferry under six hours pays the short-stay fee.",
    "",
    "  Cargo ships always pay the full fee.",
    "confluence:",
    `  status: ${o.confluenceStatus ?? "utdatert"}`,
    "  quote: ferries pay the full fee",
    "  note: The older page predates the short-stay rule.",
    "sources:",
    "  - kind: wiki",
    "    title: Harbour fees",
    "  - kind: confluence",
    "    title: Port tariff",
    "    url: https://example.org/tariff",
    ...(o.codeNote ? [`code_note: ${o.codeNote}`] : []),
    "rests_on:",
    `  page: ${o.page ?? QUIZ_FIXTURE_PAGE_REL}`,
    `  quote: ${JSON.stringify(o.quote ?? QUIZ_FIXTURE_QUOTE)}`,
    ...(o.fagDecides ? ["fag_decides: true"] : []),
    ...(o.confirmedHash ? [`confirmed: {hash: ${o.confirmedHash}, group: fag, date: 2026-12-13, verdicts: 2}`] : []),
    ...(o.objectionHash ? [`objection: {hash: ${o.objectionHash}, date: 2026-12-13, verdict: feil}`] : []),
    ...(o.extra ? [o.extra] : []),
    "```",
  ].join("\n");
}

/** A bank file: a heading and the blocks. */
export function quizBankFile(blocks: string[]): string {
  return `# Harbour questions\n\n${blocks.join("\n\n")}\n`;
}
