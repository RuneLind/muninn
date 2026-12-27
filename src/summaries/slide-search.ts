/**
 * Searching the text on kept slides: plain word matching over an index in
 * memory, with no model and no network. Pure; `slide-index.ts` reads the files,
 * and `slide-words.ts` says what a word is.
 */
import { bestSlide, slideKind, type SlideKind } from "../today/best-slide.ts";
import type { FrameSourceName } from "./frames.ts";
import type { SlideLine } from "./slide-text.ts";
import {
  type Amount,
  amountOf,
  beginningWith,
  beginsWith,
  fold,
  GAP,
  isPlainAmount,
  knownNumber,
  lookalikeGroups,
  lookalikes,
  looseOf,
  numberOf,
  oneLine,
  tokensOf,
  withNumber,
  wordAt,
  wordCount,
} from "./slide-words.ts";

const MAX_QUESTION = 200;
/** Each has a bit of its own in {@link Found.terms}. */
const MAX_WORDS = 12;
export const MAX_CARDS = 200;
const MAX_MARKS = 24;
const MAX_LINE = 84;

// ── The index ────────────────────────────────────────────────────────────────

export interface IndexedSlide {
  second: number;
  kind: SlideKind;
  lines: readonly SlideLine[];
  /** The number of each word on it, line after line, and what stands before each. */
  words: Int32Array;
  gaps: Uint8Array;
  /** Where in `words` each line ends, and how much its size counts. */
  ends: Int32Array;
  sizes: Float32Array;
}

export interface IndexedVideo {
  source: FrameSourceName;
  id: string;
  slides: readonly IndexedSlide[];
}

