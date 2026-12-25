/**
 * A `<TryRule>` worked out for every stop on its slider, once for each set of
 * numbers its examples use, so the browser does no sums of the rule's. Also
 * where one part of the rule takes over from the next, found between two stops.
 */

import type { Block } from "./markdown-ast.ts";
import type { QuestionLanguage } from "./question-labels.ts";
import { alike, choiceIn, choices, chosen, ended, valueOf, withChoice, type Part, type Sum } from "./try-rule-sum.ts";
import { readTryRule, rowValues, showValue, TRY_RULE_MAX, undrawable, type TryRule, type TryRuleExample, type TryRuleFault } from "./try-rule.ts";

/** More changes than this along the slider are no picture. */
const FIELDS_MAX = 12;
/** With whole numbers in the tables the slider goes by whole numbers, if that gives this many stops. */
const WHOLE_MIN = 20;

/** A stretch of the slider where one part of the rule decides. */
export interface Field {
  from: number;
  to: number;
  /** Its first stop. */
  first: number;
  /** The part, by its place in {@link WorkedRule.parts}. */
  part: number;
  /** The rule gives 0 here, whatever the part is called. */
  nothing: boolean;
}

/** The rule with one set of numbers. */
export interface WorkedSet {
  own: TryRuleExample["own"];
  /** Per stop: every row's value, the answer, and what each part would have given. */
  stops: { rows: number[]; answer: number; parts: number[] }[];
  fields: Field[];
  /** What each part gives at `x`, also between two stops. */
  partsAt: (x: number) => number[];
}

export interface WorkedRule {
  rule: TryRule;
  stops: number[];
  /** What the answer's «lower of» or «higher of» chooses between; with none, the answer alone. */
  parts: Part[];
  hasChoice: boolean;
  sets: WorkedSet[];
  /** Per example: its stop and its set. */
  examples: { stop: number; set: number }[];
}

const tidy = (x: number) => Number(x.toPrecision(12));

/** The slider's stops: round steps, the ends, and every example's value. */
export function sliderStops(rule: Pick<TryRule, "range" | "examples" | "decimals" | "rows" | "input">): number[] {
  // A percentage is counted in per cent, as it is read.
  const scale = rule.rows[rule.input]!.unit === "%" ? 100 : 1;
  const [from, to] = rule.range.map((v) => tidy(v * scale)) as [number, number];
  const finest = 10 ** -rule.decimals;
  const least = (to - from) / finest >= WHOLE_MIN ? finest : 0;
  for (let power = Math.floor(Math.log10((to - from) / TRY_RULE_MAX.stops)); ; power++) {
    for (const digit of [1, 2, 5]) {
      const step = digit * 10 ** power;
      if (step < least * 0.999 || (to - from) / step > TRY_RULE_MAX.stops) continue;
      const stops = new Set([from, to, ...rule.examples.map((e) => tidy(e.at * scale))]);
      for (let k = Math.ceil(from / step); k * step < to; k++) if (k * step > from) stops.add(tidy(k * step));
      if (stops.size <= TRY_RULE_MAX.stops) return [...stops].sort((a, b) => a - b).map((x) => x / scale);
    }
  }
}

/** The rule in a `<TryRule>` body, worked out, or everything that keeps it from being drawn. */
export function workOutRule(children: readonly Block[], text: (raw: string) => string, bold: (raw: string) => boolean, language: QuestionLanguage = "en"): WorkedRule | { faults: TryRuleFault[] } {
  const rule = readTryRule(children, text, bold, language);
  if ("faults" in rule) return rule;
  const stops = sliderStops(rule);
  const { name, sum: answer } = rule.rows[rule.answer]!;
  const sum = answer!;
  const choice = choiceIn(sum.part);
  const parts = choice ? choices(choice) : [sum.part];

  // The rule's own numbers first, then each other set the examples use.
  const owns: TryRuleExample["own"][] = [[]];
  const keys = [""];
  const examples = rule.examples.map((e) => {
    const changed = e.own.filter((o) => o.value !== rule.rows[o.row]!.number!.value).sort((a, b) => a.row - b.row);
    const key = changed.map((o) => `${o.row}=${o.value}`).join();
    if (!keys.includes(key)) {
      keys.push(key);
      owns.push(changed);
    }
    return { stop: nearest(stops, e.at), set: keys.indexOf(key) };
  });

  const sets: WorkedSet[] = [];
  for (const own of owns) {
    const fault = faultOnSlider(rule, stops, own);
    if (fault) return { faults: [fault] };
    const least: Sum["endings"] = sum.endings.filter((e) => e.least);
    const partsOf = (rows: number[]) => parts.map((p) => (choice ? ended(withChoice(sum.part, choice, valueOf(p, rows), rows), sum.endings, rows) : rows[rule.answer]!));
    const deciding = (x: number, rounded: boolean) => {
      const rows = rowValues(rule, x, own);
      const part = choice ? chosen(choice, rows) : 0;
      return { rows, part, gives: partsOf(rows), nothing: choice !== null && (rounded ? rows[rule.answer]! : ended(valueOf(sum.part, rows), least, rows)) === 0 };
    };
    // The rounding makes a stretch of 0 where it does so at a stop. Between stops alone, the border stays where the sum leaves 0.
    const byRounding = stops.some((x) => deciding(x, true).nothing && !deciding(x, false).nothing);
    const at = (x: number) => deciding(x, byRounding);
    const found = stops.map(at);
    const fields = fieldsOf(stops, found, at);
    if (!fields) return { faults: [{ en: `the row «${name}» changes more than ${FIELDS_MAX} times which part decides, and that is no picture`, no: `raden «${name}» skifter mer enn ${FIELDS_MAX} ganger hvilken del som bestemmer, og det blir ingen tegning`, table: rule.tables[0], row: rule.answer }] };
    sets.push({
      own,
      stops: found.map(({ rows, gives }) => ({ rows, answer: rows[rule.answer]!, parts: gives })),
      fields,
      partsAt: (x) => partsOf(rowValues(rule, x, own)),
    });
  }
  return { rule, stops, parts, hasChoice: choice !== null, sets, examples };
}

