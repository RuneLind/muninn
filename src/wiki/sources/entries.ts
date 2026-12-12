/**
 * The Sync tab's sources (mimir plan `muninn-wiki-status-loop`, PR 2): one
 * entry per row of the plan's «The sources and their clocks», built from plain
 * facts by {@link buildSources}. Pure and dependency-free, so the reader's
 * client, `/models` and the route render the same entries; `gather.ts` reads
 * the facts from the in-process state the existing GET routes read.
 *
 * Each entry says when its source last ran well, how old that is, the age at
 * which it turns amber or red (its budget), and how to refresh it. A source
 * this instance does not have (a loop off, a variable unset, no facts file) is
 * `off`: it says so plainly and never colours the pill.
 */

export type SourceTone = "good" | "amber" | "red" | "off";

export type SourceId = "work-map" | "github" | "facts" | "status-sweep" | "jira" | "triage" | "stale" | "muninn" | "repo-sync" | "index";

/** How a source is refreshed: a button on the Sync tab, or a sentence. */
export type SourceRefresh = { kind: "run"; action: "status-sweep" | "work-map"; label: string } | { kind: "text"; text: string };

export interface SourceEntry {
  id: SourceId;
  name: string;
  /** What reads it. */
  feeds: string;
  /** Its clock, in words. */
  clock: string;
  /** The time the age counts from; null when this instance has none. */
  at: number | null;
  /** What `at` is: «last good run», «newest issue change», … */
  atLabel: string;
  /** `now - at`; negative only when `at` is past the clock-skew tolerance ahead. */
  ageMs: number | null;
  /** Ages at which the entry turns amber and red; null where that colour does not apply. */
  budget: { amberMs: number | null; redMs: number | null };
  tone: SourceTone;
  /** One line on its state. */
  note: string;
  refresh: SourceRefresh;
  /** A run of this source is in flight now. */
  running?: boolean;
}

