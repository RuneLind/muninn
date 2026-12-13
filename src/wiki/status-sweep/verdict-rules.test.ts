/**
 * The written rules of «Jira is behind», «Facts moved», «PR not on the page»
 * and the Copy Jira comment (`verdicts.ts` header), run as tables: every cell
 * of the cross product of the swept fields each rule reads, its expected
 * outcome from the oracles below. The oracles encode the header's numbered
 * rules on their own and never call the code under test.
 */
import { expect, test } from "bun:test";
import { jiraCommentText, sweptJira, sweptPrs } from "./status-row.ts";
import { VERDICT_TABLE, type CurrentHalf, type VerdictContext } from "./verdicts.ts";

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
const TITLES = { A: `${A}: first part`, B: `${B} second part`, both: `${A} og ${B}`, neither: "Rydd opp 110 og 120", missing: undefined } as const;
type TitleId = keyof typeof TITLES;
const TITLE_IDS = Object.keys(TITLES) as TitleId[];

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
function prCases(): PrsCase[] {
  const out: PrsCase[] = [null, []];
  for (const t of TITLE_IDS) out.push([{ n: 1, state: "MERGED", day: "2026-12-03", title: t }]);
  for (const t1 of TITLE_IDS) for (const t2 of TITLE_IDS)
    out.push([{ n: 1, state: "MERGED", day: "2026-12-03", title: t1 }, { n: 2, state: "MERGED", day: "2026-12-07", title: t2 }]);
  out.push([{ n: 3, state: "MERGED", day: undefined, title: "A" }]); // merged, no merge day
  out.push([{ n: 4, state: "OPEN", day: undefined, title: "both" }]); // not merged: no fact
  return out;
}
const KEY_CASES = keyCases();
const PR_CASES = prCases();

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
const ctx = (jiraOn: boolean): VerdictContext => ({ jiraOn, prodClaimOn: false, today: "2026-12-12" });

// ── the oracles: the header's rules, encoded on their own ────────────────────
const carries = (title: string, key: string) => {
  const n = key.split("-")[1]!;
  return (` ${title} `).split(/[^0-9A-Za-z_]+/).includes(n);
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
interface Result { cells: number; red: string[] }
function check(label: string, want: Want, got: { kind: string; reason?: string }, red: string[]) {
  const ok = got.kind === want.kind && (want.names ?? []).every((n) => (got.reason ?? "").includes(n));
  if (!ok) red.push(`${label}: want ${want.kind}${want.names ? ` naming ${want.names.join(",")}` : ""}, got ${got.kind}${got.reason ? ` (${got.reason})` : ""}`);
}
const keysLabel = (k: KeysCase) => (k ? `[${k.map((x) => `${x.key}:${x.status ?? "∅"}@${x.changed ?? "∅"}`).join(" ")}]` : "jira∅");
const prsLabel = (p: PrsCase) => (p ? `[${p.map((x) => `#${x.n}${x.state === "OPEN" ? "open" : ""}@${x.day ?? "∅"}:${x.title}`).join(" ")}]` : "prs∅");
const report = (name: string, r: Result) => {
  if (r.red.length) throw new Error(`${name}: ${r.red.length} of ${r.cells} cells red, e.g.\n${r.red.slice(0, 12).join("\n")}`);
};

test("Jira is behind: every cell of Jira on/off × Jira rows × own keys' status and change day × merged PRs and titles", () => {
  const r: Result = { cells: 0, red: [] };
  for (const jiraOn of [true, false]) for (const keys of KEY_CASES) for (const prs of PR_CASES) {
    r.cells++;
    const got = VERDICT_TABLE["jira-behind"]({ swept: sweptRow(keys, prs), cur: cur("2026-11-01"), ctx: ctx(jiraOn) }) as { kind: string; reason?: string };
    check(`jira ${jiraOn ? "on" : "off"} ${keysLabel(keys)} ${prsLabel(prs)}`, jiraBehindWant(jiraOn, keys, prs), got, r.red);
  }
  expect(r.cells).toBe(2 * 602 * 34);
  report("Jira is behind", r);
});

test("Facts moved: every cell of Jira on/off × Jira rows × own keys × merged PRs × status_date", () => {
  const r: Result = { cells: 0, red: [] };
  for (const jiraOn of [true, false]) for (const keys of KEY_CASES) for (const prs of PR_CASES) for (const sd of [null, "2026-11-01", "2026-12-04", "2026-12-31"]) {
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
  expect(r.cells).toBe(602 * 34);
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
