/**
 * The Respond score's written rules (`respond-score.ts` header) as a table:
 * every cell of the cross product of the inputs it reads, with due scored and
 * not, against an oracle that encodes the numbered rules from lookup tables and
 * never calls the code under test.
 *
 * The queue's PR rules (`respond-queue.ts` header, rules 2–4) get the same treatment below.
 */
import { expect, test } from "bun:test";
import { buildRespondQueue } from "./respond-queue.ts";
import { DUE_SCORED, respondScore, type ScoreInput } from "./respond-score.ts";

const TODAY = "2026-12-10";
/** [the due value, its distance in days from TODAY or null when it is no day]. */
const DUES: [string | null, number | null][] = [
  [null, null],
  ["", null],
  ["soon", null],
  ["2026-12-1", null],
  ["2026-12-08", -2],
  ["2026-12-09", -1],
  ["2026-12-10", 0],
  ["2026-12-11", 1],
  ["2026-12-12", 2],
  ["2026-12-13", 3],
  ["2026-12-14", 4],
  ["2026-12-17", 7],
  ["2026-12-18", 8],
  ["2027-01-10", 31],
];
const WAITS = [null, "", "  ", "fag"];
const MOVED = [null, "", "#12 merged 09.12"];
const STATES = [null, "active", "cooling", "quiet", "shipped", "blocked", "proposed", "odd"];
const WAITED = [null, Number.NaN, -4, 0, 2, 2.9, 3, 5, 6, 44, 45, 46, 47.5, 400];
const CLICK = [null, "", "the card recommends A"];

/** Rule 1's points by distance, from a table rather than comparisons. */
const DUE_POINTS: Record<number, number> = { [-2]: 30, [-1]: 30, 0: 30, 1: 30, 2: 20, 3: 20, 4: 10, 7: 10, 8: 0, 31: 0 };
const EFFORT_POINTS: Record<string, number> = { active: 15, cooling: 8 };
/** Rule 5: floor(days / 3) capped at 15, from three or more days. */
const WAITED_POINTS = new Map<number, number>([
  [3, 1], [5, 1], [6, 2], [44, 14], [45, 15], [46, 15], [47.5, 15], [400, 15],
]);

function oracle(dueDist: number | null, waits: string | null, moved: string | null, state: string | null, waited: number | null, click: string | null, scored: boolean) {
  let total = 0;
  let parts = 0;
  if (dueDist !== null) {
    parts += scored ? (DUE_POINTS[dueDist]! > 0 ? 1 : 0) : 1; // off: a 0-point reason
    if (scored) total += DUE_POINTS[dueDist]!;
  }
  if (waits && waits.trim()) (total += 15, parts++);
  if (moved && moved.trim()) (total += 15, parts++);
  if (state && EFFORT_POINTS[state]) (total += EFFORT_POINTS[state]!, parts++);
  if (waited !== null && WAITED_POINTS.has(waited)) (total += WAITED_POINTS.get(waited)!, parts++);
  if (click && click.trim()) (total += 10, parts++);
  const dueNow = scored && dueDist !== null && dueDist <= 1;
  const band = total >= 55 || dueNow ? "now" : total >= 35 ? "week" : "later";
  return { total, parts, band };
}

test("every cell of the score's inputs, due scored and not, matches the oracle", () => {
  const bad: string[] = [];
  let cells = 0;
  for (const scored of [false, true])
    for (const [due, dist] of DUES)
      for (const waits of WAITS)
        for (const moved of MOVED)
          for (const state of STATES)
            for (const waited of WAITED)
              for (const click of CLICK) {
                cells++;
                const input: ScoreInput = { due, today: TODAY, waits, factsMoved: moved, effortState: state, waitedDays: waited, oneClick: click };
                const got = respondScore(input, scored);
                const want = oracle(dist, waits, moved, state, waited, click, scored);
                const sum = got.parts.reduce((n, p) => n + p.points, 0);
                if (got.total !== want.total || got.band !== want.band || got.parts.length !== want.parts || sum !== got.total)
                  bad.push(`${JSON.stringify({ scored, due, waits, moved, state, waited, click })}: got ${got.total}/${got.band}/${got.parts.length}, want ${want.total}/${want.band}/${want.parts}`);
              }
  expect(cells).toBe(2 * DUES.length * WAITS.length * MOVED.length * STATES.length * WAITED.length * CLICK.length);
  expect(bad.slice(0, 10)).toEqual([]);
});

test("due is off by default and says so on the row", () => {
  expect(DUE_SCORED).toBe(false);
  const s = respondScore({ due: "2026-12-10", today: TODAY, waits: null, factsMoved: null, effortState: null, waitedDays: null, oneClick: null });
  expect(s).toEqual({ total: 0, parts: [{ points: 0, reason: "due today, not scored yet" }], band: "later" });
});

test("reasons name what they read", () => {
  const s = respondScore({ due: "2026-12-08", today: TODAY, waits: "fag", factsMoved: "#12 merged", effortState: "cooling", waitedDays: 9, oneClick: "already answered" }, true);
  expect(s.parts.map((p) => `${p.reason} +${p.points}`)).toEqual([
    "due 08.12, 2 d overdue +30",
    "waits: fag +15",
    "the facts moved: #12 merged +15",
    "cooling effort +8",
    "waited 9 d +3",
    "one click: already answered +10",
  ]);
  expect(s.band).toBe("now");
});

