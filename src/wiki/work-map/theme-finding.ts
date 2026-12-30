/** What a source found, in its own words: a sentence or two of its page or of the saved summary. Pure. */
import { plainText } from "../../format/claims.ts";
import { inProtectedRegion, markdownCodeRegions, parseBlocks } from "../../format/markdown-ast.ts";
import { opening, sentenceEnds } from "../../today/caption.ts";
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
/** Older pages begin with a line that only says where they come from. */
const SOURCE_LINE_RE = /^\W*(?:Sources?|(?:Primary )?URLs?)\W*:/;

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
  const text = asText(opening(parseBlocks(stripFrontmatter(page).split(/\n\s*\n/).filter((p) => !SOURCE_LINE_RE.test(p)).join("\n\n"))));
  const [first] = sentenceEnds(text);
  const told = first !== undefined && ABOUT_RE.test(text.slice(0, first)) ? text.slice(first).trim() : text;
  return told ? { text: shortened(told), from: "opening" } : null;
}

/** One line without links, tags or emphasis. What stands in code keeps its signs. */
function asText(markdown: string): string {
  const noTags = markdown.split(/(`+[^`]+`+)/).map((part, i) => (i % 2 ? part : part.replace(/<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>/g, " ")));
  return plainText(noTags.join("")).replace(/\s+([.,;:!?])/g, "$1");
}

/** The first sentence, and the next one when there is room. While what is taken is a question or very short, one more. */
function shortened(text: string): string {
  const ends = [...sentenceEnds(text), text.length];
  let end = ends.shift()!;
  if ((ends[0] ?? Infinity) <= ROOM) end = ends.shift()!;
  while (ends.length > 0 && (end < SHORT || /\?["”’)]*$/.test(text.slice(0, end)))) end = ends.shift()!;
  return text.slice(0, end).trim();
}