export interface SourcesPill {
  tone: SourceTone;
  label: string;
  red: number;
  amber: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The Jira snapshot's amber limit: its newest issue change older than this. A first guess (status-loop plan). */
export const JIRA_SNAPSHOT_AMBER_MS = 2 * DAY;
/** The nightly sources (work map, status run, decision triage): amber past a missed night, red past two. */
export const NIGHTLY_AMBER_MS = 26 * HOUR;
export const NIGHTLY_RED_MS = 50 * HOUR;
/** The facts file: written by the nightly status run, so a missed night is amber; three days red. */
export const FACTS_AMBER_MS = 26 * HOUR;
export const FACTS_RED_MS = 72 * HOUR;
/** The card's GitHub check: cached an hour and asked again when the card loads, so it is never red. */
export const GITHUB_AMBER_MS = 2 * HOUR;
/** Repo sync ticks every 15 minutes. */
export const REPO_SYNC_AMBER_MS = HOUR;
export const REPO_SYNC_RED_MS = 6 * HOUR;

// ── The facts each entry reads ────────────────────────────────────────
export interface SourceFacts {
  wiki: string;
  workMap: {
    /** This instance runs the loop for the wiki; else why not. */
    organizable: boolean;
    reason?: string;
    /** The map file's run time, or null when the wiki has no work map. */
    mapRunAt: number | null;
    lastSuccessAt?: number;
    lastAttempt?: { at: number; outcome: string; error?: string };
    running?: boolean;
  };
  github: {
    /** Why the check never runs here; null when it does. */
    off: string | null;
    /** The newest answer GitHub gave the card's check for this wiki in this process. */
    lastAnswerAt: number | null;
    /** A repo whose last query could not be read, with the reason. */
    failure?: string;
  };
  facts: {
    /** The facts file's modification time, or null when there is none. */
    mtimeMs: number | null;
    /** The status run is set up for this wiki here. */
    writer: boolean;
    /** From the stored sweep result's `meta.facts`, when there is one. */
    prs?: number;
    keys?: number;
    error?: string | null;
  };
  sweep: {
    /** Why no run may start here; null when one may. */
    off: string | null;
    /** A Run now button may be offered: the gates pass and nothing refuses it. */
    runnable: boolean;
    lastSuccessAt?: number;
    lastAttempt?: { startedAt: number; finishedAt?: number; outcome: string; error?: string; staleError?: string; pages: number };
    running: boolean;
    busyWith?: string;
  };
  /** From the stored sweep result; null when there is none. */
  jira: { snapshot: string | null } | null;
  triage: {
    off: string | null;
    lastRun: { at: number; outcome: string; reason: string | null; cards: number } | null;
    nextDueAt: number | null;
  };
  stale: {
    off: string | null;
    /** The newest verdict the Stale check stored for this wiki. */
    newestAt: number | null;
    error?: string;
  };
  muninn: {
    start: { known: true; commit: string; pr: number | null; at: number } | { known: false; reason: string; at: number };
    /** The last boot line this process answered (`GET /api/wiki/boot-line`); null before the first. */
    line: { text: string; restart: boolean; readAt: number } | null;
  };
  repoSync: {
    /** The SYNC_REPOS entry that covers this wiki, or null. */
    repo: string | null;
    ledger: { state: string; lastSuccessMs: number | null; lastRunMs: number | null; lastError?: string } | null;
  };
  index: { collections: readonly string[] };
}

// ── Building ──────────────────────────────────────────────────────────
/** How far ahead of this clock a time may be before it reads as a clock or zone
 *  mismatch: sources come from the other machine and from zone-less strings. */
export const CLOCK_SKEW_TOLERANCE_MS = 2 * 60_000;

/** The tone an age earns against its budget; no time reads `off`, a time ahead amber. */
export function ageTone(at: number | null, now: number, budget: { amberMs: number | null; redMs: number | null }): SourceTone {
  if (at === null) return "off";
  const age = now - at;
  if (-age > CLOCK_SKEW_TOLERANCE_MS) return "amber";
  if (budget.redMs !== null && age > budget.redMs) return "red";
  if (budget.amberMs !== null && age > budget.amberMs) return "amber";
  return "good";
}

const RANK: Record<SourceTone, number> = { off: 0, good: 1, amber: 2, red: 3 };

/** The worse of two tones; `off` loses to any other. */
export function worseTone(a: SourceTone, b: SourceTone): SourceTone {
  return RANK[a] >= RANK[b] ? a : b;
}

function spanText(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

/** "just now" / "N min ago" / … for the age column; "N min ahead" past the skew tolerance. */
export function ageText(ms: number): string {
  if (Number.isFinite(ms) && -ms > CLOCK_SKEW_TOLERANCE_MS) return `${spanText(-ms)} ahead`;
  if (!Number.isFinite(ms) || ms < 60_000) return "just now";
  return `${spanText(ms)} ago`;
}

function hoursText(ms: number): string {
  return ms % DAY === 0 ? `${ms / DAY} d` : `${Math.round(ms / HOUR)} h`;
}

/** The budget in words, or "" when the entry has none. */
export function budgetText(b: SourceEntry["budget"]): string {
  const parts = [...(b.amberMs !== null ? [`amber after ${hoursText(b.amberMs)}`] : []), ...(b.redMs !== null ? [`red after ${hoursText(b.redMs)}`] : [])];
  return parts.join(", ");
}

/**
 * The newest issue change in the snapshot, from the sweep's `meta.jiraSnapshot`
 * (`YYYY-MM-DDTHH:MM:SS`, no zone: the snapshot's own local time, read as this
 * machine's). Null when it is absent or does not parse.
 */
export function parseJiraSnapshot(s: string | null | undefined): number | null {
  if (typeof s !== "string" || !s.trim()) return null;
  const t = Date.parse(s.trim().replace(" ", "T"));
  return Number.isFinite(t) ? t : null;
}

function entry(e: Omit<SourceEntry, "ageMs" | "tone"> & { tone?: SourceTone }, now: number): SourceEntry {
  const tone = e.tone ?? ageTone(e.at, now, e.budget);
  const ahead = e.at === null ? 0 : e.at - now;
  if (ahead > CLOCK_SKEW_TOLERANCE_MS) {
    // A future time is a clock or zone mismatch, not freshness: every entry is at least amber.
    return { ...e, ageMs: -ahead, tone: worseTone(tone, "amber"), note: `${e.note}; the time is ${spanText(ahead)} ahead of this machine's clock` };
  }
  return { ...e, ageMs: e.at === null ? null : Math.max(0, now - e.at), tone };
}

const NO_BUDGET = { amberMs: null, redMs: null };

function workMapEntry(f: SourceFacts["workMap"], now: number): SourceEntry {
  const budget = { amberMs: NIGHTLY_AMBER_MS, redMs: NIGHTLY_RED_MS };
  const base = { id: "work-map" as const, name: "Work map", feeds: "this card's Overview: summary, Needs you, efforts", clock: "nightly after the work map hour, or ↻", atLabel: "last good run", budget };
  const at = f.lastSuccessAt ?? f.mapRunAt;
  const refresh: SourceRefresh = f.organizable ? { kind: "run", action: "work-map", label: "Re-organize" } : { kind: "text", text: `organized elsewhere: ${f.reason ?? "this instance does not run the work map"}` };
  if (at === null) return entry({ ...base, at: null, tone: "off", note: f.organizable ? "not recorded: no map yet" : `not set up on this machine: ${f.reason ?? "no work map"}`, refresh }, now);
  const failed = !!f.lastAttempt && f.lastAttempt.outcome !== "ok" && f.lastAttempt.at > at;
  const ageT = ageTone(at, now, budget);
  const note = failed
    ? `the newest run ${f.lastAttempt!.outcome} ${ageText(now - f.lastAttempt!.at)}${f.lastAttempt!.error ? `: ${f.lastAttempt!.error}` : ""}; the card shows the last good map`
    : f.running
      ? "a run is in flight"
      : "ok";
  return entry({ ...base, at, tone: failed ? worseTone(ageT, "amber") : ageT, note, refresh, ...(f.running ? { running: true } : {}) }, now);
}

function githubEntry(f: SourceFacts["github"], now: number): SourceEntry {
  const budget = { amberMs: GITHUB_AMBER_MS, redMs: null };
  const base = { id: "github" as const, name: "GitHub check on the card", feeds: "the PR rows cell and the «GitHub: merged» notes", clock: "when the card loads, cached 1 h", atLabel: "last answer", budget, refresh: { kind: "text" as const, text: "asked again when the card loads" } };
  if (f.off) return entry({ ...base, at: null, tone: "off", note: `not set up on this machine: ${f.off}` }, now);
  if (f.lastAnswerAt === null) return entry({ ...base, at: null, tone: "off", note: f.failure ? `not checked: ${f.failure}` : "not recorded: no answer since this muninn started" }, now);
  const t = ageTone(f.lastAnswerAt, now, budget);
  return entry({ ...base, at: f.lastAnswerAt, tone: f.failure ? worseTone(t, "amber") : t, note: f.failure ? `a repo was not checked: ${f.failure}` : "answering" }, now);
}

function factsEntry(f: SourceFacts["facts"], now: number): SourceEntry {
  const budget = { amberMs: FACTS_AMBER_MS, redMs: FACTS_RED_MS };
  const base = { id: "facts" as const, name: "Facts file (.wiki-facts.json)", feeds: "the PR and release chips in the reader", clock: "written by the status run, nightly and on Run now", atLabel: "file written", budget };
  const refresh: SourceRefresh = { kind: "text", text: f.writer ? "written by the status run: Run now on its row" : "by hand: the plan-status sweep with --write-facts" };
  if (f.mtimeMs === null) {
    // The status run writes it here and failed: a fault, not an absent source.
    if (f.writer && f.error) return entry({ ...base, at: null, tone: "amber", note: `the last write failed: ${f.error}`, refresh }, now);
    return entry({ ...base, at: null, tone: "off", note: "not recorded: this wiki has no facts file", refresh }, now);
  }
  const counts = f.prs !== undefined ? `${f.prs} PRs and ${f.keys ?? 0} Jira keys in the last run` : "";
  const err = f.error ? `the last write failed: ${f.error}` : "";
  const note = [err, counts].filter(Boolean).join("; ") || (f.writer ? "ok" : "the status run does not write it here");
  const t = ageTone(f.mtimeMs, now, budget);
  return entry({ ...base, at: f.mtimeMs, tone: err ? worseTone(t, "amber") : t, note, refresh }, now);
}

function sweepEntry(f: SourceFacts["sweep"], now: number): SourceEntry {
  const budget = { amberMs: NIGHTLY_AMBER_MS, redMs: NIGHTLY_RED_MS };
  const base = { id: "status-sweep" as const, name: "Status sweep result", feeds: "the Status and Respond tabs", clock: "nightly after the work map hour, or Run now", atLabel: "last good run", budget };
  const refresh: SourceRefresh = f.runnable ? { kind: "run", action: "status-sweep", label: "Run now" } : { kind: "text", text: f.off ? `off here: ${f.off}` : "the status run is off here" };
  const running = f.running ? { running: true } : {};
  const busy = f.busyWith ? `; a run for ${f.busyWith} is in flight` : "";
  if (f.off && f.lastSuccessAt === undefined) return entry({ ...base, at: null, tone: "off", note: `not set up on this machine: ${f.off}`, refresh }, now);
  const a = f.lastAttempt;
  const at = f.lastSuccessAt ?? null;
  // An attempt with no end that is not running here was aborted or its process died: a fault.
  const unfinished = !!a && a.finishedAt === undefined && !f.running;
  const unfinishedText = unfinished ? `started ${ageText(now - a!.startedAt)} and never finished${a!.error ? `: ${a!.error}` : ""}` : "";
  if (at === null) {
    const note = f.running ? "a run is in flight" : unfinished ? `a run ${unfinishedText}` : a && a.finishedAt !== undefined ? `no good run yet; the newest ${a.outcome}${a.error ? `: ${a.error}` : ""}` : "not recorded: no run yet";
    // A run that failed or never ended, and never succeeded, is a fault, not an unset source.
    const fault = unfinished || (!!a && a.finishedAt !== undefined && a.outcome === "failed");
    return entry({ ...base, at: null, tone: fault ? "amber" : "off", note: note + busy, refresh, ...running }, now);
  }
  const failed = !!a && a.finishedAt !== undefined && a.startedAt > at && a.outcome === "failed";
  const partial = !!a && a.startedAt === at && a.outcome === "partial";
  const parts: string[] = [];
  if (f.running) parts.push("a run is in flight");
  if (failed) parts.push(`the newest run failed ${ageText(now - a!.startedAt)}${a!.error ? `: ${a!.error}` : ""}`);
  else if (unfinished) parts.push(`the newest run ${unfinishedText}`);
  else if (partial) parts.push(`partial${a!.error ? `: ${a!.error}` : ""}`);
  else if (a?.outcome === "success" && a.startedAt === at) parts.push(`${a.pages} open plan${a.pages === 1 ? "" : "s"}`);
  if (a?.staleError) parts.push(`the Stale check could not be read: ${a.staleError}`);
  const t = ageTone(at, now, budget);
  return entry({ ...base, at, tone: failed || partial || unfinished ? worseTone(t, "amber") : t, note: (parts.join("; ") || "ok") + busy, refresh, ...running }, now);
}

function jiraEntry(f: SourceFacts["jira"], now: number): SourceEntry {
  const budget = { amberMs: JIRA_SNAPSHOT_AMBER_MS, redMs: null };
  const base = {
    id: "jira" as const,
    name: "Jira snapshot",
    feeds: "Jira status in the status sweep",
    clock: "by hand, logged in to Jira",
    atLabel: "newest issue change",
    budget,
    refresh: { kind: "text" as const, text: "by hand: refresh huginn's Jira snapshot" },
  };
  if (!f) return entry({ ...base, at: null, tone: "off", note: "not recorded: no status sweep result to read it from" }, now);
  const at = parseJiraSnapshot(f.snapshot);
  if (at === null) return entry({ ...base, at: null, tone: "off", note: "not recorded: the sweep read no Jira snapshot" }, now);
  return entry({ ...base, at, note: "the snapshot records no refresh time, so this is its newest issue change" }, now);
}

function triageEntry(f: SourceFacts["triage"], now: number): SourceEntry {
  const budget = { amberMs: NIGHTLY_AMBER_MS, redMs: NIGHTLY_RED_MS };
  const base = { id: "triage" as const, name: "Decision triage", feeds: "the Decisions section's lanes", clock: "nightly, model call off", atLabel: "last run", budget, refresh: { kind: "text" as const, text: "Run now on the Decisions line (Overview)" } };
  if (f.off) return entry({ ...base, at: null, tone: "off", note: `not set up on this machine: ${f.off}` }, now);
  if (!f.lastRun) return entry({ ...base, at: null, tone: "off", note: "not recorded: no run yet" }, now);
  const r = f.lastRun;
  const ok = r.outcome === "ok";
  const t = ageTone(r.at, now, budget);
  return entry({ ...base, at: r.at, tone: ok ? t : worseTone(t, "amber"), note: `${r.outcome}${r.reason ? ` (${r.reason})` : ""}: ${r.cards} card${r.cards === 1 ? "" : "s"}` }, now);
}

function staleEntry(f: SourceFacts["stale"], now: number): SourceEntry {
  const base = { id: "stale" as const, name: "Stale check", feeds: "the STALE tab and the stale counts", clock: "its own runs, started from the STALE tab", atLabel: "newest verdict", budget: NO_BUDGET, refresh: { kind: "text" as const, text: "Check on a page's STALE tab" } };
  if (f.off) return entry({ ...base, at: null, tone: "off", note: `not set up on this machine: ${f.off}` }, now);
  if (f.error) return entry({ ...base, at: null, tone: "amber", note: `could not be read: ${f.error}` }, now);
  if (f.newestAt === null) return entry({ ...base, at: null, tone: "off", note: "not recorded: no verdict stored for this wiki" }, now);
  return entry({ ...base, at: f.newestAt, note: "answering" }, now);
}

function muninnEntry(f: SourceFacts["muninn"], now: number): SourceEntry {
  const base = { id: "muninn" as const, name: "Running muninn", feeds: "everything on this screen", clock: "a restart", atLabel: "started", budget: NO_BUDGET, refresh: { kind: "text" as const, text: "restart by hand" } };
  if (!f.start.known) return entry({ ...base, at: null, tone: "off", note: `not recorded: ${f.start.reason}` }, now);
  const from = `runs ${f.start.commit.slice(0, 8)}${f.start.pr !== null ? ` (#${f.start.pr})` : ""}`;
  const line = f.line ? `; ${f.line.text}` : "; how far behind origin is read when the card shows its boot line";
  return entry({ ...base, at: f.start.at, tone: f.line?.restart ? "amber" : "good", note: from + line }, now);
}

function repoSyncEntry(f: SourceFacts["repoSync"], now: number): SourceEntry {
  const budget = { amberMs: REPO_SYNC_AMBER_MS, redMs: REPO_SYNC_RED_MS };
  const base = { id: "repo-sync" as const, name: "Repo sync", feeds: "this wiki's pages on both machines", clock: "every 15 minutes (SYNC_REPOS)", atLabel: "last sync", budget, refresh: { kind: "text" as const, text: "Sync now on /models" } };
  if (!f.repo) return entry({ ...base, at: null, tone: "off", note: "not set up on this machine: SYNC_REPOS does not cover this wiki" }, now);
  const l = f.ledger;
  if (!l || l.lastRunMs === null) return entry({ ...base, at: null, tone: "off", note: `not recorded: ${f.repo} has not synced since this muninn started` }, now);
  const bad = l.state === "error" || l.state === "blocked" || l.state === "conflict";
  const t = ageTone(l.lastSuccessMs, now, budget);
  const note = bad ? `${l.state}${l.lastError ? `: ${l.lastError}` : ""}` : l.state;
  if (l.lastSuccessMs === null) {
    // `decide.ts` (SyncState): only error and blocked are faults; the rest resolve themselves.
    if (!bad) return entry({ ...base, at: null, tone: "off", note: `not recorded: ${f.repo} has no good sync yet (${l.state})` }, now);
    return entry({ ...base, at: null, tone: "amber", note }, now);
  }
  return entry({ ...base, at: l.lastSuccessMs, tone: bad ? worseTone(t, "amber") : t, note }, now);
}

function indexEntry(f: SourceFacts["index"], now: number): SourceEntry {
  const base = { id: "index" as const, name: "Search index (huginn)", feeds: "search and the bots' answers", clock: "huginn's own schedule, and after a sync pulls", atLabel: "indexed", budget: NO_BUDGET, refresh: { kind: "text" as const, text: "Reindex on the Index card" } };
  if (!f.collections.length) return entry({ ...base, at: null, tone: "off", note: "not set up on this machine: no search collection for this wiki" }, now);
  return entry({ ...base, at: null, tone: "off", note: `not recorded: huginn keeps no index time muninn reads (${f.collections.join(", ")})` }, now);
}

/** One entry per source, in the plan's table order. */
export function buildSources(f: SourceFacts, now: number): SourceEntry[] {
  return [
    workMapEntry(f.workMap, now),
    githubEntry(f.github, now),
    factsEntry(f.facts, now),
    sweepEntry(f.sweep, now),
    jiraEntry(f.jira, now),
    triageEntry(f.triage, now),
    staleEntry(f.stale, now),
    muninnEntry(f.muninn, now),
    repoSyncEntry(f.repoSync, now),
    indexEntry(f.index, now),
  ];
}

/** The card's one pill: the worst entry's tone; `off` entries never count. All off reads `off`. */
export function sourcesPill(entries: readonly SourceEntry[]): SourcesPill {
  const red = entries.filter((e) => e.tone === "red").length;
  const amber = entries.filter((e) => e.tone === "amber").length;
  const good = entries.filter((e) => e.tone === "good").length;
  const plural = (n: number) => `${n} source${n === 1 ? "" : "s"}`;
  if (red) return { tone: "red", label: `${plural(red)} out of date`, red, amber };
  if (amber) return { tone: "amber", label: `${plural(amber)} to look at`, red, amber };
  if (good) return { tone: "good", label: "sources fresh", red, amber };
  return { tone: "off", label: "no source recorded", red, amber };
}

/** `GET /api/wiki/sources`'s body. */
export interface SourcesBody {
  wiki: string;
  now: number;
  pill: SourcesPill;
  entries: SourceEntry[];
}
