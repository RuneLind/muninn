/**
 * The layout of «Follow one case»: a lane per «who», a column per place in the
 * order, a box per step and one line per distinct step→step edge over every
 * case. Pure geometry in SVG px at native size: nothing here draws, so every
 * case of a story gets the same boxes and lines and a view only picks which
 * are strong.
 *
 * Lines are orthogonal and never run leftwards. All lines out of a box share
 * its right side's middle, all lines into it the left side's. Between them a
 * line may change height only on a vertical track in the gap between two
 * columns, and may run across only at a box row's middle or in the corridors
 * between rows. So a line is one height per stretch between tracks, and
 * {@link route} picks the cheapest list of heights: a box in the way is
 * impossible, a number badge or an unrelated line in the same place costs more
 * than any detour, a lane name less, then crossings, bends and length.
 */

import { roundedPath, textWidthPx } from "./system-map-view.ts";

export interface StoryStep {
  name: string;
  who: string;
}
export interface StoryCase {
  name: string;
  path: readonly string[];
}

export interface StoryBox {
  name: string;
  lane: number;
  col: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** One or two lines, centred on `x + w / 2`, each with its baseline. */
  lines: { text: string; y: number }[];
}
export interface StoryLane {
  name: string;
  y: number;
  h: number;
  /** Where the name starts, and its baseline. */
  textX: number;
  textY: number;
}
export interface StoryEdge {
  from: string;
  to: string;
  /** The line, ending inside its arrowhead. */
  d: string;
  /** The arrowhead, a filled triangle whose tip is at the box. */
  head: string;
}
export interface StoryLayout {
  width: number;
  height: number;
  /** Font size of the step names, regular weight: bold does not fit. */
  textPx: number;
  boxes: StoryBox[];
  lanes: StoryLane[];
  edges: StoryEdge[];
}

/** Why a story has no drawing; `subject` is the step, case or count at fault. */
export interface StoryProblem {
  code:
    | "empty"
    | "too-many-steps"
    | "too-many-cases"
    | "too-many-lanes"
    | "duplicate-step"
    | "unknown-step"
    | "repeated-step"
    | "unused-step"
    | "cycle"
    | "long-word"
    | "name-too-wide"
    | "names-too-wide-together";
  subject: string;
}

export const STORY_MAX = { steps: 8, cases: 5, lanes: 4 } as const;
/** Most letters in one word of a step's name, by number of columns. */
export const storyWordMax = (cols: number): number => (cols <= 5 ? 16 : cols === 6 ? 13 : cols === 7 ? 10 : 8);

export const STORY_WIDTH = 662;
/** A lane's name and a badge's number, px. */
export const STORY_SMALL_PX = 11;
/** The number badge is a circle on its box's top-left corner. */
export const STORY_BADGE_R = 7;

/** Room left of the first box and right of the last: holds a badge. */
const PAD_X = 8;
const BOX_W = 112;
const BOX_H = 30;
const BOX_PAD = 4;
const LINE_H = 13;
/** A row: the lane's name, then the box, then room for one line below it. */
const ROW_H = 57;
const LANE_GAP = 4;
const PITCH = ROW_H + LANE_GAP;
const BOX_TOP = 20;
const NAME_BASE = 12;
/** The gap between columns that the box width aims for, and the least that
 *  holds a track and an arrowhead. */
const GAP = 27;
const GAP_MIN = 18;
const HEAD_L = 7;
/** A track's least distance from the box it leaves and the one it enters. */
const TRACK_L = 6;
const TRACK_R = HEAD_L + 5;
const TRACK_STEP = 4.5;
const TRACKS_MAX = 7;
/** Heights of the runs across in the corridor under a row, from the row's top. */
const CORRIDOR = [54.5, 59.5, 64.5, 69.5, 74.5];

/** Costs in px of line. */
const CLASH = 5000;
/** A line through a lane's name: less, since {@link clearNames} can move the name. */
const NAME = 400;
const CROSS = 60;
const CROSS_KIN = 25;
const BEND = 14;
/** What a px costs where the line lies on another with the same start or end. */
const SHARED = 0.6;

interface Edge {
  from: number;
  to: number;
}
/** Where a line may change height: `off` is how far it lies from the middle
 *  of its gap, a small cost that keeps lone turns centred. */