const nearest = (stops: readonly number[], x: number) => stops.reduce((best, s, i) => (Math.abs(s - x) < Math.abs(stops[best]! - x) ? i : best), 0);

/** Where on the slider a row has no value: at a stop, or between two where a divisor changes sign. */
function faultOnSlider(rule: TryRule, stops: readonly number[], own: TryRuleExample["own"]): TryRuleFault | null {
  const slider = rule.rows[rule.input]!;
  const say = (x: number) => showValue(rule, x, slider.unit);
  let before: number[][] = [];
  for (const [i, x] of stops.entries()) {
    const bad = undrawable(rule, x, own);
    const divisors: number[][] = [];
    rowValues(rule, x, own, divisors);
    const turned = divisors.findIndex((by, row) => by.some((d, k) => i > 0 && d * before[row]![k]! < 0));
    if (bad?.why === "large") return { en: `the row «${rule.rows[bad.row]!.name}» gives a number too large to draw when «${slider.name}» is ${say(x)}`, no: `raden «${rule.rows[bad.row]!.name}» gir et tall som er for stort til å tegnes når «${slider.name}» er ${say(x)}`, table: rule.tables[0], row: bad.row };
    if (bad || turned >= 0) {
      const row = bad ? bad.row : turned;
      const [en, no] = bad ? [`is ${say(x)}`, `er ${say(x)}`] : [`is between ${say(stops[i - 1]!)} and ${say(x)}`, `er mellom ${say(stops[i - 1]!)} og ${say(x)}`];
      return { en: `the row «${rule.rows[row]!.name}» divides by zero when «${slider.name}» ${en}`, no: `raden «${rule.rows[row]!.name}» deler på null når «${slider.name}» ${no}`, table: rule.tables[0], row };
    }
    before = divisors;
  }
  return null;
}

/** `gives`: what each part would have given. */
type Deciding = { part: number; nothing: boolean; gives: readonly number[] };
const same = (a: Pick<Deciding, "part" | "nothing">, b: Pick<Deciding, "part" | "nothing">) => a.part === b.part && a.nothing === b.nothing;

/** The fields along the slider, or null when there are too many. */
function fieldsOf(stops: readonly number[], found: readonly Deciding[], at: (x: number) => Deciding): Field[] | null {
  const span = stops.at(-1)! - stops[0]!;
  const field = (from: number, first: number, d: Deciding): Field => ({ from, to: stops.at(-1)!, first, part: d.part, nothing: d.nothing });
  const fields = [field(stops[0]!, 0, found[0]!)];
  // At one end alone, or where two lines meet, a part decides at a point and not along a stretch.
  if (found.filter((d, i) => i > 0 && !same(d, found[i - 1]!)).length > FIELDS_MAX * 2) return null;
  for (let i = 1; i < stops.length; i++) {
    if (same(found[i]!, found[i - 1]!)) continue;
    // More than one part can take over between two stops: from an answer of 0 at the first, say.
    let now = found[i - 1]!;
    for (let k = 1; !same(now, found[i]!); k++) {
      let [a, b] = [Math.max(fields.at(-1)!.from, stops[i - 1]!), stops[i]!];
      while (b - a > span * 1e-9) {
        const middle = (a + b) / 2;
        if (same(at(middle), now)) a = middle;
        else b = middle;
        if (middle === a && middle === b) break;
      }
      now = k < FIELDS_MAX ? at(b) : found[i]!;
      fields.at(-1)!.to = b;
      fields.push(field(b, i, now));
    }
  }
  const wide = (f: Field) => f.to - f.from > span * 1e-6;
  // A point goes into the stretch beside it, unless a stop stands there and its answer is another: a rounded one jumps from 0 to 1.
  const joins = (point: Field, beside: Field) => {
    const { nothing, gives } = found[point.first]!;
    return !wide(point) && (stops[point.first]! > point.to || ((nothing || !beside.nothing) && alike(gives[point.part]!, gives[beside.part]!)));
  };
  const kept: Field[] = [];
  for (const f of fields) {
    const last = kept.at(-1);
    if (last && (joins(f, last) || same(last, f))) last.to = f.to;
    else if (last && joins(last, f)) kept[kept.length - 1] = { ...f, from: last.from, first: last.first };
    else kept.push({ ...f });
  }
  return kept.length > FIELDS_MAX ? null : kept;
}
