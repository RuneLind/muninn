/**
 * `<TryRule>` read from its two tables: the rule (a name and a number, a range
 * or a sum per row, the answer in bold), then examples of it. {@link readTryRule}
 * gives the rule, or every reason the reader shows the two tables and no
 * picture. The reader's picture (`try-rule-view.ts`) and the lint
 * (`lint-try-rule.ts`) both read a rule through it.
 *
 * A rule is only drawn when it gives every example, and when an example shows
 * every number in it but the range's ends. The number is moved by 2 %, and then
 * by one in its last digit if that is more and the example uses the number: the
 * answer must move, at the decimals its row is shown with
 * ({@link TryRuleRow.decimals}), also where the example itself writes fewer. Only
 * where a number with % takes part, and the answer is written plain (`0.41`),
 * has the answer to be wrong as it is written.
 */

import { isBlankOrCommentBlock } from "./decision-views.ts";
import { compare, decimal, decimalsOf, floorOf, isSame, isZero, minus, most, plus, powerOf, roundTo, sizeOf, tenTo, times, ZERO, type Exact } from "./exact.ts";
import type { Block, TableBlock } from "./markdown-ast.ts";
import type { QuestionLanguage } from "./question-labels.ts";
import { printedLength } from "./system-map-view.ts";
import { decimalSign, decimalsWritten, isMoney, scanNumber, settleNumber, thousandsSign, type DecimalSign, type SignFault, type Unit, type WrittenNumber } from "./try-rule-number.ts";
import { formatNumber, type NumberFormat } from "./try-rule-paint.ts";
import { alike, isXForTimes, numbersIn, parseSum, sumOf, SumFault, rowsIn, takenIn, type Part, type Rows, type Sum, type Value, type Words } from "./try-rule-sum.ts";
import { asSeen } from "./unseen.ts";

export const TRY_RULE_MAX = { rows: 30, numbers: 100, examples: 12, stops: 401, letters: 200 };
/** Past this a value is not drawn. */
const VALUE_MAX = tenTo(12);
/** With whole numbers in the tables the slider goes by whole numbers, if that gives this many stops. */
const WHOLE_MIN = 20n;
const NUDGE = decimal(2n, 2);
/** An example is asked for no more decimals than this. */
const DECIMALS_MAX = 12;

/** What a row's value is measured in: one of `units`, until something settles it.
 *  `open`: with no unit it can be a percentage or not, such as a share; `percent` is
 *  then the guess until an example writes it. `share`: it is a percentage, and its
 *  examples write no %. `zero`: a 0, which takes no side: {@link NOTHING} itself is
 *  written in a sum, and a copy of it is a row, which an example can have its own number for. */
type Kind = { units: readonly string[]; percent: boolean; open?: boolean; share?: boolean; zero?: boolean };
const PLAIN: Kind = { units: [], percent: false };
const OPEN: Kind = { ...PLAIN, open: true };
const NOTHING: Kind = { ...PLAIN, zero: true };

export interface TryRuleRow {
  name: string;
  /** The rule cell as printed. */
  text: string;
  /** Null for the range. */
  number: WrittenNumber | null;
  sum: Sum | null;
  /** The unit the row's values are shown in, `""` for none. */
  unit: string;
  /** How many decimals of its value are shown: `5 %` is 0.05, and has two. Two values are the same when they are with these. */
  decimals: number;
}

export interface TryRuleExample {
  name: string;
  /** Its value for the range. */
  at: Exact;
  /** Its own value for a number in the rule, by row, as written and as a value. */
  own: { row: number; text: string; value: Exact }[];
  /** Its numbers, by their place in {@link TryRule.sets}. */
  set: number;
}

