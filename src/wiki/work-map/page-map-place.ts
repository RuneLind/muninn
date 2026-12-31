/**
 * How a night changes the page map (`page-map.ts`). Pure: no file, clock or
 * model. An old line never moves; only its title and its mark may change, and
 * its path when the page itself has moved or is spelled another way.
 */
import { isMetaStem, pageStemOf } from "../core/wiki-filter.ts";
import { coverageKey } from "../index-coverage.ts";
import { stripFrontmatter, type WikiPageMeta } from "../store.ts";
import { byPath, type PageMap, type PageMapLine } from "./page-map.ts";
import { addDays } from "./theme-digest.ts";

/** More lines than this marked on one day: the folder may be broken, and nothing is placed that day. */
export const GONE_A_DAY_MAX = 20;
/** Days a page that is gone keeps its spot. */
const GONE_KEPT_DAYS = 60;
/** The least distance between a new spot and every other. */
export const SPOT_GAP = 0.0165;
const NEIGHBOURS = 8;
const WORDS_MAX = 1100;
const HEADINGS_MAX = 6;

const MAP_FOLDER_RE = /^(?:life\/)?(?:sources|concepts|entities|analyses)\/[^/]+\.mdx?$/;

/** Does this page have a place on the map? The one answer, for the night and for the page that draws it. */
export const isMapPage = (p: Pick<WikiPageMeta, "relPath" | "type" | "culled" | "plan_status">): boolean =>
  MAP_FOLDER_RE.test(p.relPath) && !p.culled && p.type !== "plan" && p.plan_status === undefined && !isMetaStem(pageStemOf(p.relPath));

const plain = (t: string): string =>
  t
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|`|<[^>]+>/g, "")
    .replace(/(^|[\s(«"])[*_]([^*_\n]+?)[*_](?=$|[\s).,;:»"])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();

const toFirstStop = (text: string): string | undefined => /^.{40,420}?[.!?](?=\s|$)/.exec(text)?.[0];

/** The first sentence of the first paragraph with 40 letters after its links; a paragraph is read to 4,000. */
export function firstSentence(body: string, sentenceOf = toFirstStop): string {
  for (const raw of body.split(/\n{2,}/)) {
    const para = raw.trim();
    if (!para || /^[#<|>!`-]/.test(para)) continue;
    const s = plain(para.slice(0, 4000));
    const at = s.slice(0, 320).lastIndexOf("http");
    const rest = at < 0 ? s : s.slice(at).replace(/^\S+\s*/, "");
    if (rest.length >= 40) return (sentenceOf(rest) ?? rest.slice(0, 300)).trim();
  }
  return "";
}

