/**
 * What code can hold a story text against: the writer's answer against the
 * wiki pages, the checker's verdicts against the words spoken. Pure. A text
 * that breaks a rule is taken out alone; the others stand.
 */
import { z } from "zod";
import type { StorySource } from "./theme-story-prompt.ts";
import type { StoryTurn } from "./theme-story-schema.ts";

const HEAD_WORDS_MAX = 14;
const TURN_WORDS_MAX = 50;
const OVERTAKEN_WORDS_MAX = 40;
/** The turns the writer is asked for: on a theme's first night, and on a later one. */
const TURNS_MAX = { first: 6, later: 2 };
const QUOTE_WORDS_MIN = 5;
const PIECE_WORDS_MIN = 2;

/**
 * Words alone: no markup, one kind of quote and dash, one space, lower case.
 * It runs in the server's own thread on text from outside, so each pattern
 * stops at the sign it could begin again on, which keeps the time linear.
 */
export const norm = (text: string): string =>
  text
    .replace(/[\p{Cf}\u034f\ufe00-\ufe0f]/gu, "")
    // A transcript's time heading: put in between two pieces of what was said.
    .replace(/### \[\d{1,2}:\d{2}:\d{2}\]/g, " ")
    .replace(/<\/?[A-Za-z][^<>\n]*>/g, "")
    .replace(/\[\[(?:[^[\]|]*\|)?([^[\]]*)\]\]/g, "$1")
    .replace(/\[([^[\]]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1")
    .replace(/[*_`\\]/g, "")
    .replace(/[“”«»„]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** A model's text as it is stored: one line, with no control or direction characters. */
const plainLine = (text: string): string => text.replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();

/** Without the marks and stops around it, which are often not from the source. */
function bare(text: string): string {
  let [from, to] = [0, text.length];
  while (from < to && `"'.,;: `.includes(text[from]!)) from++;
  while (to > from && `"'.,;: `.includes(text[to - 1]!)) to--;
  return text.slice(from, to);
}

const spokenWords = (text: string): number => text.split(" ").filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
const wordsOf = (text: string): number => text.trim().split(/\s+/).length;

/**
 * The one rule for a proof and for evidence: at least five words that stand in
 * `text`, which has passed `norm`. A cut («…») may split them into pieces of
 * two words or more, in the order they stand there.
 */
function standsIn(quote: string, text: string | undefined): boolean {
  const whole = bare(norm(quote));
  const pieces = whole.split(/\[?\.{3,}\]?/).map(bare).filter(Boolean);
  if (text === undefined || pieces.reduce((n, p) => n + spokenWords(p), 0) < QUOTE_WORDS_MIN) return false;
  // A source can have «…» of its own.
  if (text.includes(whole)) return true;
  let from = 0;
  return pieces.every((piece) => {
    const at = spokenWords(piece) < PIECE_WORDS_MIN ? -1 : text.indexOf(piece, from);
    from = at + piece.length;
    return at >= 0;
  });
}

/** The numbers of a text, one way of writing for each: `1,200` is 1200, `2026-10-07` is 2026, 10 and 7. */
function numbersIn(text: string): string[] {
  const plain = norm(text).replace(/(?<!\d)(\d{4})-(\d\d)-(\d\d)(?!\d)/g, (_, y, m, d) => ` ${y} ${Number(m)} ${Number(d)} `);
  return (plain.match(/\d[\d.,]*\d|\d/g) ?? []).map((n) => n.replace(/,(?=\d{3}(?!\d))/g, ""));
}

/** The two ways to read digits with a space between them: `1 200` is 1200, and «the X2 128 GB» is 2 and 128. Nothing in the signs tells which. */
const numberReadings = (text: string): [joined: string[], apart: string[]] => [
  numbersIn(text.replace(/(?<![\d.,:-])\d{1,3}(?:[ \u00a0\u2009\u202f]\d{3})+(?!\d)/g, (n) => n.replace(/\D/g, ""))),
  numbersIn(text),
];

const MONTHS = ["january|jan", "february|feb", "march|mar", "april|apr", "may", "june|jun", "july|jul", "august|aug", "september|sept|sep", "october|oct", "november|nov", "december|dec"];

/** Is `day` written in `text` (in lower case) as a date: `2026-02-24` (or with `/`, as in an address), «February 24th», «24 Feb»? A year after it must be the day's; with none, the day must be less than a year before `saved`, when the text was saved. */
function namesDay(text: string, day: string, saved: string): boolean {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const month = `(?:${MONTHS[m - 1]})\\.?`;
  const nth = `0?${d}(?:st|nd|rd|th)?`;
  // «25,2019», «**25**, 2019», «25 (2019)», «25 of 2019».
  const year = `(?:(?:[^\\p{L}\\d]{1,6}|,?\\s+(?:of\\s+)?)((?:19|20)\\d\\d))?(?!\\d)`;
  if (new RegExp(`(?<!\\d)${y}(?:([-/.])0?${m}\\1(?:0?${d})|${day.slice(5).replace("-", "")})(?!\\d)`).test(text)) return true;
  const isLast = day <= saved && saved < `${y + 1}${day.slice(4)}`;
  return [`(?<![a-z])${month}\\s+${nth}${year}`, `(?<!\\d)${nth}\\.?\\s+(?:of\\s+)?${month}(?![a-z])${year}`].some((p) =>
    [...text.matchAll(new RegExp(p, "gu"))].some((found) => found[1] === undefined ? isLast : Number(found[1]) === y),
  );
}

interface SourceWords {
  saved: string;
  published: string;
  page: string;
  original: string;
  pageNumbers: ReadonlySet<string>;
  originalNumbers: ReadonlySet<string>;
  /** Page and original with their addresses, in lower case: where a day can stand. */
  raw: string;
}

/** Each source's words and numbers, made once for a theme. */
export function sourceWords(sources: readonly StorySource[]): ReadonlyMap<string, SourceWords> {
  return new Map(
    sources.map((s) => [
      s.id,
      {
        saved: s.saved,
        published: s.published,
        page: norm(s.page),
        original: norm(s.original),
        pageNumbers: new Set([s.page, s.title].flatMap(numberReadings).flat()),
        originalNumbers: new Set(numberReadings(s.original).flat()),
        raw: `${s.page}\n${s.original}`.toLowerCase(),
      },
    ]),
  );
}
type Words = ReturnType<typeof sourceWords>;

const line = z.string().transform(plainLine);
const filled = line.refine((s) => s !== "");
const turnItem = z.object({ head: filled, text: filled, day: z.string(), src: z.array(z.string()).min(1), proof: z.array(z.object({ src: z.string(), quote: z.string() })) });
const wholeNumber = z.union([z.number().int(), z.string().regex(/^\d+$/).transform(Number)]);
const outdatedItem = z.object({ turn: wholeNumber, why: filled, src: z.array(z.string()).min(1) });

export type StoryItem = { id: string; text: string; src: string[] } & (
  | { kind: "turn"; head: string; day: string; proof: { src: string; quote: string }[] }
  | { kind: "overtaken"; turnId: string; earlier: { day: string; head: string; text: string } }
);
/** A text that was taken out, and why, without a word of it. */
export interface TakenOut {
  id: string;
  why: string[];
}

type TurnWords = Pick<StoryTurn, "day" | "head" | "text">;
/** Two turns that say the same: the same text, or the same head on the same day. */
export const sameTurn = (a: TurnWords, b: TurnWords): boolean => norm(a.text) === norm(b.text) || (a.day === b.day && norm(a.head) === norm(b.head));

const isDay = (day: string): boolean => {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === day;
};

/** The sources the items cite: the ones whose originals the checker is given. */
export const citedBy = (items: readonly StoryItem[]): ReadonlySet<string> => new Set(items.flatMap((i) => i.src));

/**
 * The rules an item breaks. `before`: the turns it may not say again. After the
 * checker, `evidenceFrom` needs no proof from its page, and in a fix a number
 * may also be from the original (`originalToo`).
 */
function faultsOf(item: StoryItem, sources: Words, before: readonly TurnWords[], { originalToo = false, evidenceFrom = "" } = {}): string[] {
  const why: string[] = [];
  const cited = item.src.map((id) => sources.get(id));
  if (cited.includes(undefined)) why.push("a source it was not given");
  const known = new Set(item.kind === "overtaken" ? numberReadings(`${item.earlier.head} ${item.earlier.text}`).flat() : []);
  const stands = (n: string) => known.has(n) || cited.some((s) => s && (s.pageNumbers.has(n) || (originalToo && s.originalNumbers.has(n))));
  if (!numberReadings(item.kind === "turn" ? `${item.text}\n${item.head}` : item.text).some((numbers) => numbers.every(stands))) why.push("a number that is not in its sources");
  if (item.kind === "overtaken") {
    if (wordsOf(item.text) > OVERTAKEN_WORDS_MAX) why.push("too many words");
    return why;
  }
  if (item.proof.some((p) => !item.src.includes(p.src))) why.push("a proof from a source it does not cite");
  if (!item.src.every((id) => id === evidenceFrom || item.proof.some((p) => p.src === id))) why.push("a source with no proof");
  if (item.proof.some((p) => !standsIn(p.quote, sources.get(p.src)?.page))) why.push("a proof that does not stand on its page");
  if (wordsOf(item.text) > TURN_WORDS_MAX || wordsOf(item.head) > HEAD_WORDS_MAX) why.push("too many words");
  if (!isDay(item.day)) why.push("not a day");
  else if (cited.every((s) => item.day > (s?.saved ?? ""))) why.push("a day after its pages were saved");
  if (before.some((t) => sameTurn(t, item))) why.push("said already");
  return why;
}

const turnsOf = (items: readonly StoryItem[]) => items.filter((i) => i.kind === "turn");

/** The writer's answer held against the rules; null when it is not the JSON that was asked for. */
export function readWriterAnswer(raw: unknown, stored: readonly StoryTurn[], sources: Words): { items: StoryItem[]; out: TakenOut[]; none: string } | null {
  const answer = z.object({ turns: z.array(z.unknown()), none: line.catch(""), outdated: z.array(z.unknown()).catch([]) }).safeParse(raw);
  if (!answer.success) return null;
  const items: StoryItem[] = [];
  const out: TakenOut[] = [];
  const take = (id: string, item: StoryItem | string) => {
    const why = typeof item === "string" ? [item] : faultsOf(item, sources, [...stored, ...turnsOf(items)]);
    if (why.length > 0 || typeof item === "string") out.push({ id, why });
    else items.push(item);
  };
  const max = stored.length === 0 ? TURNS_MAX.first : TURNS_MAX.later;
  answer.data.turns.forEach((t, i) => {
    const id = `T${i + 1}`;
    if (i >= max) return take(id, "more turns than were asked for");
    const turn = turnItem.safeParse(t);
    take(id, turn.success ? { kind: "turn", id, ...turn.data } : "a part is missing");
  });
  // A first night has no story to be outdated.
  if (stored.length > 0) {
    answer.data.outdated.forEach((o, i) => {
      const id = `O${i + 1}`;
      const read = outdatedItem.safeParse(o);
      if (!read.success) return take(id, "a part is missing");
      const turn = stored[read.data.turn - 1];
      if (!turn) return take(id, "no such turn");
      if (turn.overtaken || items.some((x) => x.kind === "overtaken" && x.turnId === turn.id)) return take(id, "the turn is overtaken already");
      take(id, { kind: "overtaken", id, turnId: turn.id, earlier: { day: turn.day, head: turn.head, text: turn.text }, text: read.data.why, src: read.data.src });
    });
  }
  return { items, out, none: answer.data.none };
}

const verdict = z.object({
  id: z.string(),
  verdict: z.string().transform((v) => v.trim().toLowerCase()).catch(""),
  head: line.catch(""),
  day: line.catch(""),
  text: line.catch(""),
  evidence: z.object({ src: z.string(), quote: z.string() }).optional().catch(undefined),
});

/** The item as the checker's fix leaves it. A part it left out stays. */
function fixedItem(item: StoryItem, v: z.infer<typeof verdict>): StoryItem {
  const text = v.text || item.text;
  return item.kind === "turn" ? { ...item, head: v.head || item.head, day: v.day || item.day, text } : { ...item, text };
}

/** What a fix breaks besides the rules every item has: it must change something, and a new day must be one its sources give. */
function fixFaults(item: StoryItem, fixed: StoryItem, sources: Words): string[] {
  const why: string[] = [];
  if (JSON.stringify(item) === JSON.stringify(fixed)) why.push("nothing was changed");
  if (item.kind === "turn" && fixed.kind === "turn" && item.day !== fixed.day && isDay(fixed.day)) {
    const cited = fixed.src.flatMap((id) => sources.get(id) ?? []);
    if (!cited.some((s) => s.published === fixed.day || s.saved === fixed.day || namesDay(s.raw, fixed.day, s.saved))) why.push("a day its sources do not give");
  }
  return why;
}

/** The items the checker lets through, as it left them; null when its answer is not the JSON that was asked for. */
export function applyVerdicts(
  raw: unknown,
  items: readonly StoryItem[],
  stored: readonly StoryTurn[],
  sources: Words,
): { items: StoryItem[]; changed: string[]; out: TakenOut[] } | null {
  const answer = z.object({ items: z.array(z.unknown()) }).safeParse(raw);
  if (!answer.success) return null;
  const verdicts = answer.data.items.flatMap((v) => verdict.safeParse(v).data ?? []);
  const given = citedBy(items);
  const kept: StoryItem[] = [];
  const changed: string[] = [];
  const out: TakenOut[] = [];
  for (const item of items) {
    const mine = verdicts.filter((v) => v.id === item.id);
    const v = mine[0];
    const drop = (...why: string[]) => void out.push({ id: item.id, why });
    if (!v || mine.length > 1) {
      drop(v ? "more than one verdict" : "no verdict");
      continue;
    }
    if (v.verdict !== "ok" && v.verdict !== "fix") {
      drop(v.verdict === "drop" ? "the checker dropped it" : "no such verdict");
      continue;
    }
    if (!v.evidence || !given.has(v.evidence.src) || !standsIn(v.evidence.quote, sources.get(v.evidence.src)?.original)) {
      drop("its evidence does not stand in the original");
      continue;
    }
    const fix = v.verdict === "fix";
    const evidenceFrom = v.evidence.src;
    // A reader's link has to lead to where the evidence stands.
    const cited = item.src.includes(evidenceFrom) ? item : { ...item, src: [...item.src, evidenceFrom] };
    const left = fix ? fixedItem(cited, v) : cited;
    const why = [...(fix ? fixFaults(cited, left, sources) : []), ...faultsOf(left, sources, [...stored, ...turnsOf(kept)], { originalToo: fix, evidenceFrom })];
    if (why.length > 0) {
      drop(...why.map((w) => (fix ? `after the fix: ${w}` : w)));
      continue;
    }
    if (fix) changed.push(item.id);
    kept.push(left);
  }
  return { items: kept, changed, out };
}
