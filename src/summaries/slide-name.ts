/**
 * What a slide is called: its headline, when it has one that reads as a
 * headline. A wrong or broken name is worse than none, so in doubt there is
 * none, and the slide goes by its number and time. Pure.
 */
import type { IndexedVideo, SlideIndex } from "./slide-search.ts";
import type { SlideLine } from "./slide-text.ts";
import { fold, wordAt } from "./slide-words.ts";

/** A headline ends with none of these: more was to come. English and Norwegian. */
const LEADS_ON = new Set(
  "a an the and or but nor of to in on for with by from as at is are was were be been am that which who whom whose this these those it its their your our my his her if than then so not no into onto over under about before after between during while when where how what why because using compare compared via per vs can will would could should may might must has have had do does did i we you they he she og eller som til av på med en et den det de alle om fra er å".split(" ").map((word) => fold(word).text),
);
/** The menus and buttons of a recorded screen. */
const MENU = new Set(
  "file edit view history bookmarks window help tools insert format profiles tab tabs go run terminal selection settings home search share chat post posts new open close save menu options preferences navigate code build debug".split(" "),
);
const KNOWN_FROM = 4;
const MAX_NAME = 100;
const MAX_LINES = 3;

/** A list's number, a shell prompt, and a speaker or label before the text. */
const STARTS_AS_ELSE = /^\d+\s*[.)]|^\$\s|^["“‘«]?\p{Lu}\p{Ll}*\s*[|:•·]\s/u;
/** Code, addresses, times, a line that is cut off, and items beside each other. */
const NOT_PROSE =
  /[{}<>|\\[\]_~^=]|\(\)|:\/\/|www\.|\.(?:com|ai|io|org|net|md|ts|py|js|json|dev)\b|@|\b\d{1,2}[:.]\d\d\b|[,;:\-–—•·(/&+]$|\.\.\.|…|\s[•·]\s/;
/** Capitals run into small letters («THe»; «GPUs» is a word), and signs an icon was read as. */
const MISREAD = /\p{Lu}{2,}\p{Ll}(?!s?\b)|\b\p{Lu}{2,}(?!s)\p{Ll}\b|\s(?:[+*]|#+)\s|\*$|^1\s/u;

const WORD = /\p{L}[\p{L}\p{M}'’‘ʼ´`′‛]*/gu;
/** Each word as the index has it, without apostrophes, and what stands before its apostrophe: «video's» is also «video». */
const wordsIn = (text: string) => (text.match(WORD) ?? []).map((word) => [fold(word).text, fold(word.replace(/['’‘ʼ´`′‛].*/u, "")).text] as const);
const count = (text: string, sign: RegExp) => text.match(sign)?.length ?? 0;

/** The words of a saved document, each as {@link slideName} looks it up. */
export const wordsOf = (text: string): ReadonlySet<string> => new Set(wordsIn(text).flat());

const common = new WeakMap<SlideIndex, ReadonlySet<string>>();

/** The words that stand on slides of at least four videos. The reader's own misreadings seldom do. */
export function commonWords(index: SlideIndex): ReadonlySet<string> {
  let words = common.get(index);
  if (!words) {
    const { counts, places, placesStart, slideAt, slides } = index;
    const onFour = (n: number) => {
      const videos = new Set<IndexedVideo>();
      for (let at = placesStart[n]!; at < placesStart[n + 1]! && videos.size < KNOWN_FROM; at++) videos.add(slides[slideAt[places[at]!]!]!.video);
      return videos.size === KNOWN_FROM;
    };
    const found = new Set<string>();
    for (let n = 0; n < counts.length; n++) if (counts[n]! >= KNOWN_FROM && onFour(n)) found.add(wordAt(n));
    common.set(index, (words = found));
  }
  return words;
}

function readsAsHeadline(text: string, known: (word: string) => boolean): boolean {
  const forms = wordsIn(text);
  const words = forms.map(([word]) => word);
  const letters = count(text, /\p{L}/gu);
  if (words.length > 13 || letters < 7 || letters < text.replace(/\s/g, "").length * 0.62) return false;
  if (!/^["“‘«]?[\p{Lu}\d$€£#]/u.test(text) || STARTS_AS_ELSE.test(text) || NOT_PROSE.test(text) || MISREAD.test(text)) return false;
  if (count(text, /["“”]/g) % 2 !== 0 || count(text, /\(/g) !== count(text, /\)/g) || count(text, /«/g) !== count(text, /»/g)) return false;
  const ofMenus = words.filter((word) => MENU.has(word)).length;
  if (LEADS_ON.has(words.at(-1)!) || ofMenus >= 3 || ofMenus === words.length) return false;
  if (forms.some((form) => form[0].length > 1 && !form.some(known))) return false;
  if (words.filter((word) => word.length === 1 && word !== "a" && word !== "i").length > 1) return false;
  return words.filter((word) => word.length >= 3).length >= 2;
}

const below = (line: SlideLine) => line[2] + line[4];

/** The line that goes on with `last`: right below it, in about the same size, and at the same edge or around the same middle. */
function nextLine(lines: readonly SlideLine[], run: readonly SlideLine[]): SlideLine | undefined {
  const last = run.at(-1)!;
  const [, left, top, width, height] = last;
  return lines.find(
    (line) =>
      !run.includes(line) &&
      (Math.abs(line[1] - left) < 30 || Math.abs(line[1] + line[3] / 2 - left - width / 2) < 30) &&
      line[2] > top &&
      line[2] - below(last) < height * 0.8 &&
      line[4] > height * 0.8 &&
      line[4] < height * 1.25,
  );
}

/** Whether a line of the same size stands right below without fitting the run: the headline goes on in a way {@link nextLine} cannot follow. */
function goesOn(lines: readonly SlideLine[], run: readonly SlideLine[]): boolean {
  const last = run.at(-1)!;
  const [, left, , width, height] = last;
  return lines.some(
    (line) =>
      !run.includes(line) &&
      line[2] > below(last) - height * 0.5 &&
      line[2] - below(last) < height * 0.7 &&
      line[4] > height * 0.75 &&
      line[4] < height * 1.35 &&
      line[1] < left + width &&
      line[1] + line[3] > left,
  );
}

/** The slide's headline, or "" when it has none that reads as one. */
export function slideName(lines: readonly SlideLine[], known: (word: string) => boolean): string {
  const heights = lines.map((line) => line[4]).sort((a, b) => a - b);
  const middle = heights[Math.floor(heights.length / 2)] ?? 0;
  // Larger than the rest, in the upper half. A slide with only a few lines may have them all in one size.
  const large = lines.filter(([, , top, , height]) => top < 460 && height >= 24 && (height >= middle * 1.3 || (lines.length <= 5 && height >= 34)));
  const largest = Math.max(...large.map((line) => line[4]));
  for (const first of large.filter((line) => line[4] >= largest * 0.72).sort((a, b) => a[2] - b[2])) {
    const run = [first];
    for (let next = nextLine(lines, run); next && run.length < MAX_LINES; next = nextLine(lines, run)) run.push(next);
    const unfinished = goesOn(lines, run);
    for (let n = run.length; n > 0; n--) {
      const text = run.slice(0, n).map((line) => line[0].trim()).join(" ").replace(/\s+/g, " ").replace(/^#+ /, "");
      const whole = /[.!?]["”]?$/.test(text) || (n === run.length && !unfinished);
      if (whole && text.length <= MAX_NAME && readsAsHeadline(text, known)) return text;
    }
  }
  return "";
}
