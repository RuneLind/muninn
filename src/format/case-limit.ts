/**
 * What `<CaseBoard view="limit">` draws, read from the case file: which cases
 * have the number, the axis, the stops of the line, and how the marks stack.
 * The reader's view (`case-limit-view.ts`) and lint check 13 read the same
 * `readCaseLimit`, so for a file with a case in it the lint names a fault
 * exactly when the reader shows the rows alone. With no such file there are no
 * rows, and the lint repeats what the board says instead.
 *
 * `caseLimitState` also runs in the browser and, by its own source text, in an
 * exported file (`wiki-export-html-lib.ts`): it uses nothing outside itself.
 */
import { CASEBOARD_MAX_CASES, TEXT_FIELDS, type BoardCase, type CaseBoardData, type CaseLimitAttrs, type CaseStatus } from "./case-board.ts";
import type { QuestionLanguage } from "./question-labels.ts";

const CASE_LIMIT_MIN = 3;
/** Within this, a number keeps six decimals exactly and every place on the axis is finite. */
const LARGEST = 1_000_000_000;
/** The smallest difference the picture reads. No step is finer: beside a large
 *  number, a count of finer steps would pass 2^53 and never end. */
const FINEST = 1e-6;
/** A number as the picture reads it: to six decimals, and never -0. */
const six = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;

/** Why there is no picture, in the wiki's two languages. */
export type CaseLimitFault = Record<QuestionLanguage, string>;

/** What the browser needs to move the line; numbers and fixed words only. */
export interface CaseLimitConfig {
  /** The slider's ends. */
  lo: number;
  hi: number;
  /** Every number the line can stand on, lowest first, from `lo` to `hi`. */
  stops: number[];
  /** With whole numbers the line stands 0.5 past the middle of its number's mark; half a mark can be wider than that. */
  half: 0 | 0.5;
  language: QuestionLanguage;
}

export interface CaseLimit {
  config: CaseLimitConfig;
  limit: number;
  unit: string;
  /** What the axis measures: the unit, else the number's own name. */
  axis: string;
  /** The cases with the number, lowest first. */
  cases: { c: BoardCase; v: number }[];
  /** The cases without it, in the board's order. */
  without: BoardCase[];
}

const DECIMAL_RE = /^-?\d+(\.\d+)?$/;

/** The fault the attributes hold by themselves, with no file read. */
export function caseLimitAttrFault(attrs: CaseLimitAttrs): CaseLimitFault | null {
  const number = attrs.number?.trim();
  if (!number) {
    return { en: "number= is missing: the name of the field that holds the number", no: "number= mangler: navnet på feltet som holder tallet" };
  }
  if (TEXT_FIELDS.has(number)) {
    return {
      en: `number="${number}" is one of the board's own fields, and it is read as text; put the number in another field, such as "days"`,
      no: `number="${number}" er et av tavlas egne felt, og det leses som tekst; legg tallet i et annet felt, for eksempel «days»`,
    };
  }
  const limit = attrs.limit?.trim() ?? "";
  if (!limit) return { en: "limit= is missing: where the line stands at first", no: "limit= mangler: hvor streken står først" };
  if (!DECIMAL_RE.test(limit)) return { en: `limit="${limit}" is not a number`, no: `limit="${limit}" er ikke et tall` };
  return sizeFault(Number(limit), "limit=", "limit=");
}

function sizeFault(v: number, en: string, no: string): CaseLimitFault | null {
  if (Math.abs(v) <= LARGEST) return null;
  return {
    en: `${en} is not between -1,000,000,000 and 1,000,000,000, the numbers the picture draws`,
    no: `${no} er ikke mellom -1 000 000 000 og 1 000 000 000, tallene bildet tegner`,
  };
}

/** 1, 2 or 5 times a power of ten: the first at or above `raw`. */
function roundStep(raw: number): { m: number; e: number } {
  const e = Math.floor(Math.log10(raw));
  const m = raw / 10 ** e;
  if (m <= 1) return { m: 1, e };
  if (m <= 2) return { m: 2, e };
  return m <= 5 ? { m: 5, e } : { m: 1, e: e + 1 };
}

