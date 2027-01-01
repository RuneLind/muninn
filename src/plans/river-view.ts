/**
 * The words of the river picture: the short names of the plans, what a plan's
 * state is called, the stretches of time a reader can choose, what is lit, and
 * the address that remembers all of it. No DOM, so each rule has a test.
 */

import { dayIso, dayNumber, type RiverPayload, type RiverPlan } from "./river-types.ts";
import { STILL_DAYS } from "./board-client-pure.ts";

export type RiverZoom = "all" | "six";
export const SIX_WEEKS = 42;

/** What the reader has chosen. It stands in the address, so Back and a sent link bring it back. */
export interface RiverChoice {
  zoom: RiverZoom;
  stream: string | null;
  q: string;
  span: [from: number, to: number] | null;
}

export const isRunning = (p: Pick<RiverPlan, "state">): boolean => p.state === "moving" || p.state === "still" || p.state === "unknown";
/** The last day with work, or null when there is none: then no sentence may name a day. */
export const workedOn = (p: Pick<RiverPlan, "work">): number | null => p.work.at(-1)?.[0] ?? null;
/** Where a plan ends in the picture. With no work that is where it began, which may be a guess. */
export const lastWork = (p: RiverPlan): number => workedOn(p) ?? p.born;
export const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

// ---- days in words ---------------------------------------------------------

const utc = (day: number) => new Date(day * 864e5);
const yearOf = (day: number) => utc(day).getUTCFullYear();
/** One for each form of a date: making one takes far longer than writing a name with it, and the picture asks for hundreds. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function format(day: number, o: Intl.DateTimeFormatOptions): string {
  const form = JSON.stringify(o);
  let f = formatters.get(form);
  if (!f) formatters.set(form, (f = new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" })));
  return f.format(utc(day));
}

/** «14 November», with the year when it is not today's. */
export const dayText = (day: number, today: number): string =>
  format(day, { day: "numeric", month: "long", ...(yearOf(day) === yearOf(today) ? {} : { year: "numeric" }) });
/** «November», with the year when it is not today's. */
export const monthText = (day: number, today: number): string =>
  format(day, { month: "long", ...(yearOf(day) === yearOf(today) ? {} : { year: "numeric" }) });
export const shortMonth = (day: number): string => format(day, { month: "short" });
export const shortDay = (day: number): string => format(day, { day: "numeric", month: "short" });

/** The first day there is anything to draw for. */
export const firstDay = (data: Pick<RiverPayload, "plans" | "today">): number => data.plans.reduce((a, p) => Math.min(a, p.born), data.today);

export interface Stretch {
  label: string;
  /** How it stands in a sentence: «worked on in August». */
  phrase: string;
  from: number;
  to: number;
}

const MONTHS_OFFERED = 12;

/** This week, last week, and the months back to the first plan, at most a year of them. */
export function stretches(today: number, first: number): Stretch[] {
  const monday = today - ((utc(today).getUTCDay() + 6) % 7);
  const out: Stretch[] = [{ label: "This week", phrase: "this week", from: monday, to: today }];
  if (first < monday) out.push({ label: "Last week", phrase: "last week", from: monday - 7, to: monday - 1 });
  const y = yearOf(today), m = utc(today).getUTCMonth();
  for (let i = 0; i < MONTHS_OFFERED; i++) {
    const from = Math.floor(Date.UTC(y, m - i, 1) / 864e5), end = Math.floor(Date.UTC(y, m - i + 1, 0) / 864e5);
    if (end < first) break;
    // Within a year back a month's name says which one it is.
    const label = format(from, { month: "long" });
    out.push({ label, phrase: `in ${label}`, from: Math.max(first, from), to: Math.min(today, end) });
  }
  return out;
}

export const sameSpan = (s: Pick<Stretch, "from" | "to">, span: RiverChoice["span"]): boolean => !!span && s.from === span[0] && s.to === span[1];

export function spanPhrase(span: [number, number], all: readonly Stretch[], today: number): string {
  return all.find((s) => sameSpan(s, span))?.phrase ?? `from ${dayText(span[0], today)} to ${dayText(span[1], today)}`;
}

// ---- names -----------------------------------------------------------------