export interface TryRule {
  rows: TryRuleRow[];
  /** The rows of the range and of the answer. */
  input: number;
  answer: number;
  range: [from: Exact, to: Exact];
  examples: TryRuleExample[];
  /** The numbers that take the place of the rule's: none, then each other set an example has. */
  sets: TryRuleExample["own"][];
  /** The slider's stops. */
  stops: Exact[];
  /** Every row's value at each stop, with the numbers of one set. */
  along: (set: number) => readonly Spot[];
  /** How the values of `row` are written. */
  format: (row: number) => NumberFormat;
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

/** Every row's value at one place on the slider, and what each row divides by there. */
export interface Spot {
  values: Value[];
  divisors: Value[][];
}

/** Every row's value, with `at` for the range and `own` numbers in place of the
 *  rule's. `first`: the first rows' values, which are not worked out again. */
export function rowValues(rule: Pick<TryRule, "rows" | "input">, at: Exact, own: TryRuleExample["own"], first: Rows = []): Spot {
  const spot: Spot = { values: [...first], divisors: first.map(() => []) };
  const { values, divisors } = spot;
  for (let i = first.length; i < rule.rows.length; i++) {
    const { sum, number } = rule.rows[i]!;
    const by: Value[] = [];
    values.push(sum ? sumOf(sum, values, by) : i === rule.input ? at : (own.find((o) => o.row === i)?.value ?? number!.value));
    divisors.push(by);
  }
  return spot;
}

const shorter = (s: string) => (s.length > 60 ? `${s.slice(0, 60).trimEnd()}…` : s);

/** A value of `row` written as the picture does, or with more `decimals`. */
export function showValue(rule: Pick<TryRule, "format" | "rows">, value: Exact, row: number, decimals = rule.rows[row]!.decimals): string {
  const f = rule.format(row);
  return formatNumber(roundTo(value, decimals), { ...f, d: f.d + decimals - rule.rows[row]!.decimals });
}

/**
 * The rule in a `<TryRule>` body, or everything that keeps it from being drawn.
 * `text` is a cell as the text the reader prints, `isBold` whether it prints all
 * of the cell in bold. `language` picks the decimal sign when the tables write none.
 */
export function readTryRule(children: readonly Block[], text: (raw: string) => string, isBold: (raw: string) => boolean, language: QuestionLanguage): TryRule | { faults: TryRuleFault[] } {
  const print = (raw: string) => asSeen(raw, text);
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
    const row: TryRuleRow = { name, text: cell, number: null, sum: null, unit: "", decimals: 0 };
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
  const inRows = rows.flatMap((r, row) => (r.number ? [r.number] : r.sum ? numbersIn(r.sum) : []).map((n) => ({ n, row })));
  if (inRows.length > TRY_RULE_MAX.numbers) faults.push({ en: `has ${inRows.length} numbers in its rule, and at most ${TRY_RULE_MAX.numbers} are drawn`, no: `har ${inRows.length} tall i regelen, og høyst ${TRY_RULE_MAX.numbers} blir tegnet`, table: ruleTable });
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
  const { sign } = signs;
  const dec = sign ?? (language === "no" ? "," : ".");
  for (const n of written) settleNumber(n, sign);

  // Units: a number's own, a sum's worked out from its parts.
  const kinds = kindsOf(rows, slider, inRule);
  if (faults.length) return { faults };
  exampleNumbers.forEach((r, row) => {
    r.forEach((n, i) => {
      if (!n) return;
      const c = columns[i]!;
      const unit = n.unit?.text ?? "";
      if (kinds.accepts(c, unit, isZero(n.value))) return kinds.write(c, unit);
      if (rows[c]!.number && kinds.of(c).units.length === 0 && (unit === "" || unit === "%")) {
        const [has, har] = [`has «${cells[row]![i]}» for «${names[c]}»`, `har «${cells[row]![i]}» for «${names[c]}»`];
        if (unit === "") return inExample(row, `${has}: write it with %, as the rule does`, `${har}: skriv det med %, slik regelen gjør`);
        const as = writtenAs({ ...n, unit: null }, n.value, dec);
        return inExample(row, `${has}: write it without %, as the rule does: ${as}`, `${har}: skriv det uten %, slik regelen gjør: ${as}`);
      }
      const name = kinds.of(c).units[0] ?? (rows[c]!.number && kinds.of(c).percent ? "%" : "");
      inExample(row, `has «${cells[row]![i]}» for «${names[c]}», ${name ? `and the rule gives it in ${name}` : "and the rule gives it with no unit"}`, `har «${cells[row]![i]}» for «${names[c]}», ${name ? `og regelen gir det i ${name}` : "og regelen gir det uten enhet"}`);
    });
  });
  if (faults.length) return { faults };
  const shares = kinds.finish(answer, slider.row);

  const from = slider.from.value;
  const to = slider.to.value;
  if (compare(from, to) >= 0) {
    inRule(slider.row, `goes from ${slider.from.text} to ${slider.to.text}: the first number has to be the smaller`, `går fra ${slider.from.text} til ${slider.to.text}: det første tallet må være det minste`);
    return { faults };
  }
  const sets: TryRuleExample["own"][] = [[]];
  const examples = exampleNumbers.map((r, row): TryRuleExample => {
    const own = r.flatMap((n, i) => (n && rows[columns[i]!]!.number ? [{ row: columns[i]!, text: cells[row]![i]!, value: n.value }] : []));
    const at = r[columns.indexOf(slider.row, 1)]!.value;
    if (compare(at, from) < 0 || compare(at, to) > 0) inExample(row, `has ${cells[row]![columns.indexOf(slider.row, 1)]} for «${names[slider.row]}», outside the range ${rules[slider.row]}`, `har ${cells[row]![columns.indexOf(slider.row, 1)]} for «${names[slider.row]}», utenfor området ${rules[slider.row]}`);
    const changed = own.filter((o) => !isSame(o.value, rows[o.row]!.number!.value)).sort((a, b) => a.row - b.row);
    const known = sets.findIndex((s) => s.length === changed.length && s.every((o, k) => o.row === changed[k]!.row && isSame(o.value, changed[k]!.value)));
    return { name: cells[row]![0]!, at, own, set: known >= 0 ? known : sets.push(changed) - 1 };
  });
  if (faults.length) return { faults };

  const looks = new Map<string, Unit>();
  for (const n of written) if (n.unit && !looks.has(n.unit.text)) looks.set(n.unit.text, n.unit);
  /** The decimals of a number's value: a % is two of them. */
  const placesOf = (n: WrittenNumber) => saidDecimals(n, sign) + (n.unit?.text === "%" ? 2 : 0);
  const inputNumbers = [slider.from, slider.to, ...exampleNumbers.map((r) => r[columns.indexOf(slider.row, 1)]!)];
  const percent = rows[slider.row]!.unit === "%";
  const stops = sliderStops(from, to, examples.map((e) => e.at), Math.max(percent ? 2 : 0, ...inputNumbers.map(placesOf)));
  const worked = new Map<number, readonly Spot[]>();
  const rule: TryRule = {
    rows,
    input: slider.row,
    answer,
    range: [from, to],
    examples,
    sets,
    stops,
    along: (set) => {
      const known = worked.get(set) ?? stops.map((x) => rowValues(rule, x, sets[set]!));
      worked.set(set, known);
      return known;
    },
    format: (row) => {
      const { unit, decimals } = rows[row]!;
      const look = looks.get(unit);
      return {
        d: unit === "%" ? decimals - 2 : decimals,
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

  // How exact each row is, once and for all: what follows, and the picture, ask only `decimals`.
  /** The least a row is shown with: two decimals, and four where no value reaches 1, or 1 %. */
  const leastDecimals = (row: number, percent: boolean) => (percent ? 2 : 0) + (isSmall(rule, row, percent ? tenTo(-2) : tenTo(0)) ? 4 : 2);
  rows.forEach((r, i) => {
    if (i === slider.row) {
      r.decimals = Math.max(...stops.map(decimalsOf), r.unit === "%" || isMoney(r.unit) ? 2 : 0);
      return;
    }
    // A share has the same whether its examples write 5 % or 0.05.
    r.decimals = Math.max(leastDecimals(i, r.unit === "%" || shares.has(i)), ...exampleNumbers.flatMap((e) => e.flatMap((n, k) => (n && columns[k] === i ? [placesOf(n)] : []))));
  });
  const same = (a: Exact, b: Exact, decimals: number) => roundTo(a, decimals) === roundTo(b, decimals);
  /** The rows that a number written with % takes part in. */
  const percents = new Set<number>();
  rows.forEach((r, i) => {
    const numbers = i === slider.row ? [slider.from] : r.number ? [r.number] : numbersIn(r.sum!);
    if (numbers.some((n) => n.unit?.text === "%") || (r.sum && rowsIn(r.sum).some((above) => percents.has(above)))) percents.add(i);
  });

  // The rule against its examples. One that writes decimals is rounded to them, but no amount of money to less than a cent.
  const wants = exampleNumbers.map((r) =>
    r.flatMap((n, i): Want[] => {
      const row = columns[i]!;
      const { sum, decimals: shown = 0, unit = "" } = rows[row] ?? {};
      if (!n || !sum) return [];
      const decimals = saidDecimals(n, sign) === 0 ? shown : Math.max(placesOf(n), isMoney(unit) ? 2 : 0);
      // `0.41` for 40.8 % still reads as right when the rate is a fifth off: such an example notices only what makes it wrong as written.
      const plain = n.unit === null && percents.has(row);
      return [{ row, column: i, number: n, decimals, plain, notices: plain ? decimals : shown }];
    }),
  );
  const spots = examples.map((e) => rule.along(e.set)[stops.findIndex((x) => isSame(x, e.at))]!);
  // A row that cannot be worked out is told for the whole slider (`workOutRule`).
  const bare = spots.map((p) => undrawable(p) !== null);
  examples.forEach((_, row) => {
    const { values } = spots[row]!;
    const miss = bare[row] ? undefined : wants[row]!.find((w) => !same(values[w.row]!, w.number.value, w.decimals));
    if (!miss) return;
    // More decimals than the picture has, where it rounds to what the example says.
    const got = values[miss.row]!;
    let { decimals } = rows[miss.row]!;
    while (same(decimal(roundTo(got, decimals), decimals), miss.number.value, miss.decimals)) decimals++;
    const [said, gives] = [cells[row]![miss.column]!, showValue(rule, got, miss.row, decimals)];
    inExample(row, `says «${names[miss.row]}» is ${said}, and the rule gives ${gives}`, `sier at «${names[miss.row]}» er ${said}, og regelen gir ${gives}`);
  });
  if (faults.length || bare.includes(true)) return faults.length ? { faults } : rule;

  // Move each number a little: an example that writes its own value proves nothing about the rule's.
  const uses = examples.map((e, i) => usedAt(rows, spots[i]!.values, e.own, wants[i]!.map((w) => w.row)));
  const biggest = most(tenTo(0), ...wants.flat().map((w) => sizeOf(w.number.value)));
  for (const { n, row } of inRows) {
    const { value } = n;
    /** Example `i`'s rows with `v` in the number's place. */
    const moved = (i: number, v: Exact): Spot => {
      const { values } = spots[i]!;
      const { own, at } = examples[i]!;
      n.value = v;
      // Only the rows from this one on can change.
      const here = rowValues({ rows: rows.slice(0, row + 1), input: slider.row }, at, own, values.slice(0, row));
      const got = alike(here.values[row]!, values[row]!) ? { ...here, values } : rowValues(rule, at, own, here.values);
      n.value = value;
      return { ...got, divisors: [...here.divisors, ...got.divisors] };
    };
    /** Whether the example's own answer is another one there, at so many decimals. A division by zero is one too, also where another part of the rule decides. */
    const differs = (i: number, got: Spot, w: Want, decimals: number) => got.divisors.some((by) => by.some((d) => d && isZero(d))) || got.values[w.row] === null || !same(got.values[w.row]!, spots[i]!.values[w.row]!, decimals);
    const shows = (v: Exact, among: (example: number) => boolean = () => true) =>
      examples.some((_, i) => {
        if (!among(i)) return false;
        const got = moved(i, v);
        return wants[i]!.some((w) => differs(i, got, w, w.notices));
      });
    const little = times(NUDGE, isZero(value) ? biggest : sizeOf(value));
    const digit = tenTo(-placesOf(n));
    const [near, far] = [[plus(value, little), minus(value, little)], [plus(value, digit), minus(value, digit)]] as const;
    if (near.some((v) => shows(v))) continue;
    // The longer step only in an example that uses the number: it can reach a ceiling that the rule's own never does.
    const user = (i: number) => uses[i]!.has(n);
    const long = compare(digit, little) > 0;
    if (long && far.some((v) => shows(v, user))) continue;
    const other = far.find((v) => !shows(v)) ?? near[0]!;
    const named = writtenAs(n, other, dec);
    const [en, no] = [`has the number ${n.text}, and no example shows that it is not ${named}`, `har tallet ${n.text}, og ingen av eksemplene viser at det ikke er ${named}`];

    // An answer that would change, and is written too short to show it: the one that needs the fewest decimals more.
    const short = examples.flatMap((e, i) => {
      const plain = wants[i]!.filter((w) => w.plain);
      if (plain.length === 0) return [];
      const others = moved(i, other);
      const tries = [...near, ...(long && user(i) ? far : [])].map((v) => moved(i, v));
      return plain.flatMap((w) => {
        const gives = spots[i]!.values[w.row]!;
        /** The answer with so many decimals that it tells, from `least` on. */
        const longer = (least: number, unit: Unit | null) => {
          for (let d = least; d <= DECIMALS_MAX; d++) {
            const text = writtenAs({ ...w.number, unit }, gives, dec, d);
            const read = scanNumber(text, 0)!.number;
            const says = Math.max(saidDecimals(read, dec) + (unit ? 2 : 0), unit ? least : 0);
            if (differs(i, others, w, says) && tries.some((got) => differs(i, got, w, says))) return { d, text };
          }
          return null;
        };
        const answer = longer(placesOf(w.number), null);
        const percent = answer && longer(leastDecimals(w.row, true), PERCENT);
        return answer ? [{ d: answer.d, name: e.name, row: names[w.row]!, as: [answer.text, ...(percent ? [percent.text] : [])] }] : [];
      });
    });
    const best = short.sort((a, b) => a.d - b.d)[0];
    if (best) inRule(row, `${en}: in «${best.name}», «${best.row}» is written too short to show it, so write ${best.as.join(", or ")}`, `${no}: i «${best.name}» er «${best.row}» skrevet for kort til å vise det, så skriv ${best.as.join(", eller ")}`);
    else inRule(row, `${en}: write one where that changes the answer`, `${no}: skriv et der det endrer svaret`);
  }
  return faults.length ? { faults } : rule;
}

/** What an example says of a row that is worked out. */
interface Want {
  row: number;
  column: number;
  number: WrittenNumber;
  /** The decimals it is right at. */
  decimals: number;
  /** A number with % takes part in it, and it is written with none. */
  plain: boolean;
  /** The decimals at which it has to be another number, for the example to show one of the rule's. */
  notices: number;
}

/** The numbers that the rows `from` are worked out with where the rows have these values. */
function usedAt(rows: readonly TryRuleRow[], worked: Rows, own: TryRuleExample["own"], from: readonly number[]): Set<WrittenNumber> {
  const used = new Set<WrittenNumber>();
  const on = new Set(from);
  for (const row of on) {
    const { number, sum } = rows[row]!;
    if (number && !own.some((o) => o.row === row)) used.add(number);
    const taken = sum && takenIn(sum, worked);
    taken?.numbers.forEach((n) => used.add(n));
    taken?.rows.forEach((r) => on.add(r));
  }
  return used;
}

/** Whether the values of a sum, below 0 or above, are all less than `less` on the slider, with the rule's numbers and with each example's. */
function isSmall(rule: TryRule, row: number, less: Exact): boolean {
  const { sum, unit } = rule.rows[row]!;
  return sum !== null && !isMoney(unit) && rule.sets.every((_, set) => rule.along(set).every(({ values: { [row]: v } }) => !v || compare(sizeOf(v), less) < 0));
}

/** `value`, a decimal, written as `n` is: with all its decimals, or rounded to `decimals` of the value's. */
function writtenAs(n: WrittenNumber, value: Exact, dec: DecimalSign, decimals?: number): string {
  const unit = n.unit ?? { text: "", pre: false, gap: "" };
  const percent = unit.text === "%" ? 2 : 0;
  let d = decimals === undefined ? Math.max(0, decimalsOf(value) - percent) : decimals - percent;
  if (isMoney(unit.text) && d > 0) d = Math.max(2, d);
  // Three decimals after a small number read as thousands: a 0 more does not.
  if (d === 3 && compare(sizeOf(value), tenTo(-percent)) >= 0 && compare(sizeOf(value), tenTo(3 - percent)) < 0) d = 4;
  const [pre, post] = unit.pre ? [unit.text + unit.gap, ""] : ["", unit.gap + unit.text];
  const thousands = n.seps.find((sep) => sep !== dec) ?? "";
  return formatNumber(roundTo(value, d + percent), { d, pre, post, dec, grp: thousands === " " ? "\u00a0" : thousands, trim: false });
}
const PERCENT: Unit = { text: "%", pre: false, gap: "\u00a0" };

/** How many decimals a number says: in `1.6670` the last 0 only says that it is no thousand. */
function saidDecimals(n: WrittenNumber, sign: DecimalSign | null): number {
  const d = decimalsWritten(n, sign);
  return d === 4 && n.digits.at(-1)!.endsWith("0") && /^[1-9]\d{0,2}$/.test(n.digits.slice(0, -1).join("")) ? 3 : d;
}

/** The slider's stops: round steps, the ends, and every example's value. */
function sliderStops(from: Exact, to: Exact, at: readonly Exact[], decimals: number): Exact[] {
  const span = minus(to, from);
  const finest = tenTo(-decimals);
  const least = compare(span, times(decimal(WHOLE_MIN), finest)) >= 0 ? finest : ZERO;
  for (let power = powerOf(span) - 3; ; power++) {
    for (const digit of [1n, 2n, 5n]) {
      const step = times(decimal(digit), tenTo(power));
      if (compare(step, least) < 0 || compare(span, times(step, decimal(BigInt(TRY_RULE_MAX.stops)))) > 0) continue;
      const fixed = [from, to, ...at];
      const tens = Math.max(step.tens, ...fixed.map((x) => x.tens));
      const [by, last] = [roundTo(step, tens), roundTo(to, tens)];
      const stops = new Set(fixed.map((x) => roundTo(x, tens)));
      // The first round step above the start.
      for (let x = (floorOf(times(from, tenTo(-power))) / digit) * digit * roundTo(tenTo(power), tens); x < last; x += by) if (x > roundTo(from, tens)) stops.add(x);
      if (stops.size <= TRY_RULE_MAX.stops) return [...stops].sort((a, b) => (a < b ? -1 : 1)).map((x) => decimal(x, tens));
    }
  }
}

/** Why a row has no value to draw at a place, or null. */
export function undrawable({ values, divisors }: Spot): { row: number; why: "zero" | "large" } | null {
  const zero = divisors.findIndex((by) => by.some((d) => d && isZero(d)));
  if (zero >= 0) return { row: zero, why: "zero" };
  const row = values.findIndex((v) => compare(sizeOf(v!), VALUE_MAX) > 0);
  return row >= 0 ? { row, why: "large" } : null;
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
      if (a.zero || b.zero) return a.zero && b !== NOTHING ? b : a;
      if (a.percent !== b.percent && !(a.percent ? b : a).open) fault(row, "puts % and a number with no unit together: 7 % of a sum is written 7 % × the sum, and 1 is written 100 %", "legger sammen % og et tall uten enhet: 7 % av en sum skrives 7 % × summen, og 1 skrives 100 %");
      const percent = a.percent || b.percent;
      return { units: [], percent, open: percent ? a.open || b.open : a.open && b.open };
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
    if (p.kind === "number") return isZero(p.number.value) && !p.number.unit ? NOTHING : ofNumber(p.number);
    if (p.kind === "row") return kinds[p.row]!;
    if (p.kind === "brackets") return ofPart(row, p.inner);
    const [a, b] = [ofPart(row, p.a), ofPart(row, p.b)];
    if (p.kind === "pick" || p.sign === "+" || p.sign === "−") return like(row, a, b, [p.a, p.b]);
    if (p.sign === "/" && a.units.length === 1 && b.units[0] === a.units[0] && b.units.length === 1) return OPEN;
    // `2 × 7 %` is a percentage and `7 % × Loaves` is not: only plain numbers multiplied are surely plain.
    if (a.units.length === 0 && b.units.length === 0) return { units: [], percent: p.sign === "×" && a.percent && b.percent, open: p.sign === "/" || [a, b].some((k) => k.percent || k.open || k === NOTHING) };
    return { units: [...new Set([...a.units, ...b.units])], percent: false };
  };
  rows.forEach((r, i) => {
    if (i === slider.row) {
      const [from, to] = [ofNumber(slider.from), ofNumber(slider.to)];
      if (from.units[0] !== to.units[0] || from.percent !== to.percent) fault(i, "has two units in its range", "har to enheter i området");
      kinds.push(from);
    } else if (r.number) kinds.push(isZero(r.number.value) && !r.number.unit ? { ...NOTHING } : ofNumber(r.number));
    else {
      let kind = ofPart(i, r.sum!.part);
      for (const e of r.sum!.endings) if (e.least) kind = like(i, kind, ofPart(i, e.least), [r.sum!.part, e.least]);
      kinds.push(kind);
    }
  });
  return {
    of: (row: number): Kind => kinds[row]!,
    /** Whether a value of `row` can be written with `unit`. For a sum with no unit of its own, 5 % and 0.05 are the same number, as the rule's
     *  answer tells a wrong one. No answer need tell an example's own number, so its % is written or left out as in the rule, but for a 0: `zero`, or the rule's. */
    accepts: (row: number, unit: string, zero: boolean): boolean => {
      const { units, percent } = kinds[row]!;
      const { number } = rows[row]!;
      if (number && units.length === 0 && !zero && !isZero(number.value)) return unit === (percent ? "%" : "");
      return units.length > 0 ? units.includes(unit) : unit === "" || unit === "%";
    },
    /** An example writes a value of `row` with `unit`: where it can be either, one % makes it a percentage. */
    write: (row: number, unit: string): void => {
      const kind = kinds[row]!;
      if (unit === "" && kind.open) kinds[row] = { ...kind, percent: false, share: kind.percent || kind.share };
      else if (!rows[row]!.number) settle(row, unit);
    },
    /** Settles what is still open: the answer's unit, else the one the slider does not have. Gives the rows that are percentages written with no %. */
    finish: (answer: number, input: number): Set<number> => {
      const [wanted, dragged] = [kinds[answer]!.units, kinds[input]!.units];
      rows.forEach((r, i) => {
        const { units, percent } = kinds[i]!;
        const left = units.length > 1 && wanted.length === 1 && units.includes(wanted[0]!) ? wanted : units.length > 1 ? units.filter((u) => u !== dragged[0]) : units;
        r.unit = percent ? "%" : left.length === 1 ? left[0]! : "";
      });
      return new Set(kinds.flatMap((k, i) => (k.share ? [i] : [])));
    },
  };
}
