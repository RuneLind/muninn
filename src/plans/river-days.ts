/**
 * Which days somebody worked on a plan's page, read from the wiki's git history
 * for the river picture (`river.ts`).
 *
 * One `git log` over `plans/`, newest first, so a rename is met before the
 * commits that were made under the old name: they are carried to the page that
 * is there now. A page is keyed on its SLUG, the file name without its ending,
 * as a card on the board is. That makes `x.md` → `x.mdx` the same page also when
 * the text changed so much that git calls it a delete and an add.
 *
 * Kept in memory for the wiki's HEAD commit: the page is asked for far more
 * often than the wiki gets a commit.
 */

import { runWikiGit } from "../wiki/git-dates.ts";
import { todayOslo } from "../utils/date-hash.ts";
import { PLANS_DIR } from "./constants.ts";
import { dayNumber } from "./river-types.ts";

/** A commit changed a page when it added and deleted this many lines or more. A
 *  status flip or a pull request number on a line is fewer. */
export const WORK_MIN_LINES = 5;
/** A commit that changed more pages than this is a pass over the wiki, not work
 *  on one plan, and counts for none of them. */
export const WORK_MAX_PAGES = 3;
/** The most lines one commit gives a page, so that a first draft or a pasted
 *  table does not make every other day look empty. */
export const WORK_COMMIT_CAP = 200;

/** The same errand on this many pages in one day, a commit for each, is a pass over
 *  the wiki too. */
export const SWEEP_PAGES = 4;

/** What a commit's subject may name its errand with: all of it, or either side of
 *  the first colon («<plan>: <errand>», «<errand>: <plan>»). One word is the name of
 *  a repo or of a kind of change, and says nothing about the errand. A tag in front
 *  (`[sync] 1 file(s) …`) is a program that carries other work home. */
function errands(subject: string): string[] {
  if (subject.startsWith("[")) return [];
  const s = subject.toLowerCase().replace(/\s+/g, " ").trim(), i = s.indexOf(": ");
  return (i < 0 ? [s] : [s.slice(0, i), s.slice(i + 2)]).filter((e) => e.includes(" "));
}

export interface PageDays {
  /** The first day the page was seen in a commit of any size. */
  first: number;
  /** Day → lines, from the commits that count as work. */
  lines: Map<number, number>;
}

/** Slug → its days. */
export type PlanDays = Map<string, PageDays>;

export interface PlanDaysResult {
  known: boolean;
  /** Why not, in plain words. */
  reason: string | null;
  days: PlanDays;
}

export function planDaysNotKnown(reason: string): PlanDaysResult {
  return { known: false, reason, days: new Map() };
}

/** The slug of a plan page, or null: only a page directly in `plans/`, and not
 *  the index. */
function slugOf(path: string): string | null {
  const m = /^plans\/([^/]+)\.mdx?$/i.exec(path);
  return m && m[1]!.toLowerCase() !== "index" ? m[1]! : null;
}

interface FileChange {
  path: string;
  /** Only for a rename. */
  from: string | null;
  lines: number;
}

/** The arguments {@link parsePlanLog} reads the output of. */
export function planLogArgs(head: string): string[] {
  return ["log", head, "-M", "--numstat", "-z", "--relative", "--format=%at %s", "--", PLANS_DIR];
}

/**
 * With `-z` everything ends in a NUL: a commit is `<%at> <%s>`, a file is
 * `<added>\t<deleted>\t<path>`, and a rename is `<added>\t<deleted>\t` followed by
 * the old and the new path. The first file of a commit has a line break in front.
 * A commit has a space after its first number and a file a tab.
 */