const letterWidth = (c: string) => (/[iIljtfr.,:;'|!()[\] ]/.test(c) ? 0.5 : /[mwMW@%]/.test(c) ? 1.5 : /\p{Lu}/u.test(c) ? 1.2 : 1);
const ASCII_WIDTHS = Array.from({ length: 128 }, (_, code) => letterWidth(String.fromCharCode(code)));
function widthOf(text: string): number {
  let width = 0;
  for (const c of text) width += ASCII_WIDTHS[c.charCodeAt(0)] ?? letterWidth(c);
  return width;
}

/**
 * The reader's box around a slanted line, an upright one or several at once is
 * tall, but its letters are not. On 126,347 real lines the height was two and a
 * half times the width of a letter or less for 93 in 100, so no more counts.
 */
const MAX_HEIGHT_PER_LETTER = 2.5;
/** Higher than this, a line is upright or steep, or the box lies over several lines. */
const TURNED_HEIGHT_PER_LETTER = 6;
/** The width of a letter as a height: a place is in thousandths of a picture that is 16 wide and 9 high. */
const letterOf = ([text, , , width]: SlideLine) => (width / widthOf(text)) * (16 / 9);
const countedHeight = (line: SlideLine) => Math.min(line[4], MAX_HEIGHT_PER_LETTER * letterOf(line));
export const isTurned = (line: SlideLine) => line[4] > TURNED_HEIGHT_PER_LETTER * letterOf(line);

export function indexSlide(second: number, lines: readonly SlideLine[]): IndexedSlide {
  const tokens = lines.map(([text]) => tokensOf(text));
  const all = tokens.flat();
  let end = 0;
  return {
    second,
    kind: slideKind(lines),
    lines,
    words: Int32Array.from(all, ({ word }) => numberOf(word)),
    gaps: Uint8Array.from(all, ({ gap }) => gap),
    ends: Int32Array.from(tokens, (ofLine) => (end += ofLine.length)),
    sizes: Float32Array.from(lines, (line) => Math.sqrt(Math.max(1, countedHeight(line)))),
  };
}

/** All words of all slides in one row; a place is a place in that row, and a word is its number. */
export interface SlideIndex {
  videos: readonly IndexedVideo[];
  slides: readonly { video: IndexedVideo; slide: IndexedSlide }[];
  words: Int32Array;
  gaps: Uint8Array;
  /** The slide and the size of the line that each place is on. */
  slideAt: Int32Array;
  sizeAt: Float32Array;
  /** Where the places of each slide begin, and one more: the end. */
  slideStart: Int32Array;
  /** The places of word `w` are `places[placesStart[w]]` up to `places[placesStart[w + 1]]`. */
  places: Int32Array;
  placesStart: Int32Array;
  /** On how many slides a word stands. */
  counts: Int32Array;
  /** The word that a misread one is read as; a word that is read as itself has its own number. */
  readAs: Int32Array;
  misreadOf: ReadonlyMap<number, readonly number[]>;
  /** On how many slides a word stands or something that is read as it. */
  spread: Int32Array;
}

const videoOrder = ({ source, id }: IndexedVideo) => `${source}/${id}`;

/** Makes an index in small steps. The caller decides when the next one is taken. */
export function* slideIndexSteps(unordered: readonly IndexedVideo[]): Generator<void, SlideIndex> {
  const videos = [...unordered].sort((a, b) => (videoOrder(a) < videoOrder(b) ? -1 : 1));
  const slides = videos.flatMap((video) => video.slides.map((slide) => ({ video, slide })));
  const size = slides.reduce((sum, { slide }) => sum + slide.words.length, 0);
  const known = wordCount();
  const words = new Int32Array(size);
  const gaps = new Uint8Array(size);
  const slideAt = new Int32Array(size);
  const sizeAt = new Float32Array(size);
  const slideStart = new Int32Array(slides.length + 1);
  const placesStart = new Int32Array(known + 1);
  const counts = new Int32Array(known);
  const lastSlide = new Int32Array(known).fill(-1);
  yield;
  let at = 0;
  for (const [i, { slide }] of slides.entries()) {
    slideStart[i] = at;
    words.set(slide.words, at);
    gaps.set(slide.gaps, at);
    slideAt.fill(i, at, at + slide.words.length);
    let from = 0;
    for (const [l, end] of slide.ends.entries()) {
      sizeAt.fill(slide.sizes[l]!, at + from, at + end);
      from = end;
    }
    for (const word of slide.words) {
      placesStart[word + 1]!++;
      if (lastSlide[word] === i) continue;
      lastSlide[word] = i;
      counts[word]!++;
    }
    at += slide.words.length;
    if (i % 100 === 99) yield;
  }
  slideStart[slides.length] = at;
  for (let word = 0; word < known; word++) placesStart[word + 1]! += placesStart[word]!;
  yield;

  const readAs = Int32Array.from({ length: known }, (_, word) => word);
  const misreadOf = new Map<number, number[]>();
  let looked = 0;
  for (const group of lookalikeGroups()) {
    const seen = group.filter((word) => word < known && counts[word]! > 0);
    if (seen.length < 2) continue;
    const best = seen.reduce((a, b) => (counts[b]! > counts[a]! || (counts[b] === counts[a] && wordAt(b) < wordAt(a)) ? b : a));
    const misread = seen.filter((word) => counts[word]! * 4 <= counts[best]!);
    for (const word of misread) readAs[word] = best;
    if (misread.length > 0) misreadOf.set(best, misread);
    if (++looked % 500 === 0) yield;
  }
  yield;

  const places = new Int32Array(size);
  const next = placesStart.slice();
  const spread = new Int32Array(known);
  lastSlide.fill(-1);
  for (let place = 0; place < size; place++) {
    const word = words[place]!;
    places[next[word]!++] = place;
    const read = readAs[word]!;
    if (lastSlide[read] !== slideAt[place]) {
      lastSlide[read] = slideAt[place]!;
      spread[read]!++;
    }
    if (place % 20_000 === 19_999) yield;
  }
  return { videos, slides, words, gaps, slideAt, sizeAt, slideStart, places, placesStart, counts, readAs, misreadOf, spread };
}

export function buildSlideIndex(videos: readonly IndexedVideo[]): SlideIndex {
  const steps = slideIndexSteps(videos);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

// ── The question ─────────────────────────────────────────────────────────────

/** What was typed in one piece. */
interface Term {
  /** Its parts as one word: «GPT-5.5» is `gpt5.5`. A hyphen keeps two numbers apart: «24/7» is `24-7`. */
  word: string;
  /**
   * Where in `word` a part ends, so that a space may stand there, and what was
   * typed there: `GAP.signs`, `GAP.joined` for a hyphen, `GAP.none` for nothing.
   * `GAP.joined` also stands before a currency's code where nothing was typed.
   */
  parts: ReadonlyMap<number, number>;
  /** «AT&T» is not `att`: it must stand in a row, or as one word of four letters or more. */
  signed: boolean;
}

interface Question {
  terms: Term[];
  /** The numbers of the terms as they were typed: one that was typed twice stands there twice. */
  order: number[];
  /** Whether only its beginning is used. */
  cut: boolean;
}

const join = (a: string, b: string) => (/\d$/.test(a) && /^\d/.test(b) ? `${a}-${b}` : a + b);
/** «99USD» is read as «99-USD»: the slide may have a sign and a space there. */
const CURRENCIES = new Set(["usd", "eur", "gbp", "nok", "sek", "dkk"]);

function questionOf(asked: string): Question {
  const terms: Term[] = [];
  const order: number[] = [];
  const pieces: { word: string; typed: number }[][] = [];
  const whole = oneLine(asked);
  const text = cutQuestion(whole);
  let cut = text !== whole;
  const tokens = tokensOf(text, true);
  for (const [i, { word, gap, from }] of tokens.entries()) {
    // The second readings stand after the words. The question is taken as it was typed.
    if (gap === GAP.none && i > 0) break;
    if (gap >= GAP.joined) pieces.at(-1)!.push({ word, typed: from === tokens[i - 1]!.to ? GAP.none : gap });
    else pieces.push([{ word, typed: GAP.none }]);
  }
  for (const piece of pieces) {
    const parts = new Map<number, number>();
    let word = "";
    for (const { word: part, typed } of piece) {
      if (word) parts.set(word.length, typed);
      word = join(word, part);
      const start = word.length - part.length;
      const cut = CURRENCIES.has(amountOf(part)?.unit ?? "") ? GAP.joined : GAP.none;
      for (const { index } of part.matchAll(/(?<=\d)(?=\p{L})|(?<=\p{L})(?=\d)/gu)) parts.set(start + index, cut);
    }
    // With a word in it, it is a name, and its letters are small: «3D-Kite-4M». Without one, a capital M is a million.
    if (piece.some(({ word: part }) => /^\p{L}/u.test(part))) word = word.toLowerCase();
    const signed = piece.some(({ typed }) => typed === GAP.signs);
    let k = terms.findIndex((term) => term.word === word && term.signed === signed);
    if (k < 0) {
      if (terms.length === MAX_WORDS) {
        cut = true;
        break;
      }
      k = terms.push({ word, parts, signed }) - 1;
    }
    order.push(k);
  }
  return { terms, order, cut };
}

/** Cut between two words, or in the first when it alone is too long. */
function cutQuestion(text: string): string {
  if (text.length <= MAX_QUESTION) return text;
  const space = text.lastIndexOf(" ", MAX_QUESTION);
  return text.slice(0, space > 0 ? space : MAX_QUESTION);
}

// ── Which words answer ───────────────────────────────────────────────────────

const WHOLE = 1;
const BEGINNING = 0.6;
/** How much less a misread word is worth. */
const MISREAD = 0.9;

/** The words that answer, and how well each does. */
type Fits = Map<number, number>;

/** An amount asked for without its sign or unit finds it with; «4m» finds `4m` and `4M`, «4M» only a million. */
function amountFit(asked: Amount | null, seen: Amount | null): number {
  if (!asked || !seen || asked.number !== seen.number) return 0;
  const sameUnit = asked.unit === seen.unit || asked.unit === seen.unit.toLowerCase();
  if ((asked.sign && asked.sign !== seen.sign) || (asked.unit && !sameUnit)) return 0;
  return sameUnit && asked.sign === seen.sign ? WHOLE : BEGINNING;
}

/** The words that are this one or begin with it, also as they are read. */
function wordsFor(index: SlideIndex, word: string, beginnings: boolean): Fits {
  const fits: Fits = new Map();
  const add = (n: number | undefined, fit: number) => {
    if (n === undefined || !(index.counts[n]! > 0) || fit <= (fits.get(n) ?? 0)) return;
    fits.set(n, fit);
  };
  const amount = amountOf(word);
  add(knownNumber(word), WHOLE);
  if (beginnings) {
    if (amount) for (const n of withNumber(amount.number)) add(n, amountFit(amount, amountOf(wordAt(n))));
    if (!isPlainAmount(amount)) for (const n of beginningWith(word)) add(n, BEGINNING);
  }
  for (const [n, fit] of [...fits]) for (const misread of index.misreadOf.get(n) ?? []) add(misread, fit * MISREAD);
  return fits;
}

/** A term that stands on several places in a row. */
interface Run {
  from: number;
  to: number;
  fit: number;
}

/** Where a term stands in parts: `e-mail` and `real time` for «email» and «realtime». */
function runsFor(index: SlideIndex, { word, parts }: Term): Run[] {
  const { words, gaps, readAs, places, placesStart } = index;
  const runs: Run[] = [];
  /** Follows the row from a place on which the word has been read up to `at`. */
  const follow = (from: number, place: number, at: number, fit: number): void => {
    const next = place + 1;
    const gap = next < words.length ? gaps[next]! : GAP.none;
    const typed = parts.get(at);
    const rest = word.slice(word[at] === "-" ? at + 1 : at);
    const twoWords = typed === undefined && gap === GAP.space;
    if (gap === GAP.none || gap === GAP.other || (gap === GAP.apart && !typed)) return;
    if (gap !== GAP.joined && typed === undefined && !(twoWords && from === place && at >= 4 && rest.length >= 4)) return;
    const seen = words[next]!;
    for (const n of readAs[seen] === seen ? [seen] : [seen, readAs[seen]!]) {
      const written = wordAt(n);
      // «kite4m» finds `Kite 4M`.
      const text = rest.startsWith(written) ? written : written.toLowerCase();
      const fitNow = (n === seen ? fit : fit * MISREAD) * (typed === GAP.signs && gap === GAP.space ? BEGINNING : 1);
      if (text === rest) return void runs.push({ from, to: next, fit: fitNow });
      const amount = gap === GAP.joined && typed ? amountFit(amountOf(rest), amountOf(written)) : 0;
      if (amount > 0) return void runs.push({ from, to: next, fit: fitNow * amount });
      // «datacenter» is `data centers`, but «codebase» is not `code baseline`.
      if (twoWords && text === `${rest}s`) return void runs.push({ from, to: next, fit: fitNow * BEGINNING });
      if (!twoWords && beginsWith(text, rest) && (rest.length >= 3 || /\d$/.test(rest))) return void runs.push({ from, to: next, fit: fitNow * BEGINNING });
      if (!twoWords && beginsWith(rest, text)) return follow(from, next, word.length - rest.length + text.length, fitNow);
    }
  };
  for (let at = 1; at < word.length; at++) {
    if (!beginsWith(word, word.slice(0, at)) || (at > 1 && word[at - 1] === "-")) continue;
    const start = word.slice(0, at);
    const first = knownNumber(start);
    const firsts: [n: number, fit: number][] = first === undefined ? [] : [[first, WHOLE], ...(index.misreadOf.get(first) ?? []).map((n): [number, number] => [n, MISREAD])];
    const amount = amountOf(start);
    for (const n of amount ? withNumber(amount.number) : []) {
      const fit = amountFit(amount, amountOf(wordAt(n)));
      // «20/month» finds `$20/month`, but «15m» does not find `$15/m`. «4mkite» finds `4M-Kite`.
      if (n !== first && (parts.get(at) || fit === WHOLE)) firsts.push([n, fit]);
    }
    for (const [n, fit] of firsts) {
      if (fit === 0 || n >= index.counts.length) continue;
      // `20% month` is not «20/month», but `10–20%` is «10-20».
      const touching = amount !== null && !amount.unit && amountOf(wordAt(n))!.unit !== "";
      for (let i = placesStart[n]!; i < placesStart[n + 1]!; i++) {
        const place = places[i]!;
        // «today» does not stand in `day-to-day`.
        if (parts.size === 0 && gaps[place] === GAP.joined) continue;
        if (touching && gaps[place + 1] !== GAP.joined) continue;
        follow(place, place, at, fit);
      }
    }
  }
  return runs;
}

/** A misreading on one or two slides answers a word that stands on none. */
function lookalikeOf(index: SlideIndex, word: string): Fits {
  const loose = looseOf(word);
  const seen = loose === null ? [] : lookalikes(loose).filter((n) => index.counts[n]! > 0 && index.counts[n]! <= 2);
  return new Map(seen.map((n) => [n, MISREAD]));
}

// ── Where they stand ─────────────────────────────────────────────────────────

/** Where the terms of a question stand. */
interface Found {
  index: SlideIndex;
  question: Question;
  /** For each place the terms that begin there: the first is 1, the second 2, the third 4 … */
  terms: Uint16Array;
  /** The last place of a term that stands on more than one, by {@link key}. */
  runEnds: Map<number, number>;
  /** The places where one word is the two terms at `i` and `i + 1` of the order, by {@link key}. */
  pairs: Set<number>;
  /** The slides that hold all terms, and how well. */
  scores: Map<number, number>;
}

/** A question of {@link MAX_QUESTION} characters has fewer words than this. */
const key = (place: number, k: number) => place * MAX_QUESTION + k;

function find(index: SlideIndex, question: Question): Found {
  const { terms: asked, order } = question;
  const { places, placesStart, slideAt, sizeAt, gaps, counts, readAs, spread, slides } = index;
  const terms = new Uint16Array(index.words.length);
  const runEnds = new Map<number, number>();
  const pairs = new Set<number>();
  const found: Found = { index, question, terms, runEnds, pairs, scores: new Map() };
  const each = (n: number, visit: (place: number) => void) => {
    for (let i = placesStart[n]!; i < placesStart[n + 1]!; i++) visit(places[i]!);
  };

  const runsEnd = new Set<number>();
  const answers = asked.map((term, k) => {
    let words = term.signed && term.word.length < 4 ? new Map() : wordsFor(index, term.word, !term.signed);
    const runs = runsFor(index, term);
    if (words.size === 0 && runs.length === 0 && !term.signed) words = lookalikeOf(index, term.word);
    for (const n of words.keys()) each(n, (place) => (terms[place]! |= 1 << k));
    for (const { from, to } of runs) {
      terms[from]! |= 1 << k;
      runEnds.set(key(from, k), to);
      runsEnd.add(key(to, k));
    }
    return { words, runs };
  });

  // A single letter or digit counts only beside its neighbour in the question.
  const alone: [place: number, k: number][] = [];
  for (const [k, { word }] of asked.entries()) {
    if (word.length > 1 || asked.length === 1) continue;
    const before = order.flatMap((o, i) => (o === k && i > 0 ? [order[i - 1]!] : []));
    const after = order.flatMap((o, i) => (o === k && i + 1 < order.length ? [order[i + 1]!] : []));
    for (const n of answers[k]!.words.keys()) {
      each(n, (place) => {
        const hasBefore = gaps[place] !== GAP.none && before.some((b) => runsEnd.has(key(place - 1, b)) || terms[place - 1]! & (1 << b));
        const hasAfter = place + 1 < terms.length && gaps[place + 1] !== GAP.none && after.some((a) => terms[place + 1]! & (1 << a));
        if (!hasBefore && !hasAfter) alone.push([place, k]);
      });
    }
  }
  for (const [place, k] of alone) terms[place]! &= ~(1 << k);

  // Two words are also answered by the one that they make.
  for (let i = 0; i + 1 < order.length; i++) {
    const [a, b] = [order[i]!, order[i + 1]!];
    if (a === b || asked[a]!.signed || asked[b]!.signed) continue;
    const [first, second] = [asked[a]!.word, asked[b]!.word];
    for (const [n, fit] of wordsFor(index, join(first, second).toLowerCase(), first.length >= 4 && second.length >= 4)) {
      for (const k of [a, b]) answers[k]!.words.set(n, Math.max(fit, answers[k]!.words.get(n) ?? 0));
      each(n, (place) => {
        terms[place]! |= (1 << a) | (1 << b);
        pairs.add(key(place, i));
      });
    }
  }

  const { scores } = found;
  const sum = new Float64Array(slides.length);
  const holds = new Int32Array(slides.length);
  const best = new Float64Array(slides.length);
  const whole = new Int32Array(slides.length);
  for (const [k, { words, runs }] of answers.entries()) {
    let rarity = 0;
    const count = (place: number) => {
      const slide = slideAt[place]!;
      if (whole[slide] === k + 1 || !(terms[place]! & (1 << k))) return;
      whole[slide] = k + 1;
      rarity++;
    };
    for (const [n, fit] of words) if (fit >= MISREAD) each(n, count);
    for (const { from, fit } of runs) if (fit > BEGINNING) count(from);
    const worth = (place: number, weight: number) => {
      const slide = slideAt[place]!;
      if (holds[slide]! < k || !(terms[place]! & (1 << k))) return;
      const score = weight * sizeAt[place]!;
      if (holds[slide] === k) {
        holds[slide] = k + 1;
        best[slide] = score;
      } else if (score > best[slide]!) best[slide] = score;
    };
    const weightOf = (fit: number, seen: number) => fit * Math.log(1 + slides.length / Math.max(1, rarity, fit >= MISREAD ? 0 : seen));
    for (const [n, fit] of words) {
      const weight = weightOf(fit, Math.max(counts[n]!, spread[readAs[n]!]!));
      each(n, (place) => worth(place, weight));
    }
    const inRows = new Set(runs.map(({ from }) => slideAt[from]!)).size;
    for (const { from, fit } of runs) worth(from, weightOf(fit, inRows));
    for (let i = 0; i < slides.length; i++) if (holds[i] === k + 1) sum[i]! += best[i]!;
  }
  for (let i = 0; i < slides.length; i++) if (asked.length > 0 && holds[i] === asked.length) scores.set(i, sum[i]!);
  if (asked.length > 1) for (const [i, score] of scores) scores.set(i, score * nearness(found, i));
  return found;
}

/** The last place of a row that begins here and holds the whole question, or -1. */
function rowFrom({ index: { gaps }, question: { order }, terms, runEnds, pairs }: Found, place: number): number {
  let at = place;
  for (let i = 0; i < order.length; i++) {
    if (at >= terms.length || (i > 0 && gaps[at] === GAP.none)) return -1;
    if (pairs.has(key(at, i))) i++;
    else if (!(terms[at]! & (1 << order[i]!))) return -1;
    else at = runEnds.get(key(at, order[i]!)) ?? at;
    at++;
  }
  return at - 1;
}

/** Words in a row are worth most, then on one line, then spread. */
function nearness(found: Found, i: number): number {
  const { index, terms, question } = found;
  const { ends } = index.slides[i]!.slide;
  let place = index.slideStart[i]!;
  let nearest = 1;
  for (const end of ends) {
    let onLine = 0;
    for (; place < index.slideStart[i]! + end; place++) {
      if (terms[place] === 0) continue;
      onLine |= terms[place]!;
      if (rowFrom(found, place) >= 0) return 2.2;
    }
    if (onLine === 2 ** question.terms.length - 1) nearest = 1.4;
  }
  return nearest;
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
  /** Whether only the beginning of the question was used. */
  cut: boolean;
  /** Matching slides of each kind in the chosen category, and of each category in the chosen kind. */
  kinds: Partial<Record<SlideKind, number>>;
  categories: Record<string, number>;
  hits: SlideHit[];
}

export function searchSlides(index: SlideIndex, question: SlideQuestion, factsOf: (video: IndexedVideo) => VideoFacts | undefined): SlideAnswer {
  const wanted = questionOf(question.q);
  const answer: SlideAnswer = { slides: 0, videos: 0, cut: wanted.cut, kinds: {}, categories: {}, hits: [] };
  if (question.q.trim() && wanted.terms.length === 0) return answer;
  const words = wanted.terms.length > 0 ? find(index, wanted) : null;

  const categories = new Map<string, number>();
  const found = new Map<IndexedVideo, { facts: VideoFacts | undefined; best: number; score: number; slides: number[] }>();
  let facts: VideoFacts | undefined;
  for (const [i, { video, slide }] of index.slides.entries()) {
    if (video !== index.slides[i - 1]?.video) facts = factsOf(video);
    const score = words ? (words.scores.get(i) ?? 0) * (slide.kind === "screen" ? 0.75 : 1) : slide.lines.length;
    if (score <= 0) continue;
    const category = facts?.category ?? "";
    const ofKind = !question.kind || slide.kind === question.kind;
    const ofCategory = !question.category || category === question.category;
    if (ofCategory) answer.kinds[slide.kind] = (answer.kinds[slide.kind] ?? 0) + 1;
    if (ofKind && category) categories.set(category, (categories.get(category) ?? 0) + 1);
    if (!ofKind || !ofCategory) continue;
    answer.slides++;
    const card = found.get(video);
    if (!card) found.set(video, { facts, best: i, score, slides: [i] });
    else {
      card.slides.push(i);
      if (score > card.score) Object.assign(card, { best: i, score });
    }
  }
  answer.videos = found.size;
  answer.categories = Object.fromEntries(categories);

  const cards = [...found].map(([video, card]) => ({ video, ...card, score: words ? card.score : 0, date: card.facts?.date ?? "" }));
  cards.sort((a, b) => b.score - a.score || (a.date === b.date ? 0 : a.date < b.date ? 1 : -1) || (videoOrder(a.video) < videoOrder(b.video) ? -1 : 1));
  answer.hits = cards.slice(0, question.n).map(({ video, slides, best }) => {
    const more = slides.length - 1;
    const second = index.slides[best]!.slide.second;
    if (words) return { video, second, more, ...placesOn(words, best) };
    const texts = new Map(slides.map((i) => [index.slides[i]!.slide.second, index.slides[i]!.slide.lines]));
    return { video, second: bestSlide(texts) ?? second, more, line: "", marks: [] };
  });
  return answer;
}

/** The line that answers best, and the marks on the words. Only the rows are marked when there is one. */
function placesOn(found: Found, i: number): { line: string; marks: Mark[] } {
  const { index, terms, runEnds, question } = found;
  const { lines, ends, sizes } = index.slides[i]!.slide;
  const answering: { line: SlideLine; size: number; rows: boolean; holds: number; spans: Span[] }[] = [];
  let start = index.slideStart[i]!;
  for (const [l, end] of ends.entries()) {
    const stop = index.slideStart[i]! + end;
    const rows: [number, number][] = [];
    const words: [number, number][] = [];
    let holds = 0;
    for (let place = start; place < stop; place++) {
      if (terms[place] === 0) continue;
      const last = question.order.length > 1 ? rowFrom(found, place) : -1;
      if (last >= 0) rows.push([place, last]);
      for (let k = 0; k < question.terms.length; k++) {
        if (!(terms[place]! & (1 << k))) continue;
        holds |= 1 << k;
        words.push([place, runEnds.get(key(place, k)) ?? place]);
      }
    }
    if (words.length > 0) answering.push({ line: lines[l]!, size: sizes[l]!, rows: rows.length > 0, holds: bits(holds), spans: spansOf(lines[l]!, rows.length > 0 ? rows : words, start) });
    start = stop;
  }
  const hasRow = answering.some(({ rows }) => rows);
  const marked = answering.filter(({ rows }) => rows || !hasRow);
  const best = [...answering].sort((a, b) => b.holds - a.holds || Number(b.rows) - Number(a.rows) || b.size - a.size)[0];
  return {
    line: best ? shownLine(best.line[0], best.spans[0]!) : "",
    marks: marked.flatMap(({ line, spans }) => (isTurned(line) ? [boxOf(line)] : spans.map((span) => markOn(line, span)))).slice(0, MAX_MARKS),
  };
}

const bits = (n: number) => n.toString(2).replaceAll("0", "").length;

/** From and to in the text of a line. */
type Span = [number, number];

/** The places of a line as parts of its text; those that touch are one. */
function spansOf([text]: SlideLine, places: readonly [number, number][], start: number): Span[] {
  const { at } = fold(text);
  const tokens = tokensOf(text);
  const spans: Span[] = [];
  for (const [from, to] of places.map(([a, b]): Span => [tokens[a - start]!.from, tokens[b - start]!.to]).sort((a, b) => a[0] - b[0])) {
    const last = spans.at(-1);
    if (last && from - last[1] <= 2) last[1] = Math.max(last[1], to);
    else spans.push([from, to]);
  }
  return spans.map(([from, to]) => [at(from), at(to)]);
}

const boxOf = ([, left, top, width, height]: SlideLine): Mark => [left, top, width, height];

/** The reader gives one box for a line, so a word's place in it is worked out from how wide its letters are. */
function markOn([text, left, top, width, height]: SlideLine, [from, to]: Span): Mark {
  const unit = width / widthOf(text);
  return [Math.round(left + unit * widthOf(text.slice(0, from))), top, Math.round(unit * widthOf(text.slice(from, to))), height];
}

/** The line, cut around the word that answers when it is long. */
function shownLine(text: string, [from, to]: Span): string {
  if (text.length <= MAX_LINE) return text.trim();
  let start = from < 60 ? 0 : text.lastIndexOf(" ", from - 24) + 1;
  if (Math.min(to, from + MAX_LINE) - start > MAX_LINE) start = Math.max(0, Math.min(from, to - MAX_LINE + 24));
  const space = text.lastIndexOf(" ", start + MAX_LINE);
  const end = start + MAX_LINE >= text.length ? text.length : space >= to ? space : start + MAX_LINE;
  // A cut may go through a sign that is two characters long.
  const cut = text.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "").trim();
  return `${start > 0 ? "…" : ""}${cut}${end < text.length ? "…" : ""}`;
}
