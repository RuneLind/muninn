import { afterEach, describe, expect, test } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { __areasPageLineParsesForTest, __resetAreasPageLineCacheForTest, __setAreasPageLineReaderForTest, areasPageLine, derivePageLines } from "./page-line.ts";
import { AREAS_MAP_VERSION, type AreasMap } from "./areas-schema.ts";
import { testTempDir } from "../../test/temp-dir.ts";

const issue = (key: string, updated: string | undefined, status = "Open") => ({
  key,
  summary: `Task ${key}`,
  status,
  assignee: "Bo Byte",
  ...(updated ? { updated } : {}),
});
const effort = (id: string, state: "active" | "proposed" | "quiet", pages: string[]) => ({
  id,
  name: `Effort ${id}`,
  oneLine: "",
  state,
  pages: pages.map((relPath) => ({ relPath, via: ["sister"] })),
});

/** Two areas; `sweep` is wiki-wide (D6), also listed inside an area to prove the filter. */
function fixtureMap(over: Partial<AreasMap> = {}): AreasMap {
  return {
    version: AREAS_MAP_VERSION,
    kind: "areas",
    runAtMs: 2_000,
    windows: { logDays: 45, jiraDays: 60 },
    workWiki: { name: "work-wiki", runAtMs: 1_000 },
    snapshotAt: null,
    areas: [
      {
        id: "billing", name: "Billing", pages: ["concepts/Invoice.md"],
        efforts: [effort("ledger", "quiet", ["concepts/Invoice.md"]), effort("invoices", "active", ["concepts/Invoice.md", "concepts/Refund.md"]), effort("sweep", "active", ["concepts/Invoice.md"])],
        epics: [], issues: [], people: [], log: [],
      },
      { id: "shipping", name: "Shipping", pages: [], efforts: [effort("invoices", "active", ["concepts/Invoice.md"])], epics: [], issues: [], people: [], log: [] },
    ],
    wholeWiki: [effort("sweep", "active", ["concepts/Invoice.md", "concepts/Only-sweep.md"])],
    pageJira: {
      "concepts/Invoice.md": [issue("DEMO-1", "2026-01-02T00:00:00Z"), issue("DEMO-2", undefined), issue("DEMO-3", "2026-03-04T00:00:00Z")],
      "concepts/Café.md": [issue("DEMO-4", "2026-01-01T00:00:00Z")],
    },
    warnings: [],
    ...over,
  };
}

let root = "";
afterEach(async () => {
  __resetAreasPageLineCacheForTest();
  __setAreasPageLineReaderForTest();
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});

describe("derivePageLines", () => {
  test("a page's efforts in map order, once each, a wiki-wide one left out", () => {
    const d = derivePageLines(fixtureMap());
    expect(d.efforts.get("concepts/Invoice.md")?.map((e) => e.id)).toEqual(["ledger", "invoices"]);
    expect(d.efforts.get("concepts/Refund.md")?.map((e) => e.id)).toEqual(["invoices"]);
    // Reached only through the wiki-wide effort: no line at all.
    expect(d.efforts.has("concepts/Only-sweep.md")).toBe(false);
  });

  test("issues newest first, an undated one last; keys are NFC", () => {
    const d = derivePageLines(fixtureMap());
    expect(d.issues.get("concepts/Invoice.md")?.map((i) => i.key)).toEqual(["DEMO-3", "DEMO-1", "DEMO-2"]);
    expect(d.issues.get("concepts/Café.md".normalize("NFC"))?.map((i) => i.key)).toEqual(["DEMO-4"]);
  });
});

