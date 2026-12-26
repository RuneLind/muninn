/**
 * The reader's `<TryRule>` view: the sentence with the number and the answer,
 * the picture of what decides where, the slider under it and a button per
 * example, over the two tables as written. `renderWikiHtml` passes it to
 * `formatWebHtml` as `tryRuleView`, so the chat bundle never carries it.
 *
 * It stands in a chart's frame (`section.vc`), as a story does, so the chart's
 * own code swaps in the tables, prints them, and leaves the picture out of a
 * peek and of Discuss. Everything the source does not hold carries
 * `READER_ONLY_ATTR`.
 *
 * There is one picture per set of numbers, drawn here; `hidden` picks one. All
 * that moves along the slider is in `data-try-rule` ({@link TryRuleData}),
 * worked out for every stop, and `try-rule-paint.ts` shows it.
 */

import type { Block } from "./markdown-ast.ts";
import { compare, decimal, floorOf, least, minus, most, plus, powerOf, roundTo, tenTo, times, toNumber, ZERO, over, type Exact } from "./exact.ts";
import { escapeHtml } from "./markdown-core.ts";
import type { QuestionLanguage } from "./question-labels.ts";
import { READER_ONLY_ATTR, READER_ONLY_OFF_CLASS } from "./reader-lens.ts";
import { textWidthPx } from "./system-map-view.ts";
import { formatNumber, tryRuleReader, type NumberFormat, type TryRuleData } from "./try-rule-paint.ts";
import { workOutRule, type Field, type WorkedRule, type WorkedSet } from "./try-rule-stops.ts";
import { type Part, type Sum, type Value } from "./try-rule-sum.ts";
import { showValue, type TryRule } from "./try-rule.ts";
import { isMoney } from "./try-rule-number.ts";

interface TryRuleViewInput {
  children: readonly Block[];
  /** `title=` as visible text. */
  title: string;
  language: QuestionLanguage;
  /** A cell as the text the reader prints. */
  text: (raw: string) => string;
  /** Whether the reader prints all of a cell in bold. */
  bold: (raw: string) => boolean;
  blocks: (blocks: readonly Block[]) => string;
}
export type TryRuleViewRenderer = (input: TryRuleViewInput) => string;

const WORDS = {
  en: {
    title: "Try the rule",
    view: "View",
    picture: "Drawing",
    table: "Table",
    examples: "Examples",
    own: "Use the rule's own numbers",
    decides: (part: string, how: string) => `${part} decides: ${how}.`,
    worked: (how: string) => `Worked out as ${how}.`,
    others: " would have given ",
    changed: (what: string, example: string) => `with ${what}, as in “${example}”`,
    stretch: (from: string, to: string) => `${from} to ${to}`,
    fault: (why: string) => `Not drawn: this rule ${why}.`,
    faultRow: (why: string) => `Not drawn: ${why}.`,
  },
  no: {
    title: "Prøv regelen",
    view: "Visning",
    picture: "Tegning",
    table: "Tabell",
    examples: "Eksempler",
    own: "Bruk regelens egne tall",
    decides: (part: string, how: string) => `${part} bestemmer: ${how}.`,
    worked: (how: string) => `Regnet ut slik: ${how}.`,
    others: " ville gitt ",
    changed: (what: string, example: string) => `med ${what}, som i «${example}»`,
    stretch: (from: string, to: string) => `${from} til ${to}`,
    fault: (why: string) => `Tegnes ikke: denne regelen ${why}.`,
    faultRow: (why: string) => `Tegnes ikke: ${why}.`,
  },
} satisfies Record<QuestionLanguage, unknown>;
type Labels = (typeof WORDS)["en"];

const RO = `${READER_ONLY_ATTR}=""`;
/** The picture's area as the server guesses it, to place text. A screen can make it narrower than `least` and wider than
 *  `most`: they only bound the room kept beside it, and which numbers it can get. A name that needs more than `wide` is left to the list. */
const AREA = { height: 190, wide: 500, least: 200, most: 1000 };
/** The area's own coordinates: a stretched SVG, so the lines fit any width. */
const BOX = 1000;
const AXIS_PX = 11;
const FIELD_PX = 12;
/** The borders' numbers are semibold, a little wider than `textWidthPx` says. */
const BOLD = 1.1;
const END = { px: 12, swatch: 24, line: 15, max: 150 };
/** More than 0 where the area is wider than an element's `--try-need`, by so much that what it limits is there whole or
 *  not at all. A browser counts in 1/64 px (1/60 in Firefox): the last term is no such number, so no width gives 0. */
const ROOM = "(var(--try-area) - var(--try-need, 0px) - 0.0083px) * 9999999";
/** Dash patterns, in turn, for the lines of the rule's parts. */
const PATTERNS = 4;

