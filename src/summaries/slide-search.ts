/**
 * Searching the text on kept slides: plain word matching over an index in
 * memory, with no model and no network. Pure; `slide-index.ts` reads the files.
 */
import { bestSlide, slideKind, type SlideKind } from "../today/best-slide.ts";
import type { FrameSourceName } from "./frames.ts";
import type { SlideLine } from "./slide-text.ts";

export const MAX_QUESTION = 200;
export const MAX_CARDS = 200;
const MAX_MARKS = 24;
const MAX_LINE = 84;

// ── Words ────────────────────────────────────────────────────────────────────

/** Text in small letters without accents and apostrophes, and where each of its characters stood. */
function fold(text: string): { text: string; at: (i: number) => number } {
  if (/^[\x00-\x26\x28-\x7e]*$/.test(text)) return { text: text.toLowerCase(), at: (i) => i };
  let folded = "";
  const from: number[] = [];
  let i = 0;
  for (const char of text) {
    const plain = char.toLowerCase().normalize("NFKD").replace(/[\p{M}'’‘ʼ]/gu, "");
    for (let k = 0; k < plain.length; k++) from.push(i);
    folded += plain;
    i += char.length;
  }
  from.push(text.length);
  return { text: folded, at: (k) => from[k]! };
}

/** One way to read what stands at a place, and where in the line it stands. */
interface Reading {
  word: string;
  from: number;
  to: number;
}

const UNITS: Record<string, string> = { trillion: "t", billion: "b", million: "m", thousand: "k", tn: "t", bn: "b", mn: "m", percent: "%" };
const UNIT = `(?:${Object.keys(UNITS).join("|")})(?![\\p{L}\\p{N}])`;
/** A bar before a figure is the edge of a table's cell. */
const IN_WORD = "(?:[\\p{L}\\p{N}]|\\|(?!\\d))";
/** In turn: a word that begins with a 1 (a misread letter), an amount with its sign and unit, and a word, in which a bar may stand for a letter. */
const TOKEN = new RegExp(
  `1(?!${UNIT})\\p{L}{4,}|([$€£]?)(\\d(?:[\\d.,]*\\d)?)(?:\\s?(${UNIT})|\\s?(%)|(\\p{L}{1,3})(?![\\p{L}\\p{N}]))?|${IN_WORD}*\\p{L}${IN_WORD}*`,
  "gu",
);

/**
 * The places in a folded text, and the ways to read each; the first is the
 * whole of it. «$1 trillion» is an amount and the word «trillion»; `a|b` is
 * perhaps one word and perhaps two cells of a table.
 */
function placesIn(text: string): Reading[][] {
  return [...text.matchAll(TOKEN)].map((m) => {
    const from = m.index;
    const to = from + m[0].length;
    const [whole, sign, number, unit] = m;
    if (number) {
      const amount = sign + number.replace(/,(?=\d{3}(?!\d))/g, "") + (unit ? UNITS[unit] : (m[4] ?? m[5] ?? ""));
      return unit && unit.length > 3 ? [{ word: amount, from, to }, { word: unit, from: to - unit.length, to }] : [{ word: amount, from, to }];
    }
    const parts = whole.includes("|") ? [...whole.matchAll(/[^|]+/g)] : whole.startsWith("1") ? [...whole.matchAll(/^1|(?<=^1).+/g)] : [];
    const readings = parts.flatMap((part) => placesIn(part[0]).flat().map((r) => ({ word: r.word, from: from + part.index + r.from, to: from + part.index + r.to })));
    return [{ word: whole, from, to }, ...readings];
  });
}

/** A word as it is compared. */
interface Term {
  word: string;
  /** The word with I, l, 1 and | as one letter, for the Mac's reader mixes them up. */
  loose: string;
  amount: { sign: string; number: string; unit: string } | null;
}

function termOf(word: string): Term {
  const m = /^([$€£]?)(\d[\d.,]*)(%|\p{L}{0,3})$/u.exec(word);
  const amount = m && { sign: m[1]!, number: m[2]!, unit: m[3]! };
  // Without another letter it may be a number, and a number stays as it is.
  const exact = (amount && amount.unit.length < 2) || !/[^\P{L}il]/u.test(word);
  return { word, loose: exact ? word : word.replace(/[il1|]/g, "l"), amount };
}

/** How well a word on a slide answers a word that was asked for; 0 is not at all. */
function fit(asked: Term, seen: Term): number {
  if (asked.word === seen.word) return 1;
  const a = asked.amount;
  const s = seen.amount;
  if (a && (s || a.unit.length < 2)) {
    return s && a.number === s.number && (!a.sign || a.sign === s.sign) && (!a.unit || a.unit === s.unit) ? 0.6 : 0;
  }
  if (asked.loose === seen.loose) return 0.9;
  if (asked.word.length < 3) return 0;
  if (seen.word.startsWith(asked.word)) return 0.6;
  return seen.loose.startsWith(asked.loose) ? 0.54 : 0;
}

const termsOf = (question: string): Term[] => placesIn(fold(question).text).map(([whole]) => termOf(whole!.word));

/** The words asked for, and for each word on the slides that answers some of them, their numbers. */
interface Asked {
  terms: readonly Term[];
  answers: ReadonlyMap<string, readonly number[]>;
}

/**
 * For each place, the numbers of the asked words that stand there. A single
 * letter or digit counts only beside its neighbour in the question, for the D
 * of «vitamin D» stands on many slides.
 */
function askedAt(places: readonly Reading[][], { terms, answers }: Asked): number[][] {
  const hit = places.map((readings) => readings.flatMap(({ word }) => answers.get(word) ?? []));
  const stands = (place: number, k: number) => hit[place]?.includes(k) ?? false;
  return hit.map((ks, p) => ks.filter((k) => terms[k]!.word.length > 1 || terms.length === 1 || stands(p - 1, k - 1) || stands(p + 1, k + 1)));
}

const inRow = (found: readonly number[][], { terms }: Asked) => found.some((_, p) => terms.every((_, k) => found[p + k]?.includes(k)));

// ── The index ────────────────────────────────────────────────────────────────

export interface IndexedSlide {
  second: number;
  kind: SlideKind;
  lines: readonly SlideLine[];
  /** Each word on it, with the height of the largest text it stands in. */
  words: ReadonlyMap<string, number>;
}

export interface IndexedVideo {
  source: FrameSourceName;
  id: string;
  slides: readonly IndexedSlide[];
}

export function indexSlide(second: number, lines: readonly SlideLine[]): IndexedSlide {
  const words = new Map<string, number>();
  for (const [text, , , , height] of lines) {
    for (const { word } of placesIn(fold(text).text).flat()) words.set(word, Math.max(words.get(word) ?? 0, height));
  }
  return { second, kind: slideKind(lines), lines, words };
}

interface Entry extends Term {
  /** The numbers of the slides it stands on, and beside each its height there. */
  slides: number[];
  heights: number[];
}

export interface SlideIndex {
  videos: readonly IndexedVideo[];
  slides: readonly { video: IndexedVideo; slide: IndexedSlide }[];
  entries: readonly Entry[];
  /** On how many slides a word stands, counted by its loose form. */
  spread: ReadonlyMap<string, number>;
}

export function buildSlideIndex(videos: readonly IndexedVideo[]): SlideIndex {
  const slides = videos.flatMap((video) => video.slides.map((slide) => ({ video, slide })));
  const entries = new Map<string, Entry>();
  const spread = new Map<string, number>();
  for (const [i, { slide }] of slides.entries()) {
    const forms = new Set<string>();
    for (const [word, height] of slide.words) {
      let entry = entries.get(word);
      if (!entry) entries.set(word, (entry = { ...termOf(word), slides: [], heights: [] }));
      entry.slides.push(i);
      entry.heights.push(height);
      forms.add(entry.loose);
    }
    for (const form of forms) spread.set(form, (spread.get(form) ?? 0) + 1);
  }
  return { videos, slides, entries: [...entries.values()], spread };
}

// ── The search ───────────────────────────────────────────────────────────────

/** What is known of a video besides its slides. */
export interface VideoFacts {
  category: string | null;
  date: string | null;
}

export interface SlideQuestion {
  q: string;
  kind: SlideKind | "";
  category: string;
  /** The most cards to answer with. */
  n: number;
}

/** Left, top, width and height in thousandths of the picture. */
export type Mark = [number, number, number, number];

export interface SlideHit {
  video: IndexedVideo;
  second: number;
  /** The line that answers; empty without words to look for. */
  line: string;
  marks: Mark[];
  /** How many more slides of the video match. */
  more: number;
}

export interface SlideAnswer {
  slides: number;
  videos: number;
  /** Matching slides of each kind in the chosen category, and of each category in the chosen kind. */
  kinds: Partial<Record<SlideKind, number>>;
  categories: Record<string, number>;
  hits: SlideHit[];
}

/** The slides that hold all the words, with how well they do, and the words that answer. */
function matching(index: SlideIndex, terms: readonly Term[]): { scores: Map<number, number>; asked: Asked } {
  let scores = new Map<number, number>();
  const answers = new Map<string, number[]>();
  for (const [k, term] of terms.entries()) {
    const best = new Map<number, number>();
    for (const entry of index.entries) {
      const fits = fit(term, entry);
      if (fits === 0) continue;
      answers.set(entry.word, [...(answers.get(entry.word) ?? []), k]);
      const weight = fits * Math.log(1 + index.slides.length / index.spread.get(entry.loose)!);
      for (const [j, i] of entry.slides.entries()) {
        if (k > 0 && !scores.has(i)) continue;
        const score = weight * Math.sqrt(Math.max(1, entry.heights[j]!));
        if (score > (best.get(i) ?? -1)) best.set(i, score);
      }
    }
    scores = new Map([...best].map(([i, score]) => [i, score + (scores.get(i) ?? 0)]));
  }
  const asked = { terms, answers };
  if (terms.length > 1) {
    for (const [i, score] of scores) scores.set(i, score * nearness(index.slides[i]!.slide, asked));
  }
  return { scores, asked };
}

/** Words in a row are worth most, then on one line, then spread. 0 when a single letter stands alone. */
function nearness({ lines }: IndexedSlide, asked: Asked): number {
  const found = lines.map(([text]) => askedAt(placesIn(fold(text).text), asked));
  if (!asked.terms.every((term, k) => term.word.length > 1 || found.some((line) => line.some((ks) => ks.includes(k))))) return 0;
  if (found.some((line) => inRow(line, asked))) return 2.2;
  return found.some((line) => new Set(line.flat()).size === asked.terms.length) ? 1.4 : 1;
}

export function searchSlides(index: SlideIndex, question: SlideQuestion, factsOf: (video: IndexedVideo) => VideoFacts | undefined): SlideAnswer {
  const terms = termsOf(question.q);
  const answer: SlideAnswer = { slides: 0, videos: 0, kinds: {}, categories: {}, hits: [] };
  if (question.q.trim() && terms.length === 0) return answer;
  const facts = new Map(index.videos.map((video) => [video, factsOf(video)]));
  const dateOf = (video: IndexedVideo) => facts.get(video)?.date ?? "";
  const matched = terms.length > 0 ? matching(index, terms) : null;

  const found = new Map<IndexedVideo, { slide: IndexedSlide; score: number }[]>();
  for (const [i, { video, slide }] of index.slides.entries()) {
    const score = matched ? (matched.scores.get(i) ?? 0) * (slide.kind === "screen" ? 0.75 : 1) : slide.lines.length;
    if (score <= 0) continue;
    const category = facts.get(video)?.category ?? "";
    const ofKind = !question.kind || slide.kind === question.kind;
    const ofCategory = !question.category || category === question.category;
    if (ofCategory) answer.kinds[slide.kind] = (answer.kinds[slide.kind] ?? 0) + 1;
    if (ofKind && category) answer.categories[category] = (answer.categories[category] ?? 0) + 1;
    if (!ofKind || !ofCategory) continue;
    answer.slides++;
    const slides = found.get(video);
    if (slides) slides.push({ slide, score });
    else found.set(video, [{ slide, score }]);
  }
  answer.videos = found.size;

  const cards = [...found].map(([video, slides]) => {
    const best = slides.reduce((a, b) => (b.score > a.score ? b : a));
    return { video, slides, best: best.slide, score: matched ? best.score : 0 };
  });
  cards.sort((a, b) => b.score - a.score || dateOf(b.video).localeCompare(dateOf(a.video)) || a.video.id.localeCompare(b.video.id));
  answer.hits = cards.slice(0, question.n).map(({ video, slides, best }) => {
    const more = slides.length - 1;
    if (matched) {
      const marks = best.lines.flatMap((line) => marksOn(line, matched.asked)).slice(0, MAX_MARKS);
      return { video, second: best.second, more, line: answerLine(best.lines, matched.asked), marks };
    }
    const second = bestSlide(new Map(slides.map(({ slide }) => [slide.second, slide.lines]))) ?? best.second;
    return { video, second, more, line: "", marks: [] };
  });
  return answer;
}

/** The line that answers best, cut around its first asked word when it is long. */
function answerLine(lines: readonly SlideLine[], asked: Asked): string {
  const rated = lines.flatMap(([text, , , , height]) => {
    const { text: folded, at } = fold(text);
    const places = placesIn(folded);
    const found = askedAt(places, asked);
    const first = found.findIndex((ks) => ks.length > 0);
    return first < 0 ? [] : [{ text, height, from: at(places[first]![0]!.from), words: new Set(found.flat()).size, row: Number(inRow(found, asked)) }];
  });
  const best = rated.sort((a, b) => b.words - a.words || b.row - a.row || b.height - a.height)[0];
  if (!best) return "";
  const { text } = best;
  if (text.length <= MAX_LINE) return text.trim();
  const from = best.from < 60 ? 0 : text.lastIndexOf(" ", best.from - 24) + 1;
  const to = from + MAX_LINE >= text.length ? text.length : text.lastIndexOf(" ", from + MAX_LINE);
  const cut = text.slice(from, to > best.from ? to : from + MAX_LINE).trim();
  return `${from > 0 ? "…" : ""}${cut}${to < text.length ? "…" : ""}`;
}

const letterWidth = (c: string) => (/[iIljtfr.,:;'|!()[\] ]/.test(c) ? 0.5 : /[mwMW@%]/.test(c) ? 1.5 : /\p{Lu}/u.test(c) ? 1.2 : 1);
const widthOf = (text: string) => [...text].reduce((sum, c) => sum + letterWidth(c), 0);

/** The reader gives one box for a line, so a word's place in it is worked out from how wide its letters are. */
function marksOn([text, left, top, width, height]: SlideLine, asked: Asked): Mark[] {
  const { text: folded, at } = fold(text);
  const places = placesIn(folded);
  const spans: { from: number; to: number }[] = [];
  for (const [p, ks] of askedAt(places, asked).entries()) {
    for (const { word, from, to } of ks.length > 0 ? places[p]! : []) {
      if (!asked.answers.get(word)?.some((k) => ks.includes(k))) continue;
      const last = spans.at(-1);
      if (last && from - last.to <= 2) last.to = Math.max(last.to, to);
      else spans.push({ from, to });
    }
  }
  const unit = width / widthOf(text);
  return spans.map(({ from, to }) => {
    const start = at(from);
    const end = at(to - 1) + 1;
    return [Math.round(left + unit * widthOf(text.slice(0, start))), top, Math.round(unit * widthOf(text.slice(start, end))), height];
  });
}