export function parsePlanLog(stdout: string): PlanDays {
  const pages: PlanDays = new Map();
  /** Path at this point in the walk → the slug that has its history now, or null
   *  for a former page whose name was free when another page was renamed to it. */
  const heirs = new Map<string, string | null>();
  /** The commits that count as work, and the pages each errand was run on that day. */
  const work: Array<{ day: number; errands: string[]; pages: Array<[string, number]> }> = [];
  const runs = new Map<string, Set<string>>();

  const flush = (at: number, subject: string, files: FileChange[]) => {
    const day = dayNumber(todayOslo(at * 1000));
    if (day === null) return;
    const changed = new Map<string, number>();
    for (const f of files) {
      const own = slugOf(f.path);
      const slug = heirs.has(f.path) ? heirs.get(f.path)! : own;
      // A page without an heir still counts as a page this commit changed.
      const key = slug ?? (own === null ? null : `\0${f.path}`);
      if (key !== null) changed.set(key, (changed.get(key) ?? 0) + f.lines);
    }
    for (const slug of changed.keys()) {
      if (slug.startsWith("\0")) continue;
      const page = pages.get(slug);
      if (!page) pages.set(slug, { first: day, lines: new Map() });
      else page.first = Math.min(page.first, day);
    }
    const worked = [...changed].filter(([, n]) => n >= WORK_MIN_LINES);
    if (worked.length <= WORK_MAX_PAGES) {
      const named = errands(subject).map((e) => `${day} ${e}`);
      work.push({ day, errands: named, pages: worked });
      for (const e of named) {
        if (!runs.has(e)) runs.set(e, new Set());
        for (const [slug] of worked) runs.get(e)!.add(slug);
      }
    }
    // Read every heir before one is set: two pages may swap names in one commit.
    const renames = files
      .filter((f) => f.from !== null)
      .map((f) => ({ ...f, heir: heirs.has(f.path) ? heirs.get(f.path)! : slugOf(f.path) }));
    for (const r of renames) heirs.set(r.path, null);
    for (const r of renames) heirs.set(r.from!, r.heir);
  };

  let at: number | null = null, subject = "";
  let files: FileChange[] = [];
  const parts = stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!.replace(/^\n/, "");
    const head = /^(\d+) ([\s\S]*)$/.exec(part);
    if (head) {
      if (at !== null) flush(at, subject, files);
      at = Number(head[1]);
      subject = head[2]!;
      files = [];
      continue;
    }
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(part);
    if (!m) continue;
    const lines = (Number(m[1]) || 0) + (Number(m[2]) || 0); // `-` is a binary file
    if (m[3] !== "") files.push({ path: m[3]!, from: null, lines });
    else {
      files.push({ path: parts[i + 2] ?? "", from: parts[i + 1] ?? "", lines });
      i += 2;
    }
  }
  if (at !== null) flush(at, subject, files);
  for (const w of work) {
    if (w.errands.some((e) => runs.get(e)!.size >= SWEEP_PAGES)) continue;
    for (const [slug, lines] of w.pages) {
      const page = pages.get(slug); // none for a page without an heir
      page?.lines.set(w.day, (page.lines.get(w.day) ?? 0) + Math.min(lines, WORK_COMMIT_CAP));
    }
  }
  return pages;
}

type Git = typeof runWikiGit;

const kept = new Map<string, { head: string; result: PlanDaysResult }>();
const running = new Map<string, Promise<PlanDaysResult>>();

/** Never rejects: history that cannot be read is a state the picture can show. */
export function readPlanDays(root: string, git: Git = runWikiGit): Promise<PlanDaysResult> {
  const already = running.get(root);
  if (already) return already;
  const run = read(root, git)
    .catch((err) => planDaysNotKnown(`The wiki's history could not be read: ${err instanceof Error ? err.message : String(err)}.`))
    .finally(() => running.delete(root));
  running.set(root, run);
  return run;
}

async function read(root: string, git: Git): Promise<PlanDaysResult> {
  const head = (await git(root, ["rev-parse", "HEAD"]))?.trim();
  if (!head) return planDaysNotKnown("Git could not say which commit the wiki is on, so its history was not read.");
  const last = kept.get(root);
  if (last?.head === head) return last.result;
  // The commit by its name, not `HEAD`: a commit that lands in between would be
  // kept under the wrong key.
  const log = await git(root, planLogArgs(head));
  if (log === null) return planDaysNotKnown("Git did not give the wiki's history. It may have taken too long.");
  const result: PlanDaysResult = { known: true, reason: null, days: parsePlanLog(log) };
  kept.set(root, { head, result });
  return result;
}
