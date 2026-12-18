/**
 * The Respond tab's one queue (mimir plan `muninn-wiki-status-loop`, PR 4):
 * the work map's Needs you items and the decision inbox's cards, each scored
 * by `respond-score.ts`, in groups. Pure and import-safe for the reader's bundle;
 * the card's controller hands it what it already fetched (the map, the GitHub
 * check, the inbox, the Status list), so nothing here asks for more (D6).
 *
 * Rules, in order:
 * 1. A Needs you item marked done on the card, and a close card kept open in
 *    the inbox, are left out.
 * 2. A PR state for a Needs you item: its GitHub check entry. An entry with no
 *    state that names its repo (GitHub did not answer) takes the state of the
 *    swept PR with that repo and number on the item's pages. An entry with no
 *    repo stays unknown: the check found no single repo for its `#n`, and the
 *    sweep's list may hold only one of the candidates.
 * 3. Overtaken: exactly what Overview strikes ({@link needStruck}): at least one
 *    entry, the item asks for its PRs, and GitHub says each is merged; a state
 *    from the sweep never overtakes. It leaves the bands for the overtaken
 *    group, with each merge as its fact. A question card is never overtaken.
 * 4. Facts moved: a Needs you item not overtaken with a PR merged by rule 2 (one
 *    it does not ask for, one of several, or one only the sweep reports): the
 *    first such merge, naming the PR. Else any item whose page has the Status
 *    list's «Facts moved» verdict.
 * 5. Effort: the item's own effort, else the effort holding its first page that
 *    one holds; a card's, the effort holding its page.
 * 6. Days waited: a card's, from `inboxBornMs`; a Needs you item has no date.
 * 7. One click: a close card (it is answered: close it); an ask or default card
 *    with a recommendation the viewer has not answered.
 * 8. Waits and due: a Needs you item's own fields, `waits` as the join rewrote
 *    its page markers ({@link needsWithJoinedWaits}); a card has neither.
 * 9. Groups: overtaken; cards in the `default` lane in their own group (the
 *    Take the default button); everything else by its score's band. Each group
 *    sorts by score, then title, then key.
 * 10. What the sweep adds to a Needs you item, in any group, as lines of its
 *     own: per PR that rule 2 reads as merged and whose entry names its repo,
 *     the stored sweep's release state for that PR, from the first Status row
 *     that lists it as merged: in a published release (with the first such
 *     release and its day, where the sweep has them) or in none; a state the
 *     sweep does not have adds nothing. Then the «Close the plan?» verdict of
 *     the first of its pages that has one and whose row still reads a status
 *     the verdict holds for (a write from the Status tab changes the row's
 *     status and keeps its verdicts until the next read; a row with no status
 *     counts), naming the page when the item has several. These move no score
 *     and no group; a card gets neither.
 */

import { inboxBornMs } from "../decision-triage/inbox.ts";
import { normalizeRelPath } from "../rel-path.ts";
import { CLOSABLE_PLAN_STATUSES } from "../status-sweep/open-statuses.ts";
import { needStruck } from "./need-strike.ts";
import { respondScore, DUE_SCORED, type RespondBand, type Score } from "./respond-score.ts";

export interface RespondNeed {
  kind: string;
  title: string;
  pages: readonly string[];
  effort?: string;
  due?: string;
  waits?: string;
}

export type RespondLane = "close" | "ask" | "pass" | "default";

export interface RespondCard {
  relPath: string;
  id: string;
  title: string;
  question: string;
  lane: RespondLane;
  recommendation: string | null;
  viewerAnswered: boolean;
  added: string | null;
  laneSince: string | null;
  questionHash?: string;
}

/** The GitHub check's entry for one PR of one Needs you item (`ChecksNeed`). */
export interface RespondCheck {
  kind: string;
  title: string;
  pr: number;
  state: string | null;
  mergedAt: string | null;
  asksForIt: boolean;
  /** Null (or absent, from an older server) when the check found no single repo. */
  repo?: string | null;
}

/** The parts of a Status list row the queue reads. */
export interface RespondStatusRow {
  relPath: string;
  title: string;
  /** The page's status as the row reads it now; a write from the Status tab changes it before the verdicts are read again. */
  planStatus?: string | null;
  verdicts: readonly { id: string; reason?: string }[];
  prs: readonly { id: string; state: string; mergedDay: string | null; inProd?: boolean | null; release?: string | null; releaseDay?: string | null; noProd?: boolean }[];
}

/** One line the stored sweep adds to a Needs you row (rule 10). */
export interface RespondFact {
  tone: "done" | "info";
  text: string;
}

