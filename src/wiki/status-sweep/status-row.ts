/**
 * One Status tab row as `GET /api/wiki/status` returns it (mimir plan
 * `muninn-wiki-status-loop`, PR 3): the swept facts summary, the current half,
 * the verdicts (`verdicts.ts`), the Copy Jira comment text and the list order.
 * Pure; the route reads the files and calls {@link statusRow}.
 */

import type { StatusSweepState } from "./state.ts";
import { DONE_STATUSES, OWN_SOURCES, planVerdicts, prCountsFor, shortPrId, type CurrentHalf, type Verdict, type VerdictContext } from "./verdicts.ts";

export interface StatusPr {
  /** `owner/repo#n`. */
  id: string;
  url: string | null;
  /** The PR's title; `prCountsFor` reads it for which own key it counts for. */
  title: string | null;
  state: string;
  mergedDay: string | null;
  /** The first published release that holds it. */
  release: string | null;
  /** The day that release was published. */
  releaseDay: string | null;
  /** true/false for a merged PR in a repo with releases; null unknown or not applicable. */
  inProd: boolean | null;
  /** The wiki lists the repo as publishing no release: a merged PR there is finished, and `inProd` stays null. */
  noProd: boolean;
}

export interface StatusJira {
  key: string;
  status: string;
  changedDay: string | null;
  /** An own key to muninn (`owns`/`strong`). */
  own: boolean;
}

export interface StatusRow {
  relPath: string;
  title: string;
  planStatus: string | null;
  statusDate: string | null;
  /** sha256 of the whole file as read: the base hash a write from this row sends. Null when unreadable. */
  fileHash: string | null;
  swept: boolean;
  verdicts: Verdict[];
  unknown: Verdict[];
  /** PRs (`owner/repo#n`) whose lookup failed in the sweep: the row is not checked against them. */
  notChecked: string[];
  /** PRs the sweep read whose release lookup failed: whether they are in prod is not known. */
  releaseUnknown: string[];
  pageChanged: boolean;
  noteChanged: boolean;
  prs: StatusPr[];
  /** Empty on a wiki with no Jira project. */
  jira: StatusJira[];
  /** The Copy Jira comment text, or null when no own key has a PR merged since it last changed. */
  jiraComment: string | null;
}

export interface StatusRunFailure {
  /** Its start as `sweptAt` is written (UTC, "YYYY-MM-DD HH:MM"), so the two compare. */
  startedAt: string;
  error: string;
  /** The machine slept through it. */
  slept: boolean;
}

