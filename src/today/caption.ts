/** The words sent with a save's best slide, as markdown; the page for a day takes its texts and its links from here too. Pure. */
import { formatTelegramHtml, stripHtml } from "../bot/telegram-format.ts";
import { plainText } from "../format/claims.ts";
import { parseBlocks, type Block } from "../format/markdown-ast.ts";
import { sentenceBreaks } from "../format/report-top.ts";
import { formatHms, VIMEO_FRAME_SOURCE } from "../summaries/frames.ts";
import { lineText } from "../watchers/alert-digest.ts";
import { truncateUnits } from "../wiki/ask-chat.ts";
import { savedVideo, videoKey, type Save, type SavedVideo } from "./saves.ts";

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

export function watchUrl({ source, url }: SavedVideo, second: number): string {
  return source === VIMEO_FRAME_SOURCE ? `${url}#t=${second}s` : `${url}&t=${second}s`;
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

/** A single capital with a full stop: far more often an initial or a part of «U.S.» than an end. */
const INITIAL = /(?<![\p{L}\p{N}])\p{Lu}\.[^\p{L}\p{N}]*$/u;

/** As many whole sentences as there is room for; a first one that is longer is cut. */
export function firstSentences(text: string, max = MAX_OPENING): string {
  if (text.length <= max) return text;
  const isEnd = (at: number) => !INITIAL.test(text.slice(0, at)) && !(/\bNo\.$/.test(text.slice(0, at)) && /^\s*\d/.test(text.slice(at)));
  const end = sentenceBreaks(text).findLast((at) => at <= max && isEnd(at));
  return end === undefined ? atWord(text, max) : text.slice(0, end);
}

export function atWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = truncateUnits(text, max - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : undefined).replace(/[\s,;:–—-]+$/, "")}…`;
}