export function tryRuleViewHtml(input: TryRuleViewInput): string {
  const L: Labels = WORDS[input.language];
  const worked = workOutRule(input.children, input.text, input.bold, input.language);
  if ("faults" in worked) {
    const f = worked.faults[0]!;
    const title = input.title ? `<p class="try-title" ${RO}><strong>${escapeHtml(input.title)}</strong></p>` : "";
    return `<section class="try-off">${title}${input.blocks(input.children)}<p class="try-fault" ${RO}>${escapeHtml((f.row === undefined ? L.fault : L.faultRow)(f[input.language]))}</p></section>`;
  }
  const title = escapeHtml(input.title || L.title);
  const { rule } = worked;
  const { data, borders, longest } = dataOf(worked, L);
  const read = tryRuleReader(data, formatNumber);
  const [stop, set, changed] = data.e[0]!;
  const answer = data.s[set]!.a;
  const name = escapeHtml(rule.rows[rule.input]!.name);
  const mode = (id: string, label: string, pressed: boolean) => `<button type="button" class="vc-btn" data-vc-mode="${id}" aria-pressed="${pressed}">${escapeHtml(label)}</button>`;
  const pictures = worked.sets.map((s, i) => pictureOf(worked, s, data, i, borders[i]!, { stop, set, value: read.value(answer, stop), field: read.field(set, stop) }, L));
  const [left, right, narrow] = [0, 1, 2].map((k) => Math.ceil(Math.max(...pictures.map((p) => p.gutters[k]!))));
  const examples = rule.examples
    .map((e, i) => {
      const [at, its] = data.e[i]!;
      return `<button type="button" class="try-example" data-try-example="${i}" aria-pressed="${at === stop && its === set && (set === 0 || i === 0)}">${escapeHtml(e.name)}</button>`;
    })
    .join("");
  // Invisible copies of the longest texts, one on the other in the line's own place:
  // what is under them stands still when the text gets longer or shorter.
  const big = (x: string, y: string) => `<span>${name} ${x}</span> <i aria-hidden="true">→</i> <span>${escapeHtml(data.n)} ${y}</span>`;
  const notes = [...new Set(data.e.map((e) => e[2]).filter(Boolean))];
  const picture =
    `<section class="vc try" role="group" aria-label="${title}">` +
    `<div class="vc-head" ${RO}><span class="vc-caption">${title}</span><span class="vc-ctl"><span class="vc-group vc-modes" role="group" aria-label="${escapeHtml(L.view)}">` +
    `${mode("chart", L.picture, true)}${mode("table", L.table, false)}</span></span></div>` +
    `<div class="vc-plot try-plot" ${RO} data-vc-plot="try-rule" data-try-example="0" data-try-rule="${escapeHtml(JSON.stringify(data))}" style="--try-l:${left}px;--try-r:${right}px;--try-n:${narrow}px">` +
    `<div class="try-say" aria-live="off" aria-atomic="true"><div class="try-fit"><p class="try-big">${big(`<b data-try-x>${escapeHtml(read.show(0, stop))}</b>`, `<b data-try-answer>${escapeHtml(read.show(answer, stop))}</b>`)}</p>` +
    `${longest.pairs.map(([x, y]) => `<p class="try-room try-big-room" aria-hidden="true">${big(`<b>${escapeHtml(x)}</b>`, `<b>${escapeHtml(y)}</b>`)}</p>`).join("")}</div>` +
    `<div class="try-fit"><div><p class="try-note"${set === 0 ? " hidden" : ""}><span data-try-changed>${escapeHtml(changed)}</span> <button type="button" class="try-own" data-try-own>${escapeHtml(L.own)}</button></p>` +
    `<p class="try-why">${escapeHtml(read.sentence(set, stop))}</p></div>` +
    // The line of an example's own numbers has its room under the sentence until it shows.
    `<div class="try-room" aria-hidden="true">${[notes.map((n) => `${escapeHtml(n)} <span class="try-own">${escapeHtml(L.own)}</span>`), longest.sentences.map(escapeHtml)].map((texts) => `<div class="try-fit">${texts.map((t) => `<p>${t}</p>`).join("")}</div>`).join("")}</div></div></div>` +
    pictures.map((p) => p.html).join("") +
    `<label class="try-range"><input type="range" class="try-slider" min="${read.stops[0]}" max="${read.stops.at(-1)}" step="any" value="${read.stops[stop]}" aria-valuetext="${escapeHtml(`${read.show(0, stop)}, ${data.n} ${read.show(answer, stop)}`)}"><span>${name}</span></label>` +
    `<div class="try-fit">${pictures.map((p) => p.foot).join("")}</div>` +
    `<div class="try-examples" role="group" aria-label="${escapeHtml(L.examples)}"><span aria-hidden="true">${escapeHtml(L.examples)}:</span> ${examples}</div></div>` +
    `<div class="vc-table tablewrap">${input.blocks(rule.tables)}</div></section>`;
  const around = (blocks: readonly Block[]) => (blocks.length ? [input.blocks(blocks)] : []);
  return [...around(input.children.slice(0, rule.at[0])), picture, ...around(input.children.slice(rule.at[1] + 1))].join("\n");
}

