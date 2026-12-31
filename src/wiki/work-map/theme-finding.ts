/** What a source found, in its own words: a sentence or two of its page or of the saved summary. Pure. */
import { plainText } from "../../format/claims.ts";
import { inProtectedRegion, markdownCodeRegions, parseBlocks } from "../../format/markdown-ast.ts";
import { opening, sentenceEnds, withoutSourceLines } from "../../today/caption.ts";
import { stripFrontmatter } from "../store.ts";

/** Room for a second sentence. No sentence is ever cut. */
const ROOM = 280;
/** A first sentence shorter than this says too little alone. */
const SHORT = 60;

export type FindingFrom = "verdict" | "takeaway" | "opening";
export interface Finding {
  text: string;
  from: FindingFrom;
}

const VERDICT_RE = /<Verdict\b[^<>]*(?<!\/)>([\s\S]*?)<\/Verdict>/g;
/** A sentence that only says what the page is about. */
const ABOUT_RE = /^(?:this|the) (?:page|article|video|note|entry|source|summary|document|talk|episode|post|clip) (?:is|was|covers?|describes?|discusses|explores?|explains|summari[sz]es|collects|looks at|walks through)\b|\bis the subject of\b/i;
/** A sentence that means nothing without the one before it. */
const LEANS_RE = /^\W*(?:Its?|This|These|They|He|She)\b/;

/** The page's first verdict that is a sentence, and not a word in a table. */
export function verdictOf(page: string): Finding | null {
  const code = markdownCodeRegions(page);
  for (const m of page.matchAll(VERDICT_RE)) {
    const text = asText(m[1]!);
    if (!inProtectedRegion(m.index, code) && /[.!?]["”’)]*(?:\s|$)/.test(text)) return { text: shortened(text), from: "verdict" };
  }
  return null;
}

/** From the saved summary's takeaway, or from the page's first paragraph when there is none. */
export function findingWithout(page: string, takeaway: string | null): Finding | null {
  const said = takeaway && asText(takeaway);
  if (said) return { text: shortened(said), from: "takeaway" };
  const text = asText(opening(parseBlocks(withoutSourceLines(stripFrontmatter(page)))));
  if (!text) return null;
  const [first] = sentenceEnds(text);
  const next = first !== undefined && ABOUT_RE.test(text.slice(0, first)) ? text.slice(first).trim() : null;
  if (next === null) return { text: shortened(text), from: "opening" };
  return { text: LEANS_RE.test(next) ? shortened(text, 2) : shortened(next), from: "opening" };
}

/** One line without links, tags or emphasis. What stands in code keeps its signs. */
function asText(markdown: string): string {
  const noTags = markdown.split(/(`+[^`]+`+)/).map((part, i) => (i % 2 ? part : part.replace(/<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>/g, " ")));
  return plainText(noTags.join("")).replace(/\s+([.,;:!?])/g, "$1");
}

/** The first sentence, or the first `least`, and a second when there is room. While what is taken is a question or very short, one more, but never over three. */
function shortened(text: string, least = 1): string {
  const ends = [...sentenceEnds(text), text.length];
  let n = Math.max(least, (ends[1] ?? Infinity) <= ROOM ? 2 : 1);
  const says = (end: number) => end >= SHORT && !/\?["”’)]*$/.test(text.slice(0, end));
  while (n < 3 && n < ends.length && !says(ends[n - 1]!)) n++;
  return text.slice(0, ends[n - 1]).trim();
}
