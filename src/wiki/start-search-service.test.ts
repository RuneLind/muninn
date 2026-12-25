/** Which pages the search of a wiki's first page has, and when it is built. What a build that misses pages does: `start-search.test.ts`. */
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";
import { __resetStartSearchForTest, pagesIn, startSearch } from "./start-search-service.ts";
import { getWikiIndex, type WikiIndex } from "./store.ts";

const dirs: string[] = [];
const restore: (() => void)[] = [];
afterEach(async () => {
  restore.splice(0).forEach((f) => f());
  await __resetStartSearchForTest();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
/** Every page has the same time, so only what is written in one can tell that it changed. */
const put = (root: string, pages: Record<string, string>) => {
  for (const [rel, raw] of Object.entries(pages)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), raw);
    utimesSync(join(root, rel), 1_700_000_000, 1_700_000_000);
  }
};
const wiki = (pages: Record<string, string>) => {
  const root = testTempDirSync(join(tmpdir(), "start-service-"));
  dirs.push(root);
  put(root, pages);
  return root;
};
const read = async (root: string): Promise<WikiIndex> => (await getWikiIndex({ root, refresh: true }))!;
const found = (index: WikiIndex, q: string, folders = ["concepts"]) => {
  const answer = startSearch(index, folders, q);
  return answer.state === "ready" ? answer.pages.map((p) => p.relPath) : answer.state;
};
const until = async (what: string, ok: () => boolean) => {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await Bun.sleep(5);
  }
  throw new Error(`never happened: ${what}`);
};

const ZEBRA = "# Zebra\n\nThe zebra sleeps here.\n";

test("a page taken out of the reader is not found, and is again when it is back", async () => {
  const root = wiki({ "concepts/Zebra.md": `---\nsignal: none\n---\n${ZEBRA}`, "concepts/Tulip.md": "# Tulip\n\nThe tulip grows here.\n" });
  const index = await read(root);
  await until("built", () => found(index, "tulip") !== "building");
  expect([found(index, "tulip"), found(index, "zebra")]).toEqual([["concepts/Tulip.md"], []]);
  put(root, { "concepts/Zebra.md": ZEBRA });
  const back = await read(root);
  await until("it is back", () => found(back, "zebra").includes("concepts/Zebra.md"));
});

test.each(["NFC", "NFD"])("a folder in other capitals or with its letters in two parts is the same folder; one that only begins alike is not (%s on disk)", async (form) => {
  const index = await read(wiki({ "Concepts/Zebra.md": ZEBRA, ["Bøker å låne/Tulip.md".normalize(form)]: "# Tulip\n", "concepts-old/Drum.md": "# Drum\n", "Concepts/data.html": "<title>x</title>" }));
  const pages = (folder: string) => pagesIn(index, [folder]).map((p) => p.name);
  for (const folder of ["Concepts", "concepts", "CONCEPTS"]) expect([folder, pages(folder)]).toEqual([folder, ["Zebra"]]);
  for (const folder of ["Bøker å låne", "bøker Å låne".normalize("NFD")]) expect([folder, pages(folder)]).toEqual([folder, ["Tulip"]]);
});

test("a new name is found, also when the page's time is as before", async () => {
  const root = wiki({ "concepts/Zebra.md": ZEBRA });
  const index = await read(root);
  await until("built", () => found(index, "zebra") !== "building");
  expect(found(index, "stripes")).toEqual([]);
  put(root, { "concepts/Zebra.md": `---\naliases: [Stripes]\n---\n${ZEBRA}` });
  const renamed = await read(root);
  await until("found by its new name", () => found(renamed, "stripes").includes("concepts/Zebra.md"));
});

test("two wikis at once are built one after the other", async () => {
  const [one, two] = [wiki({ "concepts/Zebra.md": ZEBRA }), wiki({ "concepts/Zebra.md": ZEBRA })];
  const [first, second] = [await read(one), await read(two)];
  const file = Bun.file;
  const opened: string[] = [];
  let goOn!: () => void;
  const held = new Promise<void>((r) => (goOn = r));
  const spy = spyOn(Bun, "file").mockImplementation(((path: string) => {
    opened.push(path);
    return path.startsWith(one) ? { text: async () => (await held, file(path).text()) } : file(path);
  }) as unknown as typeof Bun.file);
  restore.push(() => (goOn(), spy.mockRestore()));
  expect([found(first, "zebra"), found(second, "zebra")]).toEqual(["building", "building"]);
  await until("the first reads", () => opened.length === 1);
  await Bun.sleep(30);
  expect(opened).toEqual([join(one, "concepts/Zebra.md")]);
  goOn();
  await until("both are built", () => found(first, "zebra") !== "building" && found(second, "zebra") !== "building");
  expect(opened).toEqual([join(one, "concepts/Zebra.md"), join(two, "concepts/Zebra.md")]);
});
