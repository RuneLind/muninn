/**
 * What changed on a changed page (plan muninn-wiki-drift-check, slice R, D37):
 * the STALE tab's «What changed on this page» box. Its commits in the window,
 * each with its date and subject, then the net line diff from the window
 * start to now, from R1's {@link pageNetChange} texts. Bounded everywhere: one
 * `git log` (5 s, `commitLogSince`) kept per index, a net-change read cached
 * on the index by the report, at most {@link CHANGE_DIFF_SIDE_MAX} lines a side.
 * A failure drops the diff to a note; it never fails the report.
 */
import { METADATA_ONLY_FRONTMATTER_KEYS } from "./git-dates.ts";
import { splitFrontmatter } from "./page-text.ts";
import { CHANGED_WINDOW_MS, pageNetChange, staleNow } from "./stale.ts";
import { COMMIT_SUBJECTS_TIMEOUT_MS, commitLogSince } from "./stale-confirm.ts";
import type { WikiIndex, WikiPageMeta } from "./store.ts";

/** Commits listed; the rest are counted. */
export const CHANGE_COMMITS_MAX = 10;
/** Lines shown on each side of the net diff; the rest are counted. */
export const CHANGE_DIFF_SIDE_MAX = 12;
/** A diff line longer than this is cut, with `…`. */
export const CHANGE_LINE_CAP = 160;

export interface StaleChangeDiff {
  removed: string[];
  added: string[];
  /** Changed lines left out past {@link CHANGE_DIFF_SIDE_MAX}, both sides. */
  more: number;
}

export interface StaleChange {
  /** Newest first. */
  commits: { ms: number; subject: string }[];
  /** Commits in the window past {@link CHANGE_COMMITS_MAX}. */
  moreCommits?: number;
  /** The commit log could not be read. */
  commitsUnavailable?: true;
  diff: StaleChangeDiff | null;
  /** Why there is no diff. */
  note?: "uncommitted edits" | "new page" | "diff unavailable";
}

const METADATA_LINE = new RegExp(`^(?:${METADATA_ONLY_FRONTMATTER_KEYS.join("|")}):`);

/** `text` with its mechanical frontmatter lines dropped, as lines. */
function contentLines(text: string): string[] {
  const t = text.replace(/\r\n/g, "\n");
  const { frontmatter, body } = splitFrontmatter(t);
  const fm = frontmatter === null ? [] : ["---", ...frontmatter.split("\n").filter((l) => !METADATA_LINE.test(l)), "---"];
  return [...fm, ...body.replace(/\n+$/, "").split("\n")];
}

const cut = (l: string) => (l.length > CHANGE_LINE_CAP ? l.slice(0, CHANGE_LINE_CAP - 1) + "…" : l);

/**
 * The net line diff `fromText` → `toText`: the lines removed and added, the
 * `METADATA_ONLY_FRONTMATTER_KEYS` lines and blank lines left out, each side
 * cut to {@link CHANGE_DIFF_SIDE_MAX} lines of at most {@link CHANGE_LINE_CAP}
 * chars. Pure.
 */
export function netDiff(fromText: string, toText: string): StaleChangeDiff {
  const a = contentLines(fromText);
  const b = contentLines(toText);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  let { removed, added } = myersDiff(midA, midB) ?? { removed: midA, added: midB };
  removed = removed.filter((l) => l.trim());
  added = added.filter((l) => l.trim());
  const more = Math.max(0, removed.length - CHANGE_DIFF_SIDE_MAX) + Math.max(0, added.length - CHANGE_DIFF_SIDE_MAX);
  return { removed: removed.slice(0, CHANGE_DIFF_SIDE_MAX).map(cut), added: added.slice(0, CHANGE_DIFF_SIDE_MAX).map(cut), more };
}

/**
 * Myers' O((N+M)·D) line diff: the lines of `a` not kept and the lines of
 * `b` not kept, in order. Null past {@link MYERS_D_MAX} edits, where the
 * caller shows both sides whole. Linear in the page for a small edit, where
 * an LCS table of a 2,000-line page is 4M cells (measured: the kode-wiki
 * fnr plan's frontmatter showed whole on both sides past the old cap). Round
 * d saves only its 2d+1 diagonals, so the trace is (D+1)² ints at most.
 */