/** `values` as «first step*times ? step …», which `tryRuleReader` unpacks; the ? is a null. */
export function packSeries(values: readonly (bigint | null)[]): string {
  const out: { by: bigint | null; times: number }[] = [];
  let now = 0n;
  for (const value of values) {
    const by = value === null ? null : value - now;
    now = value ?? now;
    const last = out.at(-1);
    if (last && by !== null && last.by === by) last.times++;
    else out.push({ by, times: 1 });
  }
  return out.map(({ by, times }) => (by === null ? "?" : times === 1 ? String(by) : `${by}*${times}`)).join(" ");
}

/** The place of `item` in `list`, added when it is new. */
function placeOf<T>(list: T[], item: T, key = JSON.stringify(item)): number {
  const at = list.findIndex((o) => JSON.stringify(o) === key);
  return at >= 0 ? at : list.push(item) - 1;
}

const noBreak = (s: string) => s.replace(/ /g, "\u00a0");

/** How much room a number takes beside others written alike: a digit or a minus is about two signs wide. */
const roomOf = (s: string) => s.replace(/[\d−]/g, "00").length;
const widest = (texts: string[]): string => texts.reduce((a, b) => (roomOf(b) > roomOf(a) ? b : a));

/** The longest each text over the picture gets, at any stop and with any example's numbers. */
interface Longest {
  /** The number and the answer, wherever no other stop has both as long. */
  pairs: [x: string, answer: string][];
  sentences: string[];
}

/** The pairs that no other pair is at least as long as, in both its numbers. */
function longestPairs(pairs: [string, string][]): [string, string][] {
  const keep: [string, string][] = [];
  const covers = (a: [string, string], b: [string, string]) => roomOf(a[0]) >= roomOf(b[0]) && roomOf(a[1]) >= roomOf(b[1]);
  for (const p of pairs) if (!keep.some((k) => covers(k, p))) keep.splice(0, keep.length, ...keep.filter((k) => !covers(p, k)), p);
  return keep;
}

/** One sentence per part of the rule, each word the widest it is in any of the part's `sentences`: it never takes fewer lines than one of them. */
function longestSentences(sentences: Map<number, Set<string>>): string[] {
  return [...sentences.values()].flatMap((of) => {
    const byLength = new Map<number, string[]>();
    for (const words of [...of].map((t) => t.split(" "))) {
      const wide = byLength.get(words.length) ?? words;
      byLength.set(words.length, words.map((w, i) => (textWidthPx(w, FIELD_PX) > textWidthPx(wide[i]!, FIELD_PX) ? w : wide[i]!)));
    }
    return [...byLength.values()].map((words) => words.join(" "));
  });
}

/** What the browser needs, the ends of each set's fields as a reader sees them, and the longest texts. */
function dataOf({ rule, stops, parts, hasChoice, sets, examples }: WorkedRule, L: Labels): { data: TryRuleData; borders: string[][]; longest: Longest } {
  const data: TryRuleData = { v: [], f: [], s: [], t: [], e: [], n: rule.rows[rule.answer]!.name };
  const slider = rule.rows[rule.input]!;
  const add = (values: readonly Value[], row: number) => placeOf(data.v, [placeOf(data.f, rule.format(row)), packSeries(values.map((v) => v && roundTo(v, rule.rows[row]!.decimals)))]);
  add(stops, rule.input);
  const said = new Map<number, number[]>();
  for (const set of sets) {
    const row = (i: number) => add(set.stops.map((s) => s.rows[i]!), i);
    const own = (i: number) => noBreak(set.own.find((o) => o.row === i)?.text ?? rule.rows[i]!.text);
    const lines = parts.map((_, k) => add(set.stops.map((s) => s.parts[k]!), rule.answer));
    const z = set.fields.flatMap((f, i) => f.by.map(({ first, part }): [number, number, number] => {
      const how = howOf(rule, parts[part]!, hasChoice, own, row);
      const others = parts.flatMap((p, k) => (k === part ? [] : [" ", labelOf(rule, p), L.others, lines[k]!, "."]));
      const [before, after] = (hasChoice ? L.decides(labelOf(rule, parts[part]!), "\0") : L.worked("\0")).split("\0") as [string, string];
      const t = placeOf(data.t, joined([before, ...how, after, ...others]));
      said.set(part, [...(said.get(part) ?? []), t]);
      return [first, t, i];
    }));
    data.s.push({ y: axisOf(set, hasChoice).ends, a: add(set.stops.map((s) => s.answer), rule.answer), z });
  }
  data.e = rule.examples.map((e, i) => {
    const { stop, set } = examples[i]!;
    const what = sets[set]!.own.map((o) => `${rule.rows[o.row]!.name} ${noBreak(e.own.find((x) => x.row === o.row)!.text)}`).join(", ");
    return [stop, set, what && L.changed(what, e.name)];
  });
  // A border is found between two stops: three digits of it are read, no more.
  const percent = slider.unit === "%" ? 2 : 0;
  const digits = Math.min(6, Math.max(0, 2 - percent - powerOf(minus(rule.range[1], rule.range[0]))));
  const near: NumberFormat = { ...rule.format(rule.input), d: isMoney(slider.unit) && digits > 0 ? Math.max(2, digits) : digits };
  const ends = rule.range.map((x) => showValue(rule, x, rule.input));
  const borders = sets.map((set) => [ends[0]!, ...set.fields.slice(1).map((f) => formatNumber(roundTo(f.from, near.d + percent), near)), ends[1]!]);
  const read = tryRuleReader(data, formatNumber);
  const widestOf = data.v.map((_, k) => widest(stops.map((_, i) => read.show(k, i))));
  const longest: Longest = {
    pairs: longestPairs(data.s.flatMap((set) => stops.map((_, i): [string, string] => [read.show(0, i), read.show(set.a, i)]))),
    sentences: longestSentences(new Map([...said].map(([part, all]) => [part, new Set(all.map((t) => data.t[t]!.map((p) => (typeof p === "number" ? widestOf[p]! : p)).join("")))]))),
  };
  return { data, borders, longest };
}

