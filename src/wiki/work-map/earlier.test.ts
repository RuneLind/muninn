/**
 * The earlier list (`earlier.ts`): the nightly change, a script's change, the
 * remembered edges and the read rules, pure; and through `writeWorkMapFile` /
 * `writeEarlierFile` on a real folder, the order of the three writes and what
 * each failure leaves behind. Pages and efforts are invented.
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { WIKI_READONLY_REASON } from "../readonly.ts";
import {
  addToEarlier,
  EARLIER_COPY_FILE,
  EARLIER_FILE,
  emptyEarlierList,
  mergeEdges,
  nightlyChange,
  parseEarlierList,
  readEarlierList,
  readFileState,
  replayEarlier,
  serializeEarlierList,
  UNREADABLE_MAP_FILE,
  type EarlierList,
} from "./earlier.ts";
import { WORK_MAP_VERSION, type WorkMap } from "./schema.ts";
import { WORK_MAP_FILE, writeEarlierFile, writeWorkMapFile, type WorkMapWriteOptions } from "./write.ts";

type PageSpec = string | [page: string, from: string];
const effort = (id: string, pages: PageSpec[], over: Partial<WorkMap["efforts"][number]> = {}): WorkMap["efforts"][number] => ({
  id,
  name: id.toUpperCase(),
  aliases: [],
  oneLine: `${id} stands here.`,
  state: "active",
  pages: pages.map((p) => (typeof p === "string" ? { id: p, role: "plan" } : { id: p[0], role: "report", derivedFrom: p[1] })),
  why: "",
  confidence: 1,
  next: "",
  related: [],
  daily: [],
  ...over,
});
const map = (runAtMs: number, ...efforts: WorkMap["efforts"]): WorkMap => ({
  version: WORK_MAP_VERSION,
  wiki: "garden",
  runAtMs,
  model: "m",
  coverage: { sessionsSinceMs: 0, sessionsAsOfMs: 0, touchWindowDays: 28, activePages: 0, threads: 0, logEntries: 0, digestChars: 0, warnings: [] },
  summary: "",
  needsYou: [],
  themes: [],
  efforts,
  loose: [],
});
const ids = (list: EarlierList) => Object.fromEntries(list.entries.map((e) => [e.id, e.pages.map((p) => p.id)]));
const edgesOf = (list: EarlierList, id: string) => list.edges.find((e) => e.id === id)?.from ?? [];
const script = (id: string, pages: string[], from: [string, string][] = []): EarlierList => ({
  version: 1,
  entries: [{ id, name: `${id} by script`, state: "shipped", oneLine: "Placed.", pages: pages.map((p) => ({ id: p, role: "report", source: "series" })) }],
  edges: from.length ? [{ id, from }] : [],
});

describe("nightlyChange", () => {
  test("a page tonight places nowhere goes into its effort's entry, which follows the effort's last map", () => {
    const one = map(1, effort("pond", ["plans/pond.mdx", "plans/fish.mdx"], { parent: "yard" }), effort("yard", ["plans/yard.mdx"]));
    const two = map(2, effort("pond", ["plans/pond.mdx"], { name: "Pond work", state: "cooling", oneLine: "Nearly done." }), effort("yard", ["plans/yard.mdx"]));
    const three = map(3, effort("yard", ["plans/yard.mdx"]));
    const a = nightlyChange(nightlyChange(emptyEarlierList(), null, one), one, two);
    expect(a.entries).toEqual([
      { id: "pond", name: "POND", parent: "yard", state: "active", oneLine: "pond stands here.", pages: [{ id: "plans/fish.mdx", role: "plan", source: "map" }] },
    ]);
    const b = nightlyChange(a, two, three);
    expect(ids(b)).toEqual({ pond: ["plans/fish.mdx", "plans/pond.mdx"] });
    // The last map gave no parent: the one it had stays.
    expect(b.entries[0]).toMatchObject({ name: "Pond work", state: "cooling", oneLine: "Nearly done.", parent: "yard" });
    // A night in which nothing changes gives the same bytes.
    expect(serializeEarlierList(nightlyChange(b, three, three))).toBe(serializeEarlierList(b));
  });

  test("a page worked on again leaves its entry, and an entry with no page left goes with its edges", () => {
    const list = script("pond", ["plans/fish.mdx", "plans/net.mdx"], [["plans/net.mdx", "plans/fish.mdx"]]);
    const back = map(2, effort("yard", ["Plans/Fish.mdx"]));
    const one = nightlyChange(list, null, back);
    expect(ids(one)).toEqual({ pond: ["plans/net.mdx"] });
    expect(edgesOf(one, "pond")).toEqual([["plans/net.mdx", "plans/fish.mdx"]]);
    const two = nightlyChange(one, back, map(3, effort("yard", ["plans/fish.mdx", "plans/net.mdx"])));
    expect(two).toEqual(emptyEarlierList());
  });

  test("an entry already holding the page keeps it: a page is never in two entries", () => {
    const list = script("shed", ["plans/pond.mdx"]);
    const one = map(1, effort("pond", ["plans/pond.mdx"]));
    expect(ids(nightlyChange(list, one, map(2)))).toEqual({ shed: ["plans/pond.mdx"] });
  });

  test("a page a script placed while a run worked, that the run places too, is in the effort and in no entry", () => {
    const placed = script("shed", ["plans/pond.mdx", "plans/rake.mdx"]);
    const tonight = map(2, effort("pond", ["plans/pond.mdx"]));
    expect(ids(nightlyChange(placed, map(1), tonight))).toEqual({ shed: ["plans/rake.mdx"] });
  });

  test("an edge of night 1 that night 2 drops is remembered when the page leaves on night 3", () => {
    const nights = [
      map(1, effort("pond", ["plans/pond.mdx", ["plans/fish.mdx", "plans/pond.mdx"]])),
      map(2, effort("pond", ["plans/pond.mdx", "plans/fish.mdx"])),
      map(3),
    ];
    const list = replayEarlier(nights);
    expect(ids(list)).toEqual({ pond: ["plans/pond.mdx", "plans/fish.mdx"] });
    expect(edgesOf(list, "pond")).toEqual([["plans/fish.mdx", "plans/pond.mdx"]]);
  });

  test("a newer edge that reverses a remembered one drops the older, and a child keeps its own", () => {
    const list = replayEarlier([
      map(1, effort("pond", ["a.md", ["b.md", "a.md"], ["c.md", "b.md"]])),
      map(2, effort("pond", ["b.md", ["a.md", "b.md"], "c.md"])),
      map(3),
    ]);
    expect(edgesOf(list, "pond")).toEqual([["a.md", "b.md"], ["c.md", "b.md"]]);
  });

  test("a living effort's edges are remembered while it lives, those of an effort gone with no entry are not", () => {
    const one = map(1, effort("pond", ["a.md", ["b.md", "a.md"]]));
    const list = nightlyChange(emptyEarlierList(), null, one);
    expect(list.entries).toEqual([]);
    expect(edgesOf(list, "pond")).toHaveLength(1);
    expect(nightlyChange(list, one, map(2, effort("yard", ["a.md", "b.md"]))).edges).toEqual([]);
  });

  test("a map with a second effort of the same id counts the first only, as the reader does", () => {
    const one = map(1, effort("pond", ["a.md"]), effort("pond", ["b.md"], { name: "Twin" }));
    const list = nightlyChange(emptyEarlierList(), one, map(2));
    expect(ids(list)).toEqual({ pond: ["a.md"] });
    expect(list.entries[0]!.name).toBe("POND");
  });
});

describe("serializeEarlierList", () => {
  const mill = (n: number, ...pages: PageSpec[]) => map(n, effort("mill", pages, { parent: "pond" }), effort("pond", ["pond.md"]));

  test("a fresh entry with a parent: its bytes survive a parse", () => {
    const bytes = serializeEarlierList(nightlyChange(emptyEarlierList(), mill(1, "a.md", ["b.md", "a.md"]), mill(2, "a.md")));
    expect(bytes).toContain('"parent": "pond"');
    expect(serializeEarlierList(parseEarlierList(bytes)!)).toBe(bytes);
  });

  test("the order every object was built in is not in the bytes, at any depth", () => {
    const list = nightlyChange(emptyEarlierList(), mill(1, "a.md", ["b.md", "a.md"]), mill(2, "a.md"));
    const turned = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(turned) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, turned(x)])) : v;
    for (const part of ["entries", "edges"] as const) {
      expect(serializeEarlierList({ ...list, [part]: turned(list[part]) } as EarlierList)).toBe(serializeEarlierList(list));
    }
    const page = (l: EarlierList) => ({ ...l, entries: l.entries.map((e) => ({ ...e, pages: turned(e.pages) as typeof e.pages })) });
    expect(serializeEarlierList(page(list))).toBe(serializeEarlierList(list));
    expect(serializeEarlierList(turned(list) as EarlierList)).toBe(serializeEarlierList(list));
  });

  test("a night written twice is `written` then `noop`, and the file is not touched", async () => {
    const root = testTempDirSync(path.join(tmpdir(), "earlier-twice-"));
    const night = (m: WorkMap) =>
      writeWorkMapFile({ wikiDir: root, content: JSON.stringify(m), commitMessage: "m", tonight: m, isReadonly: () => false, isReadonlyRoot: () => false, commit: null });
    const file = path.join(root, EARLIER_FILE);
    await night(mill(1, "a.md", "b.md"));
    expect((await night(mill(2, "a.md"))).outcome).toBe("written");
    const bytes = readFileSync(file, "utf8");
    utimesSync(file, 1_000, 1_000);
    expect((await night(mill(2, "a.md"))).outcome).toBe("noop");
    expect(readFileSync(file, "utf8")).toBe(bytes);
    expect(statSync(file).mtimeMs).toBe(1_000_000);
  });

  test("a script's entry with a parent, applied twice, is `written` then `noop`", async () => {
    const root = testTempDirSync(path.join(tmpdir(), "earlier-apply-"));
    writeFileSync(path.join(root, WORK_MAP_FILE), JSON.stringify(mill(1, "a.md")));
    const add = script("mill", ["b.md"], [["b.md", "a.md"]]);
    const { pages, ...rest } = add.entries[0]!;
    const apply = () =>
      writeEarlierFile({
        wikiDir: root, commitMessage: "m", isReadonly: () => false, isReadonlyRoot: () => false, commit: null,
        change: (list, stored) => addToEarlier(list, stored, { ...add, entries: [{ pages, ...rest, parent: "pond" }] }),
      });
    expect((await apply()).outcome).toBe("written");
    expect((await apply()).outcome).toBe("noop");
  });
});

describe("mergeEdges", () => {
  test("a page that hangs elsewhere now: tonight's edge over the previous map's, that one over the memory, the same bytes every order", () => {
    const at = (n: number, from: string) => map(n, effort("pond", ["a.md", "b.md", "c.md", ["z.md", from], ["d.md", "a.md"]]));
    const one = nightlyChange(emptyEarlierList(), null, at(1, "a.md"));
    expect(edgesOf(nightlyChange(one, at(2, "b.md"), at(3, "c.md")), "pond")).toContainEqual(["z.md", "c.md"]);
    // Tonight drops the edge: the previous map's stays, not the older one.
    const gone = nightlyChange(one, at(2, "b.md"), map(3, effort("pond", ["z.md", "a.md"])));
    expect(edgesOf(gone, "pond")).toEqual([["d.md", "a.md"], ["z.md", "b.md"]]);
    expect(mergeEdges([["z.md", "a.md"]], [["d.md", "a.md"]])).toEqual(mergeEdges([["d.md", "a.md"]], [["z.md", "a.md"]]));
  });

  test("a cycle over three pages loses one older edge, never the newer", () => {
    const merged = mergeEdges([["a.md", "b.md"]], [["b.md", "c.md"], ["c.md", "a.md"]]);
    expect(merged).toEqual([["a.md", "b.md"], ["b.md", "c.md"]]);
  });

  test("an edge to itself goes, and pages compare as the index spells them", () => {
    expect(mergeEdges([["a.md", "A.md"], ["b.md", "a.md"]], [["B.md", "c.md"]])).toEqual([["b.md", "a.md"]]);
  });
});

describe("addToEarlier", () => {
  const stored = map(1, effort("pond", ["plans/pond.mdx"]));
  test("a page an effort or an entry holds is skipped, and an entry that exists keeps its fields", () => {
    const list = nightlyChange(emptyEarlierList(), map(0, effort("shed", ["plans/rake.mdx"])), stored);
    const add: EarlierList = {
      version: 1,
      entries: [...script("shed", ["plans/pond.mdx", "plans/rake.mdx", "plans/spade.mdx"]).entries, ...script("gate", ["plans/spade.mdx"]).entries],
      edges: [],
    };
    const next = addToEarlier(list, stored, add);
    expect(ids(next)).toEqual({ shed: ["plans/rake.mdx", "plans/spade.mdx"] });
    expect(next.entries[0]).toMatchObject({ name: "SHED", state: "active" });
    expect(next.entries[0]!.pages[1]).toEqual({ id: "plans/spade.mdx", role: "report", source: "series" });
    // The night after leaves the fields a script gave alone, too.
    const made = addToEarlier(emptyEarlierList(), stored, script("gate", ["plans/gate.mdx"]));
    expect(nightlyChange(made, stored, stored).entries[0]).toMatchObject({ name: "gate by script", state: "shipped", oneLine: "Placed." });
  });

  test("an edge fills in only where the list has none, and never closes a cycle", () => {
    const list: EarlierList = { ...script("shed", ["a.md", "b.md", "c.md"]), edges: [{ id: "shed", from: [["a.md", "b.md"]] }] };
    const next = addToEarlier(list, stored, { version: 1, entries: [], edges: [{ id: "shed", from: [["a.md", "c.md"], ["b.md", "a.md"], ["c.md", "a.md"]] }, { id: "nowhere", from: [["x.md", "y.md"]] }] });
    expect(next.edges).toEqual([{ id: "shed", from: [["a.md", "b.md"], ["c.md", "a.md"]] }]);
  });
});

// ── The files ─────────────────────────────────────────────────────────────

const dir = () => testTempDirSync(path.join(tmpdir(), "work-map-earlier-"));
const text = (m: WorkMap) => `${JSON.stringify(m, null, 1)}\n`;
const read = (root: string, file: string) => (existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), "utf8") : null);
const put = (root: string, file: string, content: string) => writeFileSync(path.join(root, file), content);
const open = { isReadonly: () => false, isReadonlyRoot: () => false, commit: null } as const;
const night = (root: string, m: WorkMap, over: Partial<WorkMapWriteOptions> = {}) =>
  writeWorkMapFile({ wikiDir: root, content: text(m), tonight: m, commitMessage: "m", ...open, ...over });
/** A write of `file` that throws, every other write real. */
const failing = (file: string) => async (abs: string, content: string | Uint8Array) => {
  if (path.basename(abs) === file) throw new Error("disk full");
  writeFileSync(abs, content);
};
const ONE = map(1, effort("pond", ["plans/pond.mdx"]), effort("yard", ["plans/yard.mdx"]));
const TWO = map(2, effort("yard", ["plans/yard.mdx"]));
const THREE = map(3, effort("gate", ["plans/gate.mdx"]));
const HELD_AFTER_TWO = { pond: ["plans/pond.mdx"] };