export interface QueueInput {
  /** The stored map's `needsYou`, in order, with `waits` from the join ({@link needsWithJoinedWaits}). */
  needs: readonly RespondNeed[];
  efforts: readonly { id: string; state: string; pages: readonly { id: string }[] }[];
  /** Needs you keys marked done for this run. */
  done: ReadonlySet<string>;
  /** The check's entries for this map; null when no answer is in hand. */
  checks: readonly RespondCheck[] | null;
  /** Null until the inbox has loaded (or where the wiki has none). */
  cards: readonly RespondCard[] | null;
  /** A card the inbox hides (kept open). */
  hiddenCard?: (c: RespondCard) => boolean;
  /** Null until the Status list has loaded. */
  status: readonly RespondStatusRow[] | null;
  now: number;
  /** Oslo's today, `YYYY-MM-DD`. */
  today: string;
  dueScored?: boolean;
}

export interface RespondItem {
  key: string;
  /** Index into `needs` for a Needs you item. */
  need?: number;
  needKey?: string;
  card?: RespondCard;
  kind: string;
  title: string;
  pages: string[];
  score: Score;
  /** Rule 3's facts; set only in the overtaken group. */
  overtakenBy?: string[];
  /** Rule 10's lines; absent when the sweep adds nothing. */
  sweepFacts?: RespondFact[];
  /** A card's page's «Facts moved» verdict, with its own reason (the PR or Jira change and the day). */
  moved?: string;
}

export interface RespondQueue {
  overtaken: RespondItem[];
  bands: Record<RespondBand, RespondItem[]>;
  defaults: RespondItem[];
}

/** A Needs you item's key: the card's done store and the GitHub check use the same. */
export const needItemKey = (n: { kind: string; title: string }) => `${n.kind}|${n.title}`;
export const cardItemKey = (c: { relPath: string; id: string }) => `${c.relPath}#${c.id}`;

const LANE_KIND: Record<RespondLane, string> = { close: "close?", ask: "ask you", pass: "pass on", default: "take the default" };
const DAY_MS = 86_400_000;
/** The day a fact of this queue names, `DD.MM` off the ISO text: a row's note is written with it too, so one row names one day. */
export const factDay = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : "");
const merged = (n: number, day: string | null) => `#${n} merged${factDay(day) ? " " + factDay(day) : ""}`;

interface Resolved {
  pr: number;
  merged: boolean;
  fact: string;
}

/** Rule 2. */
function resolveChecks(entries: readonly RespondCheck[], rows: readonly RespondStatusRow[]): Resolved[] {
  return entries.map((e) => {
    if (e.state !== null) return { pr: e.pr, merged: e.state === "MERGED", fact: `GitHub: ${merged(e.pr, e.mergedAt)}` };
    const id = e.repo ? `${e.repo}#${e.pr}`.toLowerCase() : null;
    const hit = id === null ? undefined : rows.flatMap((r) => r.prs).find((p) => p.id.toLowerCase() === id);
    return { pr: e.pr, merged: hit?.state === "MERGED", fact: `the sweep: ${merged(e.pr, hit?.mergedDay ?? null)}` };
  });
}

