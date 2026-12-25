/**
 * The written rules of «Jira is behind», «Facts moved», «PR not on the page»
 * and the Copy Jira comment (`verdicts.ts` header), run as tables: every cell
 * of the cross product of the swept fields each rule reads, its expected
 * outcome from the oracles below. The oracles encode the header's numbered
 * rules on their own and never call the code under test. Rules L («A line is
 * behind»), Q («Quiet») and D (the `status_date` the Status tab reads) too.
 */
import { expect, test } from "bun:test";
import { decodedStatusNote } from "./page-hash.ts";
import { jiraCommentText, sweptJira, sweptPrs } from "./status-row.ts";
import { VERDICT_TABLE, planVerdicts, type CurrentHalf, type VerdictContext } from "./verdicts.ts";
import { statusListFor, type PlanStatusDeps } from "../../dashboard/routes/wiki-plan-status.ts";
import type { WikiRegistryEntry } from "../registry.ts";

type Row = Record<string, unknown>;
type Kind = "yes" | "no" | "unknown" | "off" | "hidden";
/** The expected outcome; `names` must each appear in the reason. */
interface Want {
  kind: Kind;
  names?: string[];
}

const A = "TEST-11";
const B = "TEST-12";
const C = "TEST-13"; // a fallback key: never own
const DONE = new Set(["Ferdig", "Lukket", "Produksjonsatt"]);

// ── the dimensions ───────────────────────────────────────────────────────────
const STATUSES = [undefined, "?", "Ferdig", "Under utvikling"] as const;
/** Missing; before both merges; on PR 1's day; between; on PR 2's day; after both. */
const CHANGED = [undefined, "2026-12-01", "2026-12-03", "2026-12-05", "2026-12-07", "2026-12-09"] as const;
const TITLES = {
  A: `${A}: first part`, B: `${B} second part`, both: `${A} og ${B}`, neither: "Rydd opp 110 og 120", missing: undefined,
  // Titles that carry a key's number but not the key, or the key in another form.
  version: "Bump lib to 2.11", hash: "Follow-up to #12", other: "ABC-11 in another project", prefixed: "XTEST-12 is not it",
  lower: "test-12 in lower case", end: "Last part of TEST-11",
} as const;
type TitleId = keyof typeof TITLES;
const TITLE_IDS = Object.keys(TITLES) as TitleId[];
/** The titles Facts moved runs over: it reads no title, so the attribution titles only grow its table. */
const BASE_TITLE_IDS: TitleId[] = ["A", "B", "both", "neither", "missing"];

interface Key {
  key: string;
  status: (typeof STATUSES)[number];
  changed: (typeof CHANGED)[number];
}
/** null: the swept row has no `jira` field. */
type KeysCase = Key[] | null;
interface Pr {
  n: number;
  state: "MERGED" | "OPEN";
  day: string | undefined;
  title: TitleId;
}
/** null: the swept row has no `prs` field. */
type PrsCase = Pr[] | null;

function keyCases(): KeysCase[] {
  const out: KeysCase[] = [null, []];
  for (const s of STATUSES) for (const c of CHANGED) out.push([{ key: A, status: s, changed: c }]);
  for (const s1 of STATUSES) for (const c1 of CHANGED) for (const s2 of STATUSES) for (const c2 of CHANGED)
    out.push([{ key: A, status: s1, changed: c1 }, { key: B, status: s2, changed: c2 }]);
  return out;
}
function prCases(titleIds: readonly TitleId[]): PrsCase[] {
  const out: PrsCase[] = [null, []];
  for (const t of titleIds) out.push([{ n: 1, state: "MERGED", day: "2026-12-03", title: t }]);
  for (const t1 of titleIds) for (const t2 of titleIds)
    out.push([{ n: 1, state: "MERGED", day: "2026-12-03", title: t1 }, { n: 2, state: "MERGED", day: "2026-12-07", title: t2 }]);
  out.push([{ n: 3, state: "MERGED", day: undefined, title: "A" }]); // merged, no merge day
  out.push([{ n: 4, state: "OPEN", day: undefined, title: "both" }]); // not merged: no fact
  return out;
}
const KEY_CASES = keyCases();
const PR_CASES = prCases(TITLE_IDS);
const FACTS_PR_CASES = prCases(BASE_TITLE_IDS);

