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
 * impossible, a number badge costs more than any detour, a lane name less, then
 * crossings, bends and length. Two lines with no common end never run on top of
 * each other, which would show an edge no case has: a story where they would is
 * tried again in smaller text, then in narrower columns with more tracks
 * between them, and refused when no try finds every line a way.
 */

import { printedLength, roundedPath, textWidthPx } from "./system-map-view.ts";

export interface StoryStep {
  name: string;
  who: string;
}
export interface StoryCase {
  name: string;
  path: readonly string[];
}

interface StoryBox {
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
interface StoryLane {
  name: string;
  y: number;
  h: number;
  /** Where the name starts, and its baseline. */
  textX: number;
  textY: number;
}
interface StoryEdge {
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
    | "step-too-wide"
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
/** What that leaves for the columns and the gaps between them. */
const COLUMNS_W = STORY_WIDTH - 2 * PAD_X;
/** The width every column has, and the least a short name keeps, when the room allows. */
const BOX_W = 112;
const BOX_LEAST = 40;
const BOX_H = 30;
const BOX_PAD = 3;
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
/** The gap of the last try, which holds {@link TRACKS_MAX} tracks. */
const GAP_WIDE = 36;
const HEAD_L = 7;
/** A track's least distance from the box it leaves and the one it enters. */
const TRACK_L = 6;
const TRACK_R = HEAD_L + 5;
const TRACK_STEP = 4.5;
/** Three let two lines swap rows in one gap, five let more; past that none were of use. */
const TRACKS_MAX = 5;
/** Heights of the runs across in the corridor under a row, from the row's top. */
const CORRIDOR = [54.5, 59.5, 64.5, 69.5, 74.5];

/** Costs in px of line. An unrelated line in the same place: such a story is not drawn. */
const OVERLAP = 1e6;
const BADGE = 5000;
/** A line through a lane's name: less, since {@link clearNames} can move the name. */
const NAME = 400;
const CROSS = 60;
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

/** The narrowest box that holds a step's name. */
const boxNeed = (name: string, px: number): number => Math.ceil(wrapName(name, px).w) + 2 * BOX_PAD;

/** Column widths at a font size, as equal as the names and a gap of `aim`
 *  between columns allow, and the gap they leave. */
function columnWidths(steps: readonly StoryStep[], col: readonly number[], cols: number, px: number, aim: number): { widths: number[]; gap: number } {
  const need = Array<number>(cols).fill(0);
  steps.forEach((s, i) => (need[col[i]!] = Math.max(need[col[i]!]!, boxNeed(s.name, px))));
  for (let least = BOX_W; ; least--) {
    const widths = need.map((w) => Math.max(w, least));
    const free = COLUMNS_W - widths.reduce((a, b) => a + b, 0);
    // One column has no gap to hold lines, but its box must fit too.
    const gap = cols > 1 ? free / (cols - 1) : free < 0 ? 0 : GAP;
    if (gap >= aim || least === BOX_LEAST) return { widths, gap };
  }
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
    .map((row) => ({ row, g: guess(row) }))
    .sort((a, b) => a.g - b.g)
    .map((c) => c.row);
}

/** Most row choices routed, and the cheapest is drawn: past the first few the guess ranks them low. */
const CHOICES = 6;

interface Routed {
  first: number;
  /** The heights: the start's, one per stretch between tracks, the end's. */
  ys: number[];
}

/**
 * Route every edge over the tracks, shortest first, then again against the
 * others. `cost` sums what the second round found in the way, so it is under
 * {@link OVERLAP} only if no two unrelated lines are in the same place.
 */
function route(edges: readonly Edge[], boxes: readonly StoryBox[], obstacles: readonly Rect[], tracks: readonly Track[], levels: readonly number[], onSolve: () => void): { routed: Routed[]; cost: number } {
  const mid = (b: StoryBox) => b.y + b.h / 2;
  // What a run across costs per stretch and height: its length and what is in its way.
  const stretch = tracks.slice(1).map((t, i) => {
    const [x1, x2] = [tracks[i]!.x, t.x];
    return levels.map((y) => {
      if (boxes.some((b) => b.x < x2 && b.x + b.w > x1 && b.y < y && b.y + b.h > y)) return Infinity;
      return obstacles.reduce((c, o) => (o.x1 < x2 && o.x2 > x1 && o.y1 < y && o.y2 > y ? c + o.cost : c), x2 - x1);
    });
  });
  const span = edges.map((e) => ({
    first: tracks.findIndex((t) => t.gap === boxes[e.from]!.col),
    last: tracks.findLastIndex((t) => t.gap === boxes[e.to]!.col - 1),
  }));
  const routed: (Routed | undefined)[] = edges.map(() => undefined);

  const solve = (n: number): number => {
    onSolve();
    const e = edges[n]!;
    const { first, last } = span[n]!;
    const others = routed.flatMap((r, i) => (r && i !== n ? [{ r, kin: edges[i]!.from === e.from || edges[i]!.to === e.to }] : []));
    /** The cost of turning from height a to b on track t. */
    const turnOn = (t: number): ((a: number, b: number) => number) => {
      const { x, off, gap } = tracks[t]!;
      // Between two equal tracks a line turns early where it leaves and late
      // where it arrives, so in one gap a line in and a line out keep apart.
      const bend = 2 * BEND + off + ((Number(gap === boxes[e.from]!.col) - Number(gap === boxes[e.to]!.col - 1)) * x) / 100;
      const inWay = obstacles.filter((o) => o.x1 < x && o.x2 > x);
      const lines = others.flatMap(({ r, kin }) => {
        const k = t - r.first;
        if (k < 0 || k >= r.ys.length - 1) return [];
        return [{ kin, lo: Math.min(r.ys[k]!, r.ys[k + 1]!), hi: Math.max(r.ys[k]!, r.ys[k + 1]!) }];
      });
      return (a, b) => {
        if (a === b) return lines.reduce((c, l) => (!l.kin && l.lo < a && a < l.hi ? c + CROSS : c), 0);
        const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
        let c = bend + hi - lo;
        for (const o of inWay) if (o.y1 < hi && o.y2 > lo) c += o.cost;
        let shared = 0;
        for (const l of lines) {
          const both = Math.min(hi, l.hi) - Math.max(lo, l.lo);
          if (l.kin) shared = l.lo < l.hi ? Math.max(shared, both) : shared;
          else if (l.lo === l.hi) c += lo < l.lo && l.lo < hi ? CROSS : 0;
          else if (both >= 0) c += OVERLAP;
        }
        return c - shared * (1 - SHARED);
      };
    };
    const [start, end] = [mid(boxes[e.from]!), mid(boxes[e.to]!)];
    /** The cost of running at height l from track t to the next, or into the box. */
    const run = (t: number, l: number): number => {
      if (t === last) return levels[l] === end ? 0 : Infinity;
      const there = others.filter(({ r }) => t >= r.first && t - r.first < r.ys.length - 2 && r.ys[t - r.first + 1] === levels[l]);
      const unrelated = there.filter((o) => !o.kin).length;
      return stretch[t]![l]! + unrelated * OVERLAP - (there.length > unrelated ? (tracks[t + 1]!.x - tracks[t]!.x) * (1 - SHARED) : 0);
    };
    let best = levels.map((y) => ({ c: y === start ? 0 : Infinity, ys: [start] }));
    for (let t = first; t <= last; t++) {
      const turn = turnOn(t);
      best = levels.map((y, l) => {
        const c = run(t, l);
        if (c === Infinity) return { c, ys: [] };
        // Straight on first: a turn costs at least its height, so most need no pricing.
        let from = { c: best[l]!.c + turn(y, y), ys: best[l]!.ys };
        for (const [i, b] of best.entries()) {
          if (b.c + SHARED * Math.abs(levels[i]! - y) >= from.c) continue;
          const total = b.c + turn(levels[i]!, y);
          if (total < from.c) from = { c: total, ys: b.ys };
        }
        return { c: from.c + c, ys: [...from.ys, y] };
      });
    }
    const done = best[levels.indexOf(end)]!;
    routed[n] = { first, ys: done.ys };
    return done.c;
  };

  // One line at a time cannot undo an overlap that two would have to move for,
  // so a routing that keeps one is tried again in the opposite order.
  const byLength = edges.map((_, i) => i).sort((a, b) => span[a]!.last - span[a]!.first - (span[b]!.last - span[b]!.first) || a - b);
  let best = { routed: [] as Routed[], cost: Infinity };
  for (const order of [byLength, [...byLength].reverse()]) {
    routed.fill(undefined);
    order.forEach(solve);
    const cost = order.reduce((sum, n) => sum + solve(n), 0);
    if (cost < best.cost) best = { routed: [...routed] as Routed[], cost };
    if (best.cost < BADGE) break;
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

/** Lay out a story, or say everything that is wrong with it. `onSolve` is
 *  called for each line routed once, which is nearly all of the work. */
export function layoutStory(input: { steps: readonly StoryStep[]; cases: readonly StoryCase[] }, onSolve: () => void = () => {}): StoryLayout | { problems: StoryProblem[] } {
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
  for (const s of steps) for (const w of s.name.split(/\s+/)) if (printedLength(w) > storyWordMax(cols)) bad("long-word", w);
  if (problems.length) return { problems };

  const lanes: StoryLane[] = whos.map((name, l) => ({ name, y: laneRow[l]! * PITCH, h: laneRows[l]! * PITCH - LANE_GAP, textX: PAD_X, textY: laneRow[l]! * PITCH + NAME_BASE }));
  const nameRects = lanes.map((l) => nameRect(l));
  const tooWide = lanes.find((_, l) => nameRects[l]!.x2 > STORY_WIDTH);
  if (tooWide) return { problems: [{ code: "name-too-wide", subject: tooWide.name }] };
  for (const s of steps) if (boxNeed(s.name, STORY_SMALL_PX) > COLUMNS_W) bad("step-too-wide", s.name);
  if (problems.length) return { problems };
  const levels = [
    ...CORRIDOR.map((y) => y - PITCH).filter((y) => y > 2),
    ...Array.from({ length: rows }, (_, r) => [BOX_TOP + BOX_H / 2, ...CORRIDOR.slice(0, r < rows - 1 ? undefined : 1)].map((y) => r * PITCH + y)).flat(),
  ];
  const choices = rowChoices(col, lane, laneRow, laneRows, edges).slice(0, CHOICES);

  // Smaller text when 12 px leaves the names or the lines no room. That narrows
  // only the columns that long names hold wide, so last 12 px again with short
  // names' columns narrowed too.
  for (const [textPx, least, aim] of [[12, GAP, GAP], [STORY_SMALL_PX, GAP_MIN, GAP], [12, GAP, GAP_WIDE]] as const) {
    const { widths, gap } = columnWidths(steps, col, cols, textPx, aim);
    if (gap < least) continue;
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

    let best = { boxes: [] as StoryBox[], routed: [] as Routed[], cost: OVERLAP };
    for (const row of choices) {
      const boxes = steps.map((s, i): StoryBox => {
        const [w, y] = [widths[col[i]!]!, row[i]! * PITCH + BOX_TOP];
        const { lines } = wrapName(s.name, textPx, w - 2 * BOX_PAD);
        const base = y + BOX_H / 2 + 0.35 * textPx - ((lines.length - 1) * LINE_H) / 2;
        return { name: s.name, lane: lane[i]!, col: col[i]!, x: colX[col[i]!]!, y, w, h: BOX_H, lines: lines.map((text, k) => ({ text, y: base + k * LINE_H })) };
      });
      const badges = boxes.map((b) => ({ cost: BADGE, x1: b.x - STORY_BADGE_R - 1, x2: b.x + STORY_BADGE_R + 1, y1: b.y - STORY_BADGE_R - 1, y2: b.y }));
      const next = route(edges, boxes, [...nameRects, ...badges], tracks, levels, onSolve);
      if (next.cost < best.cost) best = { boxes, ...next };
    }
    if (best.cost >= OVERLAP) continue;

    const { boxes, routed } = best;
    const lines = edges.map((e, i) => corners(routed[i]!, tracks, boxes[e.from]!.x + boxes[e.from]!.w, boxes[e.to]!.x - HEAD_L));
    clearNames(lanes, lines, colX);
    return {
      width: STORY_WIDTH,
      height: rows * PITCH - LANE_GAP,
      textPx,
      boxes,
      lanes,
      edges: edges.map((e, i) => {
        const b = boxes[e.to]!;
        const [tip, y] = [b.x - 1, b.y + b.h / 2];
        return { from: boxes[e.from]!.name, to: b.name, d: roundedPath(lines[i]!), head: `M${tip - HEAD_L} ${y - 4}L${tip} ${y}L${tip - HEAD_L} ${y + 4}z` };
      }),
    };
  }
  // Also where the names fit but two lines do not. Shorter names give the lines
  // more room; no story with short names is known to be refused here.
  return { problems: [{ code: "names-too-wide-together", subject: steps.map((s) => s.name).join(", ") }] };
}