export interface StatusListBody {
  wiki: string;
  jiraOn: boolean;
  prodClaimOn: boolean;
  lineBehindOn: boolean;
  /** `meta.checkedAt` of the stored sweep ("YYYY-MM-DD HH:MM"), or null when there is none. */
  sweptAt: string | null;
  /** The newest finished run, when it failed: the rows are then from an older one. */
  lastFailure?: StatusRunFailure;
  rows: StatusRow[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const day = (v: unknown): string | null => {
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};

/** The swept PRs, as the row shows them. */
export function sweptPrs(swept: unknown): StatusPr[] {
  if (!isObj(swept) || !Array.isArray(swept.prs)) return [];
  return swept.prs.filter(isObj).flatMap((p) => {
    if (!str(p.repo) || (typeof p.number !== "number" && typeof p.number !== "string")) return [];
    const first = isObj(p.firstProd) ? str(p.firstProd.tag) : null;
    const firstDay = isObj(p.firstProd) && first ? day(p.firstProd.publishedAt) : null;
    return [{
      id: `${p.repo}#${p.number}`,
      url: str(p.url),
      title: str(p.title),
      state: str(p.state) ?? "?",
      mergedDay: day(p.mergedAt),
      release: first,
      releaseDay: firstDay,
      inProd: typeof p.inProd === "boolean" ? p.inProd : null,
      noProd: p.noProd === true,
    }];
  });
}

/** The swept Jira rows that are own or fallback keys (a plain mention is noise on the row). */
export function sweptJira(swept: unknown): StatusJira[] {
  if (!isObj(swept) || !Array.isArray(swept.jira)) return [];
  return swept.jira.filter(isObj).flatMap((r) => {
    const key = str(r.key);
    const source = str(r.source) ?? "";
    if (!key || !(OWN_SOURCES.has(source) || source === "fallback")) return [];
    return [{ key, status: str(r.status) ?? "?", changedDay: day(r.updated), own: OWN_SOURCES.has(source) }];
  });
}

/** `2026-12-03` as `03.12.2026`. */
const norDay = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

function releaseWords(p: StatusPr): string {
  if (p.inProd === true) return p.release ? `i release ${p.release}` : "i en publisert release";
  if (p.inProd === false) return "ikke i en publisert release ennå";
  return "release ukjent";
}

/**
 * The Copy Jira comment (a fixed template, no model): the plan's title, then
 * per own key that has PRs merged after it last changed (counted by
 * `prCountsFor`; one that only might count is left out), those PRs with their
 * merge day and whether a release holds them. Norwegian, as the Jira it is
 * pasted into. Null when no own key has such a PR.
 */
export function jiraCommentText(title: string, prs: readonly StatusPr[], jira: readonly StatusJira[]): string | null {
  const merged = prs.filter((p) => p.state === "MERGED" && p.mergedDay);
  const blocks: string[] = [];
  const ownCount = jira.filter((k) => k.own).length;
  for (const k of jira) {
    if (!k.own || !k.changedDay || DONE_STATUSES.has(k.status)) continue;
    const since = merged.filter((p) => p.mergedDay! > k.changedDay! && prCountsFor(p.title, k.key, ownCount) === "yes").sort((a, b) => a.mergedDay!.localeCompare(b.mergedDay!));
    if (!since.length) continue;
    const lines = since.map((p) => `- ${shortPrId(p.id).replace("#", " #")}, merget ${norDay(p.mergedDay!)}, ${releaseWords(p)}`);
    blocks.push(`${k.key}: merget siden saken sist ble endret (${norDay(k.changedDay)}):\n${lines.join("\n")}`);
  }
  return blocks.length ? `${title}\n\n${blocks.join("\n\n")}` : null;
}

/** The newest finished run's failure, or undefined when it did not fail. An `aborted` attempt, which a run in
 *  flight is too, says nothing about the rows and is skipped; the Sync tab reports it. */
export function lastFailureOf(state: StatusSweepState | null): StatusRunFailure | undefined {
  const a = state?.attempts.find((x) => x.outcome !== "aborted");
  if (a?.outcome !== "failed") return undefined;
  return { startedAt: new Date(a.startedAt).toISOString().slice(0, 16).replace("T", " "), error: a.error ?? "no message", slept: a.slept === true };
}

/** One row from the page's index entry, its current half and its swept row (null: not swept). */
export function statusRow(
  page: { relPath: string; title: string },
  cur: CurrentHalf & { fileHash: string | null },
  swept: unknown,
  ctx: VerdictContext,
): StatusRow {
  const v = planVerdicts(swept, cur, ctx);
  const prs = v.swept ? sweptPrs(swept) : [];
  const jira = v.swept && ctx.jiraOn ? sweptJira(swept) : [];
  return {
    relPath: page.relPath,
    title: page.title,
    planStatus: cur.planStatus,
    statusDate: cur.statusDate,
    fileHash: cur.fileHash,
    ...v,
    prs,
    jira,
    jiraComment: ctx.jiraOn ? jiraCommentText(page.title, prs, jira) : null,
  };
}

/** The list order: rows with a verdict first, then the other swept rows, then «not swept yet»; by title within each. */
export function sortStatusRows(rows: readonly StatusRow[]): StatusRow[] {
  const rank = (r: StatusRow) => (!r.swept ? 2 : r.verdicts.length ? 0 : 1);
  return [...rows].sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title) || a.relPath.localeCompare(b.relPath));
}

/** The stored sweep's row for `relPath`, or null. A page the run listed as missing has none. */
export function sweptRowFor(result: unknown, relPath: string): Obj | null {
  if (!isObj(result) || !Array.isArray(result.report)) return null;
  const want = relPath.replace(/^\.?\//, "");
  return (result.report.find((r) => isObj(r) && str(r.page)?.replace(/^\.?\//, "") === want) as Obj | undefined) ?? null;
}

/** `meta.checkedAt` of a stored sweep, or null. */
export function sweptAtOf(result: unknown): string | null {
  return isObj(result) && isObj(result.meta) ? str(result.meta.checkedAt) : null;
}

/** `meta.jiraSnapshot` of a stored sweep (the newest Jira update the sweep read; "none" when it found none), or null. */
export function jiraSnapshotOf(result: unknown): string | null {
  return isObj(result) && isObj(result.meta) ? str(result.meta.jiraSnapshot) : null;
}
