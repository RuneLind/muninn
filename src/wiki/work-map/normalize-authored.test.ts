/**
 * Effort-names P2, the read side: an authored name (`effort_label:` on the
 * effort's head page) through normalize — the label wins, the growth baseline,
 * the proposal rules and `formerNames`. Night after night, each run's output
 * is the next run's previous map, as in production.
 */
import { describe, expect, test } from "bun:test";

import { effortLabelsOf } from "./ids.ts";
import { normalizeWorkMapAnswer, type DeclaredEfforts, type NormalizedMap } from "./normalize.ts";
import { workMapAnswerSchema, type WorkMap, type WorkMapAnswerInput, type WorkMapEffort } from "./schema.ts";

const DAY = 86_400_000;
const NIGHT1 = Date.parse("2026-10-20T03:00:00Z");
const NIGHT2 = NIGHT1 + DAY;
const NIGHT3 = NIGHT2 + DAY;

type Effort = WorkMapAnswerInput["efforts"][number];
const effort = (id: string, pages: Effort["pages"], over: Partial<Effort> = {}): Effort => ({
  id,
  name: `${id} model`,
  aliases: [],
  oneLine: "",
  state: "active",
  pages,
  why: "",
  confidence: 0.8,
  next: "",
  related: [],
  ...over,
});

interface IdxPage {
  relPath: string;
  effort?: string;
  effortLabel?: string;
  effortLabelDeclined?: string;
  added?: number;
  gitTouchedMs?: number;
  status_date?: string;
}

type Prev = Pick<WorkMap, "efforts" | "retired"> | null;

/** One run: `active` are the digest's pages (short id → relPath, all in `index`). */
function night(o: { now: number; index: IdxPage[]; active: string[]; efforts: Effort[]; previous: Prev }): NormalizedMap {
  const rel = new Map(o.active.map((r, i) => [`p${i + 1}`, r]));
  const id = new Map(o.active.map((r, i) => [r, `p${i + 1}`]));
  const declared: DeclaredEfforts = {
    pages: new Map(o.index.flatMap((p) => (p.effort ? [[p.relPath, p.effort] as const] : []))),
    previous: o.previous,
    lastWorkMs: () => 0,
    labels: effortLabelsOf(o.index),
  };
  const efforts = o.efforts.map((e) => ({ ...e, pages: e.pages.map((p) => ({ ...p, id: id.get(p.id) ?? p.id })) }));
  const answer = workMapAnswerSchema.parse({ summary: "", needsYou: [], themes: [], efforts, loose: [] });
  return normalizeWorkMapAnswer(answer, {
    rel,
    nowMs: o.now,
    sessionsSinceMs: o.now - 8 * DAY,
    gitTouches: new Map(),
    workEvents: () => undefined,
    declared,
    addedMs: (r) => o.index.find((p) => p.relPath === r)?.added ?? 0,
    indexPaths: new Set(o.index.map((p) => p.relPath)),
  });
}
const prevOf = (m: NormalizedMap): Prev => ({ efforts: m.efforts, retired: m.retired });
const find = (m: NormalizedMap, id: string): WorkMapEffort => m.efforts.find((e) => e.id === id)!;
const pg = (id: string) => ({ id, role: "plan" as const });

/** A previous map where `alpha` is unauthored and named «Alpha old». */
function unauthoredPrev(pages: string[]): Prev {
  return {
    efforts: [
      { id: "alpha", name: "Alpha old", aliases: [], oneLine: "", state: "active", pages: pages.map(pg), why: "", confidence: 1, next: "", related: [], daily: [] },
    ],
    retired: [],
  };
}

const OLD = NIGHT1 - 30 * DAY;
const base: IdxPage[] = [
  { relPath: "plans/alpha.mdx", effort: "alpha", effortLabel: "Alpha work", added: OLD },
  { relPath: "archive/alpha-report.mdx", added: OLD },
  { relPath: "plans/beta.mdx", added: OLD },
];
const ACTIVE = ["plans/alpha.mdx", "archive/alpha-report.mdx"];

