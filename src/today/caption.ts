/** The words sent with a save's best slide, as markdown; the page for a day takes its texts from here too. Pure. */
import { formatTelegramHtml, stripHtml } from "../bot/telegram-format.ts";
import { plainText } from "../format/claims.ts";
import { parseBlocks, type Block } from "../format/markdown-ast.ts";
import { sentenceBreaks } from "../format/report-top.ts";
import { formatHms } from "../summaries/frames.ts";
import { lineText } from "../watchers/alert-digest.ts";
import { truncateUnits } from "../wiki/ask-chat.ts";
import { savedVideo, videoKey, watchUrl, type Save } from "./saves.ts";

const MAX_TITLE = 200;
const MAX_OPENING = 300;
/** More than either, so that the cut is made here, between sentences or words. */
const MAX_READ = 600;

/** Below Telegram's 1,024 visible characters by the two limits above. */
export function saveCaption({ title, body, video }: Pick<Save, "title" | "body" | "video">, second: number): string {
  const watch = `Watch from ${formatHms(second).replace(/^00:/, "").replace(/^0/, "")}`;
  const texts = [atWord(lineText(plainText(title), MAX_READ), MAX_TITLE), firstSentences(lineText(opening(parseBlocks(body)), MAX_READ))];
  const markdown = ([name, text]: string[]) => [`**${name}**`, ...(text ? [text] : []), `[${watch}](${watchUrl(video, second)})`].join("\n\n");
  const asWritten = [...texts.filter(Boolean), watch].join("\n\n");
  if (stripHtml(formatTelegramHtml(markdown(texts))) === asWritten) return markdown(texts);
  // A mark that was harmless alone can pair with the title's own, or with one left by a cut.
  return markdown(texts.map((t) => t.replace(/[*~`<>]+|(?<!\w)_+|_+(?!\w)/g, " ").replace(/ +/g, " ").trim()));
}

/** The video a caption links to, as {@link videoKey}, read back from a stored message. */
export function captionVideoKey(markdown: string): string | null {
  const video = savedVideo(/\]\((https:[^()\s]+)\)$/.exec(markdown)?.[1] ?? "");
  return video && videoKey(video);
}

/** The page's first paragraph with words in it, also one inside a component. */
export function opening(blocks: readonly Block[]): string {
  for (const block of blocks) {
    const texts = block.type === "text" ? block.lines.join("\n").split(/\n\s*\n/).map((p) => plainText(p)) : block.type === "component" ? [opening(block.children)] : [];
    const found = texts.find((t) => /\p{L}/u.test(t));
    if (found) return found;
  }
  return "";
}

const SOURCE_LABEL = /^\W*(?:Sources?|(?:Primary )?URLs?)\W*:/;
const LINK = /\[([^[\]]*)\]\(https?:(?:[^\s()]|\([^\s()]*\))*\)/g;
const ADDRESS = /https?:(?:[^\s<>()]|\([^\s<>()]*\))+/g;
const TITLE = /(?<![*\w])\*([^*]+)\*(?!\*)|(?<!\w)_([^_]+)_(?!\w)|"([^"]*)"|“([^“”]*)”|«([^«»]*)»/g;
/** «Site, 2026-01-10 — …», or nothing after the date. */
const NAME_AND_DATE = /^([^\n]*?), \d{4}-\d{2}-\d{2}(?: \/ \d{4}-\d{2}-\d{2})?(?: [—–-]\s|\W*$)/;

/** Three words with a small letter between two marks: a name, «by Someone» and «read on» have fewer, a sentence seldom has. */
const says = (text: string): boolean =>
  text.split(/[,;:.!?()—–\n]| - /).some((part) => (part.match(/(?<![\p{L}\p{N}@/_-])\p{Ll}[\p{L}'’-]*/gu)?.length ?? 0) >= 3);

/**
 * Whether a paragraph only tells where the page comes from. It does when it has
 * a source label, an address, or a name and a date in front, and no sentence of
 * it says anything once addresses, titles and code are taken away. After a name,
 * a date and an address the rest is about the source too, so all of it goes.
 */
function isSourceLine(paragraph: string): boolean {
  const name = NAME_AND_DATE.exec(paragraph)?.[1];
  const dated = name !== undefined && !says(name);
  const address = /https?:/.test(paragraph);
  if (dated && address) return true;
  if (!dated && !address && !SOURCE_LABEL.test(paragraph)) return false;
  // What begins with a small letter is a part of the sentence and no title.
  const unlessTitle = (all: string, text: string) => (/^[^\p{L}\p{N}]*\p{Ll}/u.test(text) ? all : "");
  const rest = paragraph
    .replace(/`[^`]*`/g, ",")
    .replace(LINK, (_, text: string) => unlessTitle(text, text))
    .replace(ADDRESS, (found) => /[.,;:!?'"*_»”]{0,5}$/.exec(found)![0])
    .replace(TITLE, (all, ...texts: (string | undefined)[]) => unlessTitle(all, texts.find((t) => t !== undefined) ?? ""));
  const ended = /[.!?]["'”’)»*_]*\s*$/.test(rest) ? rest.length : (sentenceEnds(rest).at(-1) ?? 0);
  return !says(rest.slice(0, ended));
}

export const withoutSourceLines = (body: string): string => body.split(/\n\s*\n/).filter((p) => !isSourceLine(p)).join("\n\n");

/** A single capital with a full stop, up to the next word: far more often an initial or a part of «U.S.» than an end. */
const INITIALS = /(?<![\p{L}\p{N}])\p{Lu}\.[^\p{L}\p{N}]*/gu;

/** Where a sentence ends in plain text and another follows. Reads the text once, so a long one is no trouble. */
export function sentenceEnds(text: string): number[] {
  const initials = text.matchAll(INITIALS);
  let initial = initials.next().value;
  return sentenceBreaks(text).filter((at) => {
    while (initial && initial.index + initial[0].length < at) initial = initials.next().value;
    return !(initial && initial.index < at) && !(/\bNo\.$/.test(text.slice(Math.max(0, at - 4), at)) && /^\s*\d/.test(text.slice(at)));
  });
}

/** As many whole sentences as there is room for; a first one that is longer is cut. */
export function firstSentences(text: string, max = MAX_OPENING): string {
  if (text.length <= max) return text;
  const end = sentenceEnds(text).findLast((at) => at <= max);
  return end === undefined ? atWord(text, max) : text.slice(0, end);
}

export function atWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = truncateUnits(text, max - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : undefined).replace(/[\s,;:–—-]+$/, "")}…`;
}
