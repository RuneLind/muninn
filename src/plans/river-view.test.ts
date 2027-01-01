import { describe, expect, test } from "bun:test";
import { dayIso, dayNumber, type RiverPlan } from "./river-types.ts";
import {
  dayText, headline, hits, hitsTitle, matches, monthText, outsideLine, readChoice, shortDay, shortMonth, shortNames, stateLine, stateShort, streamLine, stretches, writeChoice, type RiverChoice,
} from "./river-view.ts";

const D = (iso: string) => dayNumber(iso)!;
const TODAY = D("2026-12-31"); // a Thursday
const plan = (slug: string, o: Partial<RiverPlan> = {}): RiverPlan => ({
  slug, title: slug, url: `/wiki?relPath=plans/${slug}.mdx`, state: "shipped", stream: "boats", born: D("2026-08-01"), work: [], merged: [], stillDays: null, stillFrom: null, tags: [], note: null, steps: 0, firstStep: null, costUSD: null, ...o,
});
const NONE: RiverChoice = { zoom: "all", stream: null, q: "", span: null };

describe("days", () => {
  test("a day goes to a number and back, and what is no day is null", () => {
    expect(dayIso(D("2026-02-28"))).toBe("2026-02-28");
    for (const bad of ["2026-02-30", "2026-13-01", "26-01-01", "", null, undefined, "2026-01-01T10:00"]) expect(dayNumber(bad)).toBeNull();
  });
  test("a day and a month of another year say which", () => {
    expect(dayText(D("2026-11-14"), TODAY)).toBe("14 November");
    expect(dayText(D("2026-11-14"), D("2027-01-01"))).toBe("14 November 2026");
    expect(monthText(D("2026-05-01"), D("2027-01-01"))).toBe("May 2026");
  });
  test("many names of days are written with a few formatters: one costs more than a hundred names", () => {
    const real = Intl.DateTimeFormat;
    let made = 0;
    Intl.DateTimeFormat = new Proxy(real, { construct: (target, args) => (made++, Reflect.construct(target, args)) });
    try {
      for (let d = TODAY - 400; d <= TODAY; d++) for (const say of [dayText, monthText, shortMonth, shortDay]) say(d, TODAY);
    } finally {
      Intl.DateTimeFormat = real;
    }
    expect(made).toBeLessThanOrEqual(6);
  });
});

describe("stretches of time", () => {
  const first = D("2026-10-12");
  test("this week, last week, then the months back to the first plan", () => {
    const s = stretches(TODAY, first);
    expect(s.map((x) => x.label)).toEqual(["This week", "Last week", "December", "November", "October"]);
    expect([dayIso(s[0]!.from), dayIso(s[0]!.to)]).toEqual(["2026-12-28", "2026-12-31"]);
    expect([dayIso(s[1]!.from), dayIso(s[1]!.to)]).toEqual(["2026-12-21", "2026-12-27"]);
    // Cut off at both ends of what there is.
    expect([dayIso(s[2]!.from), dayIso(s[2]!.to)]).toEqual(["2026-12-01", "2026-12-31"]);
    expect([dayIso(s[4]!.from), dayIso(s[4]!.to)]).toEqual(["2026-10-12", "2026-10-31"]);
  });
  test("on a Sunday the week began on the Monday before, on a Monday it begins today", () => {
    expect(dayIso(stretches(D("2026-12-27"), first)[0]!.from)).toBe("2026-12-21");
    expect(dayIso(stretches(D("2026-12-28"), first)[0]!.from)).toBe("2026-12-28");
  });
  test("over New Year the months go on into the old year, and no name comes twice", () => {
    const s = stretches(D("2027-01-31"), D("2025-03-01"));
    expect(s.slice(2, 5).map((x) => x.label)).toEqual(["January", "December", "November"]);
    expect(s).toHaveLength(14);
    expect(new Set(s.map((x) => x.label)).size).toBe(14);
  });
  test("the first day of all has no last week", () => {
    expect(stretches(TODAY, TODAY).map((x) => x.label)).toEqual(["This week", "December"]);
  });
});

