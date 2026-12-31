/**
 * What a slide is called: its headline, when it has one that reads as a
 * headline, else what the model that chose it said it shows. A wrong or broken
 * name is worse than none, so in doubt there is none, and the slide goes by its
 * number and time. Pure.
 */
import { isTurned, type IndexedVideo, type SlideIndex } from "./slide-search.ts";
import type { SlideLine } from "./slide-text.ts";
import { fold, wordAt } from "./slide-words.ts";

/** A headline ends with none of these: more was to come. They say nothing of what a slide is about either. English and Norwegian. */
export const LEADS_ON = new Set(
  "a an the and or but nor of to in on for with by from as at is are was were be been am that which who whom whose this these those it its their your our my his her if than then so not no into onto over under about before after between during while when where how what why because using compare compared via per vs can will would could should may might must has have had do does did i we you they he she og eller som til av på med en et den det de alle om fra er å".split(" ").map((word) => fold(word).text),
);
/** The menus and buttons of a recorded screen. */
const MENU = new Set(
  "file edit view history bookmarks window help tools insert format profiles tab tabs go run terminal selection settings home search share chat post posts new open close save menu options preferences navigate code build debug".split(" "),
);
/** What stands on slides of so many videos is common: a word is then a real one, and a whole large line counts as a site's own label. A few of those are a chart's title that several videos show. */
const COMMON_FROM = 4;
const MAX_NAME = 100;
const MAX_LINES = 3;

/** A list's number, a shell prompt, and a speaker or label before the text. */
const STARTS_AS_ELSE = /^\d+\.|^\$\s|^\p{Lu}\p{Ll}*:\s/u;
/** Code, addresses, times, a line that is cut off, and items beside each other. */
const NOT_PROSE =
  /[{}<>|\\[\]_~^=]|\.(?:com|ai|io|org|net|md|ts|py|js|dev)|@|\d[:.]\d\d\b|[,;:\-–—•·/&+]$|\.\.\.|\s[•·]\s/;
