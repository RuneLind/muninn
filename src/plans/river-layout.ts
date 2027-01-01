/**
 * Where everything in the river picture lies: one band for each stream, one line
 * for each plan, and the names. Numbers in, numbers out; the page turns them into
 * SVG. The widths of the names are measured by the caller, so the promise that no
 * two names lie on each other holds for the letters the reader really has.
 *
 * On a wide window one picture holds all streams, with the running plans named in
 * a column to the right of today. On a phone each stream is a picture of its own
 * and its running plans are a list under it, so this only gives their order.
 */

import type { RiverPlan, RiverStream } from "./river-types.ts";
import { amount, isRunning, lastWork, monthText, shortDay, shortMonth, SIX_WEEKS, type RiverZoom } from "./river-view.ts";

/** Height of a line of a stream's name in the wide picture. Its count and its edges take 24 px more. */
const LANE_LINE = 17;
/** How many lines a stream's name may have where the stream is this high. The lowest, 58 px, has room for two. */
export const nameLines = (height: number): number => Math.floor((height - 24) / LANE_LINE);

export interface RiverMark { kind: "dot" | "cross" | "ring"; x: number; r: number }

export interface RiverLine {
  plan: RiverPlan;
  y: number;
  /** From where to where the line answers a pointer. */
  x0: number;
  x1: number;
  /** The stroke with its swellings, as an SVG path; empty when it lies before the picture. */
  run: string;
  mark: RiverMark | null;
  /** The line on to today of a running plan: whole, or dotted when it stands still. */
  tail: { still: boolean; from: number } | null;
}

/** A name inside the picture. `leader` is the line down to its stroke. */
export interface RiverLabel { slug: string; text: string; x: number; y: number; width: number; leader: { from: number; to: number } | null }
/** A running plan's name beside the picture, and the bend that leads to it. */
export interface RiverName { plan: RiverPlan; y: number; fromY: number }

export interface RiverBand {
  stream: RiverStream;
  top: number;
  height: number;
  /** The soft ground behind the lines, as wide as the stream had plans at the time. */
  bed: string;
  lines: RiverLine[];
  labels: RiverLabel[];
  names: RiverName[];
}

export interface RiverPicture {
  phone: boolean;
  width: number;
  height: number;
  /** The left and right edge of time in the picture; the right one is today. */
  x0: number;
  x1: number;
  firstDay: number;
  dayWidth: number;
  /** The height one line has to itself. */
  rowHeight: number;
  /** The days that get a line down through the picture: the first of a month, or a Monday. */
  ticks: Array<{ day: number; x: number }>;
  bands: RiverBand[];
}

export interface RiverLayoutInput {
  plans: readonly RiverPlan[];
  streams: readonly RiverStream[];
  today: number;
  /** The first day in the whole picture. */
  first: number;
  zoom: RiverZoom;
  width: number;
  /** The streams under each other, for a narrow window. The page's styles decide when. */
  phone: boolean;
  names: ReadonlyMap<string, string>;
  /** Width of a name in the letters it is drawn with. */
  measure: (text: string) => number;
}

/** Room for the title row and the bars over the streams. */
export const HEAD = 58;
const NAME_ROW = 15.5;
const LEFT = 172;
const rightColumn = (width: number) => Math.min(360, Math.max(262, Math.round(width * 0.21)));

const f = (n: number) => n.toFixed(1);
/** Rows from the middle out: 0, 1, -1, 2, -2 … so a stream widens to both sides. */
const rowAt = (i: number) => (i % 2 ? (i + 1) / 2 : -i / 2);

/** The longest beginning of a name that fits, cut between words, or "" when nothing useful does. */
export function fit(name: string, room: number, measure: (t: string) => number): string {
  if (measure(name) <= room) return name;
  const words = name.split(" ");
  while (words.length > 1) {
    words.pop();
    const t = `${words.join(" ").replace(/[\s,:;—–-]+$/, "")} …`;
    if (measure(t) <= room) return t.length > 9 ? t : "";
  }
  return "";
}

/** What stands at each tick, or "" where nothing does: a name at every tick, or at every second, third …, so that none
 *  runs into the next or past today. On a phone «Today» stands inside the picture, at its edge. A year that is not
 *  today's stands once, at the first of its months; with a year or less in the picture it gives way before a month does. */
