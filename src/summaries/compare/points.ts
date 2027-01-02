/**
 * The points of a saved summary: each bullet and each short paragraph, with the
 * heading it stands under. Pure. The input is the source file's text
 * (`sourceTextOfRaw`), fences and muninn's own fact-check block still in it.
 */
import { stripSummaryFactcheckBlock } from "../factcheck-block.ts";
import { findLinksSection } from "../links-section.ts";
import { splitTranscript, stripFencedCode } from "../transcript-split.ts";

/** A line with fewer characters than this, once cleaned, says too little to compare. */
export const MIN_POINT_CHARS = 35;
export const MAX_POINT_CHARS = 600;
/** More than any line of a real summary (1,555). `clean` takes quadratic time: 100,000 dashes took 8 s. */
export const MAX_LINE_CHARS = 2000;

export interface SummaryPoint {
  /** Its place among the summary's points, from 0. */
  n: number;
  /** The heading above it, cleaned; empty when there is none. */
  heading: string;
  text: string;
}

const HEADING = /^#{1,6} /;
const LIST_MARKER = /^(?:[-*+]|\d+[.)])\s+/;
/** A table row, a quote, a picture, html, or a line that opens on a link or a time. */
const NOT_A_POINT = ["[", "|", "<", "!", ">"];
const EMOJI = /[\u{1F000}-\u{1FAFF}\u2600-\u27BF\u2B00-\u2BFF\uFE0F\u200D\u20E3]/gu;

function clean(whole: string): string {
  let line = whole.length > MAX_LINE_CHARS ? [...whole].slice(0, MAX_LINE_CHARS).join("") : whole;
  const isCut = line.length < whole.length;
  line = line.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  if (isCut) line = line.replace(/!(?:\[[^\]]*(?:\](?:\([^)]*)?)?)?$/, "");
  line = line.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // Of a link the cut went through the words stay, of a picture nothing. These are patterns: a `](` or `![`
  // open from earlier on takes the rest of the line too, and brackets or a `!` right before the cut go.
  if (isCut) line = line.replace(/\]\([^)]*$/, "").replace(/\[([^\]]*)\]?$/, "$1");
  return line
    .replace(EMOJI, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[ \-·]+|[ \-·]+$/g, "");
}

export function pointsOf(sourceText: string): SummaryPoint[] {
  // Postgres refuses a NUL.
  const { body } = splitTranscript(stripSummaryFactcheckBlock(sourceText.replaceAll("\0", "")));
  const links = findLinksSection(body);
  const points: SummaryPoint[] = [];
  let heading = "";
  for (const raw of stripFencedCode(links ? body.slice(0, links.start) : body).split("\n")) {
    const line = raw.trim();
    if (HEADING.test(line)) {
      heading = clean(line.replace(/^#+ /, ""));
      continue;
    }
    if (NOT_A_POINT.some((c) => line.startsWith(c))) continue;
    const chars = [...clean(line.replace(LIST_MARKER, ""))];
    if (chars.length < MIN_POINT_CHARS) continue;
    points.push({ n: points.length, heading, text: chars.slice(0, MAX_POINT_CHARS).join("") });
  }
  return points;
}
