/**
 * A `<TryRule>` worked out for every stop on its slider, once for each set of
 * numbers its examples use, so the browser does no sums of the rule's. Also
 * where one part of the rule takes over from the next, found between two stops.
 */

import type { Block } from "./markdown-ast.ts";
import type { QuestionLanguage } from "./question-labels.ts";
import { choiceIn, choices, ended, valueOf, withChoice, type Part, type Sum } from "./try-rule-sum.ts";
import { readTryRule, rowValues, showValue, TRY_RULE_MAX, undrawable, type TryRule, type TryRuleExample, type TryRuleFault } from "./try-rule.ts";

/** More changes than this along the slider are no picture. */
const FIELDS_MAX = 12;
/** With whole numbers in the tables the slider goes by whole numbers, if that gives this many stops. */
const WHOLE_MIN = 20;
/** Two values are one when they differ by no more than this share of the largest on the slider:
 *  a share of the two themselves would take the noise of binary fractions near 0 for a difference. */
const SAME = 1e-10;
/** Places looked at between two stops before the halving starts. */
const STEPS = 16;

/** A stretch of the slider where one part of the rule decides. */
export interface Field {
  from: number;
  to: number;
  /** Its first stop. */
  first: number;
  /** The part, by its place in {@link WorkedRule.parts}. It gives the answer at each of the stops, but where `by` has more. */
  part: number;
  /** The rule gives 0 here, whatever the part is called. */
  nothing: boolean;
  /** The part that decides from each of these stops on: more than one only where several give the 0 in turn. */
  by: { first: number; part: number }[];
}

/** The rule with one set of numbers. */
export interface WorkedSet {
  own: TryRuleExample["own"];
  /** Per stop: every row's value, the answer, and what each part would have given. */
  stops: { rows: number[]; answer: number; parts: number[] }[];
  fields: Field[];
  /** What each part gives at `x`, also between two stops. */
  partsAt: (x: number) => number[];
  answerAt: (x: number) => number;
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
    const found = stops.map((x) => rowValues(rule, x, own));
    const largest = (values: number[]) => Math.max(...values.map(Math.abs));
    const [mostChosen, mostAnswer] = [choice ? largest(found.map((rows) => valueOf(choice, rows))) : 0, largest(found.map((rows) => rows[rule.answer]!))];
    const fields = choice
      ? fieldsOf(stops, {
          deciding: (x) => {
            const rows = rowValues(rule, x, own);
            const value = valueOf(choice, rows);
            return parts.flatMap((p, k) => (Math.abs(valueOf(p, rows) - value) <= SAME * mostChosen ? [k] : []));
          },
          zero: (x, rounded) => {
            const rows = rowValues(rule, x, own);
            return Math.abs(rounded ? rows[rule.answer]! : ended(valueOf(sum.part, rows), least, rows)) <= SAME * mostAnswer;
          },
        })
      : [{ from: stops[0]!, to: stops.at(-1)!, first: 0, part: 0, nothing: false, by: [{ first: 0, part: 0 }] }];
    if (!fields) return { faults: [{ en: `the row «${name}» changes more than ${FIELDS_MAX} times which part decides, and that is no picture`, no: `raden «${name}» skifter mer enn ${FIELDS_MAX} ganger hvilken del som bestemmer, og det blir ingen tegning`, table: rule.tables[0], row: rule.answer }] };
    sets.push({
      own,
      stops: found.map((rows) => ({ rows, answer: rows[rule.answer]!, parts: partsOf(rows) })),
      fields,
      partsAt: (x) => partsOf(rowValues(rule, x, own)),
      answerAt: (x) => rowValues(rule, x, own)[rule.answer]!,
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

/** What decides at one place on the slider, from {@link workOutRule}. */
interface Places {
  /** The parts that give the chosen value there, in the rule's order. */
  deciding: (x: number) => number[];
  /** Whether the answer is 0 there, with the rounding or without it. */
  zero: (x: number, rounded: boolean) => boolean;
}

/** The fields along the slider, or null when there are too many. The stops alone
 *  say which there are; what lies between two of them says where the border stands. */
function fieldsOf(stops: readonly number[], { deciding, zero }: Places): Field[] | null {
  const zeros = stops.map((x) => zero(x, true));
  const fields: (Field & { last: number })[] = [];
  let left: number[] = [];
  stops.forEach((x, i) => {
    const parts = deciding(x);
    const nothing = zeros[i]! && (zeros[i - 1] === true || zeros[i + 1] === true);
    const field = fields.at(-1)?.nothing === nothing ? fields.at(-1)! : null;
    left = left.filter((p) => parts.includes(p));
    if (!field || left.length === 0) {
      left = parts;
      if (field?.nothing) field.by.push({ first: i, part: left[0]! });
      else fields.push({ from: x, to: x, first: i, last: i, part: left[0]!, nothing, by: [{ first: i, part: left[0]! }] });
    }
    const now = fields.at(-1)!;
    now.last = i;
    now.by.at(-1)!.part = left[0]!;
    now.part = now.by[0]!.part;
  });
  if (fields.length > FIELDS_MAX) return null;
  fields.at(-1)!.to = stops.at(-1)!;
  fields.slice(1).forEach((next, i) => {
    const before = fields[i]!;
    // Sought from the stretch whose end it is: from a 0, else from the one ahead.
    let [inside, outside] = [stops[before.last]!, stops[next.first]!];
    if (next.nothing) [inside, outside] = [outside, inside];
    // Where the rounding alone makes the 0, the border is where the rounded answer changes.
    const rounded = !zero(inside, false);
    const holds = (x: number) => (before.nothing || next.nothing ? zero(x, rounded) : deciding(x).includes(before.part));
    // The first of some steps that is out: in the middle a line can cross the answer's at a point.
    const step = (outside - inside) / STEPS;
    const out = Array.from({ length: STEPS - 1 }, (_, k) => inside + (k + 1) * step).findIndex((x) => !holds(x));
    if (out >= 0) [inside, outside] = [inside + out * step, inside + (out + 1) * step];
    for (;;) {
      const middle = (inside + outside) / 2;
      if (middle === inside || middle === outside) break;
      if (holds(middle)) inside = middle;
      else outside = middle;
    }
    before.to = next.from = Math.max(inside, outside);
  });
  return fields.map(({ last: _, ...f }) => f);
}