export function tickWords(pic: Pick<RiverPicture, "phone" | "x1" | "ticks">, today: number, zoom: RiverZoom, measure: (t: string) => number): Array<{ x: number; text: string }> {
  const end = pic.phone ? pic.x1 - measure("Today") - 8 : pic.x1;
  const ticks = pic.ticks.map((t) => ({
    x: t.x + 4,
    name: zoom === "six" ? shortDay(t.day) : pic.phone ? shortMonth(t.day) : monthText(t.day, t.day),
    year: zoom === "six" ? "" : /\d{4}$/.exec(monthText(t.day, today))?.[0] ?? "",
  }));
  /** The words at every `step`th tick from `from`, or null where two of them meet. */
  const words = (step: number, from: number, years: boolean) => {
    let free = -1, year = "", meet = false;
    const all = ticks.map(({ x, name, year: y }, i) => {
      if (i % step !== from) return { x, text: "" };
      const text = years && y && y !== year ? `${name} ${y}` : name, to = x + measure(text);
      if (to > end) return { x, text: "" };
      meet ||= x < free;
      free = to + 8;
      year = y;
      return { x, text };
    });
    return meet ? null : all;
  };
  for (let step = 1; ; step++) for (const years of ticks.length > 12 ? [true] : [true, false]) {
    const fits = Array.from({ length: step }, (_, from) => words(step, from, years)).filter((w) => w !== null);
    // The one that comes nearest to today.
    if (fits.length) return fits.reduce((a, b) => (b.findLastIndex((w) => w.text) > a.findLastIndex((w) => w.text) ? b : a));
  }
}

/** A line while it is being placed. */
interface Placing {
  plan: RiverPlan;
  /** The first and last day of the stroke. */
  a: number;
  b: number;
  open: boolean;
  /** What the line takes up in its row, name included. */
  left: number;
  right: number;
  markX: number;
  text: string;
  textX: number;
  textW: number;
  y: number;
  row: number;
}

export function layoutRiver(input: RiverLayoutInput): RiverPicture {
  const { plans, streams, today, zoom, width, phone, names, measure } = input;
  const six = zoom === "six";
  const x0 = phone ? 2 : LEFT, x1 = phone ? width - 8 : width - rightColumn(width);
  const firstDay = six ? today - SIX_WEEKS : Math.min(input.first, today - 1) - 2;
  const dayWidth = (x1 - x0) / (today - firstDay + 0.6);
  const x = (day: number) => x0 + (day - firstDay + 0.5) * dayWidth;
  const rowH = six ? (phone ? 8 : 17) : phone ? 5 : 7;
  // How far a day of work swells to each side, in days: at least a pixel or two, however long the picture is.
  const spread = six ? 0.6 : Math.max(0.9, 2.4 / dayWidth), pad = 1.5 * spread * dayWidth;
  const markR = six && !phone ? 3.4 : phone ? 1.9 : 2.6;

  const ticks: RiverPicture["ticks"] = [];
  for (let day = firstDay; day <= today; day++) {
    const d = new Date(day * 864e5);
    if (six ? d.getUTCDay() === 1 : d.getUTCDate() === 1) ticks.push({ day, x: x(day) - dayWidth / 2 });
  }

  let top = phone ? 0 : HEAD;
  const bands: RiverBand[] = [];
  for (const stream of streams) {
    const mine = plans.filter((p) => p.stream === stream.key && (!six || isRunning(p) || lastWork(p) >= firstDay));
    if (!mine.length) continue;
    const list = mine.map((plan): Placing => {
      const a = Math.max(firstDay - 1, plan.work[0]?.[0] ?? plan.born), b = lastWork(plan), open = isRunning(plan);
      // Work of today swells past today's line, where the picture is cut off: its mark stays inside.
      const markX = Math.min(Math.max(x(b) + pad, x0) + markR + 1.5, x1 - markR - 1);
      const p: Placing = { plan, a, b, open, left: Math.max(x(a) - pad - 3, x0 - 2), right: open ? x1 : markX + markR, markX, text: "", textX: 0, textW: 0, y: 0, row: 0 };
      // In six weeks there is room for a name beside each line that has ended. A running plan has its name to the right.
      if (six && !phone && !open) {
        const name = names.get(plan.slug) ?? plan.title, short = fit(name, 250, measure), w = measure(short), gap = 5;
        if (p.right + gap + w < x1 - 6) Object.assign(p, { text: short, textX: p.right + gap, textW: w });
        else if (p.left - gap - w > x0) Object.assign(p, { text: short, textX: p.left - gap - w, textW: w });
        else {
          const t = fit(name, x1 - 6 - p.right - gap, measure);
          if (t) Object.assign(p, { text: t, textX: p.right + gap, textW: measure(t) });
        }
      }
      return p;
    });
    const taken = (p: Placing) => ({ from: p.text ? Math.min(p.left, p.textX) : p.left, to: p.text ? Math.max(p.right, p.textX + p.textW) : p.right });
    list.sort((a, b) => taken(a).from - taken(b).from || taken(b).to - taken(a).to);
    const rows: number[] = [];
    for (const p of list) {
      const { from, to } = taken(p);
      let i = 0;
      while (rows[i] !== undefined && rows[i]! > from - 5) i++;
      rows[i] = to;
      p.row = rowAt(i);
    }
    const lo = Math.min(...list.map((p) => p.row)), hi = Math.max(...list.map((p) => p.row));
    const running = list.filter((p) => p.open), inner = (hi - lo + 1) * rowH;
    const height = phone ? inner + 8 : Math.max(inner + (six ? 20 : 40), running.length * NAME_ROW + 18, 58);
    const mid = top + height / 2 - ((hi + lo) / 2) * rowH;
    for (const p of list) p.y = mid + p.row * rowH;

    const lines = list.map((p): RiverLine => ({
      plan: p.plan, y: p.y, x0: p.left, x1: Math.max(p.right, p.left + 8),
      run: runPath(p, { x, x0, firstDay, dayWidth, spread, pad, max: rowH * (six ? 0.36 : 0.56) }),
      mark: p.open ? null : { kind: p.plan.state === "shipped" ? "dot" : p.plan.state === "dropped" ? "cross" : "ring", x: p.markX, r: markR },
      tail: !p.open ? null : p.plan.state === "still" ? { still: true, from: Math.min(p.markX - markR + 1, x1) } : { still: false, from: Math.min(Math.max(x(p.b), x0 - 2), x1) },
    }));

    const labels: RiverLabel[] = six ? list.filter((p) => p.text).map((p) => ({ slug: p.plan.slug, text: p.text, x: p.textX, y: p.y, width: p.textW, leader: null }))
      : phone ? [] : largestNames(list, { x, x1, mid, top, height, names, measure });

    const col = running.toSorted((a, b) => (phone ? (a.plan.stillDays ?? 0) - (b.plan.stillDays ?? 0) : a.y - b.y));
    const n0 = top + height / 2 - ((col.length - 1) * NAME_ROW) / 2;
    bands.push({
      stream, top, height, lines, labels,
      bed: bedPath(list, { x, today, firstDay, mid, rowH }),
      names: col.map((p, i) => ({ plan: p.plan, y: n0 + i * NAME_ROW, fromY: p.y })),
    });
    top += height;
  }
  return { phone, width, height: top, x0, x1, firstDay, dayWidth, rowHeight: rowH, ticks, bands };
}

