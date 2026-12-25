/**
 * The two prompts, as they passed the test on real answers. A change here, also
 * a small one, needs that test again.
 */
import type { FetchedPiece } from "./pieces.ts";

export const PLACES_SYSTEM = `You check an answer against the wiki pages it names. The texts are Norwegian.
You get a QUESTION, the CLAIMS of the answer and the PAGES, cut into numbered pieces like [2-17] (page 2, piece 17).
For each claim, find the ONE piece that says most about it FOR THE CASE IN THE QUESTION (who, which country, which year, which kind of membership). A piece about another case, article, year or party is not a match, even if the words look alike. In a table, take the row for the case in the question.
Then say how the piece and the claim fit together:
- "same": the piece says all of the claim: every number, condition and name in the claim stands in the piece or in the question.
- "part": the piece says a part of the claim, and nothing in it goes against the claim.
- "other": the piece is about the same thing for the same case, but says something else than the claim: another number, date, article or name, or yes where the claim says no.
- "none": no piece says anything about the claim. Then "at" is null.
- "opens": the claim says nothing of its own, it only opens a list. Then "at" is null.
Be strict: the reader trusts the mark. Compare every number, name and "not" in the claim with the piece before you answer.
Answer with a JSON array only, one object per claim, in order: [{"c":1,"at":"2-17","fit":"same"}]`;

export const WORDS_SYSTEM = `You get claims from an answer, each with the PLACE on a wiki page that it rests on. The texts are Norwegian. The place says a part of the claim. Name the words of the claim that the place does NOT say.
- Copy the words exactly as they stand in the claim, as short as possible: a number, a name, a condition, a date.
- A thing that the place, its heading or its column names say in other words is said. So is a thing that the QUESTION already says.
- At most three pieces of text for each claim, the most important first. If the place says everything, give an empty list.
Answer with a JSON array only: [{"n":1,"not":["…","…"]}]`;

// `checkPromptResolved` (`src/ai/one-shot.ts`) can log the first 160 characters
// of a prompt, so no question or answer may stand there.
const PLACES_INTRO =
  "This message holds a question that a reader asked, the numbered claims of the answer that the reader got, and the wiki pages that the answer names, cut into numbered pieces.\n\n";
const WORDS_INTRO =
  "This message holds a question that a reader asked, and some numbered claims of the answer that the reader got, each with the place on a wiki page that it rests on, as the page says it.\n\n";

export interface PromptPage {
  name: string;
  pieces: readonly FetchedPiece[];
}

export interface PromptQuestion {
  question: string;
  /** The reader's message before it: a short question may rest on it. */
  earlier?: string | null;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

function asked({ question, earlier }: PromptQuestion): string {
  const before = oneLine(earlier ?? "");
  return `${before ? `EARLIER MESSAGE: ${before}\n\n` : ""}QUESTION: ${oneLine(question)}`;
}

function pageText({ name, pieces }: PromptPage, n: number): string {
  let heading = "";
  const lines = pieces.map((p, k) => {
    const title = p.heading !== heading ? `## ${p.heading || "(another part of the page)"}\n` : "";
    heading = p.heading;
    return `${title}[${n}-${k + 1}] ${p.text}`;
  });
  return `# Page ${n}: ${name}\n${lines.join("\n")}`;
}

/** Call 1: which piece says each claim, and how well. */
export function placesPrompt(q: PromptQuestion, claims: readonly string[], pages: readonly PromptPage[]): string {
  return `${PLACES_INTRO}${asked(q)}\n\nCLAIMS:\n${claims.map((c, i) => `${i + 1}. ${c}`).join("\n")}\n\nPAGES:\n${pages
    .map((p, i) => pageText(p, i + 1))
    .join("\n\n")}\n\nAnswer with the JSON array for claims 1 to ${claims.length}.`;
}

export interface PlacedClaim {
  claim: string;
  page: string;
  piece: FetchedPiece;
}

/** Call 2: which words of each claim its place does not say. */
export function wordsPrompt(q: PromptQuestion, placed: readonly PlacedClaim[]): string {
  const list = placed.map(
    ({ claim, page, piece }, i) =>
      `${i + 1}. CLAIM: ${claim}\n   PLACE: (page «${page}»${piece.heading ? `, heading «${piece.heading}»` : ""}) ${piece.text}`,
  );
  return `${WORDS_INTRO}${asked(q)}\n\n${list.join("\n\n")}\n\nAnswer with the JSON array for 1 to ${placed.length}.`;
}