function myersDiff(a: readonly string[], b: readonly string[]): { removed: string[]; added: string[] } | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MYERS_D_MAX);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  // trace[d][k + d] = v[k] before round d, for k in -d..d.
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(off - d, off + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return null;
  // Walk back through the saved frontiers.
  const removed: string[] = [];
  const added: string[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const f = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && f[k - 1 + d]! < f[k + 1 + d]!) ? k + 1 : k - 1;
    const prevX = f[prevK + d]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
    }
    if (x === prevX) added.push(b[--y]!);
    else removed.push(a[--x]!);
  }
  return { removed: removed.reverse(), added: added.reverse() };
}

/** Past this many edits the diff is not aligned: the trace stays under
 *  (D+1)² ints, 16 MB here. The largest real D measured is 1,253 (the
 *  kode-wiki fnr plan, 10.12). */
const MYERS_D_MAX = 2_000;

const LATE = Symbol("late");

/** `p`, or {@link LATE} after `ms`. */
function within<T>(p: Promise<T>, ms: number): Promise<T | typeof LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<typeof LATE>((r) => {
    timer = setTimeout(() => r(LATE), ms);
    (timer as { unref?: () => void }).unref?.();
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** Per index: the built boxes, keyed `relPath\0now`. The report is read again
 *  after every verdict click on the same index, and the `git log` was its
 *  whole cost (measured 17–57 ms a report against 2–4 ms without it); a
 *  rebuild (a write, the TTL) starts it empty. A box whose log or net-change
 *  read failed or ran late is not kept ({@link retryable}), so the next
 *  report tries again. */
const changeCache = new WeakMap<WikiIndex, Map<string, Promise<StaleChange>>>();
const retryable = new WeakSet<StaleChange>();

/** The «What changed» box for a changed page, as of `asOfMs` (else the index's build time). Cached on the index. */
export function staleChange(index: WikiIndex, page: WikiPageMeta, asOfMs?: number): Promise<StaleChange> {
  const nowMs = staleNow(index, asOfMs);
  let cache = changeCache.get(index);
  if (!cache) changeCache.set(index, (cache = new Map()));
  const key = `${page.relPath}\0${nowMs}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const p = buildChange(index, page, nowMs, asOfMs);
  cache.set(key, p);
  void p.then(
    (c) => {
      if (retryable.has(c)) cache.delete(key);
    },
    () => cache.delete(key),
  );
  return p;
}

async function buildChange(index: WikiIndex, page: WikiPageMeta, nowMs: number, asOfMs: number | undefined): Promise<StaleChange> {
  const sinceMs = nowMs - CHANGED_WINDOW_MS;
  const dirty = page.gitDirty === true;
  const [log, read] = await Promise.all([
    commitLogSince(index.root, page.relPath, sinceMs, nowMs).catch(() => null),
    dirty ? undefined : within(pageNetChange(index, page.relPath, asOfMs), COMMIT_SUBJECTS_TIMEOUT_MS).catch((): typeof LATE => LATE),
  ]);
  const net = read === LATE ? undefined : read;
  const box = buildBox(dirty, log, net);
  if (log === null || read === LATE) retryable.add(box);
  return box;
}

function buildBox(dirty: boolean, log: { ms: number; subject: string }[] | null, net: Awaited<ReturnType<typeof pageNetChange>> | undefined): StaleChange {
  const commits = log ?? [];
  const out: StaleChange = {
    commits: commits.slice(0, CHANGE_COMMITS_MAX),
    ...(commits.length > CHANGE_COMMITS_MAX ? { moreCommits: commits.length - CHANGE_COMMITS_MAX } : {}),
    ...(log === null ? { commitsUnavailable: true as const } : {}),
    diff: null,
  };
  if (dirty) return { ...out, note: "uncommitted edits" };
  if (net?.verdict === "created") return { ...out, note: "new page" };
  if (net?.verdict === "edit" && typeof net.fromText === "string" && typeof net.toText === "string") {
    try {
      return { ...out, diff: netDiff(net.fromText, net.toText) };
    } catch {
      /* the note below */
    }
  }
  return { ...out, note: "diff unavailable" };
}