/** Text next to text as one piece. */
const joined = (bits: (string | number)[]): (string | number)[] =>
  bits.reduce<(string | number)[]>((out, b) => {
    if (typeof b === "string" && typeof out.at(-1) === "string") out[out.length - 1] += b;
    else out.push(b);
    return out;
  }, []);

const labelOf = (rule: TryRule, p: Part): string => (p.kind === "row" ? rule.rows[p.row]!.name : p.text);

/** How `part` is worked out, its rows as their values: `$3 × 5 kg`. */
function howOf(rule: TryRule, part: Part, open: boolean, own: (row: number) => string, series: (row: number) => number): (string | number)[] {
  const bits = (p: Part): (string | number)[] => {
    switch (p.kind) {
      case "number":
        return [noBreak(p.text)];
      case "row":
        return [rule.rows[p.row]!.number ? own(p.row) : series(p.row)];
      case "brackets":
        return ["(", ...bits(p.inner), ")"];
      case "pick":
        return [`${p.words} `, ...bits(p.a), ` ${p.joint} `, ...bits(p.b)];
      case "sum":
        return [...bits(p.a), ` ${p.sign} `, ...bits(p.b)];
    }
  };
  const all = (s: Sum) => [...bits(s.part), ...s.endings.flatMap((e) => (e.least ? [`, ${e.words} `, ...bits(e.least)] : [`, ${e.words}`]))];
  // A part that is a row's name is told by what that row does, not by its value.
  let sum: Sum = open ? { part, endings: [] } : rule.rows[rule.answer]!.sum!;
  while (sum.part.kind === "row" && sum.endings.length === 0 && rule.rows[sum.part.row]!.sum) sum = rule.rows[sum.part.row]!.sum!;
  return all(sum);
}

/** The axis up the side: its ends, and the values at its lines, a round step apart. */
function axisOf(set: WorkedSet, hasChoice: boolean): { ends: [bottom: number, top: number]; ticks: Exact[] } {
  // A value can be a fraction of hundreds of digits, and the axis needs none past the thirtieth.
  const near = (v: Exact) => decimal(roundTo(v, 30), 30);
  const answers = set.stops.map((s) => near(s.answer));
  const [low, high] = [least(ZERO, ...answers), most(...answers)];
  // A part far above the answer is cut, so the answer keeps its room.
  const parts = set.stops.flatMap((s) => s.parts.flatMap((v) => (v ? near(v) : [])));
  const top = hasChoice ? most(high, least(most(...parts), plus(high, times(decimal(35n, 2), minus(high, low))))) : high;
  const span = compare(top, low) > 0 ? minus(top, low) : decimal(1n);
  const power = powerOf(times(span, decimal(25n, 2)));
  const step = [1n, 2n, 5n, 10n].map((d) => times(decimal(d), tenTo(power))).find((s) => compare(span, times(s, decimal(5n))) <= 0)!;
  const [first, last] = [floorOf(over(low, step)), -floorOf(minus(ZERO, over(plus(low, span), step)))];
  const ticks = Array.from({ length: Number(last - first) + 1 }, (_, k) => times(decimal(first + BigInt(k)), step));
  return { ends: [toNumber(ticks[0]!), toNumber(ticks.at(-1)!)], ticks };
}

interface Shown {
  stop: number;
  set: number;
  value: number;
  field: number;
}
const pct = (x: number) => `${Math.round(x * 1000) / 10}%`;