/** The words a page is placed by: title, tags, first sentence and headings. The drawing was made from the same. */
export function mapWords(page: { title: string; tags: readonly string[] }, content: string): string {
  const body = stripFrontmatter(content);
  const heads: string[] = [];
  for (const m of body.matchAll(/^## (.+)$/gm)) if (heads.push(plain(m[1]!)) === HEADINGS_MAX) break;
  return `${page.title}. ${page.tags.join(", ").replace(/-/g, " ")}. ${firstSentence(body)} ${heads.join(". ")}`.slice(0, WORDS_MAX);
}

/** A page as it is in the wiki today. */
export interface MapPage {
  path: string;
  title: string;
  /** The day it was written. */
  day: string;
}

export interface ComeAndGone {
  map: PageMap;
  /** Pages with no line, for `placePages`. */
  fresh: MapPage[];
  /** Lines with today's mark. */
  goneToday: number;
  /** Too many of them: place nothing today. */
  held: boolean;
}

/** How many letters two texts have in common at their end. */
function commonEnd(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a.at(-1 - n) === b.at(-1 - n)) n++;
  return n;
}

const titleKey = (t: string) => t.normalize("NFC").trim().toLowerCase();

/** The lines after today's look at the wiki, and the pages that have none. Paths are kept in NFC, since a machine may list «å» in either form. */
export function comeAndGone(map: PageMap, pages: readonly MapPage[], today: string): ComeAndGone {
  const waiting = new Map([...pages].sort(byPath).map((p) => [coverageKey(p.path), { ...p, path: p.path.normalize("NFC") }]));
  const lines: PageMapLine[] = [];
  let left: PageMapLine[] = [];
  for (const { gone, ...line } of [...map.pages].sort(byPath)) {
    const page = waiting.get(coverageKey(line.path));
    if (page) lines.push({ ...line, path: page.path, title: page.title });
    else left.push({ ...line, ...(gone ? { gone } : {}) });
    waiting.delete(coverageKey(line.path));
  }
  // A page that moved takes its line along: one that went missing tonight before one marked
  // earlier, then the longest common end of the path. The same file name is always the longest: its «/» counts.
  const titled = Map.groupBy(waiting.values(), (p) => titleKey(p.title));
  const bare = (p: { path: string }) => coverageKey(p.path).replace(/\.mdx?$/, "");
  const pairs = left
    .flatMap((line) => (titled.get(titleKey(line.title)) ?? []).map((page) => ({ line, page, marked: line.gone ? 1 : 0, end: commonEnd(bare(page), bare(line)) })))
    .sort((a, b) => a.marked - b.marked || b.end - a.end);
  const taken = new Set<PageMapLine>();
  for (const { line, page } of pairs) {
    if (taken.has(line) || !waiting.delete(coverageKey(page.path))) continue;
    taken.add(line);
    const { gone: _back, ...kept } = line;
    lines.push({ ...kept, path: page.path, title: page.title });
  }
  left = left.filter((line) => !taken.has(line));
  for (const line of left) {
    const gone = line.gone ?? today;
    if (addDays(gone, GONE_KEPT_DAYS) >= today) lines.push({ ...line, gone });
  }
  const goneToday = lines.filter((l) => l.gone === today).length;
  return { map: { ...map, pages: lines.sort(byPath) }, fresh: [...waiting.values()], goneToday, held: goneToday > GONE_A_DAY_MAX };
}

/** The heaviest key; the first of two equal ones. */
function heaviest(rows: readonly { key: string; w: number }[]): string {
  const sum = new Map<string, number>();
  for (const { key, w } of rows) sum.set(key, (sum.get(key) ?? 0) + w);
  return [...sum].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

const round = (v: number) => Math.round(v * 10_000) / 10_000;

/**
 * The nearest free spot to `x`, `y`, looked for outwards in a spiral; null when
 * there is none. One taken spot hides fewer than 20 steps of the spiral (measured), so 40 for each is far enough.
 */
function freeSpot(x: number, y: number, taken: readonly (readonly [number, number])[]): [number, number] | null {
  for (let k = 0; k < 40 * (taken.length + 1); k++) {
    const r = 0.0045 * Math.sqrt(k);
    const at: [number, number] = [round(x + r * Math.cos(k * 2.39996)), round(y + r * Math.sin(k * 2.39996))];
    if (at.every(Number.isFinite) && taken.every((t) => Math.hypot(t[0] - at[0], t[1] - at[1]) >= SPOT_GAP)) return at;
  }
  return null;
}

/**
 * Give each fresh page an area, a place and a spot by the eight pages most like
 * it, in words and in links. `vectors` and `links` are by `coverageKey`. A page
 * with no vector is left out, on both sides: links alone are too weak a guide.
 * So is one that no spot is found for.
 */
export function placePages(
  map: PageMap,
  fresh: readonly MapPage[],
  vectors: ReadonlyMap<string, readonly number[]>,
  links: ReadonlyMap<string, readonly string[]>,
): { map: PageMap; placed: PageMapLine[] } {
  const old = map.pages.filter((l) => vectors.has(coverageKey(l.path))).sort(byPath);
  const come = fresh.filter((p) => vectors.has(coverageKey(p.path))).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : byPath(a, b)));
  if (!old.length || !come.length) return { map, placed: [] };

  const size = vectors.get(coverageKey(old[0]!.path))!.length;
  const mean = new Float64Array(size);
  /** How many old pages link to a page, itself included. */
  const linked = new Map<string, number>();
  const targets = (key: string) => new Set([key, ...(links.get(key) ?? []).filter((t) => vectors.has(t))]);
  for (const line of old) {
    const key = coverageKey(line.path);
    vectors.get(key)!.forEach((v, i) => (mean[i]! += v / old.length));
    for (const t of targets(key)) linked.set(t, (linked.get(t) ?? 0) + 1);
  }
  const likenessOf = (path: string) => {
    const key = coverageKey(path);
    const words = Float64Array.from(vectors.get(key)!, (v, i) => v - mean[i]!);
    const wordsLength = Math.max(1e-9, Math.hypot(...words));
    const weights = [...targets(key)].flatMap((t): [string, number][] => (linked.has(t) ? [[t, Math.log(old.length / linked.get(t)!)]] : []));
    const linksLength = Math.max(1e-9, Math.hypot(...weights.map(([, w]) => w)));
    return { words: words.map((v) => v / wordsLength), links: new Map(weights.map(([t, w]) => [t, w / linksLength])) };
  };
  type Likeness = ReturnType<typeof likenessOf>;
  const likeness = (a: Likeness, b: Likeness) => {
    let s = 0;
    for (let i = 0; i < size; i++) s += a.words[i]! * b.words[i]!;
    for (const [t, w] of a.links) s += w * (b.links.get(t) ?? 0);
    return s;
  };

  const standing = old.map((line) => ({ line, like: likenessOf(line.path) }));
  const taken = map.pages.map((l) => l.at);
  const placed: PageMapLine[] = [];
  for (const page of come) {
    const like = likenessOf(page.path);
    const near = standing
      .map(({ line, like: other }) => ({ line, s: likeness(like, other) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, NEIGHBOURS)
      .map(({ line, s }) => ({ line, w: Math.max(s, 0) ** 4 + 1e-9 }));
    const area = heaviest(near.map(({ line, w }) => ({ key: line.area, w })));
    const there = near.filter(({ line }) => line.area === area);
    const sum = there.reduce((s, { w }) => s + w, 0);
    const mid = (i: 0 | 1) => there.reduce((s, { line, w }) => s + line.at[i] * w, 0) / sum;
    const at = freeSpot(mid(0), mid(1), taken);
    if (!at) continue;
    const line: PageMapLine = {
      path: page.path,
      title: page.title,
      at,
      area,
      place: heaviest(there.map(({ line: l, w }) => ({ key: l.place, w }))),
      day: page.day,
    };
    placed.push(line);
    taken.push(line.at);
    standing.push({ line, like });
  }
  return { map: { ...map, pages: [...map.pages, ...placed].sort(byPath) }, placed };
}
