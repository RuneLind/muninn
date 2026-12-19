/**
 * The earlier list through a whole organize run, on a real folder with the
 * real reads and writes and a stub model: the ids the model is shown, an
 * effort coming back, and every file state the run refuses, fails or goes on
 * with (plan `muninn-wiki-rail-tabs`, PR 2). Pages and efforts are invented.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDirSync } from "../../test/temp-dir.ts";
import type { WikiIndex, WikiPageMeta } from "../store.ts";
import { dryRunDeps } from "./dry-run.ts";
import { EARLIER_COPY_FILE, EARLIER_FILE, parseEarlierList, readFileState, serializeEarlierList, UNREADABLE_MAP_FILE, type EarlierList } from "./earlier.ts";
import { __resetWorkMapRunsForTest, startWorkMapRun, type ModelRequest, type WorkMapRunDeps } from "./run.ts";
import { parseWorkMap, type WorkMap } from "./schema.ts";
import { WORK_MAP_FILE } from "./write.ts";

const NOW = Date.parse("2026-10-20T12:00:00Z");
const DAY = 86_400_000;
// Before too: another file in the process may have left the stop hook fired.
beforeEach(() => __resetWorkMapRunsForTest());
afterEach(() => __resetWorkMapRunsForTest());

type Page = Partial<WikiPageMeta> & { relPath: string };
const indexOf = (pages: Page[]) =>
  ({
    pages: pages.map((p) => ({ title: p.relPath, type: "plan", aliases: [], ...p })),
    outgoing: new Map(),
    resolve: () => undefined,
    work: { asOfMs: NOW, sinceMs: NOW - 8 * DAY, threads: [] },
    workedCoverage: { matched: 2, total: 2, returned: 2, asOfMs: NOW },
    gitTouches: new Map(),
    gitMetadataFilter: { degraded: false },
  }) as unknown as WikiIndex;

const storedEffort = (id: string, pages: string[]) => ({
  id, name: id, aliases: [], oneLine: `${id} line`, state: "active", pages: pages.map((p) => ({ id: p, role: "plan" })), why: "", confidence: 1, next: "", related: [], daily: [],
});
const storedMap = (efforts: unknown[], over: object = {}) =>
  ({
    version: 1, wiki: "garden", runAtMs: NOW - DAY, model: "m",
    coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 2, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
    summary: "", needsYou: [], themes: [], efforts, loose: [], ...over,
  }) as unknown as WorkMap;
const answer = (...efforts: { id: string; pages: string[] }[]) =>
  JSON.stringify({ summary: "", needsYou: [], themes: [], loose: [], efforts: efforts.map((e) => ({ id: e.id, name: e.id, oneLine: "model line", state: "active", pages: e.pages.map((p) => ({ id: p, role: "plan" })) })) });

const POND: EarlierList = {
  version: 1,
  entries: [{ id: "pond", name: "The pond", state: "shipped", oneLine: "Dug and filled.", pages: [{ id: "plans/pond.mdx", role: "plan", source: "map" }, { id: "plans/fish.mdx", role: "report", source: "map" }] }],
  edges: [{ id: "pond", from: [["plans/fish.mdx", "plans/pond.mdx"]] }],
};
/** rake is active work; pond and fish are old. */
const PAGES: Page[] = [
  { relPath: "plans/rake.mdx", workedMs: NOW - DAY },
  { relPath: "plans/pond.mdx", workedMs: NOW - 90 * DAY, gitTouchedMs: NOW - 2 * DAY - 60 * DAY },
  { relPath: "plans/fish.mdx", gitTouchedMs: NOW - 80 * DAY },
];