/** Capitals run into small letters («THe»; «GPUs» is a word), and signs an icon was read as. */
const MISREAD = /\p{Lu}{2,}(?!s)\p{Ll}|\s(?:[+*]|#+)\s|\*$|^1\s/u;

const WORD = /\p{L}[\p{L}\p{M}'’‘ʼ´`′‛]*/gu;
/** Each word as the index has it, without apostrophes, and what stands before its apostrophe: «video's» is also «video». */
const wordsIn = (text: string) => (text.match(WORD) ?? []).map((word) => [fold(word).text, fold(word.replace(/['’‘ʼ´`′‛].*/u, "")).text] as const);
const count = (text: string, sign: RegExp) => text.match(sign)?.length ?? 0;

/** A small first letter in a word of prose: not in «iPhone», «main.ts», «snake_case», «gpt-4» or «call()». */
const SMALL_FIRST = /^\p{Ll}(?=[^\s\p{Lu}\d_.()]*(?:\s|$))/u;

/** A slide's description as its name: with a capital first, and cut when it is long, after a word where that leaves half of it. */
export function describedName(about: string): string {
  const text = about.replace(SMALL_FIRST, (letter) => letter.toUpperCase());
  if (text.length <= MAX_NAME) return text;
  const cut = text.slice(0, MAX_NAME - 1);
  const word = cut.lastIndexOf(" ");
  // Half a sign, such as the first part of an emoji, goes too.
  return `${cut.slice(0, word >= MAX_NAME / 2 ? word : undefined).replace(/(?:[\s,;:.–—-]+|[\uD800-\uDBFF])$/, "")}…`;
}

/** The words of a saved document, each as {@link slideName} looks it up. */
export const wordsOf = (text: string): ReadonlySet<string> => new Set(wordsIn(text).flat());

/** An upright label on a chart is high only because it stands. */
const level = (lines: readonly SlideLine[]) => lines.filter((line) => !isTurned(line));
/** Where a headline can begin: in large text, in the upper half. */
const isHigh = ([, , top, , height]: SlideLine) => top < 460 && height >= 24;
const labelOf = ([text]: SlideLine) => fold(text).text;

/** What stands on slides of at least four videos: `words`, for the reader's own misreadings seldom do, and `labels`, whole large lines. */
export interface Common {
  words: ReadonlySet<string>;
  labels: ReadonlySet<string>;
}
const made = new WeakMap<SlideIndex, Common>();

export function commonOn(index: SlideIndex): Common {
  const before = made.get(index);
  if (before) return before;
  const { counts, places, placesStart, slideAt, slides } = index;
  const words = new Set<string>();
  for (let n = 0; n < counts.length; n++) {
    const videos = new Set<IndexedVideo>();
    for (let at = placesStart[n]!; at < placesStart[n + 1]! && videos.size < COMMON_FROM; at++) videos.add(slides[slideAt[places[at]!]!]!.video);
    if (videos.size === COMMON_FROM) words.add(wordAt(n));
  }
  const on = new Map<string, Set<IndexedVideo>>();
  for (const { video, slide } of slides) {
    for (const line of level(slide.lines).filter(isHigh)) {
      const label = labelOf(line);
      on.set(label, (on.get(label) ?? new Set()).add(video));
    }
  }
  const common = { words, labels: new Set([...on].filter(([, videos]) => videos.size >= COMMON_FROM).map(([label]) => label)) };
  made.set(index, common);
  return common;
}

function readsAsHeadline(text: string, known: (word: string) => boolean): boolean {
  const forms = wordsIn(text);
  const words = forms.map(([word]) => word);
  const letters = count(text, /\p{L}/gu);
  if (words.length > 13 || letters < 7 || letters < text.replace(/\s/g, "").length * 0.62) return false;
  if (!/^["“‘«]?[\p{Lu}\d$€£#]/u.test(text) || STARTS_AS_ELSE.test(text) || NOT_PROSE.test(text) || MISREAD.test(text)) return false;
  if (count(text, /["“”]/g) % 2 !== 0 || count(text, /\(/g) !== count(text, /\)/g) || count(text, /«/g) !== count(text, /»/g)) return false;
  const ofMenus = words.filter((word) => MENU.has(word)).length;
  if (LEADS_ON.has(words.at(-1)!) || ofMenus >= 3) return false;
  if (forms.some((form) => !form.some(known))) return false;
  if (words.filter((word) => word.length === 1 && word !== "a" && word !== "i").length > 1) return false;
  return words.filter((word) => word.length >= 3).length >= 2;
}

const below = (line: SlideLine) => line[2] + line[4];

/** The line that goes on with `last`: right below it, in about the same size, and at the same edge or around the same middle. */
function nextLine(lines: readonly SlideLine[], last: SlideLine): SlideLine | undefined {
  const [, left, top, width, height] = last;
  return lines.find(
    (line) =>
      (Math.abs(line[1] - left) < 30 || Math.abs(line[1] + line[3] / 2 - left - width / 2) < 30) &&
      line[2] > top &&
      line[2] - below(last) < height * 0.8 &&
      line[4] > height * 0.8 &&
      line[4] < height * 1.25,
  );
}

/** Whether a line of the same size stands right below without fitting `last`: the headline goes on in a way {@link nextLine} cannot follow. */
function goesOn(lines: readonly SlideLine[], last: SlideLine): boolean {
  const [, left, , width, height] = last;
  return lines.some(
    (line) =>
      line[2] > below(last) - height * 0.5 &&
      line[2] - below(last) < height * 0.7 &&
      line[4] > height * 0.75 &&
      line[4] < height * 1.35 &&
      line[1] < left + width &&
      line[1] + line[3] > left,
  );
}

/** The slide's headline, or "" when it has none that reads as one. */
export function slideName(all: readonly SlideLine[], known: (word: string) => boolean, labels: ReadonlySet<string> = new Set()): string {
  const lines = level(all);
  // A site's own label is none either. It still counts for how large the other text is.
  const own = lines.filter((line) => !labels.has(labelOf(line)));
  const heights = lines.map((line) => line[4]).sort((a, b) => a - b);
  const middle = heights[Math.floor(heights.length / 2)] ?? 0;
  // Larger than the rest, in the upper half. A slide with only a few lines may have them all in one size.
  const large = own.filter((line) => isHigh(line) && (line[4] >= middle * 1.3 || (lines.length <= 5 && line[4] >= 34)));
  const largest = Math.max(...large.map((line) => line[4]));
  for (const first of large.filter((line) => line[4] >= largest * 0.72).sort((a, b) => a[2] - b[2])) {
    const run = [first];
    for (let next = nextLine(own, first); next && run.length < MAX_LINES; next = nextLine(own, next)) run.push(next);
    const unfinished = goesOn(own, run.at(-1)!);
    for (let n = run.length; n > 0; n--) {
      const text = run.slice(0, n).map(([text]) => text).join(" ").replace(/^#+ /, "");
      const whole = /[.!?]$/.test(text) || (n === run.length && !unfinished);
      if (whole && text.length <= MAX_NAME && readsAsHeadline(text, known)) return text;
    }
  }
  return "";
}