/** Where the line can stand: round steps from end to end, and each of `own`
 *  (the page's limit and the cases' numbers), so no border between two cases
 *  is out of reach when one lies far away. */
function lineStops(lo: number, hi: number, whole: boolean, own: readonly number[]): number[] {
  const { m, e } = roundStep((hi - lo) / (whole ? 500 : 100));
  const step = Math.max(m * 10 ** e, whole ? 1 : FINEST);
  const stops = new Set([lo, hi, ...own]);
  for (let k = Math.ceil(lo / step); k * step < hi; k++) stops.add(six(k * step));
  return [...stops].sort((a, b) => a - b);
}

const RANK: readonly (CaseStatus | "unknown")[] = ["ok", "none", "unknown", "wait", "hold", "wrong"];
/** How far up a case stands among cases with its number: the ones that went wrong on top. */
export const caseLimitRank = (c: Pick<BoardCase, "status">): number => RANK.indexOf(c.status);

export function readCaseLimit(board: Extract<CaseBoardData, { ok: true }>, attrs: CaseLimitAttrs, language: QuestionLanguage): CaseLimit | { fault: CaseLimitFault } {
  const bad = caseLimitAttrFault(attrs);
  if (bad) return { fault: bad };
  const field = attrs.number!.trim();
  if (board.total > CASEBOARD_MAX_CASES) {
    return { fault: { en: `the file has ${board.total} cases, and the board draws at most ${CASEBOARD_MAX_CASES}`, no: `filen har ${board.total} saker, og tavla tegner høyst ${CASEBOARD_MAX_CASES}` } };
  }
  for (const c of board.cases) {
    const large = sizeFault(c.numbers.get(field) ?? 0, `the number of case "${c.id}"`, `tallet til saken «${c.id}»`);
    if (large) return { fault: large };
  }
  const cases = board.cases
    .flatMap((c) => (c.numbers.has(field) ? [{ c, v: six(c.numbers.get(field)!) }] : []))
    .sort((a, b) => a.v - b.v || caseLimitRank(a.c) - caseLimitRank(b.c));
  if (cases.length === 0) return { fault: { en: `no case has a number in "${field}"`, no: `ingen sak har et tall i «${field}»` } };
  if (cases.length < CASE_LIMIT_MIN) {
    return {
      fault: {
        en: `only ${cases.length} ${cases.length === 1 ? "case has" : "cases have"} a number in "${field}", and the picture needs ${CASE_LIMIT_MIN}`,
        no: `bare ${cases.length} ${cases.length === 1 ? "sak" : "saker"} har et tall i «${field}», og bildet trenger ${CASE_LIMIT_MIN}`,
      },
    };
  }
  const limit = six(Number(attrs.limit!.trim()));
  const whole = Number.isInteger(limit) && cases.every(({ v }) => Number.isInteger(v));
  const lo = Math.min(0, cases[0]!.v, limit);
  const highest = Math.max(cases.at(-1)!.v, limit);
  const hi = highest > lo ? highest : lo + 1;
  const unit = attrs.unit?.trim() ?? "";
  return {
    config: { lo, hi, stops: lineStops(lo, hi, whole, [limit, ...cases.map(({ v }) => v)]), half: whole ? 0.5 : 0, language },
    limit,
    unit,
    axis: unit || field,
    cases,
    without: board.cases.filter((c) => !c.numbers.has(field)),
  };
}

/** One side of the line: its count in words, and how many of each status. */
interface CaseLimitSide {
  total: string;
  by: Record<string, number>;
}

/** The picture with the line at `limit`: the number as written, its place on
 *  the axis in percent, and each side. Runs in the page too: nothing outside it. */