describe("readEarlierList (D24)", () => {
  const good = serializeEarlierList(script("shed", ["plans/rake.mdx"]));
  /** `null` is missing, a string is the file's text, `"dir"` a path that is there and cannot be read. */
  const state = async (file: string | null, copy: string | null) => {
    const root = dir();
    for (const [name, v] of [[EARLIER_FILE, file], [EARLIER_COPY_FILE, copy]] as const) {
      if (v === "dir") mkdirSync(path.join(root, name));
      else if (v !== null) put(root, name, v);
    }
    const r = await readEarlierList(root);
    return r.ok ? `${r.fromCopy ? "copy" : "file"}:${r.list.entries.length}` : r.reason;
  };

  test("every state of the two files", async () => {
    const bad = ["{", '{"version":2,"entries":[],"edges":[]}'];
    expect(await state(null, null)).toBe("file:0");
    expect(await state(good, null)).toBe("file:1");
    expect(await state(good, "{")).toBe("file:1");
    for (const broken of [null, ...bad, "dir"]) expect(await state(broken, good)).toBe("copy:1");
    for (const broken of [...bad, "dir"]) {
      for (const copy of [null, ...bad, "dir"]) expect(await state(broken, copy)).toStartWith(EARLIER_FILE);
    }
    for (const copy of [...bad, "dir"]) expect(await state(null, copy)).toContain(`${EARLIER_FILE} is missing and ${EARLIER_COPY_FILE}`);
  });

  test("only a file that is not there reads as missing", async () => {
    const root = dir();
    mkdirSync(path.join(root, "x"));
    expect(await readFileState(path.join(root, "none"))).toEqual({ kind: "missing" });
    expect((await readFileState(path.join(root, "x"))).kind).toBe("error");
  });
});