function sweptRow(keys: KeysCase, prs: PrsCase, extra: Row = {}): Row {
  const r: Row = { page: "plans/x.mdx", contentHash: "h", status_note: "", flags: [], untracked: [], ...extra };
  if (keys) {
    r.jira = [
      ...keys.map((k) => ({ key: k.key, source: "owns", ...(k.status !== undefined ? { status: k.status } : {}), ...(k.changed ? { updated: `${k.changed}T10:00:00` } : {}) })),
      { key: C, source: "fallback", status: "Under utvikling", updated: "2026-11-01T10:00:00" },
    ];
  }
  if (prs) {
    r.prs = prs.map((p) => ({
      repo: "example/app", number: p.n, state: p.state, url: `https://github.com/example/app/pull/${p.n}`,
      ...(TITLES[p.title] !== undefined ? { title: TITLES[p.title] } : {}),
      ...(p.day ? { mergedAt: `${p.day}T12:00:00Z` } : {}),
    }));
  }
  return r;
}

const cur = (statusDate: string | null, contentHash: string | null = "h"): CurrentHalf => ({ planStatus: "in-flight", statusDate, statusNote: "", contentHash });
const ctx = (jiraOn: boolean, lineBehindOn = false): VerdictContext => ({ jiraOn, prodClaimOn: false, lineBehindOn, today: "2026-12-12" });

// ── the oracles: the header's rules, encoded on their own ────────────────────
/** The title names the key in full: any case, with no letter, digit or `_` right before or after it. */
const carries = (title: string, key: string) => {
  const t = title.toLowerCase();
  const k = key.toLowerCase();
  const word = (c: string | undefined) => c !== undefined && "abcdefghijklmnopqrstuvwxyz0123456789_".includes(c);
  for (let i = t.indexOf(k); i >= 0; i = t.indexOf(k, i + 1)) if (!word(t[i - 1]) && !word(t[i + k.length])) return true;
  return false;
};
const merged = (prs: Pr[]) => prs.filter((p) => p.state === "MERGED");
/**
 * Attribution: one own key takes every merged PR; with two, a PR counts for a key its title carries.
 * With two, a PR with no title might count for either key (`maybe`).
 */
function prsOf(key: string, own: Key[], prs: Pr[]): { counted: Pr[]; maybe: Pr[] } {
  const m = merged(prs);
  if (own.length === 1) return { counted: m, maybe: [] };
  return { counted: m.filter((p) => TITLES[p.title] !== undefined && carries(TITLES[p.title]!, key)), maybe: m.filter((p) => TITLES[p.title] === undefined) };
}

function jiraBehindWant(jiraOn: boolean, keys: KeysCase, prs: PrsCase): Want {
  if (!jiraOn) return { kind: "off" };
  if (!keys) return { kind: "unknown" };
  if (!keys.length) return { kind: "no" };
  if (!prs) return { kind: "unknown" };
  if (merged(prs).some((p) => !p.day)) return { kind: "unknown" };
  const behind: string[] = [];
  let unknown = false;
  for (const k of keys) {
    const { counted, maybe } = prsOf(k.key, keys, prs);
    if (!counted.length && !maybe.length) continue;
    if (k.status === undefined || k.status === "?") { unknown = true; continue; }
    if (DONE.has(k.status)) continue;
    if (!k.changed) { unknown = true; continue; }
    if (counted.some((p) => k.changed! < p.day!)) behind.push(k.key);
    else if (maybe.some((p) => k.changed! < p.day!)) unknown = true;
  }
  if (behind.length) return { kind: "yes", names: behind };
  return { kind: unknown ? "unknown" : "no" };
}

function factsMovedWant(jiraOn: boolean, keys: KeysCase, prs: PrsCase, statusDate: string | null): Want {
  if (!prs) return { kind: "unknown" };
  const m = merged(prs);
  if (m.some((p) => !p.day)) return { kind: "unknown" };
  const days = m.map((p) => p.day!);
  if (jiraOn) {
    if (!keys) return { kind: "unknown" };
    for (const k of keys) {
      if (k.status === "?") continue;
      if (!k.changed) return { kind: "unknown" };
      days.push(k.changed);
    }
  }
  if (!days.length) return { kind: "no" };
  if (!statusDate) return { kind: "unknown" };
  return { kind: days.some((d) => d > statusDate) ? "yes" : "no" };
}