interface Track {
  gap: number;
  x: number;
  off: number;
}
interface Rect {
  /** What a line through it costs. */
  cost: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** The longest path to every step, or null when the edges hold a cycle. */
function columnsOf(count: number, edges: readonly Edge[]): number[] | null {
  const col = Array<number>(count).fill(0);
  for (let pass = 0; pass <= count; pass++) {
    let moved = false;
    for (const e of edges) {
      if (col[e.to]! > col[e.from]!) continue;
      col[e.to] = col[e.from]! + 1;
      moved = true;
    }
    if (!moved) return col;
  }
  return null;
}

/** The narrowest way to write a name on at most two lines; one line when it
 *  fits `room`. */
function wrapName(name: string, px: number, room = 0): { lines: string[]; w: number } {
  const words = name.split(/\s+/);
  const options = words.map((_, i) => [words.slice(0, i).join(" "), words.slice(i).join(" ")].filter(Boolean));
  const sized = options.map((lines) => ({ lines, w: Math.max(...lines.map((l) => textWidthPx(l, px))) }));
  return sized[0]!.w <= room ? sized[0]! : sized.reduce((a, b) => (b.w < a.w ? b : a));
}

/** Every step's column widths and the gap between columns at a font size. */
function columnWidths(steps: readonly StoryStep[], col: readonly number[], cols: number, px: number): { widths: number[]; gap: number } {
  const free = STORY_WIDTH - 2 * PAD_X;
  const base = Math.min(BOX_W, Math.floor((free - (cols - 1) * GAP) / cols));
  const widths = Array<number>(cols).fill(base);
  steps.forEach((s, i) => (widths[col[i]!] = Math.max(widths[col[i]!]!, Math.ceil(wrapName(s.name, px).w) + 2 * BOX_PAD)));
  return { widths, gap: cols > 1 ? (free - widths.reduce((a, b) => a + b, 0)) / (cols - 1) : 0 };
}

const permutations = (n: number): number[][] => (n === 0 ? [[]] : permutations(n - 1).flatMap((p) => Array.from({ length: n }, (_, i) => [...p.slice(0, i), n - 1, ...p.slice(i)])));

/**
 * Every way to place the steps on the rows of their lanes, each a row per
 * step, best guess first: few rows between the ends of a line, few boxes in
 * its way. A lane has as many rows as its fullest column has steps.
 */
function rowChoices(col: readonly number[], lane: readonly number[], laneRow: readonly number[], laneRows: readonly number[], edges: readonly Edge[]): number[][] {
  let choices: number[][] = [col.map(() => 0)];
  const seen = new Set<string>();
  for (let i = 0; i < col.length; i++) {
    const cell = `${lane[i]}:${col[i]}`;
    if (seen.has(cell)) continue;
    seen.add(cell);
    const mates = col.flatMap((c, j) => (c === col[i] && lane[j] === lane[i] ? [j] : []));
    const rows = laneRows[lane[i]!]!;
    // The first steps' rows of each order; a lone step takes any row.
    const spots = [...new Map(permutations(rows).map((p) => [p.slice(0, mates.length).join(), p.slice(0, mates.length)])).values()];
    choices = choices.flatMap((c) =>
      spots.map((spot) => {
        const next = [...c];
        mates.forEach((m, k) => (next[m] = laneRow[lane[i]!]! + spot[k]!));
        return next;
      }),
    );
  }
  const guess = (row: readonly number[]) =>
    edges.reduce((sum, e) => {
      const blocked = row[e.from] === row[e.to] && row.some((r, i) => r === row[e.from] && col[i]! > col[e.from]! && col[i]! < col[e.to]!);
      return sum + Math.abs(row[e.from]! - row[e.to]!) + (blocked ? 1 : 0);
    }, 0);
  return choices
    .map((row, i) => ({ row, i, g: guess(row) }))
    .sort((a, b) => a.g - b.g || a.i - b.i)
    .map((c) => c.row);
}

/** The row choices worth routing: past the first few the guess ranks them low. */
const CHOICES = 12;

interface Routed {
  first: number;
  /** The heights: the start's, one per stretch between tracks, the end's. */
  ys: number[];
}

/**
 * Route every edge over the tracks, shortest first, then again against the
 * others until nothing moves. `cost` sums what is left, so two placements of
 * the same story can be compared.
 */
function route(edges: readonly Edge[], boxes: readonly StoryBox[], obstacles: readonly Rect[], tracks: readonly Track[], levels: readonly number[]): { routed: Routed[]; cost: number } {
  const mid = (b: StoryBox) => b.y + b.h / 2;
  // What a run across costs per stretch and height: its length and what is in its way.
  const stretch = tracks.slice(1).map((t, i) => {
    const [x1, x2] = [tracks[i]!.x, t.x];
    return levels.map((y) => {
      if (boxes.some((b) => b.x < x2 && b.x + b.w > x1 && b.y - 3 < y && b.y + b.h + 3 > y)) return Infinity;
      return obstacles.reduce((c, o) => (o.x1 < x2 && o.x2 > x1 && o.y1 < y && o.y2 > y ? c + o.cost : c), x2 - x1);
    });
  });
  const span = edges.map((e) => ({
    first: tracks.findIndex((t) => t.gap === boxes[e.from]!.col),
    last: tracks.findLastIndex((t) => t.gap === boxes[e.to]!.col - 1),
  }));
  const routed: (Routed | undefined)[] = edges.map(() => undefined);

  const solve = (n: number): number => {
    const e = edges[n]!;
    const { first, last } = span[n]!;
    const others = routed.flatMap((r, i) => (r && i !== n ? [{ r, kin: edges[i]!.from === e.from || edges[i]!.to === e.to }] : []));
    // Between two equal tracks a line turns early where it leaves and late
    // where it arrives, so in one gap a line in and a line out keep apart.
    const lean = (gap: number) => (Number(gap === boxes[e.from]!.col) - Number(gap === boxes[e.to]!.col - 1)) / 100;
    /** Turning from height a to b on track t. */
    const turn = (t: number, a: number, b: number): number => {
      const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
      let c = a === b ? 0 : 2 * BEND + hi - lo + tracks[t]!.off + lean(tracks[t]!.gap) * tracks[t]!.x;
      let shared = 0;
      if (a !== b) for (const o of obstacles) if (o.x1 < tracks[t]!.x && o.x2 > tracks[t]!.x && o.y1 < hi && o.y2 > lo) c += o.cost;
      for (const { r, kin } of others) {
        const k = t - r.first;
        if (k < 0 || k >= r.ys.length - 1) continue;
        const [p, q] = [r.ys[k]!, r.ys[k + 1]!];
        const [oLo, oHi] = [Math.min(p, q), Math.max(p, q)];
        if (a !== b && p !== q) {
          const both = Math.min(hi, oHi) - Math.max(lo, oLo);
          if (both >= 0) {
            if (kin) shared = Math.max(shared, both);
            else c += CLASH;
          }
        } else if (a === b ? oLo < a && a < oHi : lo < p && p < hi) c += kin ? CROSS_KIN : CROSS;
      }
      return c - shared * (1 - SHARED);
    };
    const run = (t: number, l: number): number => {
      let c = stretch[t]![l]!;
      let shared = false;
      for (const { r, kin } of others) {
        const k = t - r.first;
        if (k < 0 || k >= r.ys.length - 2 || r.ys[k + 1] !== levels[l]) continue;
        if (kin) shared = true;
        else c += CLASH;
      }
      return shared ? c - (tracks[t + 1]!.x - tracks[t]!.x) * (1 - SHARED) : c;
    };
    const [start, end] = [mid(boxes[e.from]!), mid(boxes[e.to]!)];
    let best = levels.map((y) => ({ c: y === start ? 0 : Infinity, ys: [start] }));
    for (let t = first; t < last; t++) {
      best = levels.map((y, l) => {
        const c = run(t, l);
        if (c === Infinity) return { c, ys: [] };
        let from = { c: Infinity, ys: [] as number[] };
        best.forEach((b, i) => {
          if (b.c >= from.c) return;
          const total = b.c + turn(t, levels[i]!, y);
          if (total < from.c) from = { c: total, ys: b.ys };
        });
        return { c: from.c + c, ys: [...from.ys, y] };
      });
    }
    let done = { c: Infinity, ys: [] as number[] };
    best.forEach((b, i) => {
      if (b.c >= done.c) return;
      const total = b.c + turn(last, levels[i]!, end);
      if (total < done.c) done = { c: total, ys: [...b.ys, end] };
    });
    routed[n] = { first, ys: done.ys };
    return done.c;
  };

  // One line at a time cannot undo a clash that two would have to move for,
  // so a routing that keeps one is tried again in another order.
  const byLength = edges.map((_, i) => i).sort((a, b) => span[a]!.last - span[a]!.first - (span[b]!.last - span[b]!.first) || a - b);
  const orders = [byLength, [...byLength].reverse(), ...byLength.map((_, i) => [...byLength.slice(i), ...byLength.slice(0, i)].reverse())];
  let best = { routed: [] as Routed[], cost: Infinity };
  for (const order of orders) {
    routed.fill(undefined);
    let cost = Infinity;
    for (let pass = 0; pass < 6; pass++) {
      const before = JSON.stringify(routed);
      cost = order.reduce((sum, n) => sum + solve(n), 0);
      if (JSON.stringify(routed) === before) break;
    }
    if (cost < best.cost) best = { routed: [...routed] as Routed[], cost };
    if (best.cost < CLASH) break;
  }
  return best;
}

/** The corners of a routed line, straight-through points left out. */
function corners(r: Routed, tracks: readonly { x: number }[], x1: number, x2: number): [number, number][] {
  const pts: [number, number][] = [[x1, r.ys[0]!]];
  for (let i = 1; i < r.ys.length; i++) {
    if (r.ys[i] === r.ys[i - 1]) continue;
    const x = tracks[r.first + i - 1]!.x;
    pts.push([x, r.ys[i - 1]!], [x, r.ys[i]!]);
  }
  return [...pts, [x2, r.ys.at(-1)!]];
}

/** Where a lane's name is, or would be starting at `x`, with room around it. */
const nameRect = (l: StoryLane, x = l.textX): Rect => ({ cost: NAME, x1: x - 2, x2: x + textWidthPx(l.name, STORY_SMALL_PX) + 1, y1: l.textY - 12, y2: l.textY + 5 });

/** Move a name a line runs through to the first column where none does, or
 *  failing that to the first free place at all. */
function clearNames(lanes: readonly StoryLane[], lines: readonly [number, number][][], colX: readonly number[]): void {
  for (const l of lanes) {
    const hit = (x: number) => {
      const r = nameRect(l, x);
      return lines.some((pts) => pts.some(([bx, by], i) => i > 0 && Math.min(bx, pts[i - 1]![0]) < r.x2 && bx > r.x1 && Math.min(by, pts[i - 1]![1]) < r.y2 && Math.max(by, pts[i - 1]![1]) > r.y1));
    };
    const places = [...colX, ...Array.from({ length: STORY_WIDTH / 10 }, (_, i) => PAD_X + i * 10)];
    l.textX = places.find((x) => nameRect(l, x).x2 <= STORY_WIDTH && !hit(x)) ?? l.textX;
  }
}

/** Lay out a story, or say everything that is wrong with it. */
export function layoutStory(input: { steps: readonly StoryStep[]; cases: readonly StoryCase[] }): StoryLayout | { problems: StoryProblem[] } {
  const { steps, cases } = input;
  const problems: StoryProblem[] = [];
  const bad = (code: StoryProblem["code"], subject: string | number) => problems.push({ code, subject: String(subject) });
  const at = new Map(steps.map((s, i) => [s.name, i]));
  if (!steps.length || !cases.length) bad("empty", steps.length ? "cases" : "steps");
  if (steps.length > STORY_MAX.steps) bad("too-many-steps", steps.length);
  if (cases.length > STORY_MAX.cases) bad("too-many-cases", cases.length);
  steps.forEach((s, i) => at.get(s.name) !== i && bad("duplicate-step", s.name));
  const byKey = new Map<string, Edge>();
  const used = new Set<string>();
  for (const c of cases) {
    c.path.forEach((name, i) => {
      used.add(name);
      if (!at.has(name)) bad("unknown-step", name);
      if (c.path.indexOf(name) !== i) bad("repeated-step", name);
      if (i) byKey.set(`${at.get(c.path[i - 1]!)}>${at.get(name)}`, { from: at.get(c.path[i - 1]!)!, to: at.get(name)! });
    });
  }
  for (const s of steps) if (!used.has(s.name)) bad("unused-step", s.name);
  if (problems.length) return { problems };

  const edges = [...byKey.values()];
  const col = columnsOf(steps.length, edges);
  if (!col) return { problems: [{ code: "cycle", subject: "" }] };
  const cols = Math.max(...col) + 1;
  const whos = [...new Set(steps.map((s) => s.who))];
  const lane = steps.map((s) => whos.indexOf(s.who));
  const laneRows = whos.map((_, l) => Math.max(...col.map((c) => col.filter((d, j) => d === c && lane[j] === l).length)));
  const laneRow = laneRows.map((_, l) => laneRows.slice(0, l).reduce((a, b) => a + b, 0));
  const rows = laneRows.reduce((a, b) => a + b, 0);
  if (rows > STORY_MAX.lanes) bad("too-many-lanes", rows);
  for (const s of steps) for (const w of s.name.split(/\s+/)) if (Array.from(w).length > storyWordMax(cols)) bad("long-word", w);
  if (problems.length) return { problems };

  let textPx = 12;
  let { widths, gap } = columnWidths(steps, col, cols, textPx);
  if (cols > 1 && gap < GAP - 1) ({ widths, gap } = columnWidths(steps, col, cols, (textPx = STORY_SMALL_PX)));
  if (cols > 1 && gap < GAP_MIN) return { problems: [{ code: "names-too-wide-together", subject: steps.map((s) => s.name).join(", ") }] };
  const colX = widths.map((_, c) => Math.round(PAD_X + widths.slice(0, c).reduce((a, b) => a + b + gap, 0)));

  // The tracks of every gap, centred in what the boxes and arrowheads leave.
  const room = gap - TRACK_L - TRACK_R;
  const count = Math.min(TRACKS_MAX, Math.floor(room / TRACK_STEP) + 1);
  const step = count > 1 ? Math.min(8, room / (count - 1)) : 0;
  const tracks: Track[] = widths.slice(1).flatMap((_, g) =>
    Array.from({ length: count }, (_, k) => {
      const off = (k - (count - 1) / 2) * step;
      return { gap: g, x: colX[g]! + widths[g]! + TRACK_L + room / 2 + off, off: Math.abs(off) };
    }),
  );
  const levels = [
    ...CORRIDOR.map((y) => y - PITCH).filter((y) => y > 2),
    ...Array.from({ length: rows }, (_, r) => [BOX_TOP + BOX_H / 2, ...(r < rows - 1 ? CORRIDOR : CORRIDOR.slice(0, rows < STORY_MAX.lanes ? 3 : 1))].map((y) => r * PITCH + y)).flat(),
  ];

  const lanes: StoryLane[] = whos.map((name, l) => ({ name, y: laneRow[l]! * PITCH, h: laneRows[l]! * PITCH - LANE_GAP, textX: PAD_X, textY: laneRow[l]! * PITCH + NAME_BASE }));
  const nameRects = lanes.map((l) => nameRect(l));
  const tooWide = lanes.find((_, l) => nameRects[l]!.x2 > STORY_WIDTH);
  if (tooWide) return { problems: [{ code: "name-too-wide", subject: tooWide.name }] };

  const place = (row: readonly number[]): StoryBox[] =>
    steps.map((s, i) => {
      const [w, y] = [widths[col[i]!]!, row[i]! * PITCH + BOX_TOP];
      const { lines } = wrapName(s.name, textPx, w - 2 * BOX_PAD);
      const base = y + BOX_H / 2 + 0.35 * textPx - ((lines.length - 1) * LINE_H) / 2;
      return { name: s.name, lane: lane[i]!, col: col[i]!, x: colX[col[i]!]!, y, w, h: BOX_H, lines: lines.map((text, k) => ({ text, y: base + k * LINE_H })) };
    });
  const tries = rowChoices(col, lane, laneRow, laneRows, edges)
    .slice(0, CHOICES)
    .map((row) => {
      const boxes = place(row);
      const badges = boxes.map((b) => ({ cost: CLASH, x1: b.x - STORY_BADGE_R - 1, x2: b.x + STORY_BADGE_R + 1, y1: b.y - STORY_BADGE_R - 1, y2: b.y }));
      return { boxes, ...route(edges, boxes, [...nameRects, ...badges], tracks, levels) };
    });
  const { boxes, routed } = tries.reduce((a, b) => (b.cost < a.cost ? b : a));
  // The last lane grows to hold the lines that run under its boxes.
  const last = lanes.at(-1)!;
  last.h = Math.max(last.h, Math.max(...routed.flatMap((r) => r.ys)) + 2.5 - last.y);
  const lines = edges.map((e, i) => corners(routed[i]!, tracks, boxes[e.from]!.x + boxes[e.from]!.w, boxes[e.to]!.x - HEAD_L));
  clearNames(lanes, lines, colX);

  return {
    width: STORY_WIDTH,
    height: last.y + last.h,
    textPx,
    boxes,
    lanes,
    edges: edges.map((e, i) => {
      const [a, b] = [boxes[e.from]!, boxes[e.to]!];
      const [tip, y] = [b.x - 1, b.y + b.h / 2];
      return {
        from: a.name,
        to: b.name,
        d: roundedPath(lines[i]!),
        head: `M${tip - HEAD_L} ${y - 4}L${tip} ${y}L${tip - HEAD_L} ${y + 4}z`,
      };
    }),
  };
}