/** One set's picture and the words under it; `gutters` is the room beside it: left, right, and right on a phone. */
function pictureOf({ rule, stops, parts, hasChoice }: WorkedRule, set: WorkedSet, data: TryRuleData, index: number, borders: string[], shown: Shown, L: Labels): { html: string; foot: string; gutters: number[] } {
  const [from, to] = [stops[0]!, stops.at(-1)!];
  const { ends: [bottom, top], ticks } = axisOf(set, hasChoice);
  const X = (x: Exact) => toNumber(over(minus(x, from), minus(to, from)));
  const Y = (y: number) => (top - y) / (top - bottom);
  const on = shown.set === index;
  const hidden = on ? "" : " hidden";
  const answer = rule.rows[rule.answer]!;

  // The lines: at every stop, and where one part takes over.
  const points = [...set.stops.map((s, i) => ({ at: stops[i]!, ...s })), ...set.borders].map((p) => ({ x: X(p.at), ...p })).sort((a, b) => a.x - b.x);
  const lineOf = (of: (p: (typeof points)[number]) => Value) => points.flatMap((p): Point[] => {
    const y = of(p);
    return y ? [[p.x, Y(toNumber(y))]] : [];
  });
  const lines = parts.map((_, k) => lineOf((p) => p.parts[k]!));
  const answerLine = lineOf((p) => p.answer);
  const svg =
    `<svg viewBox="0 0 ${BOX} ${BOX}" preserveAspectRatio="none" aria-hidden="true">` +
    (hasChoice ? lines.map((p, k) => `<path class="try-part try-p${k % PATTERNS}" d="${pathOf(p)}"/>`).join("") : "") +
    `<path class="try-line" d="${pathOf(answerLine)}"/></svg>`;

  const tickText = ticks.map((y) => showValue(rule, y, rule.answer));
  const grid = ticks.map((y) => `<i class="try-grid" style="top:${pct(Y(toNumber(y)))}"></i>`).join("");
  const side = ticks.map((y, i) => `<span style="top:${pct(Y(toNumber(y)))}">${escapeHtml(tickText[i]!)}</span>`).join("");

  // The fields, each with the name of what decides there, if it has room for it.
  const names = set.fields.map((f) => fieldName(rule, parts, hasChoice, f));
  // As for the numbers under the axis: the width the area needs before a name has its two lines.
  const needOf = (f: Field, name: string) => Math.ceil((twoLinesPx(name) + 6) / (X(f.to) - X(f.from)));
  const fits = (f: Field, name: string) => needOf(f, name) <= AREA.wide;
  const needs = (px: number) => (px > 0 ? `--try-need:${px}px` : "");
  const place = (f: Field) => `left:${pct(X(f.from))};width:${pct(X(f.to) - X(f.from))}`;
  const allFit = set.fields.every((f, i) => fits(f, names[i]!));
  const now = (i: number) => (on && i === shown.field ? " try-now" : "");
  const band = set.fields.map((f, i) => `<span class="try-name${now(i)}" data-try-field="${i}" style="${place(f)};${needs(needOf(f, names[i]!))}">${fits(f, names[i]!) ? escapeHtml(names[i]!) : ""}</span>`).join("");
  const fields = set.fields.map((f, i) => `<i class="try-field${now(i)}" data-try-field="${i}" style="${place(f)}"></i>`).join("");

  // Under the axis: the borders first, then the ends and the middle. Each has the
  // width the area needs before it clears those ahead of it; CSS hides it below that.
  const labels: { x: Exact; text: string; border: boolean; width: number; need: number }[] = [];
  const middle = stops[Math.floor((stops.length - 1) / 2)]!;
  const candidates = [
    ...set.fields.slice(1).map((f, i) => ({ x: f.from, text: borders[i + 1]!, border: true })),
    { x: from, text: borders[0]!, border: false },
    { x: to, text: borders.at(-1)!, border: false },
    { x: middle, text: showValue(rule, middle, rule.input), border: false },
  ];
  const axisWidth = (s: string) => textWidthPx(s, AXIS_PX);
  for (const c of candidates) {
    const width = axisWidth(c.text) * (c.border ? BOLD : 1);
    const need = Math.ceil(Math.max(0, ...labels.map((l) => ((l.width + width) / 2 + 8) / Math.abs(X(l.x) - X(c.x)))));
    if (need <= AREA.most) labels.push({ ...c, width, need });
  }
  const under = labels.map((l) => `<span${l.border ? ' class="try-border"' : ""} style="${[`left:${pct(X(l.x))}`, needs(l.need)].filter(Boolean).join(";")}">${escapeHtml(l.text)}</span>`).join("");
  // How far a number near an end can stand out past it.
  const past = (end: number) => Math.max(0, ...labels.map((l) => l.width / 2 - Math.abs(end - X(l.x)) * Math.max(AREA.least, l.need)));
  // The list may go only where the picture says all that is in it.
  const said = labels.filter((l) => l.border);
  const listed = allFit && said.length === set.fields.length - 1 ? { css: " try-all", need: Math.max(...said.map((l) => l.need), ...set.fields.map((f, i) => needOf(f, names[i]!))) } : { css: "", need: 0 };

  // At the right end, each line's name, pushed apart where two lines end close.
  const swatch = (k: number) => `<svg class="try-swatch" viewBox="0 0 18 6" aria-hidden="true"><path class="try-part try-p${k % PATTERNS}" d="M0 3H18"/></svg>`;
  const partNames = parts.map((p) => labelOf(rule, p));
  const longest = Math.max(...partNames.map((n) => textWidthPx(n, END.px)));
  const right = hasChoice ? Math.min(END.max, longest + END.swatch) + 8 : Math.max(8, past(1) + 2);
  const ends = parts.map((_, k) => {
    const last = clipped(lines[k]!).at(-1)?.at(-1);
    const rowsOf = Math.ceil((textWidthPx(partNames[k]!, END.px) * 1.1) / (END.max - END.swatch));
    return { k, y: (last ? last[1] : lines[k]!.at(-1)![1] < 0 ? 0 : 1) * AREA.height, h: rowsOf * END.line };
  }).sort((a, b) => a.y - b.y);
  let least = -Infinity;
  for (const e of ends) least = (e.y = Math.max(e.y, least + e.h / 2)) + e.h / 2 + 2;
  let most = AREA.height + END.line / 2;
  for (const e of [...ends].reverse()) most = (e.y = Math.min(e.y, most - e.h / 2)) - e.h / 2 - 2;
  const lineNames = ends.map((e) => `<span style="top:${Math.round(e.y)}px">${swatch(e.k)}${escapeHtml(partNames[e.k]!)}</span>`).join("");

  const x = on ? X(stops[shown.stop]!) : 0;
  const html =
    `<div class="try-draw" data-try-set="${index}"${hidden}><div class="try-band" aria-hidden="true">${band}</div>` +
    `<div class="try-side" aria-hidden="true">${side}</div>` +
    `<div class="try-area">${fields}${grid}${svg}<i class="try-hair" style="left:${pct(x)}"></i><i class="try-dot" style="left:${pct(x)};top:${on ? pct(Y(shown.value)) : "0"}"></i></div>` +
    (hasChoice ? `<div class="try-ends" aria-hidden="true">${lineNames}</div>` : "") +
    `<div class="try-under" aria-hidden="true">${under}</div></div>`;
  const foot = hasChoice
    ? `<div class="try-foot" data-try-set="${index}"${hidden}><p class="try-key" aria-hidden="true">${partNames.map((n, k) => `<span>${swatch(k)}${escapeHtml(n)}</span>`).join("")}</p>` +
      `<ol class="try-list${listed.css}"${listed.need ? ` style="${needs(listed.need)}"` : ""}>${set.fields.map((_, i) => `<li${now(i) ? ' class="try-now"' : ""} data-try-field="${i}">${escapeHtml(L.stretch(borders[i]!, borders[i + 1]!))}: ${escapeHtml(names[i]!)}</li>`).join("")}</ol></div>`
    : "";
  const left = Math.max(...tickText.map(axisWidth), past(0)) + 8;
  return { html, foot, gutters: [left, right, Math.max(8, past(1))] };
}

