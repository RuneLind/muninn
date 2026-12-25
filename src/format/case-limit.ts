/**
 * What `<CaseBoard view="limit">` draws, read from the case file: which cases
 * have the number, the axis, the step of the line, and how the marks stack.
 * The reader's view (`case-limit-view.ts`) and lint check 13 read the same
 * `readCaseLimit`, so the lint has something to say exactly when the reader
 * shows the rows alone.
 *
 * `caseLimitState` also runs in the browser and, by its own source text, in an
 * exported file (`wiki-export-html-lib.ts`): it uses nothing outside itself.
 */
import { CASEBOARD_MAX_CASES, type BoardCase, type CaseBoardData, type CaseLimitAttrs, type CaseStatus } from "./case-board.ts";
import type { QuestionLanguage } from "./question-labels.ts";

const CASE_LIMIT_MIN = 3;

/** Why there is no picture, in the wiki's two languages. */
export type CaseLimitFault = Record<QuestionLanguage, string>;

/** What the browser needs to move the line; numbers and fixed words only. */
export interface CaseLimitConfig {
  /** The slider's ends and step. */
  lo: number;
  hi: number;
  step: number;
  /** Decimals of the step. */
  dec: number;
  /** Whole numbers have room between them, so the line stands half a step past its number. */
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
  if (!attrs.number?.trim()) {
    return { en: "number= is missing: the name of the field that holds the number", no: "number= mangler: navnet på feltet som holder tallet" };
  }
  const limit = attrs.limit?.trim() ?? "";
  if (!limit) return { en: "limit= is missing: where the line stands at first", no: "limit= mangler: hvor streken står først" };
  if (!DECIMAL_RE.test(limit)) return { en: `limit="${limit}" is not a number`, no: `limit="${limit}" er ikke et tall` };
  return null;
}

/** 1, 2 or 5 times a power of ten: the first at or above `raw`. */
function roundStep(raw: number): { m: number; e: number } {
  const e = Math.floor(Math.log10(raw));
  const m = raw / 10 ** e;
  if (m <= 1) return { m: 1, e };
  if (m <= 2) return { m: 2, e };
  return m <= 5 ? { m: 5, e } : { m: 1, e: e + 1 };
}

/** A step the author's own limit lies on: a round one, made finer until it does. */
function lineStep(span: number, whole: boolean, limit: number): { step: number; dec: number } {
  let { m, e } = roundStep(span / (whole ? 500 : 100));
  if (whole && e < 0) ({ m, e } = { m: 1, e: 0 });
  const floor = whole ? 0 : -(String(limit).split(".")[1]?.length ?? 0);
  const on = () => Math.abs(limit / (m * 10 ** e) - Math.round(limit / (m * 10 ** e))) < 1e-6;
  while (!on() && (e > floor || m > 1)) ({ m, e } = m === 5 ? { m: 2, e } : m === 2 ? { m: 1, e } : { m: 5, e: e - 1 });
  const dec = Math.max(0, -e);
  return { step: Number((m * 10 ** e).toFixed(dec)), dec };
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
  const cases = board.cases
    .flatMap((c) => (c.numbers.has(field) ? [{ c, v: c.numbers.get(field)! + 0 }] : []))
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
  const limit = Number(attrs.limit!.trim()) + 0;
  const whole = Number.isInteger(limit) && cases.every(({ v }) => Number.isInteger(v));
  const lowest = Math.min(0, cases[0]!.v, limit);
  const highest = Math.max(cases.at(-1)!.v, limit);
  const { step, dec } = lineStep(highest - lowest || 1, whole, limit);
  const lo = Number((Math.floor(lowest / step + 1e-9) * step).toFixed(dec));
  const hi = Math.max(Number((Math.ceil(highest / step - 1e-9) * step).toFixed(dec)), lo + step);
  const unit = attrs.unit?.trim() ?? "";
  return {
    config: { lo, hi, step, dec, half: whole ? 0.5 : 0, language },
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
    value: written(limit, 10),
    x: Math.round(((limit + 2 * cfg.half - cfg.lo) / (cfg.hi - cfg.lo + 2 * cfg.half)) * 1e5) / 1e3,
    under: side(items.filter((i) => i.v <= limit)),
    over: side(items.filter((i) => i.v > limit)),
  };
}

/** Where a case's mark stands on the axis, in percent. */
export function caseLimitX(cfg: CaseLimitConfig, v: number): number {
  return Math.round(((v + cfg.half - cfg.lo) / (cfg.hi - cfg.lo + 2 * cfg.half)) * 1e5) / 1e3;
}

/** The axis's numbers: round ones, as many as fit 260 px in their own width. */
export function caseLimitTicks(cfg: CaseLimitConfig): number[] {
  const longest = Math.max(String(cfg.lo).length, String(cfg.hi).length) + 1;
  const most = Math.max(2, Math.min(6, Math.floor(260 / (longest * 8 + 14))));
  const { m, e } = roundStep((cfg.hi - cfg.lo) / most);
  const step = cfg.half ? Math.max(1, m * 10 ** e) : m * 10 ** e;
  const out: number[] = [];
  for (let k = Math.ceil(cfg.lo / step - 1e-9); k * step <= cfg.hi + 1e-9; k++) out.push(Number((k * step).toFixed(Math.max(0, -e))) + 0);
  return out;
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
