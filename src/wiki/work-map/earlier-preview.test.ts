/**
 * The preview of the run over the rest (`earlier-preview.ts`): what it adds to
 * the list and the map as they are, and the two writes on a real folder, with
 * a list the real writers made. Pages and efforts are invented.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { effort, FILES, fresh, garden, gets, indexOf, MAP, mapOf, NOW, PAGES, previewOf } from "../../test/rest-garden.ts";
import { parseEarlierList, type EarlierList } from "./earlier.ts";
import { previewAdditions, readPreview, withPreview } from "./earlier-preview.ts";
import { placeNightly } from "./placing.ts";
import type { WorkMap } from "./schema.ts";
import { applyPreviewFile, writeEarlierFile, writePreviewFile, writeWorkMapFile } from "./write.ts";

const G = await garden();
const LIST = G.list();
const A = "plans/a.md", B = "plans/b.md", C = "archive/c.md", D = "archive/d.md", E = "blogs/e.html", F = "plans/f.md";
const add = (list: EarlierList, map: WorkMap, ...entries: Parameters<typeof previewOf>) => previewAdditions(list, map, previewOf(...entries));
const brief = (a: ReturnType<typeof add>) => a.efforts.map((e) => [e.id, e.isNew, e.pages.map((p) => p.id)]);

describe("the fixture", () => {
  test("the series script made dam an effort; a to f are in none", () => {
    expect(LIST.placed).toBe("2026-10-20");
    expect(LIST.entries.map((e) => e.id)).toEqual(["dam", "pond", "shed"]);
  });
});

describe("previewAdditions", () => {
  test("new efforts first, then the ones that get pages, living ones too, with the fields they have now", () => {
    const a = add(LIST, MAP, gets("shed", [C], { name: "Old name", oneLine: "Old line." }), gets("pond", [D]), fresh("moss", [A, B], { from: [[B, A]] }));
    expect(a.efforts).toEqual([
      { id: "moss", name: "moss name", oneLine: "moss line.", isNew: true, pages: [{ id: A, role: "plan" }, { id: B, role: "plan" }], from: [[B, A]] },
      { id: "shed", name: "The shed", oneLine: "shed stands here.", isNew: false, pages: [{ id: C, role: "plan" }], from: [] },
      { id: "pond", name: "The pond", oneLine: "Dug and filled.", isNew: false, pages: [{ id: D, role: "plan" }], from: [] },
    ]);
    expect(a.skipped).toEqual({ taken: [], gone: [], small: [] });
    // A living effort with no entry yet gets one with the map's fields.
    const map = mapOf([effort("barn", ["plans/shed.md"], { parent: "shed", state: "blocked" })]);
    expect(withPreview(LIST, map, add(LIST, map, gets("barn", [C]))).entries.find((e) => e.id === "barn")).toEqual({
      id: "barn", name: "The barn", parent: "shed", state: "blocked", oneLine: "barn stands here.", pages: [{ id: C, role: "plan", source: "run" }],
    });
  });

  test("a page a living effort or an entry took in between is skipped, whatever its spelling; a new effort left with one page goes", () => {
    const map = mapOf([effort("shed", ["plans/shed.md", "Plans/A.md"])]);
    const a = add(LIST, map, fresh("moss", [A, B]), fresh("reed", [C, D, "plans/fish.md"]), gets("pond", ["plans/rake.md"]));
    expect(brief(a)).toEqual([["reed", true, [C, D]]]);
    expect(a.skipped).toEqual({ taken: [A, "plans/fish.md", "plans/rake.md"], gone: [], small: [{ id: "moss", name: "moss name", pages: [B] }] });
    // The page of the dropped effort is free for a later entry that has it too.
    expect(brief(add(LIST, map, fresh("moss", [A, B]), gets("pond", [B])))).toEqual([["pond", false, [B]]]);
  });

  test("a new effort whose id a living effort, a retired one or an entry has taken gets a suffix, its edges with it", () => {
    const map = mapOf([effort("shed", ["plans/shed.md"]), effort("moss", ["plans/other.md"])], { retired: [{ id: "reed", name: "Reed", lastActive: 0 }] });
    const a = add(LIST, map, fresh("moss", [A, B], { from: [[B, A]] }), fresh("reed", [C, D]), fresh("dam", [E, F]), gets("moss-2", []));
    expect(brief(a)).toEqual([["moss-3", true, [A, B]], ["reed-2", true, [C, D]], ["dam-2", true, [E, F]]]);
    const next = withPreview(LIST, map, a);
    expect(next.edges.find((e) => e.id === "moss-3")!.from).toEqual([[B, A]]);
    expect(next.entries.find((e) => e.id === "dam")!.pages).toHaveLength(2);
    const long = "k".repeat(64);
    expect(brief(add(LIST, mapOf([effort(long, ["x.md"])]), fresh(long, [A, B])))[0]![0]).toBe(`${"k".repeat(62)}-2`);
  });

  test("pages whose existing effort is gone are skipped and counted, an id only the retired list has included", () => {
    const list = { ...LIST, entries: LIST.entries.filter((e) => e.id !== "pond") };
    const a = add(list, MAP, gets("pond", [D, E]), gets("moat", [F]), gets("shed", [C]));
    expect(brief(a)).toEqual([["shed", false, [C]]]);
    expect(a.skipped.gone).toEqual([{ id: "pond", pages: [D, E] }, { id: "moat", pages: [F] }]);
  });

  test("an edge is kept only when both pages are in the entry, when the list has none for the page, and when it closes no cycle", () => {
    const from = (e: ReturnType<typeof gets>, list = LIST, map = MAP) => add(list, map, e).efforts[0]!.from;
    // To a page the entry had; to one that was skipped; to one of another entry; from a page it does not bring.
    expect(from(gets("pond", [D], { from: [[D, "plans/fish.md"]] }))).toEqual([[D, "plans/fish.md"]]);
    expect(from(gets("pond", [D, E], { from: [[D, E]] }), LIST, mapOf([effort("shed", ["plans/shed.md", E])]))).toEqual([]);
    expect(from(gets("pond", [D], { from: [[D, "plans/rake.md"]] }))).toEqual([]);
    expect(from(gets("pond", [D], { from: [["plans/pond.md", D]] }))).toEqual([]);
    // The list remembers that pond.md grew from d, which was in the effort once.
    const past = { ...LIST, edges: LIST.edges.map((x) => (x.id === "pond" ? { ...x, from: [...x.from, ["plans/pond.md", D] as [string, string]] } : x)) };
    expect(from(gets("pond", [D], { from: [[D, "plans/fish.md"]] }), past)).toEqual([]);
    expect(from(fresh("moss", [A, B], { from: [[A, B], [B, A]] }))).toEqual([[A, B]]);
  });

  test("a page moved by hand goes where it was put, once, without the edge it had", () => {
    const a = add(LIST, MAP, fresh("moss", [A, B], { from: [[B, A], [F, B]] }), gets("pond", [F, F, A]));
    expect(a.efforts.map((e) => [e.id, e.pages.map((p) => p.id), e.from])).toEqual([["moss", [A, B], [[B, A]]], ["pond", [F], []]]);
  });

  test("a source a hand edit changed is still the run's, and a parent or a series key is not written", () => {
    const e = fresh("moss", [A, B], { parent: "pond", series: "dam" });
    e.pages[0]!.source = "map";
    expect(withPreview(LIST, MAP, add(LIST, MAP, e)).entries.find((x) => x.id === "moss")).toEqual({
      id: "moss", name: "moss name", state: "quiet", oneLine: "moss line.", pages: [{ id: A, role: "plan", source: "run" }, { id: B, role: "plan", source: "run" }],
    });
  });
});

describe("readPreview", () => {
  test("none, one, and each way it can be broken by an edit", async () => {
    const g = await garden();
    expect(await readPreview(g.root)).toEqual({ kind: "none" });
    await g.preview(fresh("moss", [A, B]));
    expect((await readPreview(g.root)).kind).toBe("ok");
    const good = JSON.parse(g.file(FILES.preview)!);
    const broken: [string, string][] = [
      ["{", "is not JSON"],
      ["null", "does not parse"],
      [JSON.stringify({ ...good, entries: [...good.entries, good.entries[0]] }), "two entries have the same id"],
      [JSON.stringify({ ...good, entries: [{ ...good.entries[0], id: "Not An Id" }] }), "entries.0.id"],
      [JSON.stringify({ ...good, entries: [{ ...good.entries[0], pages: [A] }] }), "entries.0.pages.0"],
    ];
    for (const [text, why] of broken) {
      g.put(FILES.preview, text);
      expect(await readPreview(g.root)).toMatchObject({ kind: "broken", reason: expect.stringContaining(why) });
    }
    rmSync(path.join(g.root, FILES.preview));
    mkdirSync(path.join(g.root, FILES.preview));
    expect(await readPreview(g.root)).toMatchObject({ kind: "broken", reason: expect.stringContaining("could not be read") });
  });
});

describe("the two writes", () => {
  const ENTRIES = [fresh("moss", [A, B], { from: [[B, A]] }), gets("shed", [C], { from: [[C, "plans/rake.md"]] })];

  test("a preview is not written over, unless it is replaced; the write leaves the list and the map", async () => {
    const g = await garden();
    const before = [g.file(FILES.list), g.file(FILES.copy), g.file(FILES.map)];
    expect(await writePreviewFile({ ...g.write, content: "one" })).toEqual({ outcome: "written" });
    expect(await writePreviewFile({ ...g.write, content: "two" })).toMatchObject({ outcome: "error", reason: expect.stringContaining("exists already") });
    expect(g.file(FILES.preview)).toBe("one");
    expect((await writePreviewFile({ ...g.write, content: "two", replace: true })).outcome).toBe("written");
    expect(g.file(FILES.preview)).toBe("two");
    expect((await writePreviewFile({ ...g.write, content: "three", replace: true, isReadonlyRoot: () => true })).outcome).toBe("forbidden");
    expect([g.file(FILES.list), g.file(FILES.copy), g.file(FILES.map)]).toEqual(before);
    expect(readdirSync(g.root).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  test("apply writes what the function said, deletes the preview, and leaves the map; a second apply has none", async () => {
    const g = await garden();
    await g.preview(...ENTRIES);
    const map = g.file(FILES.map);
    const sent = previewAdditions(g.list(), MAP, previewOf(...ENTRIES));
    const { wrote, additions, left } = await applyPreviewFile(g.write);
    expect([wrote.outcome, left]).toEqual(["written", undefined]);
    expect(additions!.efforts).toEqual(sent.efforts);
    for (const e of sent.efforts) {
      const entry = g.list().entries.find((x) => x.id === e.id)!;
      expect([entry.name, entry.oneLine]).toEqual([e.name, e.oneLine]);
      for (const p of e.pages) expect(entry.pages).toContainEqual({ ...p, source: "run" });
      for (const edge of e.from) expect(g.list().edges.find((x) => x.id === e.id)!.from).toContainEqual(edge);
    }
    expect(g.file(FILES.copy)).toBe(g.file(FILES.list));
    expect([g.file(FILES.preview), g.file(FILES.map)]).toEqual([null, map]);
    const bytes = g.file(FILES.list);
    expect((await applyPreviewFile(g.write)).wrote).toMatchObject({ outcome: "error", reason: expect.stringContaining("there is no .work-map-preview.json") });
    expect(g.file(FILES.list)).toBe(bytes);
    // The process died before the preview was deleted: it adds nothing, and goes.
    await g.preview(...ENTRIES);
    expect((await applyPreviewFile(g.write)).wrote.outcome).toBe("noop");
    expect([g.file(FILES.list), g.file(FILES.preview)]).toEqual([bytes, null]);
  });

  test("the preview stays when the write fails, when it does not parse, when the list has no mark and when the wiki is read-only", async () => {
    const g = await garden();
    await g.preview(...ENTRIES);
    const files = () => [FILES.list, FILES.copy, FILES.map, FILES.preview].map(g.file);
    const before = files();
    const failing = async () => Promise.reject(new Error("disk full"));
    expect((await applyPreviewFile({ ...g.write, writeFile: failing })).wrote).toMatchObject({ outcome: "error", reason: expect.stringContaining("disk full") });
    expect((await applyPreviewFile({ ...g.write, isReadonlyRoot: () => true })).wrote.outcome).toBe("forbidden");
    expect(files()).toEqual(before);

    g.put(FILES.preview, g.file(FILES.preview)!.replace('"moss"', '"Moss!"'));
    const broken = files();
    expect((await applyPreviewFile(g.write)).wrote).toMatchObject({ outcome: "error", reason: expect.stringContaining("does not parse") });
    expect(files()).toEqual(broken);

    const plain = await garden({ placed: false });
    await plain.preview(...ENTRIES);
    expect((await applyPreviewFile(plain.write)).wrote).toMatchObject({ outcome: "error", reason: expect.stringContaining("no mark") });
    expect(plain.file(FILES.preview)).not.toBeNull();
    expect(plain.list().entries.map((e) => e.id)).not.toContain("moss");
  });

  test("a failed copy leaves the list written and the preview gone; a preview that cannot be deleted is said", async () => {
    const g = await garden();
    await g.preview(...ENTRIES);
    const noCopy = async (abs: string, content: string | Uint8Array) => {
      if (abs.endsWith(FILES.copy)) throw new Error("no copy");
      writeFileSync(abs, content);
    };
    expect((await applyPreviewFile({ ...g.write, writeFile: noCopy })).wrote.outcome).toBe("written");
    expect(g.file(FILES.preview)).toBeNull();

    const h = await garden();
    await h.preview(...ENTRIES);
    // Deleted by someone else once it was read.
    const swept = async (abs: string, content: string | Uint8Array) => {
      rmSync(path.join(h.root, FILES.preview), { force: true });
      writeFileSync(abs, content);
    };
    const out = await applyPreviewFile({ ...h.write, writeFile: swept });
    expect([out.wrote.outcome, out.left?.includes("ENOENT")]).toEqual(["written", true]);
  });

  test("finish runs after a change that writes nothing, and not after one that throws", async () => {
    const g = await garden();
    const ran: string[] = [];
    expect((await writeEarlierFile({ ...g.write, change: (l) => l, finish: async () => void ran.push("noop") })).outcome).toBe("noop");
    expect((await writeEarlierFile({ ...g.write, change: () => { throw new Error("no"); }, finish: async () => void ran.push("thrown") })).outcome).toBe("error");
    expect(ran).toEqual(["noop"]);
  });
});

describe("a night", () => {
  const ENTRIES = [fresh("moss", [A, B], { from: [[B, A]] }), gets("shed", [C], { from: [[C, "plans/rake.md"]] }), gets("pond", [D], { from: [[D, "plans/fish.md"]] })];
  const night = (root: string, tonight: WorkMap) =>
    writeWorkMapFile({ wikiDir: root, commitMessage: "", commit: null, isReadonly: () => false, isReadonlyRoot: () => false, content: `${JSON.stringify(tonight, null, 1)}\n`, tonight, placing: { index: indexOf(PAGES), now: NOW } });

  test("with a preview in the root the list and the map are the same bytes as without it, and the preview is untouched", async () => {
    const [g, h] = [await garden(), await garden()];
    await g.preview(...ENTRIES);
    const preview = g.file(FILES.preview);
    const tonight = mapOf([effort("shed", ["plans/shed.md", "plans/pond.md"])], { runAtMs: NOW });
    for (const x of [g, h]) expect((await night(x.root, tonight)).outcome).toBe("written");
    for (const f of [FILES.list, FILES.copy, FILES.map]) expect(g.file(f)).toBe(h.file(f)!);
    expect(g.file(FILES.preview)).toBe(preview);
    expect(h.file(FILES.preview)).toBeNull();
  });

  test("what was applied stays on the nights after, byte for byte while the map stands still", async () => {
    const g = await garden();
    await g.preview(...ENTRIES);
    await applyPreviewFile(g.write);
    const bytes = g.file(FILES.list);
    for (let i = 1; i <= 2; i++) {
      await night(g.root, { ...MAP, runAtMs: NOW + i });
      expect(g.file(FILES.list)).toBe(bytes);
    }
  });

  test("a night between the preview and the apply: the page it placed is skipped, and the rest goes in", async () => {
    const g = await garden();
    await g.preview(...ENTRIES);
    await night(g.root, mapOf([effort("shed", ["plans/shed.md", C]), effort("moss", ["plans/new.md"])], { runAtMs: NOW }));
    const { wrote, additions } = await applyPreviewFile(g.write);
    expect(wrote.outcome).toBe("written");
    expect(brief(additions!)).toEqual([["moss-2", true, [A, B]], ["pond", false, [D]]]);
    const held = g.list().entries.flatMap((e) => e.pages.map((p) => p.id));
    expect(new Set(held).size).toBe(held.length);
    expect(held).not.toContain(C);
  });

  test("a page that got an `effort:` key after the preview is moved by the placing rule the same night (D27)", () => {
    const applied = withPreview(LIST, MAP, add(LIST, MAP, ...ENTRIES));
    const index = indexOf(PAGES.map((p) => (p.relPath === A ? { ...p, effort: "pond" } : p)));
    const after = placeNightly(applied, MAP, MAP, index, NOW);
    expect(after.entries.find((e) => e.id === "pond")!.pages).toContainEqual({ id: A, role: "plan", source: "declared" });
    expect(after.entries.find((e) => e.id === "moss")!.pages.map((p) => p.id)).toEqual([B]);
    expect(parseEarlierList(JSON.stringify(after))).not.toBeNull();
  });
});