/** Night 1: the label is new, so the run re-baselines. */
function firstNight(index: IdxPage[] = base) {
  return night({
    now: NIGHT1,
    index,
    active: ACTIVE,
    efforts: [effort("alpha", [pg("plans/alpha.mdx"), pg("archive/alpha-report.mdx")])],
    previous: unauthoredPrev(ACTIVE),
  });
}

describe("the authored name", () => {
  test("wins over the model's name, and the run stores what it saw", () => {
    const a = find(firstNight(), "alpha");
    expect(a.name).toBe("Alpha work");
    expect(a.authoredName).toBe("Alpha work");
    expect(a.authoredAtMs).toBe(NIGHT1);
    expect(a.authoredPages!.sort()).toEqual(["archive/alpha-report.mdx", "plans/alpha.mdx"]);
    expect(a.authoredDeclined).toBeUndefined();
  });

  test("wins on step 4's restore too", () => {
    const n1 = firstNight();
    // The model forgets alpha; its declared page brings it back from the previous map.
    const n2 = night({ now: NIGHT2, index: base, active: ACTIVE, efforts: [effort("other", [pg("archive/alpha-report.mdx")])], previous: prevOf(n1) });
    const a = find(n2, "alpha");
    expect(a.state).toBe("quiet");
    expect(a.name).toBe("Alpha work");
    expect(a.authoredName).toBe("Alpha work");
  });

  test("is kept when the head page has left the active set", () => {
    const n1 = firstNight();
    const n2 = night({
      now: NIGHT2,
      index: base,
      active: ["archive/alpha-report.mdx"],
      efforts: [effort("alpha", [pg("archive/alpha-report.mdx")])],
      previous: prevOf(n1),
    });
    expect(find(n2, "alpha").name).toBe("Alpha work");
  });
});