function garden(files: Record<string, string>, opts: { pages?: Page[]; reply?: string; during?: (root: string) => void } = {}) {
  const root = testTempDirSync(path.join(tmpdir(), "run-earlier-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, name), text);
  const prompts: string[] = [];
  const model = async (req: ModelRequest) => {
    prompts.push(req.prompt);
    opts.during?.(root);
    return { text: opts.reply ?? answer({ id: "shed", pages: ["p1"] }) };
  };
  const inputs: WorkMapRunDeps["inputs"] = {
    urlConfigured: true,
    ledger: async () => ({ ok: true, memo: {} as never }),
    sessions: async () => ({ memo: { asOfMs: NOW } as never, timedOut: false }),
    rebuildIndex: async () => indexOf(opts.pages ?? PAGES),
  };
  const readText = async (abs: string) => (existsSync(abs) ? readFileSync(abs, "utf8") : null);
  const attempts: string[] = [];
  const deps: WorkMapRunDeps = {
    config: { workMapWikis: ["garden"], workMapModel: "m", schedulerEnabled: true, profile: "default" },
    now: () => NOW,
    registry: () => [{ name: "garden", root, source: "extra" } as never],
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    inputs,
    readText,
    readStored: readFileState,
    model,
    commit: null,
    state: { read: async () => null, record: async (_w, a) => (attempts.push(a.outcome), { wiki: "garden", attempts: [] }) },
  };
  const file = (name: string) => (existsSync(path.join(root, name)) ? readFileSync(path.join(root, name), "utf8") : null);
  return { root, deps, inputs, model, prompts, attempts, file, run: () => startWorkMapRun("garden", deps).promise, map: () => parseWorkMap(file(WORK_MAP_FILE)!)!, list: () => parseEarlierList(file(EARLIER_FILE)!)! };
}
const j = (v: unknown) => JSON.stringify(v);

describe("the ids from before, in the prompt (D18, D22)", () => {
  test("an entry's id is listed once, dated as the reader dates it, and only while a page of it is listed", async () => {
    const list: EarlierList = { ...POND, entries: [...POND.entries, { ...POND.entries[0]!, id: "gone", name: "Gone", pages: [{ id: "plans/none.mdx", role: "plan", source: "map" }] }, { ...POND.entries[0]!, id: "shed", name: "Shed", pages: [{ id: "plans/rake.mdx", role: "plan", source: "map" }] }, { ...POND.entries[0]!, id: "fence", name: "Fence", pages: [{ id: "plans/rake.mdx", role: "plan", source: "map" }] }] };
    const g = garden({ [WORK_MAP_FILE]: j(storedMap([storedEffort("shed", ["plans/rake.mdx"])], { retired: [{ id: "fence", name: "Fence", lastActive: 0 }] })), [EARLIER_FILE]: j(list) });
    expect((await g.run()).outcome).toBe("ok");
    const p = g.prompts[0]!;
    expect(p).toContain("## Efforts from before that are not in the previous map; reuse an id when tonight's work continues one");
    // Worked 90 days ago, touched by git later: the worked day is the day shown.
    expect(p).toContain(`pond: The pond — last active ${new Date(NOW - 90 * DAY).toISOString().slice(0, 10)}`);
    expect(p).not.toContain("gone: Gone");
    expect(p.match(/^shed: /gm)).toHaveLength(1);
    expect(p.match(/^fence: /gm)).toHaveLength(1);
  });

  test("with no previous map, every entry with a listed page is shown and no previous map is claimed", async () => {
    const g = garden({ [EARLIER_FILE]: j(POND) });
    expect((await g.run()).outcome).toBe("ok");
    expect(g.prompts[0]).toContain("pond: The pond — last active");
    expect(g.prompts[0]).not.toContain("## The previous map");
    expect(g.map().retired).toEqual([]);
  });
});

describe("an earlier effort comes back", () => {
  const PREV = storedMap([storedEffort("shed", ["plans/rake.mdx"])]);
  const worked = PAGES.map((p) => (p.relPath === "plans/fish.mdx" ? { ...p, workedMs: NOW - DAY / 2 } : p));

  test("the model reuses its id: living again, the page worked on leaves the entry and the rest stay", async () => {
    const g = garden({ [WORK_MAP_FILE]: j(PREV), [EARLIER_FILE]: j(POND) }, { pages: worked, reply: answer({ id: "pond", pages: ["p1"] }, { id: "shed", pages: ["p2"] }) });
    expect((await g.run()).outcome).toBe("ok");
    const pond = g.map().efforts.find((e) => e.id === "pond")!;
    expect(pond.pages.map((p) => p.id)).toEqual(["plans/fish.mdx"]);
    // The model's own line stays.
    expect(pond.oneLine).toBe("model line");
    expect(g.list().entries.map((e) => [e.id, e.pages.map((p) => p.id)])).toEqual([["pond", ["plans/pond.mdx"]]]);
  });

  test("a page that declares it brings it back, with the entry's one line, also when a label renames it that night", async () => {
    for (const label of [undefined, "Pond, dug again"]) {
      __resetWorkMapRunsForTest();
      const pages = worked.map((p) => (p.relPath === "plans/fish.mdx" ? { ...p, effort: "pond", ...(label ? { effortLabel: label } : {}) } : p));
      const g = garden({ [WORK_MAP_FILE]: j(PREV), [EARLIER_FILE]: j(POND) }, { pages, reply: answer({ id: "shed", pages: ["p2"] }) });
      expect((await g.run()).outcome).toBe("ok");
      expect(g.prompts[0]).toContain("effort=pond (declared, fixed)");
      expect(g.map().efforts.find((e) => e.id === "pond")).toMatchObject({ name: label ?? "The pond", state: "quiet", oneLine: "Dug and filled.", pages: [{ id: "plans/fish.mdx" }] });
    }
  });

  test("an id the previous map retired, with an entry, gets the entry's line; one with none keeps its name", async () => {
    const pages = worked.map((p) => (p.relPath === "plans/fish.mdx" ? { ...p, effort: "pond" } : p));
    const prev = storedMap([storedEffort("shed", ["plans/rake.mdx"])], { retired: [{ id: "pond", name: "Pond, retired", lastActive: 0 }] });
    for (const [list, line] of [[POND, "Dug and filled."], [null, "Pond, retired"]] as const) {
      __resetWorkMapRunsForTest();
      const g = garden({ [WORK_MAP_FILE]: j(prev), ...(list ? { [EARLIER_FILE]: j(list) } : {}) }, { pages, reply: answer({ id: "shed", pages: ["p2"] }) });
      await g.run();
      expect(g.map().efforts.find((e) => e.id === "pond")!.oneLine).toBe(line);
    }
  });
});

describe("a living effort with an entry", () => {
  test("the model leaves it out and a page declares it: its line is the previous map's, not its entry's older one", async () => {
    const pages = PAGES.map((p) => (p.relPath === "plans/rake.mdx" ? { ...p, effort: "shed" } : p));
    const list: EarlierList = { ...POND, entries: [{ ...POND.entries[0]!, id: "shed", oneLine: "Older line." }], edges: [] };
    const g = garden({ [WORK_MAP_FILE]: j(storedMap([storedEffort("shed", ["plans/rake.mdx"])])), [EARLIER_FILE]: j(list) }, { pages, reply: answer() });
    expect((await g.run()).outcome).toBe("ok");
    expect(g.map().efforts.find((e) => e.id === "shed")!.oneLine).toBe("shed line");
  });
});

describe("what the run does with each file state (D24)", () => {
  const PREV = j(storedMap([storedEffort("barn", ["plans/pond.mdx"])]));

  test("an effort that leaves the map is in the list after the run", async () => {
    const g = garden({ [WORK_MAP_FILE]: PREV });
    expect((await g.run()).outcome).toBe("ok");
    expect(g.list().entries).toEqual([{ id: "barn", name: "barn", state: "active", oneLine: "barn line", pages: [{ id: "plans/pond.mdx", role: "plan", source: "map" }] }]);
  });

  test("the list and its copy both broken: refused, no model call, every file as it was", async () => {
    const g = garden({ [WORK_MAP_FILE]: PREV, [EARLIER_FILE]: "{1", [EARLIER_COPY_FILE]: "{2" });
    const res = await g.run();
    expect(res).toMatchObject({ outcome: "refused", reason: expect.stringContaining(EARLIER_COPY_FILE) });
    expect(g.prompts).toEqual([]);
    expect([g.file(WORK_MAP_FILE), g.file(EARLIER_FILE), g.file(EARLIER_COPY_FILE)]).toEqual([PREV, "{1", "{2"]);
  });

  test("they break while the model works: `failed`, every file as it was", async () => {
    const g = garden({ [WORK_MAP_FILE]: PREV }, { during: (root) => [EARLIER_FILE, EARLIER_COPY_FILE].forEach((f) => writeFileSync(path.join(root, f), "{")) });
    expect((await g.run()).outcome).toBe("failed");
    expect(g.attempts).toEqual(["failed"]);
    expect([g.file(WORK_MAP_FILE), g.file(EARLIER_FILE), g.file(EARLIER_COPY_FILE)]).toEqual([PREV, "{", "{"]);
  });

  test("a broken list with a good copy goes on from the copy", async () => {
    const g = garden({ [WORK_MAP_FILE]: PREV, [EARLIER_FILE]: "{", [EARLIER_COPY_FILE]: serializeEarlierList(POND) });
    expect((await g.run()).outcome).toBe("ok");
    expect(g.prompts[0]).toContain("pond: The pond");
    expect(g.list().entries.map((e) => e.id)).toEqual(["pond"]);
  });

  test("a map that does not parse: the run goes on with every entry's id, a warning, and the bytes set aside", async () => {
    const g = garden({ [WORK_MAP_FILE]: "{broken", [EARLIER_FILE]: j(POND) });
    expect((await g.run()).outcome).toBe("ok");
    expect(g.prompts[0]).toContain("pond: The pond");
    expect(g.map().coverage.warnings).toEqual([expect.stringContaining(UNREADABLE_MAP_FILE)]);
    expect(g.file(UNREADABLE_MAP_FILE)).toBe("{broken");
  });

  test("a map that breaks while the model works is set aside too, with no warning in the new map", async () => {
    const g = garden({ [WORK_MAP_FILE]: PREV }, { during: (root) => writeFileSync(path.join(root, WORK_MAP_FILE), "{late") });
    expect((await g.run()).outcome).toBe("ok");
    expect(g.file(UNREADABLE_MAP_FILE)).toBe("{late");
    expect(g.map().coverage.warnings).toEqual([]);
  });

  test("a map that is there and cannot be read: refused, no model call", async () => {
    const g = garden({});
    mkdirSync(path.join(g.root, WORK_MAP_FILE));
    expect(await g.run()).toEqual({ outcome: "refused", reason: `${WORK_MAP_FILE} exists but could not be read` });
    expect(g.prompts).toEqual([]);
  });

  test("a themes run neither reads nor writes the list", async () => {
    const g = garden(
      { ".wiki-reader.json": j({ workMap: { kind: "themes" } }), [EARLIER_FILE]: "{", [EARLIER_COPY_FILE]: "{" },
      { pages: [{ relPath: "sources/a.md", type: "source", domain: "yard", tags: [], created: "2026-10-19" } as unknown as Page], reply: j({ summary: "s", themes: [{ id: "t", name: "T", sources: ["p1"] }] }) },
    );
    expect((await g.run()).outcome).toBe("ok");
    expect([g.file(EARLIER_FILE), g.file(EARLIER_COPY_FILE)]).toEqual(["{", "{"]);
  });
});

describe("a list with the mark", () => {
  test("the run hands the write its index: a series and a declared page are placed that night, and not without the mark", async () => {
    const pages: Page[] = [...PAGES, { relPath: "plans/net.mdx", series: "nets", gitTouchedMs: NOW - 70 * DAY }, { relPath: "plans/rod.mdx", effort: "pond", gitTouchedMs: NOW - 70 * DAY }];
    for (const placed of ["2026-10-01", undefined]) {
      __resetWorkMapRunsForTest();
      const g = garden({ [WORK_MAP_FILE]: j(storedMap([storedEffort("shed", ["plans/rake.mdx"])])), [EARLIER_FILE]: serializeEarlierList({ ...POND, ...(placed ? { placed } : {}) }) }, { pages });
      expect((await g.run()).outcome).toBe("ok");
      expect(g.list().placed).toBe(placed);
      expect(g.list().entries.map((e) => [e.id, e.series, e.pages.length])).toEqual(placed ? [["nets", "nets", 1], ["pond", undefined, 3]] : [["pond", undefined, 2]]);
    }
  });
});

describe("a work-kind dry run", () => {
  test("with a map at the root and no --previous: runs, reads the wiki's list, writes nothing in the wiki", async () => {
    const g = garden({ [WORK_MAP_FILE]: "{broken", [EARLIER_FILE]: j(POND) });
    const out = path.join(testTempDirSync(path.join(tmpdir(), "run-earlier-out-")), "map.json");
    const deps = dryRunDeps({ entry: { name: "garden", root: g.root, source: "extra" }, model: "m", profile: "default", out, now: () => NOW, inputs: g.inputs, callModel: g.model });
    const before = readdirSync(g.root);
    expect(await startWorkMapRun("garden", deps).promise).toMatchObject({ outcome: "ok" });
    expect(g.prompts[0]).toContain("pond: The pond");
    expect(parseWorkMap(readFileSync(out, "utf8"))!.coverage.warnings).toEqual([]);
    expect(readdirSync(g.root)).toEqual(before);
    expect([g.file(WORK_MAP_FILE), g.file(EARLIER_FILE)]).toEqual(["{broken", j(POND)]);
  });
});
