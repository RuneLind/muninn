/**
 * A `<TryRule>` worked out for every stop on its slider, once for each set of
 * numbers its examples use, so the browser does no sums of the rule's. Also
 * where one part of the rule takes over from the next, found between two stops.
 */

import type { Block } from "./markdown-ast.ts";
import { compare, decimal, isSame, isZero, minus, plus, powerOf, roundTo, signOf, simplest, startCount, tenTo, times, TooLong, type Exact } from "./exact.ts";
import type { QuestionLanguage } from "./question-labels.ts";
import { alike, choiceIn, choices, ended, valueOf, type Ending, type Part, type Rows, type Swap, type Value } from "./try-rule-sum.ts";
import { readTryRule, rowValues, showValue, undrawable, type Spot, type TryRule, type TryRuleExample, type TryRuleFault } from "./try-rule.ts";

/** More changes than this along the slider are no picture. */
const FIELDS_MAX = 12;
/** Places looked at between two stops before the halving starts, and how often it then halves. */
const STEPS = 16;
const HALVES = 160;

/** A stretch of the slider where one part of the rule decides. */
export interface Field {
  from: Exact;
  to: Exact;
  /** Its first stop. */
  first: number;
  /** The part, by its place in {@link WorkedRule.parts}. It gives the answer at each of the stops, but where `by` has more. */
  part: number;
  /** The rule gives 0 here, whatever the part is called. */
  nothing: boolean;
  /** The part that decides from each of these stops on: more than one only where several give the 0 in turn. */
  by: { first: number; part: number }[];
}
/** Every row's value at one place, the answer, and what each part would have given: null where it would divide by 0. */
export interface Worked {
  rows: Rows;
  answer: Exact;
  parts: Value[];
}

/** The rule with one set of numbers. */
export interface WorkedSet {
  own: TryRuleExample["own"];
  stops: Worked[];
  fields: Field[];
  /** The same where each field but the first begins, also between two stops, if it has an answer there. */
  borders: (Worked & { at: Exact })[];
}

export interface WorkedRule {
  rule: TryRule;
  stops: Exact[];
  /** What the answer's «lower of» or «higher of» chooses between; with none, the answer alone. */
  parts: Part[];
  hasChoice: boolean;
  sets: WorkedSet[];
  /** Per example: its stop and its set. */
  examples: { stop: number; set: number }[];
}

/** The rule in a `<TryRule>` body, worked out, or everything that keeps it from being drawn. */
export function workOutRule(children: readonly Block[], text: (raw: string) => string, bold: (raw: string) => boolean, language: QuestionLanguage = "en"): WorkedRule | { faults: TryRuleFault[] } {
  startCount();
  try {
    return workOut(children, text, bold, language);
  } catch (e) {
    if (e instanceof TooLong) return { faults: [{ en: "has a sum that takes too many digits to work out", no: "har et regnestykke som det skal for mange sifre til å regne ut" }] };
    throw e;
  }
}
function workOut(children: readonly Block[], text: (raw: string) => string, bold: (raw: string) => boolean, language: QuestionLanguage): WorkedRule | { faults: TryRuleFault[] } {
  const rule = readTryRule(children, text, bold, language);
  if ("faults" in rule) return rule;
  const { stops } = rule;
  const { name, sum: answer } = rule.rows[rule.answer]!;
  const sum = answer!;
  const choice = choiceIn(sum.part);
  const parts = choice ? choices(choice) : [sum.part];

  const sets: WorkedSet[] = [];
  const floors = sum.endings.filter((e) => e.least);
  const given = (part: Part, values: Rows, endings: readonly Ending[] = [], swap?: Swap): Value => ended(valueOf(part, values, undefined, swap), endings, values);
  for (const [set, own] of rule.sets.entries()) {
    const spots = rule.along(set);
    const fault = faultOnSlider(rule, spots);
    if (fault) return { faults: [fault] };
    const worked = ({ values }: Spot): Worked => ({
      rows: values,
      answer: values[rule.answer]!,
      parts: parts.map((by) => (choice ? given(sum.part, values, sum.endings, { pick: choice, by }) : values[rule.answer]!)),
    });
    const fields = choice
      ? fieldsOf(stops, spots, (x) => rowValues(rule, x, own), {
          deciding: ({ values }) => {
            const value = given(choice, values);
            return parts.flatMap((p, k) => (alike(given(p, values), value) ? [k] : []));
          },
          zero: ({ values }, rounded) => {
            const value = rounded ? values[rule.answer]! : given(sum.part, values, floors);
            return value !== null && isZero(value);
          },
        })
      : [{ from: stops[0]!, to: stops.at(-1)!, first: 0, part: 0, nothing: false, by: [{ first: 0, part: 0 }] }];
    if (!fields) return { faults: [{ en: `the row «${name}» changes more than ${FIELDS_MAX} times which part decides, and that is no picture`, no: `raden «${name}» skifter mer enn ${FIELDS_MAX} ganger hvilken del som bestemmer, og det blir ingen tegning`, table: rule.tables[0], row: rule.answer }] };
    const borders = fields.slice(1).flatMap(({ from }) => {
      const at = unlessTooLong(() => worked(rowValues(rule, from, own)));
      return at?.answer ? [{ at: from, ...at }] : [];
    });
    sets.push({ own, stops: spots.map(worked), fields, borders });
  }
  return { rule, stops, parts, hasChoice: choice !== null, sets, examples: rule.examples.map((e) => ({ stop: stops.findIndex((x) => isSame(x, e.at)), set: e.set })) };
}