/** A stroke that swells on the days with work and is a hair between them. */
function runPath(p: Placing, o: { x: (d: number) => number; x0: number; firstDay: number; dayWidth: number; spread: number; pad: number; max: number }): string {
  const from = o.x(p.a) - o.pad, to = o.x(p.b) + o.pad, step = Math.max(1.5, (to - from) / 160);
  const half = (day: number) => {
    let h = 0;
    for (const [d, w] of p.plan.work) {
      const z = (day - d) / o.spread;
      if (z > -4 && z < 4) h += (0.3 + Math.sqrt(w) / 11) * Math.exp(-z * z);
    }
    return 0.75 + o.max * (1 - Math.exp(-h));
  };
  const pts: Array<[number, number]> = [];
  for (let q = from; q <= to; q += step) if (q >= o.x0 - 2) pts.push([q, half((q - o.x0) / o.dayWidth + o.firstDay - 0.5)]);
  if (pts.length < 2) return "";
  pts[0]![1] = Math.min(pts[0]![1], 0.75);
  if (!p.open || p.plan.state === "still") pts.at(-1)![1] = 0.4;
  const side = (s: 1 | -1) => pts.map(([q, h]) => `${f(q)} ${f(p.y + s * h)}`);
  return `M${side(-1).join("L")}L${side(1).reverse().join("L")}Z`;
}

/** The ground behind a stream: from its uppermost to its lowest line on each day, smoothed over about a week to each side. */
function bedPath(list: readonly Placing[], o: { x: (d: number) => number; today: number; firstDay: number; mid: number; rowH: number }): string {
  const up: number[] = [], down: number[] = [];
  for (let d = o.firstDay; d <= o.today; d++) {
    let a = 0, b = 0;
    for (const p of list) if (p.a - 4 <= d && (p.open || p.b + 4 >= d)) { a = Math.min(a, p.row); b = Math.max(b, p.row); }
    up.push(a);
    down.push(b);
  }
  const smooth = (v: number[], i: number) => {
    let sum = 0, n = 0;
    for (let k = -7; k <= 7; k++) {
      const q = v[i + k];
      if (q !== undefined) { const w = 8 - Math.abs(k); sum += q * w; n += w; }
    }
    return sum / n;
  };
  const at = (i: number, row: number) => `${f(o.x(o.firstDay + i))} ${f(o.mid + row * o.rowH)}`;
  const upper = up.map((_, i) => at(i, smooth(up, i) - 0.55)), lower = down.map((_, i) => at(i, smooth(down, i) + 0.55));
  return `M${upper.join("L")}L${lower.reverse().join("L")}Z`;
}

