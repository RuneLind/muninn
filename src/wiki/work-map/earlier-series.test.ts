/**
 * Around the placing rule's script: the pages history would still add, the
 * names file, the printed tables, and `scripts/work-map-earlier-series.ts`
 * itself on a scratch wiki in git. Pages and efforts are invented.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { EARLIER_FILE, emptyEarlierList, parseEarlierList, type EarlierList } from "./earlier.ts";
import { pagesHistoryAdds, parseNames, placingTables } from "./earlier-series.ts";
import { WORK_MAP_VERSION, type WorkMap } from "./schema.ts";
import { WORK_MAP_FILE } from "./write.ts";

const map = (runAtMs: number, efforts: Record<string, string[]>): WorkMap => ({
  version: WORK_MAP_VERSION, wiki: "garden", runAtMs, model: "m",
  coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
  summary: "", needsYou: [], themes: [], loose: [],
  efforts: Object.entries(efforts).map(([id, pages]) => ({
    id, name: `The ${id}`, aliases: [], oneLine: "", state: "active" as const, why: "", confidence: 1, next: "", related: [], daily: [], pages: pages.map((p) => ({ id: p, role: "plan" as const })),
  })),
});
const entry = (id: string, ...pages: string[]): EarlierList["entries"][number] => ({ id, name: id, state: "quiet", oneLine: "", pages: pages.map((p) => ({ id: p, role: "plan", source: "map" })) });

describe("pagesHistoryAdds", () => {
  const replayed: EarlierList = { version: 1, entries: [entry("pond", "a.md", "b.md")], edges: [] };
  test("the pages no effort and no entry has; none once the list has the mark", () => {
    expect(pagesHistoryAdds(emptyEarlierList(), map(1, {}), replayed)).toBe(2);
    expect(pagesHistoryAdds(emptyEarlierList(), map(1, { shed: ["a.md"] }), replayed)).toBe(1);
    expect(pagesHistoryAdds({ version: 1, entries: [entry("pier", "a.md", "b.md")], edges: [] }, map(1, {}), replayed)).toBe(0);
    expect(pagesHistoryAdds({ ...emptyEarlierList(), placed: "2026-10-01" }, map(1, {}), replayed)).toBe(0);
  });
});

describe("parseNames", () => {
  test("an object of id to name, trimmed; anything else is an error", () => {
    expect(parseNames('{"pond": " The pond "}')).toEqual({ pond: "The pond" });
    for (const bad of ["[]", "null", '"x"', '{"pond": ""}', '{"pond": 3}', "{"]) expect(() => parseNames(bad)).toThrow();
  });
});

test("placingTables: each series with where it goes and why, one held page marked, then the declared pages", () => {
  const text = placingTables({
    list: {
      version: 1, placed: "2026-10-01",
      entries: [{ ...entry("pond", "a.md", "b.md", "c.md"), series: "pond" }, entry("shed", "d.md", "e.md")],
      edges: [{ id: "pond", from: [["b.md", "a.md"], ["c.md", "gone.md"]] }, { id: "shed", from: [["e.md", "d.md"]] }],
    },
    series: [
      { series: "pond", how: "new", living: false, held: [], members: 3, added: ["a.md", "b.md", "c.md"], to: { id: "pond", name: "Pond | old", oneLine: "Dug." } },
      { series: "tools", how: "joined", living: true, held: [{ id: "shed", pages: 1 }], members: 3, added: ["e.md"], to: { id: "shed", name: "Shed", oneLine: "" } },
      { series: "rakes", how: "joined", living: false, held: [{ id: "rack", pages: 2 }, { id: "shed", pages: 1 }], members: 3, added: [], to: { id: "rack", name: "Rack", oneLine: "" } },
      { series: "fresh", how: "left-out", living: false, held: [], members: 1, added: [] },
    ],
    declared: [{ page: "p.md", to: "shed", from: "rack" }],
    unusedNames: ["nobody"],
  });
  expect(text).toContain("## Series that become an effort: 1 series, 3 pages, 1 with a tree");
  expect(text).toContain("| pond | pond | Pond \\| old | 3 | 1 | Dug. |");
  expect(text).toContain("## Series that join an effort: 2 series, 1 page added");
  expect(text).toContain("| tools | Shed | shed | yes | 1 of 3 | shed 1 | 1 | 1 | **one held page**, 1 newer than the map left out |");
  expect(text).toContain("| rakes | Rack | rack | no, earlier | 3 of 3 | rack 2, shed 1 | 0 | 0 | whole already |");
  expect(text).toContain("Left out, with only pages newer than the map: fresh.");
  expect(text).toContain("| p.md | shed | rack |");
  expect(text).toContain("not used: nobody");
  expect(text).not.toContain("keep the effort they have");
});

test("the script: refuses before the history script has run, then applies, and a second run changes nothing", () => {
  const root = testTempDirSync(path.join(tmpdir(), "earlier-series-"));
  const spawn = (cmd: string[]) => {
    const r = Bun.spawnSync(cmd, { cwd: path.join(import.meta.dir, "../../.."), env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", DATABASE_URL: "postgresql://x:x@127.0.0.1:1/x_test" } });
    return { code: r.exitCode, text: r.stdout.toString() + r.stderr.toString() };
  };
  const git = (...args: string[]) => {
    const r = spawn(["git", "-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
    if (r.code !== 0) throw new Error(r.text);
  };
  const run = (script: string, ...args: string[]) => spawn([process.execPath, "--no-env-file", `scripts/${script}.ts`, "--wiki", root, ...args]);
  const put = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  git("init", "-q");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  for (const [p, body] of [["a", "Start."], ["b", "From [[a]]."], ["c", "From [[b]]."]]) put(`plans/${p}.md`, `---\ntitle: Plan ${p}\nseries: pond\n---\n# Plan ${p}\n\n${body}\n`);
  put("plans/old.md", "# Old\n");
  // The run is after every commit below.
  const run1 = Date.now() + 60_000;
  put(WORK_MAP_FILE, JSON.stringify(map(run1 - 1, { gate: ["plans/old.md"] })));
  git("add", "plans", WORK_MAP_FILE);
  git("commit", "-q", "-m", "one");
  put(WORK_MAP_FILE, JSON.stringify(map(run1, { shed: ["plans/none.md"] })));
  git("add", WORK_MAP_FILE);
  git("commit", "-q", "-m", "two");

  const early = run("work-map-earlier-series", "--apply");
  expect(early.code).toBe(1);
  expect(early.text).toContain("work-map-earlier-history.ts");
  expect(existsSync(path.join(root, EARLIER_FILE))).toBe(false);

  expect(run("work-map-earlier-history", "--apply").text).toContain("Written.");
  const dry = run("work-map-earlier-series");
  expect(dry.text).toContain("Dry run: nothing was written");
  expect(dry.text).not.toContain("would refuse");
  const names = path.join(root, "names.json");
  writeFileSync(names, '{"pond": "Dig the pond"}');
  expect(run("work-map-earlier-series", "--names", names, "--apply").text).toContain("Written.");
  const bytes = readFileSync(path.join(root, EARLIER_FILE), "utf8");
  const list = parseEarlierList(bytes)!;
  expect(list.placed).toMatch(/^\d{4}-\d\d-\d\d$/);
  expect(list.entries.map((e) => [e.id, e.name, e.pages.map((p) => p.id)])).toEqual([
    ["gate", "The gate", ["plans/old.md"]],
    ["pond", "Dig the pond", ["plans/a.md", "plans/b.md", "plans/c.md"]],
  ]);
  expect(list.edges.find((e) => e.id === "pond")!.from).toHaveLength(2);
  expect(run("work-map-earlier-series", "--apply").text).toContain("Nothing to change.");
  expect(readFileSync(path.join(root, EARLIER_FILE), "utf8")).toBe(bytes);
}, 60_000);