/** Where on the slider a row has no value: at a stop, or between two where a divisor changes sign. */
function faultOnSlider(rule: TryRule, spots: readonly Spot[]): TryRuleFault | null {
  const { stops } = rule;
  const slider = rule.rows[rule.input]!;
  const say = (x: Exact) => showValue(rule, x, rule.input);
  for (const [i, x] of stops.entries()) {
    const { divisors } = spots[i]!;
    const bad = undrawable(spots[i]!);
    const turned = bad || i === 0 ? -1 : divisors.findIndex((by, row) => by.some((d, k) => signOf(d!) !== signOf(spots[i - 1]!.divisors[row]![k]!)));
    if (bad?.why === "large") return { en: `the row «${rule.rows[bad.row]!.name}» gives a number too large to draw when «${slider.name}» is ${say(x)}`, no: `raden «${rule.rows[bad.row]!.name}» gir et tall som er for stort til å tegnes når «${slider.name}» er ${say(x)}`, table: rule.tables[0], row: bad.row };
    if (bad || turned >= 0) {
      const row = bad ? bad.row : turned;
      const [en, no] = bad ? [`is ${say(x)}`, `er ${say(x)}`] : [`is between ${say(stops[i - 1]!)} and ${say(x)}`, `er mellom ${say(stops[i - 1]!)} og ${say(x)}`];
      return { en: `the row «${rule.rows[row]!.name}» divides by zero when «${slider.name}» ${en}`, no: `raden «${rule.rows[row]!.name}» deler på null når «${slider.name}» ${no}`, table: rule.tables[0], row };
    }
  }
  return null;
}

/** What decides at one place on the slider, from {@link workOutRule}. */
interface Decides {
  /** The parts that give the chosen value there, in the rule's order. */
  deciding: (at: Spot) => number[];
  /** Whether the answer is 0 there, with the rounding or without it. */
  zero: (at: Spot, rounded: boolean) => boolean;
}

/** The fields along the slider, or null when there are too many. The stops alone
 *  say which there are; what lies between two of them says where the border stands. */
function fieldsOf(stops: readonly Exact[], spots: readonly Spot[], spotAt: (x: Exact) => Spot, { deciding, zero }: Decides): Field[] | null {
  const zeros = spots.map((at) => zero(at, true));
  const fields: (Field & { last: number })[] = [];
  let left: number[] = [];
  stops.forEach((x, i) => {
    const parts = deciding(spots[i]!);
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
    const [inside, outside] = next.nothing ? [next.first, before.last] : [before.last, next.first];
    // Where the rounding alone makes the 0, the border is where the rounded answer changes.
    const rounded = !zero(spots[inside]!, false);
    const holds = (at: Spot) => (before.nothing || next.nothing ? zero(at, rounded) : deciding(at).includes(before.part));
    before.to = next.from = borderOf(stops[inside]!, stops[outside]!, (x) => unlessTooLong(() => holds(spotAt(x))));
  });
  return fields.map(({ last: _, ...f }) => f);
}

/** What `read` gives, or null where that takes too many digits: a border is then drawn as near as it was found. */
function unlessTooLong<T>(read: () => T): T | null {
  try {
    return read();
  } catch (e) {
    if (e instanceof TooLong) return null;
    throw e;
  }
}

/** Where `holds` ends between `inside`, where it does, and `outside`, where it does not. */
function borderOf(inside: Exact, outside: Exact, holds: (x: Exact) => boolean | null): Exact {
  const way = minus(outside, inside);
  // The first of some steps that is out: in the middle a line can cross the answer's at a point.
  const step = times(way, decimal(625n, 4));
  const at = (k: number) => plus(inside, times(step, decimal(BigInt(k))));
  let k = 1;
  while (k < STEPS && holds(at(k))) k++;
  [inside, outside] = [at(k - 1), k === STEPS ? outside : at(k)];
  const near = times(way, tenTo(-60));
  for (let n = 1; n <= HALVES; n++) {
    // Two digits more than the gap has: without the rounding each halving would make every value longer.
    const digits = Math.max(0, 2 - powerOf(minus(outside, inside)));
    const middle = decimal(roundTo(times(plus(inside, outside), decimal(5n, 1)), digits), digits);
    const held = holds(middle);
    if (held === null) break;
    if (held) inside = middle;
    else outside = middle;
    if (n % 8 > 0) continue;
    // Two lines cross at a fraction with a small bottom: the simplest one here is the border when it holds just before it, and not just after.
    const found = simplest(inside, outside);
    if (holds(minus(found, near)) && !holds(plus(found, near))) return found;
  }
  return simplest(inside, outside);
}