describe("areasPageLine", () => {
  const write = (text: string) => writeFile(path.join(root, ".work-map.json"), text);

  test("a page with efforts and issues; a page with neither has no line", async () => {
    root = await testTempDir("muninn-page-line-");
    await write(JSON.stringify(fixtureMap()));
    await writeFile(path.join(root, ".wiki-reader.json"), "{}");
    const line = await areasPageLine(root, "concepts/Invoice.md");
    expect(line?.workWiki).toBe("work-wiki");
    expect(line?.efforts).toEqual([
      { id: "ledger", name: "Effort ledger", state: "quiet" },
      { id: "invoices", name: "Effort invoices", state: "active" },
    ]);
    expect(line?.issues.map((i) => i.key)).toEqual(["DEMO-3", "DEMO-1", "DEMO-2"]);
    expect(line?.jiraBrowseUrl).toBeNull();
    expect(await areasPageLine(root, "concepts/Only-sweep.md")).toBeNull();
    expect(await areasPageLine(root, "concepts/Nothing.md")).toBeNull();
  });

  test("an NFD relPath finds the NFC map entry", async () => {
    root = await testTempDir("muninn-page-line-");
    await write(JSON.stringify(fixtureMap()));
    expect((await areasPageLine(root, "concepts/Café.md".normalize("NFD")))?.issues.map((i) => i.key)).toEqual(["DEMO-4"]);
  });

  test("absent, unparsable and other-kind maps give no line and never throw", async () => {
    root = await testTempDir("muninn-page-line-");
    expect(await areasPageLine(root, "concepts/Invoice.md")).toBeNull();
    await write("{ not json");
    expect(await areasPageLine(root, "concepts/Invoice.md")).toBeNull();
    await write(JSON.stringify({ ...fixtureMap(), kind: "themes" }));
    expect(await areasPageLine(root, "concepts/Invoice.md")).toBeNull();
  });

  test("the browse URL comes from the reader config's areas block", async () => {
    root = await testTempDir("muninn-page-line-");
    await write(JSON.stringify(fixtureMap()));
    const areas = {
      workWiki: "work-wiki", folders: ["concepts"], areas: [{ id: "billing", name: "Billing", tags: [], words: [] }], fallback: "billing",
      jira: { projectKey: "DEMO", epicTypes: ["Epic"], doneStatuses: ["Done"], browseUrl: "https://jira.example.test/browse" },
      logJoin: { minTokenLength: 8, prefixTrim: 3, tokenScore: 3, titleKeyScore: 3, bodyKeysScore: 1, bodyKeysMin: 2, minScore: 2 },
    };
    await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ workMap: { kind: "areas" }, areas }));
    expect((await areasPageLine(root, "concepts/Invoice.md"))?.jiraBrowseUrl).toBe("https://jira.example.test/browse/");
  });

  test("the stat cache parses once per file version: not again while the stat holds, again after a change", async () => {
    root = await testTempDir("muninn-page-line-");
    await write(JSON.stringify(fixtureMap()));
    const before = __areasPageLineParsesForTest();
    expect((await areasPageLine(root, "concepts/Invoice.md"))?.issues).toHaveLength(3);
    expect((await areasPageLine(root, "concepts/Refund.md"))?.efforts).toHaveLength(1);
    expect((await areasPageLine(root, "concepts/Invoice.md"))?.issues).toHaveLength(3);
    expect(__areasPageLineParsesForTest() - before).toBe(1);
    await Bun.sleep(5);
    await write(JSON.stringify(fixtureMap({ pageJira: {} })));
    expect((await areasPageLine(root, "concepts/Invoice.md"))?.issues).toEqual([]);
    expect(__areasPageLineParsesForTest() - before).toBe(2);
  });

  /** Each named file's first read fails like EMFILE; every later read succeeds. */
  const failFirstRead = (...names: string[]) => {
    const failing = new Set(names);
    __setAreasPageLineReaderForTest(async (file) => {
      if (failing.delete(path.basename(file))) throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
      return Bun.file(file).text();
    });
  };
  const readerWithBrowseUrl = () => writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ workMap: { kind: "areas" }, areas: {
    workWiki: "work-wiki", folders: ["concepts"], areas: [{ id: "billing", name: "Billing", tags: [], words: [] }], fallback: "billing",
    jira: { projectKey: "DEMO", epicTypes: ["Epic"], doneStatuses: ["Done"], browseUrl: "https://jira.example.test/browse" },
    logJoin: { minTokenLength: 8, prefixTrim: 3, tokenScore: 3, titleKeyScore: 3, bodyKeysScore: 1, bodyKeysMin: 2, minScore: 2 },
  } }));

  test("a map read failure is not cached: the next call with the stat unchanged gives the line", async () => {
    root = await testTempDir("muninn-page-line-");
    await write(JSON.stringify(fixtureMap()));
    failFirstRead(".work-map.json");
    expect(await areasPageLine(root, "concepts/Invoice.md")).toBeNull();
    expect((await areasPageLine(root, "concepts/Invoice.md"))?.issues).toHaveLength(3);
  });

  test("a reader-config read failure is not cached: the next call gives the browse URL", async () => {
    root = await testTempDir("muninn-page-line-");
    await write(JSON.stringify(fixtureMap()));
    await readerWithBrowseUrl();
    failFirstRead(".wiki-reader.json");
    expect((await areasPageLine(root, "concepts/Invoice.md"))?.jiraBrowseUrl).toBeNull();
    expect((await areasPageLine(root, "concepts/Invoice.md"))?.jiraBrowseUrl).toBe("https://jira.example.test/browse/");
  });
});