export function caseLimitState(
  cfg: CaseLimitConfig,
  items: readonly { v: number; status: string }[],
  limit: number,
): { value: string; x: number; under: CaseLimitSide; over: CaseLimitSide } {
  const no = cfg.language === "no";
  const written = (v: number, dec: number) => {
    const en = v.toLocaleString("en-US", { maximumFractionDigits: dec });
    return no ? en.replace(/,/g, "\u00a0").replace(".", ",") : en;
  };
  const side = (list: readonly { status: string }[]) => {
    const by: Record<string, number> = {};
    for (const { status } of list) by[status] = (by[status] ?? 0) + 1;
    const n = list.length;
    return { total: `${written(n, 0)} ${no ? (n === 1 ? "sak" : "saker") : n === 1 ? "case" : "cases"}`, by };
  };
  return {
    value: written(limit, 6),
    x: Math.round(((limit + 2 * cfg.half - cfg.lo) / (cfg.hi - cfg.lo + 2 * cfg.half)) * 1e5) / 1e3,
    under: side(items.filter((i) => i.v <= limit)),
    over: side(items.filter((i) => i.v > limit)),
  };
}

/** Where a case's mark stands on the axis, in percent. */
export function caseLimitX(cfg: CaseLimitConfig, v: number): number {
  return Math.round(((v + cfg.half - cfg.lo) / (cfg.hi - cfg.lo + 2 * cfg.half)) * 1e5) / 1e3;
}

/** Whether numbers on an axis 260 px wide touch, drawn as `.cbl-axis span` draws them: 12 px type, each
 *  over its place and moved in where it would pass the board's edge, 22 px outside the axis. */
function ticksTouch(cfg: CaseLimitConfig, ticks: readonly number[]): boolean {
  let end = -Infinity;
  return ticks.some((v) => {
    const text = caseLimitState(cfg, [], v).value;
    const digits = text.replace(/\D/g, "").length;
    const width = digits * 7.7 + (text.length - digits) * 5;
    const left = Math.max(-22, Math.min(caseLimitX(cfg, v) * 2.6 - width / 2, 282 - width));
    const touches = left < end + 2;
    end = left + width;
    return touches;
  });
}

/** The axis's numbers: round ones, at most six steps from end to end and fewer when
 *  they are long (260 px); the axis's two ends when there are fewer than two, or two would touch. */
export function caseLimitTicks(cfg: CaseLimitConfig): number[] {
  const longest = Math.max(String(cfg.lo).length, String(cfg.hi).length) + 1;
  const most = Math.max(2, Math.min(6, Math.floor(260 / (longest * 8 + 14))));
  const { m, e } = roundStep((cfg.hi - cfg.lo) / most);
  const step = Math.max(m * 10 ** e, cfg.half ? 1 : FINEST);
  const out: number[] = [];
  for (let k = Math.ceil(cfg.lo / step - 1e-9); k * step <= cfg.hi + 1e-9; k++) out.push(six(k * step));
  return out.length < 2 || ticksTouch(cfg, out) ? [cfg.lo, cfg.hi] : out;
}

export interface CaseLimitStack {
  /** A mark's size and the height of one step up, in px. */
  size: number;
  step: number;
  height: number;
  /** Each case's step, in the order given. */
  levels: number[];
}

const SIZES = [22, 18, 15, 12, 10] as const;
const MAX_HEIGHT = 240;

/** Marks at `xs` (percent, lowest first) on an axis `width` px wide, each on
 *  the lowest free step, in the largest size whose pile fits. A pile too tall
 *  for the smallest size is pushed together, so no case is left out. */
export function stackMarks(xs: readonly number[], width: number): CaseLimitStack {
  for (const size of SIZES) {
    const last: number[] = [];
    const levels = xs.map((x) => {
      const px = (x / 100) * width;
      let level = last.findIndex((l) => px - l >= size + 1);
      if (level < 0) level = last.length;
      last[level] = px;
      return level;
    });
    const fits = last.length * (size + 2) <= MAX_HEIGHT;
    if (!fits && size !== SIZES.at(-1)) continue;
    const step = fits ? size + 2 : (MAX_HEIGHT - size) / (last.length - 1);
    return { size, step: Math.round(step * 1000) / 1000, height: Math.ceil(Math.max(56, (last.length - 1) * step + size + 4)), levels };
  }
  throw new Error("unreachable");
}