describe("writeWorkMapFile with the earlier list", () => {
  test("two nights: the list, the map and the copy land, the copy with the list's bytes, and no temp file stays", async () => {
    const root = dir();
    expect((await night(root, ONE)).outcome).toBe("written");
    // Nothing has left yet and no edge is known: no file is made.
    expect(readdirSync(root)).toEqual([WORK_MAP_FILE]);
    await night(root, TWO);
    expect(ids(parseEarlierList(read(root, EARLIER_FILE)!)!)).toEqual(HELD_AFTER_TWO);
    expect(read(root, EARLIER_COPY_FILE)).toBe(read(root, EARLIER_FILE));
    expect(readdirSync(root).sort()).toEqual([EARLIER_COPY_FILE, EARLIER_FILE, WORK_MAP_FILE].sort());
    await night(root, THREE);
    expect(ids(parseEarlierList(read(root, EARLIER_FILE)!)!)).toEqual({ ...HELD_AFTER_TWO, yard: ["plans/yard.mdx"] });
  });

  test("the list is written first, the map second, the copy last", async () => {
    const root = dir();
    put(root, WORK_MAP_FILE, text(ONE));
    const order: string[] = [];
    await night(root, TWO, {
      writeFile: async (abs, content) => {
        order.push(path.basename(abs));
        writeFileSync(abs, content);
      },
    });
    expect(order).toEqual([EARLIER_FILE, WORK_MAP_FILE, EARLIER_COPY_FILE]);
  });

  test("a themes or an areas write (no `tonight`) leaves the list alone and replaces any map", async () => {
    const root = dir();
    put(root, WORK_MAP_FILE, "{");
    put(root, EARLIER_FILE, "{");
    expect((await writeWorkMapFile({ wikiDir: root, content: "{}\n", commitMessage: "m", ...open })).outcome).toBe("written");
    expect(read(root, EARLIER_FILE)).toBe("{");
    expect(readdirSync(root).sort()).toEqual([EARLIER_FILE, WORK_MAP_FILE].sort());
  });

  test("a list that is gone or broken comes back from its copy, also after the very first write", async () => {
    for (const harm of [(p: string) => rmSync(p), (p: string) => writeFileSync(p, "{")]) {
      const root = dir();
      await night(root, ONE);
      await night(root, TWO);
      harm(path.join(root, EARLIER_FILE));
      // The night changes nothing in the list: it is written back all the same.
      expect((await night(root, { ...TWO, runAtMs: 3 })).outcome).toBe("written");
      expect(ids(parseEarlierList(read(root, EARLIER_FILE)!)!)).toEqual(HELD_AFTER_TWO);
    }
  });

  test("a list and a copy that both do not parse end the write; every file is as it was", async () => {
    const root = dir();
    put(root, WORK_MAP_FILE, "not a map");
    put(root, EARLIER_FILE, "{1");
    put(root, EARLIER_COPY_FILE, "{2");
    const out = await night(root, TWO);
    expect(out).toMatchObject({ outcome: "error" });
    expect((out as { reason: string }).reason).toContain(EARLIER_COPY_FILE);
    expect([read(root, WORK_MAP_FILE), read(root, EARLIER_FILE), read(root, EARLIER_COPY_FILE)]).toEqual(["not a map", "{1", "{2"]);
    expect(existsSync(path.join(root, UNREADABLE_MAP_FILE))).toBe(false);
  });

  test("a map write that fails puts the old list back, or removes it when there was none, and leaves the old copy", async () => {
    const root = dir();
    await night(root, ONE);
    expect(await night(root, TWO, { writeFile: failing(WORK_MAP_FILE) })).toMatchObject({ outcome: "error" });
    expect(readdirSync(root)).toEqual([WORK_MAP_FILE]);
    await night(root, TWO);
    const before = read(root, EARLIER_FILE);
    expect(await night(root, THREE, { writeFile: failing(WORK_MAP_FILE) })).toMatchObject({ outcome: "error" });
    expect(read(root, EARLIER_FILE)).toBe(before);
    expect(read(root, EARLIER_COPY_FILE)).toBe(before);
    expect(read(root, WORK_MAP_FILE)).toBe(text(TWO));
  });

  test("a list that could not be read is put back as it was read, from the copy", async () => {
    const root = dir();
    const was = serializeEarlierList(script("shed", ["plans/rake.mdx"]));
    put(root, WORK_MAP_FILE, text(ONE));
    put(root, EARLIER_FILE, "locked");
    put(root, EARLIER_COPY_FILE, was);
    const out = await night(root, TWO, {
      readFile: async (abs) => (path.basename(abs) === EARLIER_FILE ? { kind: "error", reason: "EACCES" } : readFileState(abs)),
      writeFile: failing(WORK_MAP_FILE),
    });
    expect(out.outcome).toBe("error");
    expect(read(root, EARLIER_FILE)).toBe(was);
  });

  test("a failed copy costs the copy alone, and the next write brings it up", async () => {
    const root = dir();
    await night(root, ONE);
    expect((await night(root, TWO, { writeFile: failing(EARLIER_COPY_FILE) })).outcome).toBe("written");
    expect(read(root, WORK_MAP_FILE)).toBe(text(TWO));
    expect(read(root, EARLIER_COPY_FILE)).toBeNull();
    await night(root, { ...TWO, runAtMs: 3 });
    expect(read(root, EARLIER_COPY_FILE)).toBe(read(root, EARLIER_FILE));
  });

  test("a process that died after the list and before the map: the next run ends with each page in one place", async () => {
    const root = dir();
    put(root, WORK_MAP_FILE, text(ONE));
    put(root, EARLIER_FILE, serializeEarlierList(nightlyChange(emptyEarlierList(), ONE, TWO)));
    await night(root, THREE);
    expect(ids(parseEarlierList(read(root, EARLIER_FILE)!)!)).toEqual({ ...HELD_AFTER_TWO, yard: ["plans/yard.mdx"] });
  });

  test("a stored map that does not parse is kept byte for byte, and the write goes on", async () => {
    const root = dir();
    const bytes = new Uint8Array([123, 255, 254, 10]);
    writeFileSync(path.join(root, WORK_MAP_FILE), bytes);
    put(root, EARLIER_FILE, serializeEarlierList(script("shed", ["plans/rake.mdx"])));
    expect((await night(root, TWO)).outcome).toBe("written");
    expect(new Uint8Array(readFileSync(path.join(root, UNREADABLE_MAP_FILE)))).toEqual(bytes);
    expect(ids(parseEarlierList(read(root, EARLIER_FILE)!)!)).toEqual({ shed: ["plans/rake.mdx"] });
  });

  test("a stored map that is there and cannot be read ends the write", async () => {
    const root = dir();
    put(root, WORK_MAP_FILE, text(ONE));
    chmodSync(path.join(root, WORK_MAP_FILE), 0o000);
    expect(await night(root, TWO)).toMatchObject({ outcome: "error" });
    chmodSync(path.join(root, WORK_MAP_FILE), 0o600);
    expect(read(root, WORK_MAP_FILE)).toBe(text(ONE));
  });

  test("the commit takes each file by its own ignore answer, and never the copy", async () => {
    const root = dir();
    put(root, WORK_MAP_FILE, text(ONE));
    const commits: string[][] = [];
    const commit = async (_d: string, paths: string[]) => (commits.push(paths), { committed: true as const });
    await night(root, TWO, { commit, isIgnored: async () => false });
    await night(root, THREE, { commit, isIgnored: async (_d, file) => file === EARLIER_FILE });
    await night(root, ONE, { commit, isIgnored: async () => true });
    expect(commits).toEqual([[WORK_MAP_FILE, EARLIER_FILE], [WORK_MAP_FILE]]);
  });
});

