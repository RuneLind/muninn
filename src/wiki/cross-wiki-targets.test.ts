import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";
import { resolveCrossWikiPath } from "./cross-wiki.ts";
import { clearCrossWikiAliasMemo, crossWikiSpellings, crossWikiTargets } from "./cross-wiki-targets.ts";
import { readWikiReaderConfig, type WikiIndex } from "./store.ts";

let base = "";
let kode = "";
let fag = "";

/** An index holding only what a target reads. */
function fakeIndex(pages: Record<string, string>): WikiIndex {
  const byKey = new Map(Object.entries(pages).map(([rel, title]) => [rel.toLowerCase(), { relPath: rel, title, name: rel }]));
  return { resolveRelPath: (rel: string) => byKey.get(rel.toLowerCase()) } as unknown as WikiIndex;
}

beforeAll(() => {
  base = realpathSync(testTempDirSync(path.join(tmpdir(), "muninn-xw-targets-")));
  kode = path.join(base, "a", "kode-root");
  fag = path.join(base, "b", "wiki");
  mkdirSync(kode, { recursive: true });
  mkdirSync(fag, { recursive: true });
  writeFileSync(path.join(fag, ".wiki-reader.json"), JSON.stringify({ rootAliases: ["/huginn-nav/wiki/", "huginn-nav/wiki", "../up", ""] }));
});
beforeEach(() => clearCrossWikiAliasMemo());

describe("rootAliases in .wiki-reader.json", () => {
  test("normalized, deduped, a climbing entry dropped", async () => {
    expect((await readWikiReaderConfig(fag))?.rootAliases).toEqual(["huginn-nav/wiki"]);
  });
  test("absent on a wiki that declares none, and when the value is not a list of strings", async () => {
    writeFileSync(path.join(kode, ".wiki-reader.json"), JSON.stringify({ rootAliases: "huginn-nav/wiki" }));
    expect((await readWikiReaderConfig(kode))?.rootAliases).toBeUndefined();
    rmSync(path.join(kode, ".wiki-reader.json"));
  });
});

describe("crossWikiSpellings", () => {
  test("the root's tail first, then the wiki's aliases", async () => {
    const registry = [
      { name: "kode", root: kode },
      { name: "fag", root: fag },
    ];
    const spellings = await crossWikiSpellings(registry);
    expect(spellings.get("kode")).toEqual(["kode-root"]);
    expect(spellings.get("fag")).toEqual(["wiki", "huginn-nav/wiki"]);
  });
});

describe("crossWikiTargets", () => {
  const registry = () => [
    { name: "kode", root: kode },
    { name: "fag", root: fag },
  ];
  const getIndex = (asked: string[]) => async (root: string) => {
    asked.push(root);
    return root === fag ? fakeIndex({ "concepts/Lovvalg.md": "Lovvalg" }) : fakeIndex({ "plans/p.md": "P" });
  };

  test("a page that names the other wiki by its alias gets it as a target", async () => {
    const asked: string[] = [];
    const targets = await crossWikiTargets({ registry: registry(), ownRoot: kode, text: "Se `huginn-nav/wiki/concepts/Lovvalg.md`.", getIndex: getIndex(asked) });
    expect(targets.map((t) => t.wiki)).toEqual(["fag"]);
    expect(asked).toEqual([fag]);
    expect(resolveCrossWikiPath("/Users/x/huginn-nav/wiki/concepts/Lovvalg.md", targets)).toEqual({
      kind: "page",
      wiki: "fag",
      page: { relPath: "concepts/Lovvalg.md", title: "Lovvalg" },
    });
  });

  test("a page that names no other wiki fetches no index", async () => {
    const asked: string[] = [];
    expect(await crossWikiTargets({ registry: registry(), ownRoot: kode, text: "Bare tekst om wiki og huginn-nav.", getIndex: getIndex(asked) })).toEqual([]);
    expect(asked).toEqual([]);
  });

  test("the page's own wiki is never a target, by root", async () => {
    const asked: string[] = [];
    const targets = await crossWikiTargets({ registry: registry(), ownRoot: `${kode}/`, text: "`kode-root/plans/p.md` og `wiki/concepts/Lovvalg.md`", getIndex: getIndex(asked) });
    expect(targets.map((t) => t.wiki)).toEqual(["fag"]);
  });

  test("text null takes every other wiki, and a wiki with no index is left out", async () => {
    const all = await crossWikiTargets({ registry: registry(), ownRoot: kode, text: null, getIndex: getIndex([]) });
    expect(all.map((t) => t.wiki)).toEqual(["fag"]);
    expect(await crossWikiTargets({ registry: registry(), ownRoot: kode, text: null, getIndex: async () => null })).toEqual([]);
  });

  test("a registry without the other wiki gives no target: the read scope decides", async () => {
    const targets = await crossWikiTargets({ registry: [{ name: "kode", root: kode }], ownRoot: kode, text: "`huginn-nav/wiki/concepts/Lovvalg.md`", getIndex: getIndex([]) });
    expect(targets).toEqual([]);
  });
});