export function buildRespondQueue(input: QueueInput): RespondQueue {
  const rowOf = new Map((input.status ?? []).map((r) => [normalizeRelPath(r.relPath), r]));
  const effortOfPage = new Map<string, string>();
  for (const e of input.efforts) for (const p of e.pages) if (!effortOfPage.has(normalizeRelPath(p.id))) effortOfPage.set(normalizeRelPath(p.id), e.state);
  const effortState = new Map(input.efforts.map((e) => [e.id, e.state]));
  const movedOnPage = (rels: readonly string[]): string | null => {
    for (const rel of rels) {
      const row = rowOf.get(normalizeRelPath(rel));
      if (row?.verdicts.some((v) => v.id === "facts-moved")) return `a merge or Jira change after the status date of ${row.title}`;
    }
    return null;
  };
  const sweptPr = new Map<string, RespondStatusRow["prs"][number]>();
  for (const r of input.status ?? []) for (const p of r.prs) if (p.state === "MERGED" && !sweptPr.has(p.id.toLowerCase())) sweptPr.set(p.id.toLowerCase(), p);
  // Rule 10.
  const sweepFacts = (n: RespondNeed, entries: readonly RespondCheck[], prs: readonly Resolved[]): RespondFact[] => {
    const out: RespondFact[] = [];
    entries.forEach((e, k) => {
      const p = prs[k]!.merged && e.repo ? sweptPr.get(`${e.repo}#${e.pr}`.toLowerCase()) : undefined;
      if (p?.inProd === true) {
        const since = factDay(p.releaseDay ?? null);
        out.push({ tone: "done", text: `In prod: #${e.pr}${since ? " since " + since : ""}${p.release ? ` (release ${p.release})` : ""}` });
      } else if (p?.inProd === false) out.push({ tone: "info", text: `Not in prod: #${e.pr} is in no published release yet` });
      else if (p?.noProd === true) out.push({ tone: "done", text: `Merged${factDay(p.mergedDay) ? " " + factDay(p.mergedDay) : ""}: #${e.pr}, this repo has no release` });
    });
    for (const rel of n.pages) {
      const row = rowOf.get(normalizeRelPath(rel));
      const close = row?.verdicts.find((v) => v.id === "close-plan");
      if (!close || (typeof row!.planStatus === "string" && !CLOSABLE_PLAN_STATUSES.has(row!.planStatus))) continue;
      out.push({ tone: "info", text: `Close the plan?${close.reason ? " " + close.reason : ""}${n.pages.length > 1 ? ` (${row!.title})` : ""}` });
      break;
    }
    return out;
  };
  const score = (o: { due?: string; waits?: string; moved: string | null; effort: string | null; waited: number | null; click: string | null }): Score =>
    respondScore(
      { due: o.due ?? null, today: input.today, waits: o.waits ?? null, factsMoved: o.moved, effortState: o.effort, waitedDays: o.waited, oneClick: o.click },
      input.dueScored ?? DUE_SCORED,
    );

  const overtaken: RespondItem[] = [];
  const rest: RespondItem[] = [];
  const defaults: RespondItem[] = [];
  const seen = new Set<string>();
  input.needs.forEach((n, i) => {
    const key = needItemKey(n);
    // Rule 1; a repeated key is one item, as the done store and the check read it.
    if (input.done.has(key) || seen.has(key)) return;
    seen.add(key);
    const pageRows = n.pages.flatMap((r) => rowOf.get(normalizeRelPath(r)) ?? []);
    const entries = (input.checks ?? []).filter((c) => needItemKey(c) === key);
    const prs = resolveChecks(entries, pageRows);
    const effort = (n.effort !== undefined ? effortState.get(n.effort) : undefined) ?? n.pages.map((r) => effortOfPage.get(normalizeRelPath(r))).find((s) => s !== undefined) ?? null;
    const facts = sweepFacts(n, entries, prs);
    const base = { key: `need:${key}`, need: i, needKey: key, kind: n.kind, title: n.title, pages: [...n.pages], ...(facts.length ? { sweepFacts: facts } : {}) };
    if (needStruck(entries)) {
      overtaken.push({ ...base, overtakenBy: prs.map((p) => p.fact), score: score({ due: n.due, waits: n.waits, moved: null, effort, waited: null, click: null }) });
      return;
    }
    const moved = prs.find((p) => p.merged)?.fact ?? movedOnPage(n.pages);
    rest.push({ ...base, score: score({ due: n.due, waits: n.waits, moved, effort, waited: null, click: null }) });
  });
  for (const c of input.cards ?? []) {
    if (input.hiddenCard?.(c)) continue;
    const waited = Math.floor((input.now - inboxBornMs(c, input.now)) / DAY_MS);
    const click = c.lane === "close" ? "it is answered: close the card" : (c.lane === "ask" || c.lane === "default") && c.recommendation && !c.viewerAnswered ? `the card recommends ${c.recommendation}` : null;
    const item: RespondItem = {
      key: `card:${cardItemKey(c)}`,
      card: c,
      kind: LANE_KIND[c.lane] ?? c.lane,
      title: c.question || c.title,
      pages: [c.relPath],
      score: score({ moved: movedOnPage([c.relPath]), effort: effortOfPage.get(normalizeRelPath(c.relPath)) ?? null, waited, click }),
    };
    const movedRow = rowOf.get(normalizeRelPath(c.relPath));
    const verdict = movedRow?.verdicts.find((v) => v.id === "facts-moved");
    if (verdict) item.moved = `Facts moved on ${movedRow!.title}${verdict.reason ? ": " + verdict.reason : ""}`;
    (c.lane === "default" ? defaults : rest).push(item);
  }
  const order = (a: RespondItem, b: RespondItem) => b.score.total - a.score.total || a.title.localeCompare(b.title) || a.key.localeCompare(b.key);
  const bands: Record<RespondBand, RespondItem[]> = { now: [], week: [], later: [] };
  for (const it of rest.sort(order)) bands[it.score.band].push(it);
  return { overtaken: overtaken.sort(order), bands, defaults: defaults.sort(order) };
}

/**
 * Rule 8's input: the stored items, keyed as stored (the done store and the
 * check read the raw title), with each `waits` taken from the joined map at the
 * same index, so a marker to a page renamed or gone reads as the join left it.
 */
export function needsWithJoinedWaits<N extends { waits?: string }>(raw: readonly N[], joined: readonly { waits?: string }[]): N[] {
  return raw.map((n, i) => {
    const { waits: _stored, ...rest } = n;
    const waits = joined[i]?.waits;
    return (typeof waits === "string" ? { ...rest, waits } : rest) as N;
  });
}

/** The cards «Take the default» sends: the default lane's, each with a recommendation the viewer has not answered.
 *  A card whose page's facts moved stays in, carrying the fact for the confirm list. */
export function defaultBatch(queue: RespondQueue): (RespondCard & { moved?: string })[] {
  return queue.defaults.flatMap((it) => (it.card && it.card.recommendation && !it.card.viewerAnswered ? [it.moved ? { ...it.card, moved: it.moved } : it.card] : []));
}