describe("formerNames", () => {
  test("the pre-Rename name lands in aliases; a nightly model name does not join", () => {
    const n1 = firstNight();
    expect(find(n1, "alpha").formerNames).toEqual(["Alpha old"]);
    expect(find(n1, "alpha").aliases).toContain("Alpha old");
    const n2 = night({ now: NIGHT2, index: base, active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx")], { name: "Model idea" })], previous: prevOf(n1) });
    const a = find(n2, "alpha");
    expect(a.formerNames).toEqual(["Alpha old"]);
    expect(a.aliases).not.toContain("Model idea");
  });

  test("newest first, capped at 3, never the label", () => {
    let prev = firstNight();
    let now = NIGHT1;
    for (const label of ["Second", "Third", "Fourth", "Alpha old"]) {
      now += DAY;
      const index = base.map((p) => (p.effortLabel ? { ...p, effortLabel: label } : p));
      prev = night({ now, index, active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx")])], previous: prevOf(prev) });
    }
    const a = find(prev, "alpha");
    expect(a.name).toBe("Alpha old");
    expect(a.formerNames).toEqual(["Fourth", "Third", "Second"]);
  });

  test("an unauthored effort stores no authored fields; a removed label clears them and joins formerNames", () => {
    const plain = night({ now: NIGHT1, index: base.map(({ effortLabel: _l, ...p }) => p), active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx")])], previous: unauthoredPrev(ACTIVE) });
    const p = find(plain, "alpha");
    for (const k of ["authoredName", "authoredDeclined", "authoredPages", "authoredAtMs", "authoredDayPages", "formerNames"] as const) expect(p[k]).toBeUndefined();

    const n1 = firstNight();
    const removed = night({ now: NIGHT2, index: base.map(({ effortLabel: _l, ...p }) => p), active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx")])], previous: prevOf(n1) });
    const a = find(removed, "alpha");
    expect(a.name).toBe("alpha model");
    expect(a.authoredName).toBeUndefined();
    expect(a.authoredPages).toBeUndefined();
    expect(a.authoredAtMs).toBeUndefined();
    expect(a.formerNames).toEqual(["Alpha work", "Alpha old"]);
    expect(a.aliases).toEqual(expect.arrayContaining(["Alpha work", "Alpha old"]));
    // The next night holds them as they are: the lost label joins once.
    const n3 = night({ now: NIGHT3, index: base.map(({ effortLabel: _l, ...p }) => p), active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx")])], previous: prevOf(removed) });
    expect(find(n3, "alpha").formerNames).toEqual(["Alpha work", "Alpha old"]);
  });
  test("a lost label joins formerNames under the same cap of 3, newest first", () => {
    // Three relabels leave formerNames full; then the label goes.
    let prev = firstNight();
    let now = NIGHT1;
    for (const label of ["Second", "Third", "Fourth"]) {
      now += DAY;
      const index = base.map((p) => (p.effortLabel ? { ...p, effortLabel: label } : p));
      prev = night({ now, index, active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx")])], previous: prevOf(prev) });
    }
    expect(find(prev, "alpha").formerNames).toEqual(["Third", "Second", "Alpha work"]);
    const lost = night({ now: now + DAY, index: base.map(({ effortLabel: _l, ...p }) => p), active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx")])], previous: prevOf(prev) });
    expect(find(lost, "alpha").formerNames).toEqual(["Fourth", "Third", "Second"]);
  });
});

describe("growth against the baseline", () => {
  const propose = { proposedName: "Alpha and beta", proposedWhy: "beta joined" };

  test("no growth: the proposal is dropped", () => {
    const n1 = firstNight();
    const n2 = night({ now: NIGHT2, index: base, active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx"), pg("archive/alpha-report.mdx")], propose)], previous: prevOf(n1) });
    expect(find(n2, "alpha").proposedName).toBeUndefined();
  });

  test("a new declared plan joined: the proposal is kept", () => {
    const n1 = firstNight();
    const index = base.map((p) => (p.relPath === "plans/beta.mdx" ? { ...p, effort: "alpha" } : p));
    const n2 = night({ now: NIGHT2, index, active: [...ACTIVE, "plans/beta.mdx"], efforts: [effort("alpha", [pg("plans/alpha.mdx")], propose)], previous: prevOf(n1) });
    const a = find(n2, "alpha");
    expect(a.pages.map((p) => p.id)).toContain("plans/beta.mdx");
    expect(a.proposedName).toBe("Alpha and beta");
  });

  test("an undeclared page added after the re-baselining day counts", () => {
    const index = [...base, { relPath: "blogs/new.mdx", added: NIGHT2 - 3600_000 }];
    const n1 = firstNight(base);
    const n2 = night({ now: NIGHT2, index, active: [...ACTIVE, "blogs/new.mdx"], efforts: [effort("alpha", [pg("plans/alpha.mdx"), pg("blogs/new.mdx")], propose)], previous: prevOf(n1) });
    expect(find(n2, "alpha").proposedName).toBe("Alpha and beta");
  });

  test("a page back from one night in loose is not counted", () => {
    const n1 = firstNight();
    const n2 = night({ now: NIGHT2, index: base, active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx")])], previous: prevOf(n1) });
    expect(n2.loose).toContain("archive/alpha-report.mdx");
    const n3 = night({ now: NIGHT3, index: base, active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx"), pg("archive/alpha-report.mdx")], propose)], previous: prevOf(n2) });
    expect(find(n3, "alpha").proposedName).toBeUndefined();
  });

  test("an old declared page coming back into the window is not counted", () => {
    const index = [...base, { relPath: "plans/alpha-old.mdx", effort: "alpha", added: OLD - 100 * DAY }];
    const n1 = firstNight(index);
    expect(find(n1, "alpha").authoredPages).toContain("plans/alpha-old.mdx");
    const n2 = night({ now: NIGHT2, index, active: [...ACTIVE, "plans/alpha-old.mdx"], efforts: [effort("alpha", [pg("plans/alpha.mdx")], propose)], previous: prevOf(n1) });
    expect(find(n2, "alpha").pages.map((p) => p.id)).toContain("plans/alpha-old.mdx");
    expect(find(n2, "alpha").proposedName).toBeUndefined();
  });

  test("a declared plan moved from plans/ to archive/ is not counted", () => {
    const n1 = firstNight();
    const moved = base.map((p) => (p.relPath === "plans/alpha.mdx" ? { ...p, relPath: "archive/alpha.mdx" } : p));
    const n2 = night({ now: NIGHT2, index: moved, active: ["archive/alpha.mdx", "archive/alpha-report.mdx"], efforts: [effort("alpha", [pg("archive/alpha.mdx")], propose)], previous: prevOf(n1) });
    const a = find(n2, "alpha");
    expect(a.proposedName).toBeUndefined();
    expect(a.authoredPages).toContain("archive/alpha.mdx");
    expect(a.authoredPages).not.toContain("plans/alpha.mdx");
  });

  test("an undeclared effort page moved to archive/ is not growth", () => {
    const n1 = firstNight();
    const moved = base.map((p) => (p.relPath === "archive/alpha-report.mdx" ? { ...p, relPath: "archive/2026/alpha-report.mdx", added: NIGHT2 - 1000 } : p));
    const n2 = night({
      now: NIGHT2,
      index: moved,
      active: ["plans/alpha.mdx", "archive/2026/alpha-report.mdx"],
      efforts: [effort("alpha", [pg("plans/alpha.mdx"), pg("archive/2026/alpha-report.mdx")], propose)],
      previous: prevOf(n1),
    });
    expect(find(n2, "alpha").proposedName).toBeUndefined();
  });

  test("a declared page moved to a stem two declared pages share is carried to both; paths compare normalized", () => {
    const n1 = firstNight();
    const moved: IdxPage[] = [
      { relPath: "Archive/Alpha.mdx", effort: "alpha", effortLabel: "Alpha work", added: OLD },
      { relPath: "archive/x/alpha.mdx", effort: "alpha", added: OLD },
      { relPath: "archive/alpha-report.mdx", added: OLD },
    ];
    const n2 = night({ now: NIGHT2, index: moved, active: ["Archive/Alpha.mdx", "archive/alpha-report.mdx"], efforts: [effort("alpha", [pg("Archive/Alpha.mdx")])], previous: prevOf(n1) });
    expect(find(n2, "alpha").authoredPages!.sort()).toEqual(["Archive/Alpha.mdx", "archive/alpha-report.mdx", "archive/x/alpha.mdx"]);
  });

  test("on the re-baselining UTC day: a page from before the run does not count, one added after it does, one from the day before does not", () => {
    const dayStart = Math.floor(NIGHT1 / DAY) * DAY;
    const index = [
      ...base,
      { relPath: "blogs/morning.mdx", added: dayStart + 1000 },
      { relPath: "blogs/yesterday.mdx", added: dayStart - 1000 },
    ];
    const n1 = firstNight(index);
    expect(find(n1, "alpha").authoredDayPages).toEqual(["blogs/morning.mdx"]);
    const later = [...index, { relPath: "blogs/afternoon.mdx", added: NIGHT1 + 3600_000 }];
    const run = (pages: string[]) =>
      find(night({ now: NIGHT2, index: later, active: [...ACTIVE, ...pages], efforts: [effort("alpha", [pg("plans/alpha.mdx"), ...pages.map(pg)], propose)], previous: prevOf(n1) }), "alpha");
    expect(run(["blogs/morning.mdx"]).proposedName).toBeUndefined();
    expect(run(["blogs/yesterday.mdx"]).proposedName).toBeUndefined();
    expect(run(["blogs/afternoon.mdx"]).proposedName).toBe("Alpha and beta");
  });

  test("a page added after the re-baselining run started is not in the day set, and counts as growth next night", () => {
    // The index is read at the run's start; a page written while the run goes is newer than nowMs.
    const index = [...base, { relPath: "blogs/during.mdx", added: NIGHT1 + 60_000 }];
    const n1 = firstNight(index);
    expect(find(n1, "alpha").authoredDayPages).toEqual([]);
    const n2 = night({ now: NIGHT2, index, active: [...ACTIVE, "blogs/during.mdx"], efforts: [effort("alpha", [pg("plans/alpha.mdx"), pg("blogs/during.mdx")], propose)], previous: prevOf(n1) });
    expect(find(n2, "alpha").proposedName).toBe("Alpha and beta");
  });

  test("a day page renamed only in case is still the same page (compared through normalizeRelPath)", () => {
    const dayStart = Math.floor(NIGHT1 / DAY) * DAY;
    const n1 = firstNight([...base, { relPath: "blogs/Morning.mdx", added: dayStart + 1000 }]);
    const after = [...base, { relPath: "blogs/morning.mdx", added: dayStart + 1000 }];
    const n2 = night({ now: NIGHT2, index: after, active: [...ACTIVE, "blogs/morning.mdx"], efforts: [effort("alpha", [pg("plans/alpha.mdx"), pg("blogs/morning.mdx")], propose)], previous: prevOf(n1) });
    expect(find(n2, "alpha").proposedName).toBeUndefined();
  });

  test("a day page stays out of growth after an unrelated page with its stem is deleted", () => {
    const dayStart = Math.floor(NIGHT1 / DAY) * DAY;
    const index = [...base, { relPath: "blogs/morning.mdx", added: dayStart + 1000 }, { relPath: "notes/morning.mdx", added: OLD }];
    const n1 = firstNight(index);
    const after = index.filter((p) => p.relPath !== "notes/morning.mdx");
    const n2 = night({ now: NIGHT2, index: after, active: [...ACTIVE, "blogs/morning.mdx"], efforts: [effort("alpha", [pg("plans/alpha.mdx"), pg("blogs/morning.mdx")], propose)], previous: prevOf(n1) });
    expect(find(n2, "alpha").proposedName).toBeUndefined();
  });
});

describe("the proposal on an authored effort", () => {
  const grownIndex = base.map((p) => (p.relPath === "plans/beta.mdx" ? { ...p, effort: "alpha" } : p));
  const grownActive = [...ACTIVE, "plans/beta.mdx"];
  const grow = (previous: Prev, now: number, over: Partial<Effort> = {}, index = grownIndex) =>
    night({ now, index, active: grownActive, efforts: [effort("alpha", [pg("plans/alpha.mdx")], over)], previous });

  test("carries forward on a night the model returns none and no new pages came", () => {
    const n2 = grow(prevOf(firstNight()), NIGHT2, { proposedName: "Alpha and beta", proposedWhy: "beta" });
    expect(find(n2, "alpha").proposedName).toBe("Alpha and beta");
    const n3 = grow(prevOf(n2), NIGHT3);
    expect(find(n3, "alpha").proposedName).toBe("Alpha and beta");
    expect(find(n3, "alpha").proposedWhy).toBe("beta");
  });

  test("carries forward when step 4 restores the effort", () => {
    const n2 = grow(prevOf(firstNight()), NIGHT2, { proposedName: "Alpha and beta" });
    const n3 = night({ now: NIGHT3, index: grownIndex, active: grownActive, efforts: [effort("other", [pg("archive/alpha-report.mdx")])], previous: prevOf(n2) });
    expect(find(n3, "alpha").state).toBe("quiet");
    expect(find(n3, "alpha").proposedName).toBe("Alpha and beta");
  });

  test("a model proposal equal to the label is dropped and the previous, different one carries", () => {
    const n2 = grow(prevOf(firstNight()), NIGHT2, { proposedName: "Alpha and beta" });
    const n3 = grow(prevOf(n2), NIGHT3, { proposedName: "alpha  WORK" });
    expect(find(n3, "alpha").proposedName).toBe("Alpha and beta");
  });

  test("nothing carries on an unauthored effort", () => {
    const plain = base.map(({ effortLabel: _l, ...p }) => p);
    const n1 = night({ now: NIGHT1, index: plain, active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx")], { proposedName: "Better" })], previous: unauthoredPrev(ACTIVE) });
    expect(find(n1, "alpha").proposedName).toBe("Better");
    const n2 = night({ now: NIGHT2, index: plain, active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx")])], previous: prevOf(n1) });
    expect(find(n2, "alpha").proposedName).toBeUndefined();
  });

  test("nothing carries when the previous proposal equals the label or the declined value", () => {
    const n2 = grow(prevOf(firstNight()), NIGHT2, { proposedName: "Alpha and beta" });
    // Rename by hand to the proposal: the label now equals it (a re-baseline, then no growth).
    const renamed = grownIndex.map((p) => (p.effortLabel ? { ...p, effortLabel: "Alpha and beta" } : p));
    const n3 = grow(prevOf(n2), NIGHT3, {}, renamed);
    expect(find(n3, "alpha").proposedName).toBeUndefined();
    // Grown again with the label the same: the previous proposal (none now) cannot come back.
    const more = [...renamed, { relPath: "plans/gamma.mdx", effort: "alpha", added: NIGHT3 + 1000 }];
    const n4 = night({ now: NIGHT3 + DAY, index: more, active: [...grownActive, "plans/gamma.mdx"], efforts: [effort("alpha", [pg("plans/alpha.mdx")])], previous: prevOf(n3) });
    expect(find(n4, "alpha").proposedName).toBeUndefined();

    // Keep: the label stays, the proposal is declined; a carried copy of it would equal the declined value.
    const kept = grownIndex.map((p) => (p.effortLabel ? { ...p, effortLabelDeclined: "Alpha and beta" } : p));
    const k3 = grow(prevOf(n2), NIGHT3, {}, kept);
    expect(find(k3, "alpha").proposedName).toBeUndefined();
    const k4 = night({ now: NIGHT3 + DAY, index: [...kept, { relPath: "plans/gamma.mdx", effort: "alpha", added: NIGHT3 + 1000 }], active: [...grownActive, "plans/gamma.mdx"], efforts: [effort("alpha", [pg("plans/alpha.mdx")])], previous: prevOf(n2) });
    expect(find(k4, "alpha").proposedName).toBeUndefined();
  });

  test("a declined proposal is dropped", () => {
    const declined = grownIndex.map((p) => (p.effortLabel ? { ...p, effortLabelDeclined: "Alpha and beta" } : p));
    const n1 = night({ now: NIGHT1, index: declined, active: ACTIVE, efforts: [effort("alpha", [pg("plans/alpha.mdx")])], previous: unauthoredPrev(ACTIVE) });
    const more = [...declined, { relPath: "plans/gamma.mdx", effort: "alpha", added: NIGHT2 - 1000 }];
    const n2 = night({ now: NIGHT2, index: more, active: [...ACTIVE, "plans/gamma.mdx"], efforts: [effort("alpha", [pg("plans/alpha.mdx")], { proposedName: "alpha and BETA" })], previous: prevOf(n1) });
    expect(find(n2, "alpha").proposedName).toBeUndefined();
  });

  test("Keep on an authored effort re-baselines through the declined value alone; a reworded proposal next night is dropped", () => {
    const n2 = grow(prevOf(firstNight()), NIGHT2, { proposedName: "Alpha and beta" });
    expect(find(n2, "alpha").proposedName).toBe("Alpha and beta");
    const kept = grownIndex.map((p) => (p.effortLabel ? { ...p, effortLabelDeclined: "Alpha and beta" } : p));
    const n3 = grow(prevOf(n2), NIGHT3, {}, kept);
    const a = find(n3, "alpha");
    expect(a.authoredAtMs).toBe(NIGHT3);
    expect(a.authoredPages).toContain("plans/beta.mdx");
    const n4 = grow(prevOf(n3), NIGHT3 + DAY, { proposedName: "Alpha plus beta" }, kept);
    expect(find(n4, "alpha").proposedName).toBeUndefined();
  });
});

describe("a label that moved with its page (D3)", () => {
  // Night 1: alpha authored by plans/alpha.mdx; beta declared by plans/beta.mdx.
  const index1 = (betaLabel?: { effortLabel: string; status_date: string }): IdxPage[] => [
    { relPath: "plans/alpha.mdx", effort: "alpha", effortLabel: "Alpha work", status_date: "2026-10-01", added: OLD },
    { relPath: "archive/alpha-report.mdx", effort: "alpha", added: OLD },
    { relPath: "plans/beta.mdx", effort: "beta", added: OLD, ...betaLabel },
  ];
  const both = [...ACTIVE, "plans/beta.mdx"];
  const prev: Prev = {
    efforts: [
      ...unauthoredPrev(ACTIVE)!.efforts,
      { id: "beta", name: "Beta old", aliases: [], oneLine: "", state: "active", pages: [pg("plans/beta.mdx")], why: "", confidence: 1, next: "", related: [], daily: [] },
    ],
    retired: [],
  };
  /** Night 1 on `index`, then night 2 after alpha's head page is re-declared into beta by hand. */
  const moveNights = (index: IdxPage[]) => {
    const n1 = night({ now: NIGHT1, index, active: both, efforts: [effort("alpha", [pg("plans/alpha.mdx")]), effort("beta", [pg("plans/beta.mdx")])], previous: prev });
    const index2 = index.map((p) => (p.relPath === "plans/alpha.mdx" ? { ...p, effort: "beta" } : p));
    const n2 = night({
      now: NIGHT2,
      index: index2,
      active: both,
      efforts: [effort("alpha", [pg("archive/alpha-report.mdx")]), effort("beta", [pg("plans/beta.mdx")], { proposedName: "Alpha and beta", proposedWhy: "alpha's plan moved in" })],
      previous: prevOf(n1),
    });
    return { n1, a: find(n2, "alpha"), b: find(n2, "beta") };
  };

  test("the destination takes the name and re-baselines; the source gets the run's name and keeps the label in formerNames", () => {
    const { n1, a, b } = moveNights(index1());
    expect(find(n1, "beta").authoredName).toBeUndefined();
    expect(b.name).toBe("Alpha work");
    expect(b.authoredName).toBe("Alpha work");
    expect(b.authoredAtMs).toBe(NIGHT2);
    expect(b.pages.map((p) => p.id)).toContain("plans/alpha.mdx");
    expect(b.authoredPages).toContain("plans/alpha.mdx");
    // The label is new to beta, so the move is the baseline, not growth.
    expect(b.proposedName).toBeUndefined();
    expect(b.formerNames).toEqual(["beta model"]);

    expect(a.name).toBe("alpha model");
    for (const k of ["authoredName", "authoredDeclined", "authoredPages", "authoredAtMs", "authoredDayPages"] as const) expect(a[k]).toBeUndefined();
    expect(a.formerNames).toEqual(["Alpha work", "Alpha old"]);
    expect(a.aliases).toContain("Alpha work");
  });

  test("when the model keeps the lost label as the left effort's name, it is the name and not a former name", () => {
    const n1 = night({ now: NIGHT1, index: index1(), active: both, efforts: [effort("alpha", [pg("plans/alpha.mdx")]), effort("beta", [pg("plans/beta.mdx")])], previous: prev });
    const index2 = index1().map((p) => (p.relPath === "plans/alpha.mdx" ? { ...p, effort: "beta" } : p));
    const n2 = night({
      now: NIGHT2,
      index: index2,
      active: both,
      efforts: [effort("alpha", [pg("archive/alpha-report.mdx")], { name: "Alpha work" }), effort("beta", [pg("plans/beta.mdx")])],
      previous: prevOf(n1),
    });
    const a = find(n2, "alpha");
    expect(a.name).toBe("Alpha work");
    expect(a.authoredName).toBeUndefined();
    expect(a.formerNames).toEqual(["Alpha old"]);
    expect(a.aliases).not.toContain("Alpha work");
    expect(find(n2, "beta").name).toBe("Alpha work");
  });

  test("when the destination's own label stays its head, it keeps its name and the moved page is growth", () => {
    const { a, b } = moveNights(index1({ effortLabel: "Beta work", status_date: "2026-10-25" }));
    expect(b.name).toBe("Beta work");
    expect(b.authoredAtMs).toBe(NIGHT1);
    expect(b.proposedName).toBe("Alpha and beta");
    expect(a.name).toBe("alpha model");
    expect(a.formerNames).toEqual(["Alpha work", "Alpha old"]);
  });
});
