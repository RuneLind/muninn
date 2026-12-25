/**
 * `<TryRule>` read from its two tables: the rule (a name and a number, a range
 * or a sum per row, the answer in bold), then examples of it. {@link readTryRule}
 * gives the rule, or every reason the reader shows the two tables and no
 * picture. The reader's picture (`try-rule-view.ts`) and the lint
 * (`lint-try-rule.ts`) both read a rule through it.
 *
 * A rule is only drawn when it gives every example, and when every number in
 * it matters to one: the number is moved by 2 %, or by one in its last digit
 * if that is more, and the rule's answer to an example that uses it must move.
 * A number whose move shows nowhere on the slider only has to be used by one.
 */

import { isBlankOrCommentBlock } from "./decision-views.ts";
import type { Block, TableBlock } from "./markdown-ast.ts";
import type { QuestionLanguage } from "./question-labels.ts";
import { printedLength } from "./system-map-view.ts";
import { decimalSign, isMoney, scanNumber, settleNumber, thousandsSign, type DecimalSign, type SignFault, type Unit, type WrittenNumber } from "./try-rule-number.ts";
import { formatNumber, type NumberFormat } from "./try-rule-paint.ts";
import { alike, isXForTimes, numbersIn, parseSum, sumValue, SumFault, takenIn, type Part, type Sum, type Words } from "./try-rule-sum.ts";
import { UNSEEN } from "./unseen.ts";

export const TRY_RULE_MAX = { rows: 30, examples: 12, stops: 401, letters: 200 };
/** Past this a value is not drawn, and a whole number is no longer exact. */
const VALUE_MAX = 1e12;
/** With whole numbers in the tables the slider goes by whole numbers, if that gives this many stops. */
const WHOLE_MIN = 20;
const NUDGE = 0.02;
/** Room between an example and the rule: half a cent, or half a hundredth of a per cent.
 *  A number that is moved has to move an answer by more than this, or than half its last decimal. */
const ROOM = 0.005;
const NOISE = 1e-9;
/** An example is asked for with no more decimals than this. */
const DECIMALS_MAX = 6;
/** Places looked at for the numbers that no example shows, all together. */
const PLACES_MAX = 10_000;

/** What a row's value is measured in: one of `units`, until something settles it.
 *  `open`: with no unit it can be a percentage or not, such as a share; `percent` is
 *  then the guess until an example writes it. `zero`: a 0, which takes no side.
 *  `from`: the rows that are 0 it is added to or compared with. */
type Kind = { units: readonly string[]; percent: boolean; open?: boolean; zero?: boolean; from?: readonly number[] };
const PLAIN: Kind = { units: [], percent: false };
const OPEN: Kind = { ...PLAIN, open: true };
const ZERO: Kind = { ...PLAIN, zero: true };

export interface TryRuleRow {
  name: string;
  /** The rule cell as printed. */
  text: string;
  /** Null for the range. */
  number: WrittenNumber | null;
  sum: Sum | null;
  /** The unit the row's values are shown in, `""` for none. */
  unit: string;
}

export interface TryRuleExample {
  name: string;
  /** Its value for the range. */
  at: number;
  /** Its own value for a number in the rule, by row, as written and as a value. */
  own: { row: number; text: string; value: number }[];
}

export interface TryRule {
  rows: TryRuleRow[];
  /** The rows of the range and of the answer. */
  input: number;
  answer: number;
  range: [from: number, to: number];
  /** Whether the range and the examples write their values with decimals: how many. */
  decimals: number;
  examples: TryRuleExample[];
  /** How this rule writes a number of `unit`, for these values. */
  format: (values: readonly number[], unit: string) => NumberFormat;
  /** Where the two tables stand among the block's children. */
  at: [first: number, last: number];
  tables: [TableBlock, TableBlock];
}

/** Why a rule is not drawn, in the wiki's two languages, and the row it is about. */
export interface TryRuleFault extends Words {
  table?: TableBlock;
  /** 0-based under the header. */
  row?: number;
}

/** Every row's value, with `at` for the range and `own` numbers in place of the
 *  rule's. `divisors` gets, per row, what the row divides by. `values` can hold
 *  the first rows' values, which are then not worked out again. */
export function rowValues(rule: Pick<TryRule, "rows" | "input">, at: number, own: TryRuleExample["own"], divisors?: number[][], values: number[] = []): number[] {
  const known = values.length;
  rule.rows.forEach((r, i) => {
    if (i < known) return;
    const by: number[] | undefined = divisors ? [] : undefined;
    values.push(i === rule.input ? at : r.sum ? sumValue(r.sum, values, by) : (own.find((o) => o.row === i)?.value ?? r.number!.value));
    if (by) divisors!.push(by);
  });
  return values;
}

const shorter = (s: string) => (s.length > 60 ? `${s.slice(0, 60).trimEnd()}…` : s);

/** One value written as a table does, for a fault's sentence, with at least `decimals`. */
export function showValue(rule: Pick<TryRule, "format">, value: number, unit: string, decimals = 0): string {
  const f = rule.format([value], unit);
  f.d = Math.max(f.d, decimals);
  return formatNumber(Math.round((unit === "%" ? value * 100 : value) * 10 ** f.d), f);
}

/**
 * The rule in a `<TryRule>` body, or everything that keeps it from being drawn.
 * `text` is a cell as the text the reader prints, `isBold` whether it prints all
 * of the cell in bold. `language` picks the decimal sign when the tables write none.
 */