/** A title is often «Project: what it is, and the rest». Its first telling part is name enough. */
function shorten(title: string): string {
  let t = title.replace(/^["']|["']$/g, "").replace(/^(?:plan|muninn)\s*[:—–-]\s*/i, "").replace(/\s*\(\d{4}-\d\d-\d\d.*?\)/, "").trim() || title;
  const cut = t.search(/: |\s[—–]\s/);
  if (cut > 13) t = t.slice(0, cut);
  // A name such as `some-tool: …` keeps its small letter.
  return /^[a-z]+-/.test(t) ? t : t.charAt(0).toUpperCase() + t.slice(1);
}

/** A page with no title of its own has its file name as title. */
const isSlug = (t: string) => /^[a-z0-9]+(?:-[a-z0-9]+){2,}$/.test(t);

/** The name each plan goes by in the picture. Two with the same short name get the date in their file name too, or
 *  their whole titles. */
export function shortNames(plans: readonly RiverPlan[]): Map<string, string> {
  const names = new Map<string, string>(), seen = new Map<string, number>();
  for (const p of plans) {
    const n = shorten(isSlug(p.title) ? p.title.replace(/-(?=\d{4}-\d\d)/, ", ").replace(/(?<!\d{4}|\d{4}-\d\d)-/g, " ") : p.title);
    names.set(p.slug, n);
    seen.set(n, (seen.get(n) ?? 0) + 1);
  }
  for (const p of plans) {
    const n = names.get(p.slug)!, d = /(\d{4}-\d\d)(-\d\d)?$/.exec(p.slug);
    if (seen.get(n)! < 2) continue;
    const day = d && dayNumber(`${d[1]}${d[2] ?? "-01"}`);
    if (day === null) names.set(p.slug, p.title);
    else names.set(p.slug, `${n}, ${format(day, { month: "long", ...(d![2] ? { day: "numeric" } : {}) })}`);
  }
  return names;
}

// ---- states ----------------------------------------------------------------

/** One sentence on where the plan stands, with the day behind it. */
export function stateLine(p: RiverPlan, today: number): string {
  const day = workedOn(p), last = day === null ? "" : ` Last worked on ${dayText(day, today)}.`;
  switch (p.state) {
    case "moving": return `Running.${last}`;
    case "still": {
      if (p.stillDays === null) return "Running, and nothing merged for three weeks.";
      const from = today - p.stillDays, since = dayText(from, today);
      // The line in the picture goes on to the last work, so a later day of it is said here too.
      const after = day !== null && day > from ? ` The page was worked on until ${dayText(day, today)}.` : "";
      return p.stillFrom === "merged" ? `No pull request merged since ${since}, ${p.stillDays} days ago.${after}` : `No pull request found. Its status is from ${since}, ${p.stillDays} days ago.${after}`;
    }
    case "unknown": return `Running. It is not known when a pull request was last merged.`;
    case "waiting": return `Written, not under way.${last}`;
    case "blocked": return `Blocked.${last}`;
    case "shipped": return `Shipped.${last}`;
    case "dropped": return `Dropped.${last}`;
  }
}

/** The same in two or three words, for a list. */
export function stateShort(p: RiverPlan): string {
  switch (p.state) {
    case "moving": return "running";
    case "still": return p.stillDays === null ? "stands still" : `nothing merged for ${p.stillDays} days`;
    case "unknown": return "running";
    case "waiting": return "not under way";
    default: return p.state;
  }
}

/** The page's title and the line under it. The counts are the plan board's own. */
export function headline(data: Pick<RiverPayload, "plans" | "standstill">): { title: string; running: number; still: number; waits: number; unknown: number; longest: RiverPlan | null } {
  const running = data.plans.filter(isRunning), still = running.filter((p) => p.state === "still");
  const unknown = running.filter((p) => p.state === "unknown").length;
  const title = !data.standstill.known || !running.length
    ? `${count(running.length, "plan")} ${running.length === 1 ? "is" : "are"} running`
    : `${running.length - still.length - unknown} of ${count(running.length, "running plan")} ${running.length - still.length - unknown === 1 ? "is" : "are"} moving`;
  return { title, running: running.length, still: still.length, waits: still.filter((p) => p.steps > 0).length, unknown, longest: still.reduce<RiverPlan | null>((a, p) => ((p.stillDays ?? -1) > (a?.stillDays ?? -1) ? p : a), null) };
}

export const STILL_WEEKS = STILL_DAYS / 7;

// ---- what is lit -----------------------------------------------------------

export const searchWords = (q: string): string[] => q.trim().toLowerCase().split(/\s+/).filter(Boolean);

export const workIn = (p: RiverPlan, from: number, to: number): Array<[number, number]> => p.work.filter(([d]) => d >= from && d <= to);
export const mergedIn = (p: RiverPlan, from: number, to: number): string[] => p.merged.filter(([d]) => d >= from && d <= to).map(([, pr]) => pr);

/** Every word must stand in the name, the file name or the tags. */
export function matches(p: RiverPlan, choice: Pick<RiverChoice, "stream" | "q" | "span">, name = ""): boolean {
  if (choice.stream && p.stream !== choice.stream) return false;
  if (choice.span && !workIn(p, ...choice.span).length) return false;
  const hay = `${p.title} ${name} ${p.slug} ${p.tags.join(" ")}`.toLowerCase();
  return searchWords(choice.q).every((w) => hay.includes(w));
}

export const isLit = (c: RiverChoice): boolean => !!(c.stream || c.span || searchWords(c.q).length);

/** How much work: a day with a lot of it counts for more, but not in proportion. */
export const amount = (work: ReadonlyArray<readonly [number, number]>): number => work.reduce((a, [, w]) => a + Math.sqrt(w), 0);

const STATE_ORDER: Record<RiverPlan["state"], number> = { moving: 0, still: 1, unknown: 1, blocked: 2, waiting: 3, shipped: 4, dropped: 5 };

/** The lit plans as a list: by work in the stretch, or by state and then the newest first. */
export function hits(plans: readonly RiverPlan[], choice: RiverChoice, names: ReadonlyMap<string, string>): RiverPlan[] {
  const list = plans.filter((p) => matches(p, choice, names.get(p.slug)));
  const span = choice.span;
  return span
    ? list.sort((a, b) => amount(workIn(b, ...span)) - amount(workIn(a, ...span)))
    : list.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || lastWork(b) - lastWork(a));
}

/** The heading over that list. */
export function hitsTitle(list: readonly RiverPlan[], choice: RiverChoice, streamName: string | null, all: readonly Stretch[], today: number): string {
  const words = searchWords(choice.q).map((w) => `«${w}»`).join(" and "), where = streamName ? ` in ${streamName}` : "";
  const when = choice.span ? spanPhrase(choice.span, all, today) : "";
  if (!list.length) return words ? `No plan has ${words}${where}${when ? ` and was worked on ${when}` : ""}` : `No plan${where} was worked on ${when}`;
  const prs = choice.span ? new Set(list.flatMap((p) => mergedIn(p, ...choice.span!))).size : 0;
  return `${count(list.length, "plan")}${words ? ` with ${words}` : ""}${where}${when ? ` ${list.length === 1 ? "was" : "were"} worked on ${when}` : ""}${prs ? `, and ${count(prs, "pull request")} merged` : ""}`;
}

/** The sentence about the `outside` of `found` plans that the picture of six weeks leaves out: see `layoutRiver`. A
 *  running plan is always in it, worked on or not, so the sentence counts what is left out and nothing else. */
export function outsideLine(outside: number, found: number): string {
  if (!outside) return "";
  const who = found === 1 ? "It is not" : outside === found ? "None of them is" : outside === 1 ? "1 of them is not" : `${outside} of them are not`;
  return `${who} in the picture: ${outside === 1 ? "it is not running, and was" : "they are not running, and were"} not worked on in these six weeks.`;
}

/** What stands under a stream's name, on one line: when is said over the list. */
export function streamLine(plans: readonly RiverPlan[], span: RiverChoice["span"], known: boolean): string {
  if (span) return `${plans.filter((p) => workIn(p, ...span).length).length || "none"} worked on`;
  const running = plans.filter(isRunning);
  const n = known && running.length ? running.filter((p) => p.state === "moving").length : running.length;
  return `${count(plans.length, "plan")}, ${n || "none"} ${known && running.length ? "moving" : "running"}`;
}

// ---- the address -----------------------------------------------------------

export function readChoice(search: string, data: Pick<RiverPayload, "streams" | "today">): RiverChoice {
  const q = new URLSearchParams(search), from = dayNumber(q.get("from")), to = dayNumber(q.get("to")), stream = q.get("stream");
  return {
    zoom: q.get("zoom") === "six" ? "six" : "all",
    stream: data.streams.some((s) => s.key === stream) ? stream : null,
    q: q.get("q") ?? "",
    span: from !== null && to !== null && from <= to && from <= data.today ? [from, Math.min(to, data.today)] : null,
  };
}

/** The address with this choice in it. A word the page does not know (`count=off`) stays. */
export function writeChoice(search: string, c: RiverChoice): string {
  const q = new URLSearchParams(search);
  const set = (k: string, v: string | null) => (v ? q.set(k, v) : q.delete(k));
  set("zoom", c.zoom === "six" ? "six" : null);
  set("stream", c.stream);
  set("q", c.q.trim());
  set("from", c.span && dayIso(c.span[0]));
  set("to", c.span && dayIso(c.span[1]));
  const s = q.toString();
  return s ? `?${s}` : "";
}