describe("short names", () => {
  test("the first telling part of a title, and a file name in words", () => {
    const n = shortNames([
      plan("a", { title: "Plan: The harbour lamp: which bulbs last, and what they cost" }), plan("b", { title: "Boats — short" }),
      plan("c", { title: "crane-log: keep the old lines" }), plan("paint-the-red-shed", { title: "paint-the-red-shed" }),
      plan("e", { title: "New doors (2026-10-01, draft)" }),
    ]);
    expect([...n.values()]).toEqual(["The harbour lamp", "Boats — short", "crane-log: keep the old lines", "Paint the red shed", "New doors"]);
  });
  test("two with the same name get the date in their file name", () => {
    const n = shortNames([plan("yard-check-2026-10-19", { title: "Yard check" }), plan("yard-check-2026-12", { title: "Yard check" }), plan("shed", { title: "Shed" })]);
    expect([...n.values()]).toEqual(["Yard check, 19 October", "Yard check, December", "Shed"]);
  });
  test("two with the same name and no date have their whole title", () => {
    const n = shortNames([plan("a", { title: "Harbour drafter — for every boat" }), plan("b", { title: "Harbour drafter — one page a crane" }), plan("c", { title: "Harbour drafter lamp" })]);
    expect([...n.values()]).toEqual(["Harbour drafter — for every boat", "Harbour drafter — one page a crane", "Harbour drafter lamp"]);
  });
  test("a title that is nothing but a prefix keeps its words", () => {
    expect(shortNames([plan("x", { title: "Plan: " })]).get("x")).toBe("Plan: ");
  });
});

describe("states", () => {
  test("a plan that stands still says the fact and the day, not that it is dead", () => {
    const p = plan("a", { state: "still", stillDays: 47, stillFrom: "merged" });
    expect(stateLine(p, TODAY)).toBe("No pull request merged since 14 November, 47 days ago.");
    expect(stateLine({ ...p, stillFrom: "status" }, TODAY)).toBe("No pull request found. Its status is from 14 November, 47 days ago.");
    expect(stateShort(p)).toBe("nothing merged for 47 days");
  });
  test("work on the page after the last merge is said, so the two days do not seem to disagree", () => {
    const p = plan("a", { state: "still", stillDays: 47, stillFrom: "merged", work: [[TODAY - 47, 25], [TODAY - 3, 9]] });
    expect(stateLine(p, TODAY)).toBe("No pull request merged since 14 November, 47 days ago. The page was worked on until 28 December.");
    expect(stateLine({ ...p, work: [[TODAY - 47, 25]] }, TODAY)).toBe("No pull request merged since 14 November, 47 days ago.");
  });
  test("a day is only said when there was work on it", () => {
    const states = ["moving", "waiting", "blocked", "shipped", "dropped"] as const, work: [number, number][] = [[TODAY - 47, 9]];
    expect(states.map((state) => stateLine(plan("a", { state, work }), TODAY))).toEqual([
      "Running. Last worked on 14 November.", "Written, not under way. Last worked on 14 November.", "Blocked. Last worked on 14 November.", "Shipped. Last worked on 14 November.", "Dropped. Last worked on 14 November.",
    ]);
    expect(states.map((state) => stateLine(plan("a", { state }), TODAY))).toEqual(["Running.", "Written, not under way.", "Blocked.", "Shipped.", "Dropped."]);
  });
  test("the title counts as the board does", () => {
    const all = [plan("a", { state: "moving" }), plan("b", { state: "moving" }), plan("c", { state: "still", steps: 2 }), plan("d", { state: "still" }), plan("e", { state: "waiting", steps: 1 }), plan("f", { state: "unknown" })];
    expect(headline({ plans: all, standstill: { known: true, reason: null } })).toMatchObject({ title: "2 of 5 running plans are moving", running: 5, still: 2, waits: 1, unknown: 1 });
  });
  test("the one that has stood still the longest is named", () => {
    const still = (slug: string, stillDays: number | null) => plan(slug, { state: "still", stillDays });
    expect(headline({ plans: [still("a", 30), still("b", null), still("c", 90), still("d", 50)], standstill: { known: true, reason: null } }).longest?.slug).toBe("c");
    expect(headline({ plans: [plan("a", { state: "moving" })], standstill: { known: true, reason: null } }).longest).toBeNull();
  });
  test("a ledger that cannot tell: no number of moving plans", () => {
    expect(headline({ plans: [plan("a", { state: "unknown" })], standstill: { known: false, reason: "x" } }).title).toBe("1 plan is running");
    expect(streamLine([plan("a", { state: "unknown" }), plan("b")], null, false)).toBe("2 plans, 1 running");
  });
});

