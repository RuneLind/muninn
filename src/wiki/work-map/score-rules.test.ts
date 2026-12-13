/**
 * The Respond score's written rules (`respond-score.ts` header) as a table:
 * every cell of the cross product of the inputs it reads, with due scored and
 * not, against an oracle that encodes the numbered rules from lookup tables and
 * never calls the code under test.
 */
import { expect, test } from "bun:test";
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