/** The narrowest a line can be for `name` to stand on two: the longer line at its best break. A lone word needs its whole width. */
function twoLinesPx(name: string): number {
  const words = name.split(" ");
  const width = (from: number, to?: number) => textWidthPx(words.slice(from, to).join(" "), FIELD_PX);
  return words.length < 2 ? width(0) : Math.min(...words.slice(1).map((_, i) => Math.max(width(0, i + 1), width(i + 1))));
}

function fieldName(rule: TryRule, parts: readonly Part[], hasChoice: boolean, f: Field): string {
  const answer = rule.rows[rule.answer]!;
  if (!hasChoice) return answer.name;
  return f.nothing ? `${answer.name} ${showValue(rule, ZERO, rule.answer)}` : labelOf(rule, parts[f.part]!);
}

type Point = [x: number, y: number];

/** The runs of `line` inside the area, cut where it crosses the top or the bottom. */
function clipped(line: readonly Point[]): Point[][] {
  const runs: Point[][] = [];
  let run: Point[] = [];
  const close = () => {
    if (run.length > 1) runs.push(run);
    run = [];
  };
  for (let i = 1; i < line.length; i++) {
    const [[ax, ay], [bx, by]] = [line[i - 1]!, line[i]!];
    const when = (y: number) => (y - ay) / (by - ay);
    const [enter, leave] = ay === by ? [ay >= 0 && ay <= 1 ? 0 : 2, 1] : [Math.max(0, Math.min(when(0), when(1))), Math.min(1, Math.max(when(0), when(1)))];
    if (enter > leave) {
      close();
      continue;
    }
    const point = (t: number): Point => [ax + t * (bx - ax), ay + t * (by - ay)];
    if (run.length === 0 || enter > 0) {
      close();
      run.push(point(enter));
    }
    run.push(point(leave));
    if (leave < 1) close();
  }
  close();
  return runs;
}

/** A line as an SVG path, less the points whose absence nobody could see. */
function pathOf(line: readonly Point[]): string {
  const n = (v: number) => String(Math.round(v * BOX));
  return clipped(line).map((run) => `M${thinned(run).map(([x, y]) => `${n(x)} ${n(y)}`).join("L")}`).join("");
}

/** `run` with every point dropped that lies less than a thousandth of the height from the line without it. */
function thinned(run: readonly Point[]): Point[] {
  const keep = new Set([0, run.length - 1]);
  const work: [number, number][] = [[0, run.length - 1]];
  for (let span = work.pop(); span; span = work.pop()) {
    const [a, b] = span;
    const [[ax, ay], [bx, by]] = [run[a]!, run[b]!];
    let [worst, far] = [0.001, -1];
    for (let i = a + 1; i < b; i++) {
      const [x, y] = run[i]!;
      const off = Math.abs(ay + ((x - ax) / (bx - ax || 1)) * (by - ay) - y);
      if (off > worst) [worst, far] = [off, i];
    }
    if (far < 0) continue;
    keep.add(far);
    work.push([a, far], [far, b]);
  }
  return run.filter((_, i) => keep.has(i));
}