export function readTryRule(children: readonly Block[], text: (raw: string) => string, isBold: (raw: string) => boolean, language: QuestionLanguage): TryRule | { faults: TryRuleFault[] } {
  const print = (raw: string) => text(raw).replace(UNSEEN, "").replace(/\s+/g, " ").normalize("NFC").trim();
  const placed = tablesOf(children, print);
  if ("faults" in placed) return placed;
  const [ruleTable, exampleTable] = placed.tables;
  const faults: TryRuleFault[] = [];
  const inRule = (row: number, en: string, no: string) => faults.push({ en: `the row «${names[row]}» ${en}`, no: `raden «${names[row]}» ${no}`, table: ruleTable, row });
  const inExample = (row: number, en: string, no: string) => faults.push({ en: `the example «${cells[row]![0]}» ${en}`, no: `eksempelet «${cells[row]![0]}» ${no}`, table: exampleTable, row });

  const names = ruleTable.rows.map((r) => print(r[0]!));
  const rules = ruleTable.rows.map((r) => print(r[1]!));
  const heads = exampleTable.headers.map(print);
  const cells = exampleTable.rows.map((r) => r.map(print));

  // The rows, one by one.
  names.forEach((name, row) => {
    if (names.findIndex((o) => o.toLowerCase() === name.toLowerCase()) !== row) inRule(row, "has the name of another row: give each its own", "har samme navn som en annen rad: gi hver sitt navn");
    if (/^[-−–\d\p{Sc}]/u.test(name) && wholeNumber(name)) inRule(row, "has a number for a name: write it in words", "har et tall som navn: skriv det med ord");
  });
  const bold = ruleTable.rows.flatMap((r, i) => (isBold(r[0]!) ? [i] : []));
  const answer = bold[0] ?? -1;
  if (bold.length === 0) faults.push({ en: "has no row in bold in its first table: the name of the answer is written in bold", no: "har ingen rad med fet skrift i den første tabellen: navnet på svaret skrives med fet skrift", table: ruleTable });
  if (bold.length > 1) inRule(bold[1]!, `is in bold, and so is «${names[answer]}»: only the answer is`, `står med fet skrift, og det gjør «${names[answer]}» også: bare svaret skal gjøre det`);
  if (faults.length) return { faults };

  const written: WrittenNumber[] = [];
  /** Where each number stands: its table's own way to tell a fault, and its row. */
  const places = new Map<WrittenNumber, Place>();
  const wrote = (numbers: readonly WrittenNumber[], tell: Place["tell"], where: string[], row: number) => {
    written.push(...numbers);
    for (const n of numbers) places.set(n, { tell, row, en: `the ${where[0]} «${where[2]}»`, no: `${where[1]} «${where[2]}»` });
  };
  const wroteInRule = (row: number, ...numbers: WrittenNumber[]) => wrote(numbers, inRule, ["row", "raden", names[row]!], row);
  let range: { row: number; from: WrittenNumber; to: WrittenNumber } | null = null;
  const rows = names.map((name, i): TryRuleRow => {
    const cell = rules[i]!;
    const row: TryRuleRow = { name, text: cell, number: null, sum: null, unit: "" };
    const ends = readRange(cell, names);
    if (ends) {
      if (range) inRule(i, `is a range, and so is «${names[range.row]}»: only one number can be dragged`, `er et område, og det er «${names[range.row]}» også: bare ett tall kan dras`);
      else range = { row: i, ...ends };
      wroteInRule(i, ends.from, ends.to);
      return row;
    }
    const alone = wholeNumber(cell, names);
    // `3xWeight` is a sum that lacks its ×.
    row.number = alone?.unit && isXForTimes(cell, cell.length - alone.unit.text.length, names) ? null : alone;
    if (row.number) {
      wroteInRule(i, row.number);
      return row;
    }
    try {
      row.sum = parseSum(cell, names, i);
      wroteInRule(i, ...numbersIn(row.sum));
    } catch (e) {
      if (!(e instanceof SumFault)) throw e;
      inRule(i, e.words.en, e.words.no);
    }
    return row;
  });
  const slider = range as { row: number; from: WrittenNumber; to: WrittenNumber } | null;
  if (!slider) faults.push({ en: "has no row with a range, such as 0–20 kg, for the number to drag", no: "har ingen rad med et område, for eksempel 0–20 kg, til tallet som skal dras", table: ruleTable });
  if (!rows[answer]!.sum && !faults.some((f) => f.row === answer)) inRule(answer, "is the answer, and it has to be a sum over the other rows", "er svaret, og må være et regnestykke over de andre radene");
  if (faults.length || !slider) return { faults };

  // The examples' columns, then their cells.
  const columns = heads.map((h) => names.findIndex((n) => n.toLowerCase() === h.toLowerCase()));
  columns.forEach((c, i) => {
    if (i === 0) return;
    if (c < 0) faults.push({ en: `has a column «${heads[i]}» in its examples, which is no row in the rule`, no: `har en kolonne «${heads[i]}» i eksemplene, og den er ingen rad i regelen`, table: exampleTable });
    else if (columns.indexOf(c, 1) !== i) faults.push({ en: `has two columns for «${names[c]}» in its examples`, no: `har to kolonner for «${names[c]}» i eksemplene`, table: exampleTable });
  });
  for (const need of [slider.row, answer]) {
    if (!columns.includes(need, 1)) faults.push({ en: `has no column «${names[need]}» in its examples`, no: `har ingen kolonne «${names[need]}» i eksemplene`, table: exampleTable });
  }
  if (faults.length) return { faults };
  const exampleNumbers = cells.map((r, row) => {
    if (cells.findIndex((o) => o[0]!.toLowerCase() === r[0]!.toLowerCase()) !== row) inExample(row, "has the name of another example: give each its own", "har samme navn som et annet eksempel: gi hvert sitt navn");
    return r.map((cell, i) => {
      if (i === 0) return null;
      const c = columns[i]!;
      if (cell === "") {
        if (c === slider.row || c === answer) inExample(row, `has no value for «${names[c]}»`, `har ingen verdi for «${names[c]}»`);
        return null;
      }
      const n = wholeNumber(cell);
      if (!n) inExample(row, `has «${shorter(cell)}» for «${names[c]}», which is no number`, `har «${shorter(cell)}» for «${names[c]}», og det er ikke et tall`);
      else wrote([n], inExample, ["example", "eksempelet", r[0]!], row);
      return n;
    });
  });
  if (faults.length) return { faults };

  // One decimal sign for the whole block.
  const signs = decimalSign(written);
  if ("fault" in signs) {
    const { number, en, no } = signFault(signs.fault, places);
    places.get(number)!.tell(places.get(number)!.row, en, no);
    return { faults };
  }
  for (const n of written) settleNumber(n, signs.sign);

  // Units: a number's own, a sum's worked out from its parts.
  const kinds = kindsOf(rows, slider, inRule);
  if (faults.length) return { faults };
  exampleNumbers.forEach((r, row) => {
    r.forEach((n, i) => {
      if (!n) return;
      const c = columns[i]!;
      const unit = n.unit?.text ?? "";
      if (kinds.accepts(c, unit, n.value)) return kinds.write(c, unit);
      const want = kinds.of(c, unit);
      const name = want.units[0] ?? (want.percent ? "%" : "");
      inExample(row, `has «${cells[row]![i]}» for «${names[c]}», ${name ? `and the rule gives it in ${name}` : "and the rule gives it with no unit"}`, `har «${cells[row]![i]}» for «${names[c]}», ${name ? `og regelen gir det i ${name}` : "og regelen gir det uten enhet"}`);
    });
  });
  if (faults.length) return { faults };
  kinds.finish(answer, slider.row);

  const from = slider.from.value;
  const to = slider.to.value;
  if (!(from < to)) {
    inRule(slider.row, `goes from ${slider.from.text} to ${slider.to.text}: the first number has to be the smaller`, `går fra ${slider.from.text} til ${slider.to.text}: det første tallet må være det minste`);
    return { faults };
  }
  const examples = exampleNumbers.map((r, row): TryRuleExample => {
    const own = r.flatMap((n, i) => (n && rows[columns[i]!]!.number ? [{ row: columns[i]!, text: cells[row]![i]!, value: n.value }] : []));
    const at = r[columns.indexOf(slider.row, 1)]!.value;
    if (at < from || at > to) inExample(row, `has ${cells[row]![columns.indexOf(slider.row, 1)]} for «${names[slider.row]}», outside the range ${rules[slider.row]}`, `har ${cells[row]![columns.indexOf(slider.row, 1)]} for «${names[slider.row]}», utenfor området ${rules[slider.row]}`);
    return { name: cells[row]![0]!, at, own };
  });
  if (faults.length) return { faults };

  const sign: DecimalSign | null = signs.sign;
  const looks = new Map<string, Unit>();
  for (const n of written) if (n.unit && !looks.has(n.unit.text)) looks.set(n.unit.text, n.unit);
  const decimalsOf = (n: WrittenNumber) => (sign !== null && n.seps.at(-1) === sign ? exactDecimals(n.digits.slice(0, -1).join(""), n.digits.at(-1)!) : 0);
  const inputNumbers = [slider.from, slider.to, ...exampleNumbers.map((r) => r[columns.indexOf(slider.row, 1)]!)];
  const dec = sign ?? (language === "no" ? "," : ".");
  const rule: TryRule = {
    rows,
    input: slider.row,
    answer,
    range: [from, to],
    decimals: Math.max(...inputNumbers.map(decimalsOf)),
    examples,
    format: (values, unit) => {
      const look = looks.get(unit);
      const small = Math.max(...values.map((v) => Math.abs(unit === "%" ? v * 100 : v))) < 1;
      return {
        d: isMoney(unit) || !small ? 2 : 4,
        pre: look?.pre ? look.text + look.gap : "",
        post: look && !look.pre ? look.gap + look.text : "",
        dec,
        grp: thousandsSign(written, dec),
        trim: !isMoney(unit),
      };
    },
    at: placed.at,
    tables: placed.tables,
  };

  // The rule against its examples.
  const scale = (row: number) => (rows[row]!.unit === "%" ? 100 : 1);
  /** The room of an answer of `row` that is written with `decimals`, and with a % or not. `tight`: what a moved number has to pass. */
  const roomFor = (row: number, decimals: number, percent: boolean) => {
    // Half of the last decimal shown. With none shown the answer is exact, and money is never off by a cent.
    const half = 0.5 / 10 ** decimals / (percent ? 100 : 1);
    const tight = Math.min(half, ROOM / scale(row));
    return { room: decimals === 0 || isMoney(rows[row]!.unit) ? tight : half, tight };
  };
  const wants = exampleNumbers.map((r) =>
    r.flatMap((n, i) => {
      const row = columns[i]!;
      if (!n || !rows[row]!.sum) return [];
      const decimals = decimalsOf(n);
      return [{ row, column: i, value: n.value, decimals, ...roomFor(row, decimals, n.unit?.text === "%") }];
    }),
  );
  const near = (a: number, b: number, room: number) => Math.abs(a - b) <= room + NOISE;
  const given = (e: number) => rowValues(rule, examples[e]!.at, examples[e]!.own);
  const misses = (e: number) => {
    const got = given(e);
    return wants[e]!.filter((w) => !near(got[w.row]!, w.value, w.room)).map((w) => ({ ...w, got: got[w.row]! }));
  };
  examples.forEach((e, row) => {
    if (undrawable(rule, e.at, e.own)) return;
    const miss = misses(row)[0];
    if (!miss) return;
    const [said, got] = [cells[row]![miss.column]!, showValue(rule, miss.got, rows[miss.row]!.unit, miss.decimals)];
    inExample(row, `says «${names[miss.row]}» is ${said}, and the rule gives ${got}`, `sier at «${names[miss.row]}» er ${said}, og regelen gir ${got}`);
  });
  // A row that cannot be worked out is told for the whole slider (`workOutRule`).
  if (faults.length || examples.some((e) => undrawable(rule, e.at, e.own))) return faults.length ? { faults } : rule;

  // Move each number a little: an example that writes its own value proves nothing about the rule's.
  // One rounded to a decimal is off already, so there the rule's own answer is what has to change.
  const values = examples.map((_, e) => given(e));
  const answers = wants.map((r, e) => r.map((w): Answer => ({ row: w.row, value: near(values[e]![w.row]!, w.value, w.tight) ? w.value : values[e]![w.row]!, tight: w.tight })));
  const biggest = Math.max(1, ...wants.flat().map((w) => Math.abs(w.value)));
  /** Every row's value with `n`, in `row`, moved up and down by 2 % and by one in its last digit if that is more: `values` itself where that changes nothing. */
  const movesOf = ({ n, row }: Unseen, at: number, own: TryRuleExample["own"], values: number[]) => {
    const value = n.value;
    const by = (step: number) =>
      [value + step, value - step].map((v) => {
        n.value = v;
        const { sum } = rows[row]!;
        const here = sum ? sumValue(sum, values) : (own.find((o) => o.row === row)?.value ?? v);
        const got = here === values[row] ? values : rowValues(rule, at, own, undefined, [...values.slice(0, row), here]);
        n.value = value;
        return got;
      });
    const little = NUDGE * (value === 0 ? biggest : Math.abs(value));
    const digit = 1 / 10 ** decimalsOf(n) / (n.unit?.text === "%" ? 100 : 1);
    return { little: by(little), digit: digit > little ? by(digit) : [] };
  };
  /** The numbers that `from` are worked out with there. */
  const usedAt = (values: readonly number[], own: TryRuleExample["own"], from: readonly number[]): Set<WrittenNumber> => {
    const used = new Set<WrittenNumber>();
    const on = new Set(from);
    for (const row of on) {
      const { number, sum } = rows[row]!;
      if (number && !own.some((o) => o.row === row)) used.add(number);
      const taken = sum && takenIn(sum, values);
      taken?.numbers.forEach((n) => used.add(n));
      taken?.rows.forEach((r) => on.add(r));
    }
    return used;
  };
  const uses = examples.map((e, i) => usedAt(values[i]!, e.own, wants[i]!.map((w) => w.row)));
  const shows = (moved: readonly number[][], { row, value, tight }: Answer) => moved.some((got) => !near(got[row]!, value, tight));
  const unseen = rows.flatMap((r, row) => (r.number ? [r.number] : r.sum ? numbersIn(r.sum) : []).map((n) => ({ n, row }))).filter((number: Unseen) =>
    !examples.some((e, i) => {
      const { little, digit } = movesOf(number, e.at, e.own, values[i]!);
      // The longer step only in an example that uses the number: it can reach a ceiling that the rule's own never does.
      return answers[i]!.some((a) => shows(little, a) || (uses[i]!.has(number.n) && shows(digit, a)));
    }),
  );
  if (unseen.length === 0) return rule;

  // For a number that no example shows: the places on the slider where one would, with the rule's numbers, then with an example's.
  const stops = sliderStops(rule);
  const every = Math.ceil((unseen.length * stops.length) / PLACES_MAX);
  const sets = [{ own: [] as TryRuleExample["own"], name: "" }, ...examples.filter((e) => e.own.length > 0)].map((set) => {
    let places: { at: number; values: number[]; used: (row: number) => Set<WrittenNumber> }[] | null = null;
    return {
      own: set.own,
      as: set.name,
      places: () =>
        (places ??= stops
          .filter((at, i) => i % every === 0 && !undrawable(rule, at, set.own))
          .map((at) => {
            const values = rowValues(rule, at, set.own);
            const used = new Map<number, Set<WrittenNumber>>();
            return { at, values, used: (row) => used.get(row) ?? used.set(row, usedAt(values, set.own, [row])).get(row)! };
          })),
    };
  });
  const hasColumn = (row: number) => columns.includes(row, 1);
  const others = rows.flatMap((r, i) => (r.sum && i !== answer ? [i] : [])).sort((a, b) => Number(hasColumn(b)) - Number(hasColumn(a)));
  /** `own`: the numbers it takes from the example `as`. */
  type Spot = { at: number; own: TryRuleExample["own"]; as: string; row: number; decimals: number };
  /** An answer of `row` as an example writes it with `decimals`, and as it is: both have to show the move. */
  const bothWays = (row: number, value: number, decimals: number): Answer[] => {
    const text = (value * scale(row)).toFixed(decimals);
    const [whole, part] = text.replace("-", "").split(".");
    const { tight } = roomFor(row, exactDecimals(whole!, part!), rows[row]!.unit === "%");
    return [value, Number(text) / scale(row)].map((v) => ({ row, value: v, tight }));
  };
  const middle = (places: (number | null)[]) => middleOf(places, (x) => decimalsIn(x * scale(slider.row)), rule.decimals);
  const placeFor = (number: Unseen, among: readonly number[]): Spot | null => {
    for (const { own, as, places } of sets) {
      const moves = places().map((p) => ({ ...p, ...movesOf(number, p.at, own, p.values) }));
      for (const row of among) {
        if (!moves.some((p) => [...p.little, ...p.digit].some((got) => got[row] !== p.values[row]))) continue;
        for (let decimals = 2; decimals <= DECIMALS_MAX; decimals++) {
          const at = middle(moves.map((p) => (bothWays(row, p.values[row]!, decimals).every((a) => shows(p.little, a) || (shows(p.digit, a) && p.used(row).has(number.n))) ? p.at : null)));
          if (at !== null) return { at, own, as, row, decimals };
        }
      }
    }
    return null;
  };
  const useFor = (n: WrittenNumber): Spot | null => {
    for (const row of [answer, ...others.filter(hasColumn)]) {
      for (const { own, as, places } of sets) {
        const at = middle(places().map((p) => (p.used(row).has(n) ? p.at : null)));
        if (at !== null) return { at, own, as, row, decimals: 2 };
      }
    }
    return null;
  };
  const say = (x: number) => showValue(rule, x, rows[slider.row]!.unit, decimalsIn(x * scale(slider.row)));
  for (const number of unseen) {
    const { n, row } = number;
    const shown = placeFor(number, [answer]) ?? placeFor(number, others);
    // No change of it is ever seen: an example that is worked out with it is all there is to ask for.
    if (!shown && uses.some((u) => u.has(n))) continue;
    const place = shown ?? useFor(n);
    if (!place) {
      inRule(row, `has the number ${n.text}, which changes no answer on the slider, from ${say(from)} to ${say(to)}: the range is too short, or the number is not needed`, `har tallet ${n.text}, som ikke endrer noe svar på skyveren, fra ${say(from)} til ${say(to)}: området er for kort, eller tallet trengs ikke`);
      continue;
    }
    const [x, seenIn, d] = [say(place.at), names[place.row]!, place.decimals];
    const other = place.row !== answer;
    const own = place.own.map((o) => `«${names[o.row]}» ${o.text}`).join(", ");
    // With the rule's own numbers: a column that every example fills in has to be left empty here.
    const bare = own ? "" : rows.flatMap((r, i) => (r.number && hasColumn(i) && (i === row || examples.every((e) => e.own.some((o) => o.row === i))) ? [`«${r.name}»`] : [])).join(", ");
    const column = other && !hasColumn(place.row);
    inRule(
      row,
      `has the number ${n.text}, and ${other && shown ? `only the row «${seenIn}» shows it` : `no example ${shown ? "shows" : "tries"} it`}: ${column ? `give the examples a column for «${seenIn}», and ` : ""}write one where «${names[slider.row]}» is ${x}${own ? `, with ${own} as in «${place.as}»` : ""}${bare ? `, with nothing under ${bare}` : ""}${other ? `, with a value for «${seenIn}»` : ""}${d > 2 ? `, and give «${seenIn}» ${d} decimals` : ""}`,
      `har tallet ${n.text}, og ${other && shown ? `bare raden «${seenIn}» viser det` : `ingen av eksemplene ${shown ? "viser" : "prøver"} det`}: ${column ? `gi eksemplene en kolonne for «${seenIn}», og ` : ""}skriv et der «${names[slider.row]}» er ${x}${own ? `, med ${own} som i «${place.as}»` : ""}${bare ? `, uten noe under ${bare}` : ""}${other ? `, med en verdi for «${seenIn}»` : ""}${d > 2 ? `, og gi «${seenIn}» ${d} desimaler` : ""}`,
    );
  }
  return faults.length ? { faults } : rule;
}

