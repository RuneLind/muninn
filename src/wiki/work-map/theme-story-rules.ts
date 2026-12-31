/**
 * What code can hold a story text against: the writer's answer against the
 * pages, the checker's verdicts against the originals. Pure. A text that
 * breaks a rule is taken out alone; the others stand.
 */
import { z } from "zod";
import type { StorySource } from "./theme-story-prompt.ts";
import type { StoryTurn } from "./theme-story-schema.ts";

export const STORY_TURN_WORDS_MAX = 50;

/** Words alone: no markup, one kind of quote and dash, one space, lower case. */
export const norm = (text: string): string =>
  text
    .replace(/<\/?[A-Za-z][^>]*>/g, "")
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`\\]/g, "")
    .replace(/[“”«»„]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** A quote as it is looked for: the marks around it and its last stop are not from the page. */
const quoted = (text: string): string => norm(text).replace(/^["']|["'.,;:]+$/g, "");

const numbersIn = (text: string): string[] =>
  (text.replace(/\b(20\d\d)-\d\d-\d\d\b/g, "").match(/\d[\d.,]*\d|\d/g) ?? []).map((n) => n.replace(/,(?=\d{3})/g, "").replace(/[.,]$/, ""));

interface SourceWords {
  saved: string;
  page: string;
  original: string;
  pageNumbers: ReadonlySet<string>;
  originalNumbers: ReadonlySet<string>;
}

/** Each source's words and numbers, made once for a theme. */
export function sourceWords(sources: readonly StorySource[]): ReadonlyMap<string, SourceWords> {
  return new Map(
    sources.map((s) => {
      const numbers = (text: string) => new Set(numbersIn(norm(`${text} ${s.title}`)));
      return [s.id, { saved: s.saved, page: norm(s.page), original: norm(s.original), pageNumbers: numbers(s.page), originalNumbers: numbers(s.original) }];
    }),
  );
}
type Words = ReturnType<typeof sourceWords>;

const words = z.string().refine((s) => s.trim() !== "");
const turnItem = z.object({ head: words, text: words, day: z.string(), src: z.array(z.string()).min(1), proof: z.array(z.object({ src: z.string(), quote: z.string() })) });
const outdatedItem = z.object({ turn: z.coerce.number().int(), why: words, src: z.array(z.string()).min(1) });

export type StoryItem = { id: string; text: string; src: string[] } & (
  | { kind: "turn"; head: string; day: string; proof: { src: string; quote: string }[] }
  | { kind: "overtaken"; turnId: string; earlier: { day: string; head: string; text: string } }
);
/** A text that was taken out, and why, without a word of it. */
export interface TakenOut {
  id: string;
  why: string[];
}

function numberFaults(text: string, src: readonly string[], sources: Words, originalToo: boolean): string[] {
  const has = (id: string, n: string) => {
    const s = sources.get(id);
    return !!s && (s.pageNumbers.has(n) || (originalToo && s.originalNumbers.has(n)));
  };
  return numbersIn(text).some((n) => !src.some((id) => has(id, n))) ? ["a number that is not on its pages"] : [];
}

/** A quote with a cut («…») stands when each of its pieces does. */
function onPage(quote: string, page: string | undefined): boolean {
  const pieces = quote.split(/\s*(?:\.\.\.|…)\s*/).map(quoted).filter(Boolean);
  return page !== undefined && pieces.length > 0 && pieces.every((p) => page.includes(p));
}

const isDay = (day: string): boolean => {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === day;
};

/** The rules an item breaks. After a fix, a number may also be from the original (`originalToo`). */
function faultsOf(item: StoryItem, sources: Words, originalToo = false): string[] {
  const why: string[] = [];
  if (!item.src.every((id) => sources.has(id))) why.push("a source it was not given");
  why.push(...numberFaults(item.kind === "turn" ? `${item.text} ${item.head}` : item.text, item.src, sources, originalToo));
  if (item.kind === "overtaken") return why;
  if (item.proof.length === 0) why.push("no proof");
  if (item.proof.some((p) => !onPage(p.quote, sources.get(p.src)?.page))) why.push("a proof that is not on its page");
  if (item.text.trim().split(/\s+/).length > STORY_TURN_WORDS_MAX) why.push("too many words");
  if (!isDay(item.day)) why.push("not a day");
  else if (item.src.every((id) => item.day > (sources.get(id)?.saved ?? ""))) why.push("a day after its pages were saved");
  return why;
}

/** The writer's answer held against the rules; null when it is not the JSON that was asked for. */
export function readWriterAnswer(raw: unknown, stored: readonly StoryTurn[], sources: Words): { items: StoryItem[]; out: TakenOut[]; none: string } | null {
  const answer = z.object({ turns: z.array(z.unknown()), none: z.string().catch(""), outdated: z.array(z.unknown()).catch([]) }).safeParse(raw);
  if (!answer.success) return null;
  const items: StoryItem[] = [];
  const out: TakenOut[] = [];
  const take = (id: string, item: StoryItem | string) => {
    const why = typeof item === "string" ? [item] : faultsOf(item, sources);
    if (why.length > 0 || typeof item === "string") out.push({ id, why });
    else items.push(item);
  };
  answer.data.turns.forEach((t, i) => {
    const id = `T${i + 1}`;
    const turn = turnItem.safeParse(t);
    take(id, turn.success ? { kind: "turn", id, ...turn.data } : "a part is missing");
  });
  // A first night has no story to be outdated.
  if (stored.length > 0) {
    answer.data.outdated.forEach((o, i) => {
      const id = `O${i + 1}`;
      const line = outdatedItem.safeParse(o);
      const turn = line.success ? stored[line.data.turn - 1] : undefined;
      if (!line.success) return take(id, "a part is missing");
      if (!turn) return take(id, "no such turn");
      if (turn.overtaken || items.some((x) => x.kind === "overtaken" && x.turnId === turn.id)) return take(id, "the turn is overtaken already");
      take(id, { kind: "overtaken", id, turnId: turn.id, earlier: { day: turn.day, head: turn.head, text: turn.text }, text: line.data.why, src: line.data.src });
    });
  }
  return { items, out, none: answer.data.none.trim() };
}

const verdict = z.object({
  id: z.string(),
  verdict: z.string().catch(""),
  head: z.string().catch(""),
  day: z.string().catch(""),
  text: z.string().catch(""),
  evidence: z.object({ src: z.string(), quote: z.string() }).optional().catch(undefined),
});

/** The items the checker lets through, as it left them; null when its answer is not the JSON that was asked for. */
export function applyVerdicts(raw: unknown, items: readonly StoryItem[], sources: Words): { items: StoryItem[]; changed: string[]; out: TakenOut[] } | null {
  const answer = z.object({ items: z.array(z.unknown()) }).safeParse(raw);
  if (!answer.success) return null;
  const verdicts = answer.data.items.flatMap((v) => verdict.safeParse(v).data ?? []);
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
    const evidence = quoted(v.evidence?.quote ?? "");
    const original = v.evidence && item.src.includes(v.evidence.src) ? sources.get(v.evidence.src)?.original : undefined;
    if (!evidence || !original?.includes(evidence)) {
      drop("its evidence is not in the original");
      continue;
    }
    if (v.verdict === "ok") {
      kept.push(item);
      continue;
    }
    const text = v.text.trim() || item.text;
    const fixed: StoryItem = item.kind === "turn" ? { ...item, head: v.head.trim() || item.head, day: v.day.trim() || item.day, text } : { ...item, text };
    const why = faultsOf(fixed, sources, true);
    if (why.length > 0) {
      drop(...why.map((w) => `after the fix: ${w}`));
      continue;
    }
    changed.push(item.id);
    kept.push(fixed);
  }
  return { items: kept, changed, out };
}