describe("writeWorkMapFile's outcome", () => {
  test("the same map with a list that moved is `written`, so the list is committed; nothing moved is `noop`", async () => {
    const root = testTempDirSync(path.join(tmpdir(), "earlier-same-"));
    const m = map(1, effort("pond", ["a.md", ["b.md", "a.md"]]));
    const commits: string[][] = [];
    const write = () =>
      writeWorkMapFile({
        wikiDir: root, content: JSON.stringify(m), commitMessage: "m", tonight: m, isReadonly: () => false, isReadonlyRoot: () => false, isIgnored: async () => false,
        commit: async (_d, paths) => (commits.push(paths), { committed: true }) as never,
      });
    expect((await write()).outcome).toBe("written");
    expect((await write()).outcome).toBe("noop");
    rmSync(path.join(root, EARLIER_FILE));
    rmSync(path.join(root, EARLIER_COPY_FILE));
    expect((await write()).outcome).toBe("written");
    expect(commits).toEqual([[WORK_MAP_FILE, EARLIER_FILE], [WORK_MAP_FILE, EARLIER_FILE]]);
  });
});

describe("writeEarlierFile", () => {
  const add = (root: string, over: object = {}) =>
    writeEarlierFile({ wikiDir: root, commitMessage: "m", ...open, change: (list, stored) => addToEarlier(list, stored, script("shed", ["plans/pond.mdx", "plans/rake.mdx"])), ...over });

  test("writes the list and its copy, leaves the map, and a second run writes nothing", async () => {
    const root = dir();
    put(root, WORK_MAP_FILE, text(ONE));
    expect((await add(root)).outcome).toBe("written");
    expect(ids(parseEarlierList(read(root, EARLIER_FILE)!)!)).toEqual({ shed: ["plans/rake.mdx"] });
    expect(read(root, EARLIER_COPY_FILE)).toBe(read(root, EARLIER_FILE));
    expect(read(root, WORK_MAP_FILE)).toBe(text(ONE));
    expect(await add(root)).toEqual({ outcome: "noop" });
  });

  test("refuses on a readonly instance and root, and on a map it cannot read", async () => {
    const root = dir();
    put(root, WORK_MAP_FILE, "{");
    expect(await add(root, { isReadonly: () => true })).toEqual({ outcome: "forbidden", reason: WIKI_READONLY_REASON });
    expect((await add(root, { isReadonlyRoot: () => true })).outcome).toBe("forbidden");
    expect((await add(root)).outcome).toBe("error");
    expect(readdirSync(root)).toEqual([WORK_MAP_FILE]);
  });
});