/** A number of the rule, and the row it stands in. */
type Unseen = { n: WrittenNumber; row: number };

/** A value an example can write for `row`, and how far a moved number has to take it. */
type Answer = { row: number; value: number; tight: number };

/** How many decimals `x` needs to be written as it is. */
const decimalsIn = (x: number): number => Array.from({ length: 9 }, (_, d) => d).find((d) => alike(Number(x.toFixed(d)), x)) ?? 9;

/** How many decimals a number says: in `1.6670` the last 0 only says that it is no thousand. */
const exactDecimals = (whole: string, decimals: string): number => (/^[1-9]\d{0,2}$/.test(whole) ? Math.max(Math.min(3, decimals.length), decimals.replace(/0+$/, "").length) : decimals.length);

/** The middle of the longest run of places, or the one nearest to it that is written with no more decimals than the tables' own, or else than two. */
function middleOf(places: readonly (number | null)[], decimals: (x: number) => number, own: number): number | null {
  let [longest, run]: number[][] = [[], []];
  for (const at of places) {
    run = at === null ? [] : [...run!, at];
    if (run.length > longest!.length) longest = run;
  }
  const middle = longest![longest!.length >> 1];
  if (middle === undefined) return null;
  const short = [Math.min(own, 2), 2].map((most) => longest!.filter((x) => decimals(x) <= most)).find((xs) => xs.length > 0) ?? [middle];
  return short.reduce((best, x) => (Math.abs(x - middle) < Math.abs(best - middle) ? x : best));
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

/** Why a row has no value to draw at `at`, or null. */
export function undrawable(rule: Pick<TryRule, "rows" | "input">, at: number, own: TryRuleExample["own"]): { row: number; why: "zero" | "large" } | null {
  const divisors: number[][] = [];
  const values = rowValues(rule, at, own, divisors);
  const zero = divisors.findIndex((by) => by.includes(0));
  if (zero >= 0) return { row: zero, why: "zero" };
  const large = values.findIndex((v) => !(Math.abs(v) <= VALUE_MAX));
  return large >= 0 ? { row: large, why: "large" } : null;
}

/** `cell` as one number and nothing else. `names`: the rows', where a cell can hold one. */
function wholeNumber(cell: string, names: readonly string[] = []): WrittenNumber | null {
  const n = scanNumber(cell, 0, names);
  return n && cell.slice(n.end).trim() === "" ? n.number : null;
}

/** `cell` as two numbers with a dash between them. A unit on one end counts for both. */
function readRange(cell: string, names: readonly string[]): { from: WrittenNumber; to: WrittenNumber } | null {
  const first = scanNumber(cell, 0, names);
  const dash = first && /^\s*[-–—]\s*/.exec(cell.slice(first.end, first.end + 8));
  if (!first || !dash) return null;
  const to = wholeNumber(cell.slice(first.end + dash[0].length), names);
  if (!to) return null;
  const unit = first.number.unit ?? to.unit;
  first.number.unit ??= unit;
  to.unit ??= unit;
  return { from: first.number, to };
}

/** Where a number stands, as a fault's sentence names it. */
type Place = Words & { row: number; tell: (row: number, en: string, no: string) => void };

/** What is wrong with how a number is written, and the number whose row it is told on. */
function signFault(f: SignFault, places: ReadonlyMap<WrittenNumber, Place>): Words & { number: WrittenNumber } {
  if (f.kind === "both") {
    // `1,234,567` has no decimal sign, and still leaves only the point for one.
    const mark = (n: WrittenNumber, decimal: DecimalSign): Mark => ({ n, comma: n.seps.at(-1) === ",", parts: n.seps.at(-1) !== decimal });
    const [a, b] = [mark(f.other, f.sign === "," ? "." : ","), mark(f.number, f.sign)];
    const en = ({ comma, parts }: Mark) => (parts ? `${comma ? "commas" : "points"} between the thousands` : `a decimal ${comma ? "comma" : "point"}`);
    const no = ({ comma, parts }: Mark) => (parts ? `${comma ? "komma" : "punktum"} mellom tusenene` : comma ? "desimalkomma" : "desimalpunktum");
    const [here, there] = [places.get(f.other)!, places.get(f.number)!];
    const same = here.en === there.en;
    const one = a.parts !== b.parts;
    return {
      number: f.other,
      en: `has ${a.n.text} with ${en(a)}, and ${same ? "it" : there.en} has ${b.n.text} with ${en(b)}: use ${one ? `the ${a.comma ? "comma" : "point"} for one of them` : "one of them"}`,
      no: `har ${a.n.text} med ${no(a)}, og ${same ? "" : `${there.no} `}har ${b.n.text} med ${no(b)}: bruk ${one ? `${a.comma ? "komma" : "punktum"} til bare ett av dem` : "bare ett av dem"}`,
    };
  }
  const { number } = f;
  const n = number.text;
  if (f.kind === "broken") return { number, en: `has the number ${n}, whose commas and points give no number`, no: `har tallet ${n}, der komma og punktum ikke gir noe tall` };
  // The way out as a decimal number is one 0 more or less, which changes no value: only three digits read in two ways.
  // One less is for money alone: elsewhere it would make an answer less exact.
  const [whole, part, sep] = [number.digits[0]!, number.digits[1]!, number.seps[0]!];
  const as = (written: string) => n.replace(`${whole}${sep}${part}`, () => written);
  const [plain, spaced, decimal] = [as(whole + part), as(`${whole} ${part}`), as(whole + sep + (part.endsWith("0") && isMoney(number.unit?.text ?? "") ? part.slice(0, -1) : `${part}0`))];
  return {
    number,
    en: `has the number ${n}, which can be read as ${whole}${part} or as ${whole} and a decimal part: write ${plain} or ${spaced} for thousands, or ${decimal} for the decimal number`,
    no: `har tallet ${n}, som kan leses som ${whole}${part} eller som ${whole} med desimaler: skriv ${plain} eller ${spaced} for tusen, eller ${decimal} for desimaltallet`,
  };
}
/** A number's commas or points, and whether they stand between thousands. */
type Mark = { n: WrittenNumber; comma: boolean; parts: boolean };

/** The two tables, or what is wrong with them as tables. */
function tablesOf(children: readonly Block[], print: (raw: string) => string): Placed | { faults: TryRuleFault[] } {
  const half = children.find((b) => b.type === "text" && b.lines.some((l) => l.trim().startsWith("|")));
  if (half && half.type === "text") {
    const line = shorter(half.lines.find((l) => l.trim().startsWith("|"))!.trim());
    return { faults: [{ en: `has a line outside its tables, ${line}: a table with an empty line in it is cut in half, and one needs a heading and at least one row`, no: `har en linje utenfor tabellene, ${line}: en tabell med en tom linje i er delt i to, og en tabell trenger en overskrift og minst én rad` }] };
  }
  const tables = children.filter((b): b is TableBlock => b.type === "table");
  const [rule, examples] = tables;
  if (!rule || !examples || tables.length > 2) return { faults: [{ en: `needs two tables, first the rule and then its examples, and it has ${tables.length || "none"}`, no: `trenger to tabeller, først regelen og så eksemplene, og har ${tables.length || "ingen"}` }] };
  if (rule.headers.length !== 2 && examples.headers.length === 2) return { faults: [{ en: "has its two tables in the wrong order: the rule comes first, then its examples", no: "har de to tabellene i feil rekkefølge: regelen kommer først, så eksemplene", table: rule }] };
  const at: Placed["at"] = [children.indexOf(rule), children.indexOf(examples)];
  const faults: TryRuleFault[] = [];
  if (!children.slice(at[0] + 1, at[1]).every(isBlankOrCommentBlock)) faults.push({ en: "has text between its two tables: put it before the first or after the second", no: "har tekst mellom de to tabellene: skriv den før den første eller etter den andre", table: examples });
  if (rule.headers.length !== 2) faults.push({ en: `has ${rule.headers.length} columns in its first table, and the rule needs two: a name, and a number or a sum`, no: `har ${rule.headers.length} kolonner i den første tabellen, og regelen trenger to: et navn, og et tall eller et regnestykke`, table: rule });
  if (examples.headers.length < 3) faults.push({ en: "needs at least three columns in its examples: a name, the number to drag, and the answer", no: "trenger minst tre kolonner i eksemplene: et navn, tallet som dras, og svaret", table: examples });
  if (rule.rows.length > TRY_RULE_MAX.rows) faults.push({ en: `has ${rule.rows.length} rows in its rule, and at most ${TRY_RULE_MAX.rows} are drawn`, no: `har ${rule.rows.length} rader i regelen, og høyst ${TRY_RULE_MAX.rows} blir tegnet`, table: rule });
  if (examples.rows.length > TRY_RULE_MAX.examples) faults.push({ en: `has ${examples.rows.length} examples, and at most ${TRY_RULE_MAX.examples} are drawn`, no: `har ${examples.rows.length} eksempler, og høyst ${TRY_RULE_MAX.examples} blir tegnet`, table: examples });
  if (faults.length) return { faults };
  for (const [table, en, no] of [[rule, "the first table", "den første tabellen"], [examples, "the second table", "den andre tabellen"]] as const) {
    table.rows.forEach((r, row) => {
      const where = { table, row };
      const long = r.reduce((sum, c) => sum + printedLength(print(c)), 0);
      if (r.length !== table.headers.length) faults.push({ en: `row ${row + 1} of ${en} has ${r.length === 1 ? "1 cell" : `${r.length} cells`}, and its heading has ${table.headers.length} (a | inside a cell starts a new one)`, no: `rad ${row + 1} i ${no} har ${r.length === 1 ? "1 celle" : `${r.length} celler`}, og overskriften har ${table.headers.length} (en | inne i en celle starter en ny)`, ...where });
      else if (long > TRY_RULE_MAX.letters) faults.push({ en: `row ${row + 1} of ${en} has ${long} characters, and at most ${TRY_RULE_MAX.letters} are read`, no: `rad ${row + 1} i ${no} har ${long} tegn, og høyst ${TRY_RULE_MAX.letters} blir lest`, ...where });
      else if (print(r[0]!) === "") faults.push({ en: `row ${row + 1} of ${en} has no name`, no: `rad ${row + 1} i ${no} har ikke noe navn`, ...where });
      else if (table === rule && print(r[1]!) === "") faults.push({ en: `the row «${print(r[0]!)}» has no number and no sum`, no: `raden «${print(r[0]!)}» har verken tall eller regnestykke`, ...where });
    });
  }
  return faults.length ? { faults } : { tables: [rule, examples], at };
}
type Placed = Pick<TryRule, "tables" | "at">;

/**
 * What each row is measured in. A sum adds and compares like with like, so `$`
 * with `kr` is a fault; `$3 × 5 kg` can be either, until an example, a
 * comparison or the answer settles it.
 */
function kindsOf(rows: TryRuleRow[], slider: { row: number; from: WrittenNumber; to: WrittenNumber }, fault: (row: number, en: string, no: string) => void) {
  const ofNumber = (n: WrittenNumber): Kind => (!n.unit ? PLAIN : n.unit.text === "%" ? { units: [], percent: true } : { units: [n.unit.text], percent: false });
  const kinds: Kind[] = [];
  /** The rows that are 0 beside a percentage, and beside a number that is none: an example's own number has to fit there. */
  const beside = { percent: new Set<number>(), plain: new Set<number>() };
  /** Tells `part` that it is in `unit`. */
  const tell = (part: Part, unit: string): void => {
    if (part.kind === "row") settle(part.row, unit);
    else if (part.kind === "brackets") tell(part.inner, unit);
    else if (part.kind === "pick" || (part.kind === "sum" && (part.sign === "+" || part.sign === "−"))) {
      tell(part.a, unit);
      tell(part.b, unit);
    }
  };
  const settle = (row: number, unit: string): void => {
    const kind = kinds[row]!;
    if (unit === "%" && kind.units.length === 0) kinds[row] = { units: [], percent: true };
    if (kind.units.length < 2 || !kind.units.includes(unit)) return;
    kinds[row] = { units: [unit], percent: false };
    if (rows[row]!.sum) tell(rows[row]!.sum!.part, unit);
  };
  const like = (row: number, a: Kind, b: Kind, both: readonly Part[]): Kind => {
    if (a.units.length === 0 && b.units.length === 0) {
      for (const [x, y] of [[a, b], [b, a]] as const) if (y.percent || !(y.open || y.zero)) x.from?.forEach((r) => beside[y.percent ? "percent" : "plain"].add(r));
      const from = [...(a.from ?? []), ...(b.from ?? [])];
      if (a.zero || b.zero) return { ...(a.zero ? b : a), from };
      if (a.percent !== b.percent && !(a.percent ? b : a).open) fault(row, "puts % and a number with no unit together: 7 % of a sum is written 7 % × the sum, and 1 is written 100 %", "legger sammen % og et tall uten enhet: 7 % av en sum skrives 7 % × summen, og 1 skrives 100 %");
      const percent = a.percent || b.percent;
      return { units: [], percent, open: percent ? a.open || b.open : a.open && b.open, from };
    }
    if (a.units.length === 0 || b.units.length === 0) {
      if (a.percent || b.percent) {
        const u = (a.units.length ? a : b).units[0]!;
        fault(row, `puts % and ${u} together: 7 % of a sum is written 7 % × the sum`, `legger sammen % og ${u}: 7 % av en sum skrives 7 % × summen`);
      }
      return a.units.length ? a : b;
    }
    const shared = a.units.filter((u) => b.units.includes(u));
    if (shared.length === 0) {
      fault(row, `puts ${a.units[0]} and ${b.units[0]} together`, `legger sammen ${a.units[0]} og ${b.units[0]}`);
      return a;
    }
    if (shared.length === 1) both.forEach((p) => tell(p, shared[0]!));
    return { units: shared, percent: false };
  };
  const ofPart = (row: number, p: Part): Kind => {
    if (p.kind === "number") return p.number.value === 0 && !p.number.unit ? ZERO : ofNumber(p.number);
    if (p.kind === "row") return kinds[p.row]!;
    if (p.kind === "brackets") return ofPart(row, p.inner);
    const [a, b] = [ofPart(row, p.a), ofPart(row, p.b)];
    if (p.kind === "pick" || p.sign === "+" || p.sign === "−") return like(row, a, b, [p.a, p.b]);
    if (p.sign === "/" && a.units.length === 1 && b.units[0] === a.units[0] && b.units.length === 1) return OPEN;
    // `2 × 7 %` is a percentage and `7 % × Loaves` is not: only plain numbers multiplied are surely plain.
    if (a.units.length === 0 && b.units.length === 0) return { units: [], percent: p.sign === "×" && a.percent && b.percent, open: p.sign === "/" || [a, b].some((k) => k.percent || k.open || (k.zero && !k.from?.length)) };
    return { units: [...new Set([...a.units, ...b.units])], percent: false };
  };
  rows.forEach((r, i) => {
    if (i === slider.row) {
      const [from, to] = [ofNumber(slider.from), ofNumber(slider.to)];
      if (from.units[0] !== to.units[0] || from.percent !== to.percent) fault(i, "has two units in its range", "har to enheter i området");
      kinds.push(from);
    } else if (r.number) kinds.push(r.number.value === 0 && !r.number.unit ? { ...ZERO, from: [i] } : ofNumber(r.number));
    else {
      let kind = ofPart(i, r.sum!.part);
      for (const e of r.sum!.endings) if (e.least) kind = like(i, kind, ofPart(i, e.least), [r.sum!.part, e.least]);
      kinds.push(kind);
    }
  });
  return {
    /** What `row` is measured in, for a value written with `unit` that is not. */
    of: (row: number, unit: string): Kind => (kinds[row]!.zero && beside.percent.has(row) && unit !== "%" ? { units: [], percent: true } : kinds[row]!),
    /** Whether `value` of `row` can be written with `unit`. A share can be written with a % or without. */
    accepts: (row: number, unit: string, value: number): boolean => {
      const kind = kinds[row]!;
      if (kind.units.length > 0) return kind.units.includes(unit);
      const percent = unit === "%";
      if (rows[row]!.number && kind.zero && (percent || unit === "") && beside.percent.has(row)) return value === 0 || !beside[percent ? "plain" : "percent"].has(row);
      return (unit === "" || percent) && (!rows[row]!.sum ? kind.percent === percent : true);
    },
    /** An example writes a value of `row` with `unit`: where it can be either, one % makes it a percentage. */
    write: (row: number, unit: string): void => {
      if (unit === "" && kinds[row]!.open) kinds[row] = { ...kinds[row]!, percent: false };
      else if (!rows[row]!.number) settle(row, unit);
    },
    /** Settles what is still open: the answer's unit, else the one the slider does not have. */
    finish: (answer: number, input: number) => {
      const [wanted, dragged] = [kinds[answer]!.units, kinds[input]!.units];
      rows.forEach((r, i) => {
        const { units, percent } = kinds[i]!;
        const left = units.length > 1 && wanted.length === 1 && units.includes(wanted[0]!) ? wanted : units.length > 1 ? units.filter((u) => u !== dragged[0]) : units;
        r.unit = percent ? "%" : left.length === 1 ? left[0]! : "";
      });
    },
  };
}