/** The view's rules. The frame, the toggle and the hidden tables are `chartViewCss`'s. */
export function tryRuleCss(scope: string): string {
  const s = scope;
  return `
    /* The area's width: the frame's, without the room on each side. */
    ${s} .try-plot { --try-area: calc(100cqi - var(--try-l) - var(--try-r)); }
    ${s} .try-plot p { margin: 0; }
    ${s} .try-say { margin-bottom: 0.4rem; }
    /* A name may be one long word. A name over a field has room for its words, or it is not there. */
    ${s} :is(.try-plot, .try .vc-caption, .try-title, .try-fault) { min-width: 0; overflow-wrap: anywhere; }
    /* Texts in one place, of which one is seen: the place is as high as the highest. */
    ${s} .try-fit { display: grid; grid-template-columns: minmax(0, 1fr); align-items: start; }
    ${s} .try-fit > * { grid-area: 1 / 1; }
    ${s} .try-room { visibility: hidden; }
    :root:not(.try-js) ${s} .try-room { display: none; }
    ${s} :is(.try-big, .try-big-room) { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 0.6rem; font-size: 1.1em; color: var(--text-primary); }
    ${s} :is(.try-big, .try-big-room) b { font-variant-numeric: tabular-nums; }
    ${s} :is(.try-big, .try-big-room) i { font-style: normal; color: var(--text-soft); }
    ${s} :is(.try-note, .try-why, div.try-room) { font-size: 0.9em; line-height: 1.5; font-variant-numeric: tabular-nums; color: var(--text-soft); }
    ${s} .try-draw, ${s} .try-range { display: grid; grid-template-columns: var(--try-l) minmax(0, 1fr) var(--try-r); }
    ${s} .try-draw[hidden], ${s} .try-foot[hidden], ${s} .try-note[hidden] { display: none; }
    ${s} .try-band { grid-column: 2; position: relative; height: calc(2.5em + 3px); font-size: ${FIELD_PX}px; line-height: 1.25; color: var(--text-soft); }
    /* Two lines and no more, whatever the font: a third would stand on the sentence above. */
    ${s} .try-name { position: absolute; bottom: 3px; padding: 0 3px; box-sizing: border-box; text-align: center; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; max-height: calc(${ROOM}); }
    /* Drawn bolder, and no wider: a name with room for two lines keeps them. */
    ${s} .try-name.try-now { color: var(--text-primary); -webkit-text-stroke: 0.4px currentColor; }
    ${s} .try-side { grid-column: 1; grid-row: 2; position: relative; font-size: ${AXIS_PX}px; color: var(--text-soft); font-variant-numeric: tabular-nums; }
    ${s} .try-side span { position: absolute; right: 6px; transform: translateY(-50%); white-space: nowrap; }
    ${s} .try-area { grid-column: 2; grid-row: 2; position: relative; height: ${AREA.height}px; touch-action: pan-y; user-select: none; }
    .try-js ${s} .try-area { cursor: ew-resize; }
    ${s} .try-area > * { position: absolute; pointer-events: none; }
    ${s} .try-field { top: 0; bottom: 0; background: var(--bg-surface); border-inline-start: 1px solid var(--text-muted); }
    ${s} .try-field.try-now { background: color-mix(in srgb, var(--accent) 16%, var(--bg-surface)); }
    ${s} .try-grid { left: 0; right: 0; border-top: 1px solid color-mix(in srgb, var(--text-muted) 45%, transparent); }
    ${s} .try-area svg { inset: 0; width: 100%; height: 100%; overflow: visible; }
    ${s} .try-plot path { fill: none; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
    ${s} .try-part { stroke: var(--text-soft); stroke-width: 1.5px; }
    ${s} .try-p1 { stroke-dasharray: 6 4; }
    ${s} .try-p2 { stroke-dasharray: 1.5 3; }
    ${s} .try-p3 { stroke-dasharray: 9 3 2 3; }
    ${s} .try-line { stroke: var(--accent); stroke-width: 3.5px; }
    ${s} .try-hair { top: 0; bottom: 0; border-inline-start: 1px solid var(--text-primary); }
    ${s} .try-dot { width: 12px; height: 12px; margin: -6px 0 0 -6px; box-sizing: border-box; border-radius: 50%; background: var(--accent-hover); border: 2px solid var(--bg-panel); }
    ${s} .try-ends { grid-column: 3; grid-row: 2; position: relative; font-size: ${END.px}px; line-height: ${END.line}px; color: var(--text-primary); }
    ${s} .try-ends span { position: absolute; left: ${END.swatch + 2}px; right: 0; transform: translateY(-50%); overflow-wrap: anywhere; }
    ${s} .try-swatch { width: 18px; height: 6px; }
    ${s} .try-ends .try-swatch { position: absolute; left: -${END.swatch - 4}px; top: calc(50% - 3px); }
    ${s} .try-under { grid-column: 2; grid-row: 3; position: relative; height: calc(1.7em + 4px); font-size: ${AXIS_PX}px; color: var(--text-soft); font-variant-numeric: tabular-nums; }
    ${s} .try-under span { position: absolute; top: 7px; transform: translateX(-50%); white-space: nowrap; overflow: hidden; max-width: calc(${ROOM}); }
    ${s} .try-under .try-border { color: var(--text-primary); font-weight: 600; }
    ${s} .try-range, ${s} .try-examples, ${s} .try-own, ${s} .try .vc-ctl { display: none; }
    ${s} .try-range > * { grid-column: 2; }
    ${s} .try-range > span { text-align: center; font-size: 0.85em; color: var(--text-soft); }
    /* The thumb's middle stands on the value: its half goes past each end. */
    ${s} .try-slider { appearance: none; box-sizing: border-box; width: calc(100% + 18px); height: 24px; margin: 0 -9px; padding: 0; background: transparent; cursor: pointer; }
    ${s} .try-slider::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: var(--text-muted); }
    ${s} .try-slider::-moz-range-track { height: 4px; border-radius: 2px; background: var(--text-muted); }
    ${s} .try-slider::-webkit-slider-thumb { appearance: none; width: 18px; height: 18px; margin-top: -7px; border-radius: 50%; background: var(--accent-hover); border: 2px solid var(--bg-panel); box-sizing: border-box; }
    ${s} .try-slider::-moz-range-thumb { width: 18px; height: 18px; border-radius: 50%; background: var(--accent-hover); border: 2px solid var(--bg-panel); box-sizing: border-box; }
    ${s} .try-slider:focus-visible { outline: 2px solid var(--accent-light); outline-offset: 1px; border-radius: 6px; }
    ${s} .try-key { display: none; flex-wrap: wrap; gap: 0 1rem; font-size: ${END.px}px; color: var(--text-primary); }
    ${s} .try-key .try-swatch { margin-inline-end: 6px; vertical-align: middle; }
    ${s} .try-list { margin: 0.3rem 0 0; padding: 0; list-style: none; font-size: 0.85em; color: var(--text-soft); }
    /* Drawn bolder, and no wider: a line that wraps would move the buttons. */
    ${s} .try-list .try-now { color: var(--text-primary); -webkit-text-stroke: 0.4px currentColor; }
    ${s} .try-examples { flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 0.6rem; font-size: 0.85em; color: var(--text-soft); }
    ${s} .try-example, ${s} .try-own {
      margin: 0; padding: 2px 9px; font: inherit; color: var(--text-primary); text-align: start; background: var(--bg-surface);
      border: 1px solid var(--text-muted); border-radius: 6px; cursor: pointer;
    }
    ${s} .try-example[aria-pressed="true"] { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--on-accent); }
    ${s} :is(.try-example, .try-own):focus-visible { outline: 2px solid var(--accent-light); outline-offset: 1px; }
    ${s} .try-fault { margin: 0.2rem 0 1rem; font-size: 0.9em; color: var(--text-soft); }
    ${s} .try-title { margin: 0.8rem 0 0.2rem; }
    @media screen {
      /* The names fit over the fields: where the borders' numbers do too, the list is for a screen reader. */
      ${s} .try-all { margin: 0; overflow: hidden; max-height: calc(${ROOM} * -1); }
      /* Without its script the picture stands at the first example, over the tables. */
      :root:not(.try-js) ${s} .try > .vc-table { position: static !important; width: auto !important; height: auto !important; margin: 0 !important; clip-path: none !important; white-space: normal !important; overflow: auto !important; }
      .try-js ${s} .try-range { display: grid; }
      .try-js ${s} .try-examples, .try-js ${s} .try .vc-ctl { display: flex; }
      .try-js ${s} .try-own { display: inline-block; }
      .try-js ${s} .try-foot[hidden] { display: block; visibility: hidden; }
      /* The tables under a picture are no tab stop, as a story's are not. */
      .try-js:not(.${READER_ONLY_OFF_CLASS}) ${s} .try:not(.vc-mode-table) > .vc-table { visibility: hidden; }
    }
    /* On a phone the names leave the picture and stand under it. */
    @container vc (max-width: 34rem) {
      ${s} .try-draw, ${s} .try-range { grid-template-columns: var(--try-l) minmax(0, 1fr) var(--try-n); }
      ${s} .try-plot { --try-area: calc(100cqi - var(--try-l) - var(--try-n)); }
      ${s} .try-band, ${s} .try-ends { display: none; }
      ${s} .try-draw { padding-top: 0.6rem; }
      ${s} .try-key { display: flex; }
      ${s} .try-list { margin: 0.3rem 0 0; max-height: none; }
    }
    @media (forced-colors: active) {
      ${s} .try-part { stroke: CanvasText; }
      ${s} .try-line { stroke: Highlight; }
      ${s} .try-dot, ${s} .try-slider::-webkit-slider-thumb { forced-color-adjust: none; background: Highlight; border-color: Canvas; }
      ${s} .try-slider::-webkit-slider-runnable-track { background: CanvasText; }
      ${s} .try-example[aria-pressed="true"] { forced-color-adjust: none; background: Highlight; color: HighlightText; border-color: Highlight; }
    }
  `;
}