/** The Copy Jira comment: per open own key with a change day, its PRs merged after that day. */
function commentWant(keys: KeysCase, prs: PrsCase): Map<string, number[]> {
  const out = new Map<string, number[]>();
  if (!keys || !prs) return out;
  const dated = prs.filter((p) => p.day);
  for (const k of keys) {
    if (!k.changed || DONE.has(k.status ?? "?")) continue;
    const m = keys.length === 1 ? merged(dated) : merged(dated).filter((p) => TITLES[p.title] !== undefined && carries(TITLES[p.title]!, k.key));
    const since = m.filter((p) => p.day! > k.changed!).map((p) => p.n);
    if (since.length) out.set(k.key, since);
  }
  return out;
}
function commentGot(text: string | null): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const block of (text ?? "").split("\n\n").slice(1)) {
    const key = block.split(":")[0]!;
    out.set(key, [...block.matchAll(/^- app #(\d+),/gm)].map((m) => Number(m[1])));
  }
  return out;
}

type Untracked = "missing" | "none" | "merged-A" | "merged-B" | "open-A";
type Flags = "missing" | "none" | "failed-A" | "failed-B" | "failed-both" | "failed-C";
type Hash = "same" | "changed" | "missing";
function prNotOnPageWant(jiraOn: boolean, keys: KeysCase, u: Untracked, f: Flags, h: Hash): Want {
  if (!jiraOn) return { kind: "off" };
  if (!keys) return { kind: "unknown" };
  if (u === "missing") return { kind: "unknown" };
  if (!keys.length) return { kind: "no" };
  const own = keys.map((k) => k.key);
  const hit = (u === "merged-A" && own.includes(A)) || (u === "merged-B" && own.includes(B));
  if (hit) return h === "missing" ? { kind: "unknown" } : h === "changed" ? { kind: "hidden" } : { kind: "yes" };
  if (f === "missing") return { kind: "unknown" };
  const failed = (f === "failed-A" ? [A] : f === "failed-B" ? [B] : f === "failed-both" ? [A, B] : []).filter((k) => own.includes(k));
  return failed.length ? { kind: "unknown", names: [failed[0]!] } : { kind: "no" };
}

// ── the tables ───────────────────────────────────────────────────────────────
/** How many red cells a failure lists; `RULES_SHOW=all` lists every one. */
const SHOW = process.env.RULES_SHOW === "all" ? Infinity : 12;
interface Result { cells: number; red: string[] }
function check(label: string, want: Want, got: { kind: string; reason?: string }, red: string[]) {
  const ok = got.kind === want.kind && (want.names ?? []).every((n) => (got.reason ?? "").includes(n));
  if (!ok) red.push(`${label}: want ${want.kind}${want.names ? ` naming ${want.names.join(",")}` : ""}, got ${got.kind}${got.reason ? ` (${got.reason})` : ""}`);
}
const keysLabel = (k: KeysCase) => (k ? `[${k.map((x) => `${x.key}:${x.status ?? "∅"}@${x.changed ?? "∅"}`).join(" ")}]` : "jira∅");
const prsLabel = (p: PrsCase) => (p ? `[${p.map((x) => `#${x.n}${x.state === "OPEN" ? "open" : ""}@${x.day ?? "∅"}:${x.title}`).join(" ")}]` : "prs∅");
const report = (name: string, r: Result) => {
  if (r.red.length) throw new Error(`${name}: ${r.red.length} of ${r.cells} cells red, e.g.\n${r.red.slice(0, SHOW).join("\n")}`);
};

test("Jira is behind: every cell of Jira on/off × Jira rows × own keys' status and change day × merged PRs and titles", () => {
  const r: Result = { cells: 0, red: [] };
  for (const jiraOn of [true, false]) for (const keys of KEY_CASES) for (const prs of PR_CASES) {
    r.cells++;
    const got = VERDICT_TABLE["jira-behind"]({ swept: sweptRow(keys, prs), cur: cur("2026-11-01"), ctx: ctx(jiraOn) }) as { kind: string; reason?: string };
    check(`jira ${jiraOn ? "on" : "off"} ${keysLabel(keys)} ${prsLabel(prs)}`, jiraBehindWant(jiraOn, keys, prs), got, r.red);
  }
  expect(r.cells).toBe(2 * 602 * 136);
  report("Jira is behind", r);
});

test("Facts moved: every cell of Jira on/off × Jira rows × own keys × merged PRs × status_date", () => {
  const r: Result = { cells: 0, red: [] };
  for (const jiraOn of [true, false]) for (const keys of KEY_CASES) for (const prs of FACTS_PR_CASES) for (const sd of [null, "2026-11-01", "2026-12-04", "2026-12-31"]) {
    r.cells++;
    const got = VERDICT_TABLE["facts-moved"]({ swept: sweptRow(keys, prs), cur: cur(sd), ctx: ctx(jiraOn) }) as { kind: string; reason?: string };
    check(`jira ${jiraOn ? "on" : "off"} ${keysLabel(keys)} ${prsLabel(prs)} status_date ${sd ?? "∅"}`, factsMovedWant(jiraOn, keys, prs, sd), got, r.red);
  }
  expect(r.cells).toBe(2 * 602 * 34 * 4);
  report("Facts moved", r);
});

test("Copy Jira comment: every cell of Jira rows × own keys × merged PRs and titles", () => {
  const r: Result = { cells: 0, red: [] };
  for (const keys of KEY_CASES) for (const prs of PR_CASES) {
    r.cells++;
    const swept = sweptRow(keys, prs);
    const want = commentWant(keys, prs);
    const got = commentGot(jiraCommentText("T", sweptPrs(swept), sweptJira(swept)));
    if (JSON.stringify([...want]) !== JSON.stringify([...got])) r.red.push(`${keysLabel(keys)} ${prsLabel(prs)}: want ${JSON.stringify([...want])}, got ${JSON.stringify([...got])}`);
  }
  expect(r.cells).toBe(602 * 136);
  report("Copy Jira comment", r);
});

test("PR not on the page: every cell of Jira on/off × Jira rows × own keys × untracked × search-failed flags × content hash", () => {
  const r: Result = { cells: 0, red: [] };
  const keySets: KeysCase[] = [null, [], [{ key: A, status: "Under utvikling", changed: "2026-12-01" }], [{ key: A, status: "Ferdig", changed: "2026-12-01" }, { key: B, status: "Under utvikling", changed: "2026-12-01" }]];
  const untracked: Record<Untracked, Row[] | undefined> = {
    missing: undefined,
    none: [],
    "merged-A": [{ repo: "example/app", number: 21, state: "merged", updated: "2026-12-05", title: `${A} follow-up` }],
    "merged-B": [{ repo: "example/app", number: 22, state: "merged", updated: "2026-12-05", title: `${B} follow-up` }],
    "open-A": [{ repo: "example/app", number: 23, state: "open", updated: "2026-12-05", title: `${A} follow-up` }],
  };
  const failed = (key: string) => ({ kind: "search-failed", text: "x", line: null, key, pr: null, says: null });
  const flags: Record<Flags, Row[] | undefined> = {
    missing: undefined,
    none: [{ kind: "jira-done", text: "x", line: null, key: A, pr: null, says: null }],
    "failed-A": [failed(A)],
    "failed-B": [failed(B)],
    "failed-both": [failed(A), failed(B)],
    "failed-C": [failed(C)],
  };
  for (const jiraOn of [true, false]) for (const keys of keySets) for (const u of Object.keys(untracked) as Untracked[]) for (const f of Object.keys(flags) as Flags[]) for (const h of ["same", "changed", "missing"] as Hash[]) {
    r.cells++;
    const swept = sweptRow(keys, [], { untracked: untracked[u], flags: flags[f] });
    if (h === "missing") delete swept.contentHash;
    const got = VERDICT_TABLE["pr-not-on-page"]({ swept, cur: cur("2026-12-01", h === "changed" ? "h2" : "h"), ctx: ctx(jiraOn) }) as { kind: string; reason?: string };
    check(`jira ${jiraOn ? "on" : "off"} ${keysLabel(keys)} untracked ${u} flags ${f} hash ${h}`, prNotOnPageWant(jiraOn, keys, u, f, h), got, r.red);
  }
  expect(r.cells).toBe(2 * 4 * 5 * 6 * 3);
  report("PR not on the page", r);
});

// ── rule L: «A line is behind», gated per wiki ───────────────────────────────
type LFlags = "missing" | "none" | "other" | "one" | "two";
const L_FLAGS: Record<LFlags, Row[] | undefined> = {
  missing: undefined,
  none: [],
  other: [{ kind: "jira-done", text: "x", line: null, key: A, pr: null, says: null }],
  one: [{ kind: "line-says", text: "x", line: 10, key: null, pr: "example/app#21", says: "open" }],
  two: [{ kind: "line-says", text: "x", line: 10, key: null, pr: "example/app#21", says: "open" }, { kind: "line-says", text: "x", line: 12, key: null, pr: "example/app#22", says: "merged" }],
};
/**
 * The swept status values and the page's status lines now. Round 2's layout cases and the lines the content
 * hash skips: none of them may make a swept line number read as current (rule L step 6).
 */
interface LStatus { swept: Row; fm: string[] | null }
const L_STATUS: Record<string, LStatus> = {
  same: { swept: { plan_status: "in-flight", status_date: "2026-12-01", status_note: "n" }, fm: ["plan_status: in-flight", "status_date: 2026-12-01", "status_note: n"] },
  "date-added": { swept: { plan_status: "in-flight", status_date: "" }, fm: ["plan_status: in-flight", "status_date: 2026-12-12"] },
  "date-empty": { swept: { plan_status: "in-flight", status_date: "" }, fm: ["plan_status: in-flight", "status_date:"] },
  "date-empty-quoted": { swept: { plan_status: "in-flight", status_date: "" }, fm: ["plan_status: in-flight", 'status_date: ""'] },
  "date-blank-colon": { swept: { plan_status: "in-flight", status_date: "" }, fm: ["plan_status: in-flight", "status_date : 2026-12-01"] },
  "date-double-quoted": { swept: { plan_status: "in-flight", status_date: "2026-12-01" }, fm: ["plan_status: in-flight", 'status_date: "2026-12-01"'] },
  "date-single-quoted": { swept: { plan_status: "in-flight", status_date: "2026-12-01" }, fm: ["plan_status: in-flight", "status_date: '2026-12-01'"] },
  "date-comment": { swept: { plan_status: "in-flight", status_date: "2026-12-01" }, fm: ["plan_status: in-flight", "status_date: 2026-12-01 # by hand"] },
  "date-repeated": { swept: { plan_status: "in-flight", status_date: "2026-12-01" }, fm: ["plan_status: in-flight", "status_date: 2026-11-01", "status_date: 2026-12-01"] },
  "note-longer": { swept: { plan_status: "in-flight", status_date: "2026-12-01", status_note: "a\n" }, fm: ["plan_status: in-flight", "status_date: 2026-12-01", "status_note: |", "  a", "  b"] },
  "note-absent-vs-empty": { swept: { plan_status: "in-flight", status_date: "2026-12-01" }, fm: ["plan_status: in-flight", "status_date: 2026-12-01", "status_note:"] },
  "status-changed": { swept: { plan_status: "in-flight", status_date: "2026-12-01" }, fm: ["plan_status: blocked", "status_date: 2026-12-01"] },
  "swept-date-not-string": { swept: { plan_status: "in-flight", status_date: 5 }, fm: ["plan_status: in-flight"] },
  "no-page": { swept: { plan_status: "in-flight", status_date: "2026-12-01" }, fm: null },
  "note-empty-added": { swept: { plan_status: "in-flight", status_date: "2026-12-01" }, fm: ["plan_status: in-flight", "status_date: 2026-12-01", 'status_note: ""'] },
  "comment-after-date": { swept: { plan_status: "in-flight", status_date: "2026-12-01" }, fm: ["plan_status: in-flight", "status_date: 2026-12-01", "# by hand"] },
  "blank-after-date": { swept: { plan_status: "in-flight", status_date: "2026-12-01" }, fm: ["plan_status: in-flight", "status_date: 2026-12-01", ""] },
  "status-blank-colon-added": { swept: { plan_status: "in-flight", status_date: "2026-12-01" }, fm: ["plan_status: in-flight", "status_date: 2026-12-01", "plan_status : x"] },
};
/** A page with body lines; rule L reads no body line (it names `L<n> of the page as swept`), so their text is filler. */
const lPage = (fm: string[]) => ["---", "title: P", ...fm, "---", ...Array.from({ length: 20 }, () => "app #21 og #22 er åpne.")];
function lineBehindWant(on: boolean, f: LFlags, sweptHash: string | null, curHash: string | null): Want {
  if (!on) return { kind: "off" };
  if (f === "missing") return { kind: "unknown" };
  if (f === "none" || f === "other") return { kind: "no" };
  if (!sweptHash || !curHash) return { kind: "unknown" };
  if (sweptHash !== curHash) return { kind: "hidden" };
  const at = (n: number) => `L${n} of the page as swept says`;
  return { kind: "yes", names: f === "two" ? [at(10), at(12)] : [at(10)] };
}

test("A line is behind: every cell of the wiki gate × flags × swept and current content hash × status lines then and now", () => {
  const r: Result = { cells: 0, red: [] };
  for (const on of [true, false]) for (const f of Object.keys(L_FLAGS) as LFlags[]) for (const sh of ["h", null]) for (const ch of ["h", "h2", null]) for (const [sid, st] of Object.entries(L_STATUS)) {
    r.cells++;
    const swept = sweptRow(null, [], { flags: L_FLAGS[f] });
    delete swept.status_note;
    Object.assign(swept, st.swept);
    if (sh === null) delete swept.contentHash;
    const lines = st.fm && lPage(st.fm);
    const last = (key: string) => st.fm?.flatMap((l) => (l.startsWith(`${key}: `) ? [l.slice(key.length + 2)] : [])).at(-1) ?? null;
    const c: CurrentHalf = { ...cur(last("status_date"), ch), planStatus: last("plan_status"), statusNote: lines ? (decodedStatusNote(lines.join("\n")) ?? null) : null };
    const got = VERDICT_TABLE["line-behind"]({ swept, cur: c, ctx: ctx(false, on) }) as { kind: string; reason?: string };
    check(`gate ${on ? "on" : "off"} flags ${f} swept ${sh ?? "∅"} cur ${ch ?? "∅"} status ${sid}`, lineBehindWant(on, f, sh, ch), got, r.red);
  }
  expect(r.cells).toBe(2 * 5 * 2 * 3 * 18);
  report("A line is behind", r);
});

// ── rule Q: «Quiet», which waits on the other verdicts ───────────────────────
/** What the row's other verdicts are, from the knobs: each knob sets the swept fields those verdicts read. */
type LineKnob = "none" | "yes" | "hidden" | "unknown";
type FactsKnob = "none" | "merged" | "missing";
type JiraKnob = "off" | "clear" | "missing" | "done";
const Q_LABELS: Record<string, string> = {
  "close-plan": "Close the plan?", "jira-done": "Jira task done", "line-behind": "A line is behind", "prod-claim": "Prod claim to check",
  "jira-behind": "Jira is behind", "facts-moved": "Facts moved", "pr-not-on-page": "PR not on the page",
};
function othersWant(ps: string | null, sd: string | null, lineOn: boolean, l: LineKnob, f: FactsKnob, j: JiraKnob): Record<string, Kind> {
  const jiraOn = j !== "off";
  const closable = ps === "in-flight" || ps === "blocked" || ps === "ready";
  const close = (fires: boolean): Kind => (!jiraOn ? "off" : ps === null ? "unknown" : !closable ? "no" : j === "missing" ? "unknown" : fires ? "yes" : "no");
  let facts: Kind;
  if (f === "missing" || j === "missing") facts = "unknown";
  else {
    const events = [...(f === "merged" ? ["2026-12-10"] : []), ...(j === "done" ? ["2026-12-01"] : [])];
    facts = !events.length ? "no" : sd === null ? "unknown" : events.some((e) => e > sd) ? "yes" : "no";
  }
  return {
    "close-plan": close(j === "done"),
    "jira-done": close(false),
    "line-behind": !lineOn ? "off" : l === "none" ? "no" : l,
    "prod-claim": "off",
    "jira-behind": !jiraOn ? "off" : j === "missing" ? "unknown" : j === "done" && f === "missing" ? "unknown" : "no",
    "facts-moved": facts,
    "pr-not-on-page": !jiraOn ? "off" : j === "missing" ? "unknown" : "no",
  };
}
/** Rule Q on the knobs: in-flight; another verdict yes or hidden → no; no date → unknown; 30 days or fewer → no; another unknown → unknown; else yes. */
function quietWant(ps: string | null, sd: string | null, others: Record<string, Kind>): Want {
  if (ps !== "in-flight") return { kind: "no" };
  if (Object.values(others).some((k) => k === "yes" || k === "hidden")) return { kind: "no" };
  if (sd === null) return { kind: "unknown", names: ["status_date"] };
  const age = (Date.UTC(2026, 11, 12) - Date.UTC(Number(sd.slice(0, 4)), Number(sd.slice(5, 7)) - 1, Number(sd.slice(8, 10)))) / 86_400_000;
  if (age <= 30) return { kind: "no" };
  const unknown = Object.entries(others).filter(([, k]) => k === "unknown").map(([id]) => Q_LABELS[id]!);
  return unknown.length ? { kind: "unknown", names: unknown } : { kind: "yes" };
}

test("Quiet: every cell of plan_status × status_date × the line gate × the other verdicts' answers (yes, no, off, hidden, unknown)", () => {
  const r: Result = { cells: 0, red: [] };
  const statuses = [null, "proposed", "ready", "in-flight", "blocked"];
  // today, 30 days old, 31 days old, long ago, in the future
  const dates = [null, "2026-12-12", "2026-11-12", "2026-11-11", "2026-06-01", "2027-01-01"];
  const lineFlag = { kind: "line-says", text: "x", line: 10, key: null, pr: "example/app#21", says: "open" };
  for (const ps of statuses) for (const sd of dates) for (const lineOn of [true, false]) for (const l of ["none", "yes", "hidden", "unknown"] as LineKnob[]) for (const f of ["none", "merged", "missing"] as FactsKnob[]) for (const j of ["off", "clear", "missing", "done"] as JiraKnob[]) {
    r.cells++;
    const swept: Row = { page: "plans/x.mdx", contentHash: "h", status_note: "", flags: l === "none" ? [] : [lineFlag], untracked: [] };
    if (l === "unknown") delete swept.contentHash;
    if (f === "none") swept.prs = [];
    if (f === "merged") swept.prs = [{ repo: "example/app", number: 21, state: "MERGED", title: "x", mergedAt: "2026-12-10T12:00:00Z" }];
    if (j === "clear" || j === "off") swept.jira = [];
    if (j === "done") swept.jira = [{ key: A, source: "owns", status: "Ferdig", updated: "2026-12-01T10:00:00" }];
    const c: CurrentHalf = { planStatus: ps, statusDate: sd, statusNote: "", contentHash: l === "hidden" ? "h2" : "h" };
    const got = planVerdicts(swept, c, ctx(j !== "off", lineOn));
    const label = `status ${ps ?? "∅"} date ${sd ?? "∅"} line ${lineOn ? "on" : "off"}:${l} facts ${f} jira ${j}`;
    const others = othersWant(ps, sd, lineOn, l, f, j);
    // The knobs' answers for the other verdicts, checked first: a red here is a wrong knob, not a wrong Quiet.
    const ids = (k: Kind) => Object.entries(others).filter(([, v]) => v === k).map(([id]) => id).sort().join(",");
    const gotYes = got.verdicts.map((v) => v.id).filter((id) => id !== "quiet").sort().join(",");
    const gotUnknown = got.unknown.map((v) => v.id).filter((id) => id !== "quiet").sort().join(",");
    if (gotYes !== ids("yes") || gotUnknown !== ids("unknown")) r.red.push(`${label}: others want yes [${ids("yes")}] unknown [${ids("unknown")}], got yes [${gotYes}] unknown [${gotUnknown}]`);
    const q = got.verdicts.find((v) => v.id === "quiet") ?? got.unknown.find((v) => v.id === "quiet");
    const kind = !q ? "no" : got.verdicts.includes(q) ? "yes" : "unknown";
    check(label, quietWant(ps, sd, others), { kind, reason: q?.reason }, r.red);
  }
  expect(r.cells).toBe(5 * 6 * 2 * 4 * 3 * 4);
  report("Quiet", r);
});

// ── rule D: the status_date the Status tab reads ─────────────────────────────
const D_DATES = ["2026-12-01", "2026-07-15", "2026-03-29", "2026-10-25", "2026-12-31", "2026-02-30", "2026-1-05", "0000-01-01", "0050-01-01", "9999-12-31"];
const D_SEPS = ["", "T", "t", " ", "  ", "\t", "_"];
const D_TIMES = ["", "09:30", "00:15", "23:30", "09:30:00", "23:59:59.5", "24:00", "9:30", "09:60", "09", "09:30:60", "23:03"];
const D_ZONES = ["", "Z", " Z", "+01:00", "-05:00", "+0200", "+02", "z", "+1", "+24:00", "+01:60", "+0130", "-03:30", "+05:45"];
/** How the value is written on its line: quoted or not, a comment after it, or a `#` or quotes inside the quotes. */
const WRAPS = {
  bare: (v: string) => v,
  double: (v: string) => `"${v}"`,
  single: (v: string) => `'${v}'`,
  "bare#": (v: string) => `${v} # set by hand`,
  "double#": (v: string) => `"${v}" # set by hand`,
  "single#": (v: string) => `'${v}' # set by hand`,
  "double-inner#": (v: string) => `"${v} # x"`,
  "single-inner#": (v: string) => `'${v} # x'`,
  "double-in-single": (v: string) => `'"${v}"'`,
  "single-in-double": (v: string) => `"'${v}'"`,
};
type Wrap = keyof typeof WRAPS;
/** The wraps whose YAML string is the value itself; the others hold a `#` or a quote too. */
const PLAIN_WRAPS = new Set<Wrap>(["bare", "double", "single", "bare#", "double#", "single#"]);
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const monthLen = (y: number, mo: number) => (mo === 2 && ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) ? 29 : MONTH_DAYS[mo - 1]!);
type Ymd = [number, number, number];
function realDay(s: string): Ymd | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= monthLen(y, mo) ? [y, mo, d] : null;
}
/** The day `by` (-1, 0 or 1) days after `[y, mo, d]`, by the calendar alone. */
function shift([y, mo, d]: Ymd, by: number): Ymd {
  if (by < 0) return d > 1 ? [y, mo, d - 1] : mo > 1 ? [y, mo - 1, monthLen(y, mo - 1)] : [y - 1, 12, 31];
  if (by > 0) return d < monthLen(y, mo) ? [y, mo, d + 1] : mo < 12 ? [y, mo + 1, 1] : [y + 1, 1, 1];
  return [y, mo, d];
}
/** Oslo's offset in minutes at a UTC day and minute, right only for the years the table's cells use: 2026 and three
 *  winter days (0000, 0050, 9999). Local mean time +00:53:28 (ICU gives it through 1893-03-31); from 1980 summer time
 *  (+120) from the last Sunday of March 01:00 UTC to the last Sunday of October 01:00 UTC, else +60. Not tzdata for
 *  1893–1979 (1916 and 1940–45 had +02:00), which no cell reaches; `23:03Z` on 0050-01-01 is the cell where +00:53:28
 *  and +60 give two days. */
function osloOffset([y, mo, d]: Ymd, minute: number): number {
  if (y < 1893) return 53 + 28 / 60;
  if (y < 1980) return 60;
  const utcMs = Date.UTC(y, mo - 1, d) + minute * 60_000;
  const lastSunday = (month: number) => {
    const last = Date.UTC(y, month + 1, 0);
    return last - new Date(last).getUTCDay() * 86_400_000 + 3_600_000;
  };
  return utcMs >= lastSunday(2) && utcMs < lastSunday(9) ? 120 : 60;
}
const ymd = ([y, mo, d]: Ymd) => (y < 0 || y > 9999 ? null : `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
function statusDayWant(date: string, sep: string, time: string, zone: string, w: Wrap): string | null {
  // A `#` or a quote inside the quotes is part of the YAML string, and no shape of rule D holds one.
  if (!PLAIN_WRAPS.has(w)) return null;
  const day = realDay(date);
  if (!day) return null;
  // The value is trimmed, so a separator with nothing after it is no separator.
  if (time === "" && zone === "" && ["", " ", "  ", "\t"].includes(sep)) return date;
  if (!["T", "t", " ", "  ", "\t"].includes(sep)) return null;
  const tm = { "09:30": 570, "00:15": 15, "23:30": 1410, "09:30:00": 570, "23:59:59.5": 1439 + 59.5 / 60, "23:03": 1383 }[time];
  if (tm === undefined) return null;
  const zoneMin = { "": null, Z: 0, " Z": 0, "+01:00": 60, "-05:00": -300, "+0200": 120, "+02": 120, "+0130": 90, "-03:30": -210, "+05:45": 345 }[zone];
  if (zoneMin === undefined) return null;
  if (zoneMin === null) return date;
  const utc = tm - zoneMin;
  const utcDay = shift(day, Math.floor(utc / 1440));
  const utcMin = utc - Math.floor(utc / 1440) * 1440;
  const oslo = utcMin + osloOffset(utcDay, utcMin);
  return ymd(shift(utcDay, Math.floor(oslo / 1440)));
}

test("status_date: every cell of date × separator × time × zone × quoting and comment, read by the Status list", async () => {
  const cells: { rel: string; want: string | null; label: string }[] = [];
  const files = new Map<string, string>();
  for (const date of D_DATES) for (const sep of D_SEPS) for (const time of D_TIMES) for (const zone of D_ZONES) for (const w of Object.keys(WRAPS) as Wrap[]) {
    const rel = `plans/p${cells.length}.mdx`;
    const written = WRAPS[w](`${date}${sep}${time}${zone}`);
    files.set(`/w/${rel}`, `---\ntitle: P\nplan_status: in-flight\nstatus_date: ${written}\n---\n\nBody.\n`);
    cells.push({ rel, want: statusDayWant(date, sep, time, zone, w), label: JSON.stringify(written) });
  }
  const deps = {
    now: () => Date.UTC(2026, 11, 12, 12),
    index: async () => ({ pages: cells.map((c) => ({ relPath: c.rel, title: "P", plan_status: "in-flight" })), readerConfig: null }),
    sweepResult: async () => null,
    sweepState: async () => null,
    prodClaimWikis: () => [],
    lineBehindWikis: () => [],
    readFile: async (abs: string) => files.get(abs) ?? null,
  } as unknown as PlanStatusDeps;
  const body = await statusListFor({ name: "w", root: "/w", source: "extra" } as WikiRegistryEntry, deps);
  const got = new Map(body!.rows.map((r) => [r.relPath, r.statusDate]));
  const red = cells.filter((c) => got.get(c.rel) !== c.want).map((c) => `${c.label}: want ${c.want ?? "∅"}, got ${got.get(c.rel) ?? "∅"}`);
  expect(cells.length).toBe(10 * 7 * 12 * 14 * 10);
  if (red.length) throw new Error(`status_date: ${red.length} of ${cells.length} cells red, e.g.\n${red.slice(0, SHOW).join("\n")}`);
});