describe("what is lit", () => {
  const lamp = plan("harbour-lamp", { title: "The lamp", tags: ["light"], work: [[D("2026-08-10"), 100], [D("2026-09-02"), 4]], merged: [[D("2026-08-10"), "boats#1"]] });
  const shed = plan("shed", { stream: "yard", state: "moving", work: [[D("2026-08-11"), 9]], merged: [[D("2026-08-11"), "boats#1"], [D("2026-08-11"), "boats#2"]] });
  const august: [number, number] = [D("2026-08-01"), D("2026-08-31")], all = stretches(TODAY, D("2026-08-01"));
  test("every word must stand somewhere: name, file name or tags, in any order and case", () => {
    for (const q of ["LAMP harbour", "light", " the  lamp "]) expect(matches(lamp, { ...NONE, q })).toBe(true);
    expect(matches(lamp, { ...NONE, q: "lamp shed" })).toBe(false);
    expect(matches(lamp, { ...NONE, stream: "yard" })).toBe(false);
  });
  test("a stretch takes both its ends, and only days with work", () => {
    expect(matches(lamp, { ...NONE, span: [D("2026-09-02"), D("2026-09-02")] })).toBe(true);
    expect(matches(lamp, { ...NONE, span: [D("2026-08-11"), D("2026-09-01")] })).toBe(false);
  });
  test("a stretch lists by the work in it, a search by state", () => {
    const names = new Map<string, string>();
    expect(hits([shed, lamp], { ...NONE, span: august }, names).map((p) => p.slug)).toEqual(["harbour-lamp", "shed"]);
    expect(hits([lamp, shed], { ...NONE, q: "" }, names).map((p) => p.slug)).toEqual(["shed", "harbour-lamp"]);
  });
  test("the heading counts a pull request on two plans once", () => {
    const c = { ...NONE, span: august };
    expect(hitsTitle([lamp, shed], c, null, all, TODAY)).toBe("2 plans were worked on in August, and 2 pull requests merged");
    expect(hitsTitle([lamp], { ...c, q: "lamp" }, "Boats", all, TODAY)).toBe("1 plan with «lamp» in Boats was worked on in August, and 1 pull request merged");
  });
  test("a stream alone is a list too", () => {
    expect(hitsTitle([lamp], { ...NONE, stream: "boats" }, "Boats", all, TODAY)).toBe("1 plan in Boats");
  });
  test("nothing found is a sentence", () => {
    expect(hitsTitle([], { ...NONE, q: "zz" }, null, all, TODAY)).toBe("No plan has «zz»");
    expect(hitsTitle([], { ...NONE, q: "zz", span: august }, "Boats", all, TODAY)).toBe("No plan has «zz» in Boats and was worked on in August");
    expect(hitsTitle([], { ...NONE, span: august }, "Boats", all, TODAY)).toBe("No plan in Boats was worked on in August");
  });
  test("what six weeks leaves out", () => {
    expect([[0, 4], [1, 1], [1, 4], [3, 4], [4, 4]].map(([n, of]) => outsideLine(n!, of!))).toEqual([
      "",
      "It is not in the picture: it is not running, and was not worked on in these six weeks.",
      "1 of them is not in the picture: it is not running, and was not worked on in these six weeks.",
      "3 of them are not in the picture: they are not running, and were not worked on in these six weeks.",
      "None of them is in the picture: they are not running, and were not worked on in these six weeks.",
    ]);
  });
  test("under a stream: how many move, or how many were worked on then", () => {
    expect(streamLine([shed, lamp], null, true)).toBe("2 plans, 1 moving");
    expect(streamLine([lamp], null, true)).toBe("1 plan, none running");
    expect(streamLine([lamp, plan("x", { state: "still" })], null, true)).toBe("2 plans, none moving");
    expect(streamLine([shed, lamp], august, true)).toBe("2 worked on");
    expect(streamLine([shed, lamp], [D("2026-09-01"), D("2026-09-09")], true)).toBe("1 worked on");
    expect(streamLine([shed], [D("2026-09-01"), D("2026-09-09")], true)).toBe("none worked on");
  });
});

describe("the address", () => {
  const data = { streams: [{ key: "boats", name: "Boats", color: "red" as const }], today: TODAY };
  test("goes out and comes back, and keeps what it does not know", () => {
    const c: RiverChoice = { zoom: "six", stream: "boats", q: "red & «lamp»", span: [D("2026-08-01"), D("2026-08-31")] };
    const s = writeChoice("?count=off", c);
    expect(new URLSearchParams(s).get("count")).toBe("off");
    expect(readChoice(s, data)).toEqual(c);
    expect(writeChoice(s, NONE)).toBe("?count=off");
    expect(writeChoice("", NONE)).toBe("");
  });
  test("a broken one is the whole picture", () => {
    for (const s of ["?zoom=x&stream=none&from=2026-08-31&to=2026-08-01", "?from=2026-08-01", "?from=2027-08-01&to=2027-08-02", "?from=x&to=2026-02-31"]) expect(readChoice(s, data)).toEqual(NONE);
    expect(readChoice("?from=2026-12-30&to=2027-03-01", data).span).toEqual([D("2026-12-30"), TODAY]);
  });
});