const NAMED = 6, NAME_CANDIDATES = 14, LONGEST_NAME = 290;

/** In the whole picture only the largest plans that have ended are named, over or under their stream. */
function largestNames(list: readonly Placing[], o: { x: (d: number) => number; x1: number; mid: number; top: number; height: number; names: ReadonlyMap<string, string>; measure: (t: string) => number }): RiverLabel[] {
  const out: RiverLabel[] = [], used: [Array<[number, number]>, Array<[number, number]>] = [[], []];
  const largest = list.filter((p) => !p.open && p.plan.work.length).sort((a, b) => amount(b.plan.work) - amount(a.plan.work)).slice(0, NAME_CANDIDATES);
  for (const p of largest) {
    const text = o.names.get(p.plan.slug) ?? p.plan.title, w = o.measure(text);
    const x = o.x(p.plan.work.reduce((a, d) => (d[1] > a[1] ? d : a))[0]);
    if (w > LONGEST_NAME || x + w > o.x1 - 6) continue;
    // Over the stream for a line in its upper half, else under it, and the other way when that place is taken.
    const free = (s: 0 | 1) => !used[s].some(([a, b]) => a < x + w + 8 && b > x - 8);
    const side = (p.y <= o.mid ? ([0, 1] as const) : ([1, 0] as const)).find(free);
    if (side === undefined) continue;
    used[side].push([x, x + w]);
    // Past the lines that lie where the name goes.
    const near = list.filter((q) => q.left < x + w && q.right > x - 4).map((q) => q.y);
    const y = side ? Math.min(Math.max(...near) + 17, o.top + o.height - 8) : Math.max(Math.min(...near) - 17, o.top + 8);
    out.push({ slug: p.plan.slug, text, x: x - 1, y, width: w, leader: { from: side ? y - 6 : y + 6, to: p.y } });
    if (out.length === NAMED) break;
  }
  return out;
}

/** Merged pull requests for each week (or day) in the picture: how many, each once however many plans it stands on. */
export function mergedBars(plans: readonly RiverPlan[], pic: Pick<RiverPicture, "firstDay" | "x0" | "dayWidth">, today: number, zoom: RiverZoom): Array<{ x: number; width: number; n: number; share: number }> {
  const size = zoom === "six" ? 1 : 7, seen = new Set<string>(), bins = new Map<number, number>();
  for (const p of plans) for (const [d, pr] of p.merged) {
    if (d < pic.firstDay || d > today || seen.has(pr)) continue;
    seen.add(pr);
    const b = Math.floor((today - d) / size);
    bins.set(b, (bins.get(b) ?? 0) + 1);
  }
  const most = Math.max(1, ...bins.values());
  return [...bins].map(([b, n]) => ({
    x: pic.x0 + (today - b * size - size + 1 - pic.firstDay) * pic.dayWidth + 1,
    width: Math.max(2, size * pic.dayWidth - 2),
    n,
    share: n / most,
  }));
}

/** A finger is wider than a stroke: the nearest line within this many pixels is the one that was meant. */
export const FINGER = 22;
export function nearestLine(lines: readonly RiverLine[], x: number, y: number): RiverLine | null {
  let best: { d: number; line: RiverLine } | null = null;
  for (const line of lines) {
    const d = Math.hypot(Math.max(line.x0 - x, x - line.x1, 0), (line.y - y) * 1.5);
    if (d < FINGER && (!best || d < best.d)) best = { d, line };
  }
  return best?.line ?? null;
}

/**
 * Where the arrows lead. Left and right follow time and pass every plan, stream by
 * stream. Up and down go to the nearest line there, in whichever stream it lies.
 */
export function nextLine(bands: readonly RiverBand[], slug: string, key: string): RiverLine | null {
  const all = bands.flatMap((b) => b.lines.toSorted((p, q) => p.x0 - q.x0 || p.y - q.y));
  if (key === "Home") return all[0] ?? null;
  if (key === "End") return all.at(-1) ?? null;
  const i = all.findIndex((l) => l.plan.slug === slug), here = all[i];
  if (!here) return null;
  if (key === "ArrowLeft") return all[i - 1] ?? null;
  if (key === "ArrowRight") return all[i + 1] ?? null;
  const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
  if (!step) return null;
  const end = (l: RiverLine) => (l.tail ? Math.max(l.x0, l.tail.from) : l.x1), mx = end(here);
  const far = (l: RiverLine) => (l.y - here.y) * step + Math.max(l.x0 - mx, mx - l.x1, 0) * 0.6;
  return all.filter((l) => (l.y - here.y) * step > 0.5).sort((a, b) => far(a) - far(b))[0] ?? null;
}