// ── The queue's rules 2–4 (`respond-queue.ts` header) as a table ─────────
// Every Needs you item with zero to two PR entries, each entry one of five
// kinds and each PR one of four sweep facts, asked for or not. The oracle reads
// the rules from the lookup table below and never calls the queue or Overview.

type EntryKind = "merged" | "open" | "closed" | "unknown-named" | "unknown-unnamed";
type SweepFact = "none" | "merged-same" | "merged-same-case" | "merged-other";
const KINDS: EntryKind[] = ["merged", "open", "closed", "unknown-named", "unknown-unnamed"];
const SWEEPS: SweepFact[] = ["none", "merged-same", "merged-same-case", "merged-other"];
/** Rule 2: who says the PR is merged. Only an entry that names its repo reads the sweep, and only that repo's PR. */
const MERGED_BY: Record<EntryKind, Record<SweepFact, "github" | "sweep" | null>> = {
  merged: { none: "github", "merged-same": "github", "merged-same-case": "github", "merged-other": "github" },
  open: { none: null, "merged-same": null, "merged-same-case": null, "merged-other": null },
  closed: { none: null, "merged-same": null, "merged-same-case": null, "merged-other": null },
  "unknown-named": { none: null, "merged-same": "sweep", "merged-same-case": "sweep", "merged-other": null },
  "unknown-unnamed": { none: null, "merged-same": null, "merged-same-case": null, "merged-other": null },
};
const STATE: Record<EntryKind, string | null> = { merged: "MERGED", open: "OPEN", closed: "CLOSED", "unknown-named": null, "unknown-unnamed": null };
const SWEPT_ID: Record<SweepFact, ((n: number) => string) | null> = { none: null, "merged-same": (n) => `o/r#${n}`, "merged-same-case": (n) => `O/R#${n}`, "merged-other": (n) => `o/x#${n}` };

function queueOracle(asks: boolean, entries: readonly { pr: number; kind: EntryKind; sweep: SweepFact }[]) {
  const by = entries.map((e) => ({ pr: e.pr, who: MERGED_BY[e.kind][e.sweep] }));
  // Rule 3: Overview's strike, from GitHub's state alone.
  if (asks && entries.length > 0 && entries.every((e) => e.kind === "merged")) return { overtakenBy: entries.map((e) => `GitHub: #${e.pr} merged 09.12`), moved: null };
  const first = by.find((b) => b.who !== null);
  const moved = first ? (first.who === "github" ? `GitHub: #${first.pr} merged 09.12` : `the sweep: #${first.pr} merged 08.12`) : null;
  return { overtakenBy: null, moved };
}

test("every cell of the queue's PR rules (2–4) matches the oracle", () => {
  const singles = KINDS.flatMap((kind) => SWEEPS.map((sweep) => ({ kind, sweep })));
  const sets: { kind: EntryKind; sweep: SweepFact }[][] = [[], ...singles.map((s) => [s]), ...singles.flatMap((a) => singles.map((b) => [a, b]))];
  const bad: string[] = [];
  let cells = 0;
  for (const asks of [true, false])
    for (const set of sets) {
      cells++;
      const entries = set.map((s, i) => ({ ...s, pr: 4 + i }));
      const title = "t";
      const checks = entries.map((e) => ({
        kind: "verify",
        title,
        pr: e.pr,
        state: STATE[e.kind],
        mergedAt: e.kind === "merged" ? "2026-12-09T10:00:00Z" : null,
        asksForIt: asks,
        repo: e.kind === "unknown-unnamed" ? null : "o/r",
      }));
      const prs = entries.flatMap((e) => (SWEPT_ID[e.sweep] ? [{ id: SWEPT_ID[e.sweep]!(e.pr), state: "MERGED", mergedDay: "2026-12-08" }] : []));
      const q = buildRespondQueue({
        needs: [{ kind: "verify", title, pages: ["plans/a.mdx"] }],
        efforts: [],
        done: new Set(),
        checks,
        cards: [],
        status: [{ relPath: "plans/a.mdx", title: "A", verdicts: [], prs }],
        now: Date.UTC(2026, 11, 10, 12),
        today: TODAY,
      });
      const want = queueOracle(asks, entries);
      const banded = [...q.bands.now, ...q.bands.week, ...q.bands.later];
      const got = {
        overtakenBy: q.overtaken[0]?.overtakenBy ?? null,
        moved: banded[0]?.score.parts.find((p) => p.reason.startsWith("the facts moved: "))?.reason.slice("the facts moved: ".length) ?? null,
      };
      const placed = q.overtaken.length + banded.length;
      if (placed !== 1 || JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${JSON.stringify({ asks, set })}: got ${JSON.stringify(got)} (${placed} placed), want ${JSON.stringify(want)}`);
    }
  expect(cells).toBe(2 * (1 + 20 + 400));
  expect({ bad: bad.length, first: bad.slice(0, 6) }).toEqual({ bad: 0, first: [] });
});
