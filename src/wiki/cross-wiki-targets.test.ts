import { configure, type LogRecord } from "@logtape/logtape";
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDirSync } from "../test/temp-dir.ts";
import { resolveCrossWikiPath, resolveCrossWikiSpan } from "./cross-wiki.ts";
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

  // Finding 1 (fix round 1): another wiki's broken index must not break this
  // wiki's page. The failing wiki is skipped; the others still build.
  test("a wiki whose index throws is skipped, and the other targets still build", async () => {
    const broken = path.join(base, "c", "broken-root");
    const reg = [...registry(), { name: "broken", root: broken }];
    const targets = await crossWikiTargets({
      registry: reg,
      ownRoot: kode,
      text: "`broken-root/x.md` og `huginn-nav/wiki/concepts/Lovvalg.md`",
      getIndex: async (root) => {
        if (root === broken) throw Object.assign(new Error("EACCES: permission denied, scandir"), { code: "EACCES" });
        return getIndex([])(root);
      },
    });
    expect(targets.map((t) => t.wiki)).toEqual(["fag"]);
    expect(resolveCrossWikiSpan("huginn-nav/wiki/concepts/Lovvalg.md", targets)?.kind).toBe("page");
    expect(resolveCrossWikiSpan("broken-root/x.md", targets)).toBeNull();
  });

  test("a registry without the other wiki gives no target: the read scope decides", async () => {
    const targets = await crossWikiTargets({ registry: [{ name: "kode", root: kode }], ownRoot: kode, text: "`huginn-nav/wiki/concepts/Lovvalg.md`", getIndex: getIndex([]) });
    expect(targets).toEqual([]);
  });
});

// D8: a root-tail match must be a whole-segment suffix of the registered root.
// With two wikis the one at `…/x/wiki` gets the tail `wiki`, and a code-repo
// path such as `src/wiki/CLAUDE.md` linked to that wiki's CLAUDE.md.
describe("a root tail names the registered root (D8)", () => {
  const xwiki = "/tmp/a/x/wiki";
  const kodeRoot = "/tmp/a/kode";
  const registry = [
    { name: "x", root: xwiki },
    { name: "kode", root: kodeRoot },
  ];
  const getIndex = async (root: string) => (root === xwiki ? fakeIndex({ "CLAUDE.md": "X claude", "page.md": "Page" }) : fakeIndex({}));
  const from = async (ownRoot: string) => crossWikiTargets({ registry, ownRoot, text: null, getIndex });

  test("the tail is `wiki`, and a code-repo path ending in it does not link", async () => {
    const targets = await from(kodeRoot);
    expect(targets.map((t) => t.spellings)).toEqual([["wiki"]]);
    expect(resolveCrossWikiSpan("src/wiki/CLAUDE.md", targets)).toBeNull();
  });

  test("the full absolute root still links", async () => {
    const targets = await from(kodeRoot);
    expect(resolveCrossWikiSpan("/tmp/a/x/wiki/CLAUDE.md", targets)).toMatchObject({ kind: "page", wiki: "x", page: { relPath: "CLAUDE.md" } });
    expect(resolveCrossWikiSpan("wiki/CLAUDE.md:3", targets)).toMatchObject({ kind: "page", wiki: "x" });
  });

  test("a `~/`, `./` or any run of `../` before a real suffix links", async () => {
    const targets = await from(kodeRoot);
    for (const path of ["~/a/x/wiki/page.md", "./x/wiki/page.md", "../x/wiki/page.md", "../../../a/x/wiki/page.md", "../tmp/a/x/wiki/page.md"]) {
      expect([path, resolveCrossWikiSpan(path, targets)?.kind]).toEqual([path, "page"]);
    }
  });

  test("a prefix that is not a suffix of the root does not link", async () => {
    const targets = await from(kodeRoot);
    expect(resolveCrossWikiSpan("other/x/wiki/page.md", targets)).toBeNull();
    expect(resolveCrossWikiSpan("~/other/x/wiki/page.md", targets)).toBeNull();
    expect(resolveCrossWikiSpan("/srv/a/x/wiki/page.md", targets)).toBeNull();
  });

  test("whole segments, not characters", async () => {
    const targets = await from(kodeRoot);
    expect(resolveCrossWikiSpan("xwiki/page.md", targets)).toBeNull();
    // `p/a/x/wiki` is a character suffix of `tmp/a/x/wiki`, not a segment suffix.
    expect(resolveCrossWikiSpan("p/a/x/wiki/page.md", targets)).toBeNull();
  });

  test("a rootAliases spelling takes any prefix, also one equal to the tail", async () => {
    const aliased = path.join(base, "c", "wiki");
    mkdirSync(aliased, { recursive: true });
    writeFileSync(path.join(aliased, ".wiki-reader.json"), JSON.stringify({ rootAliases: ["wiki", "huginn-nav/wiki"] }));
    const targets = await crossWikiTargets({
      registry: [
        { name: "x", root: aliased },
        { name: "kode", root: kodeRoot },
      ],
      ownRoot: kodeRoot,
      text: null,
      getIndex: async () => fakeIndex({ "page.md": "Page" }),
    });
    expect(resolveCrossWikiSpan("anything/at/all/huginn-nav/wiki/page.md", targets)).toMatchObject({ kind: "page", wiki: "x" });
    expect(resolveCrossWikiSpan("src/wiki/page.md", targets)).toMatchObject({ kind: "page", wiki: "x" });
  });
});

// Fix round 2 batch 2: the once-per-error log for a failing target wiki.
describe("a failing target wiki is logged once per error", () => {
  /** The `wiki/cross-wiki` warnings `run` logs. */
  async function captureWarns(run: () => Promise<void>): Promise<string[]> {
    const records: LogRecord[] = [];
    await configure({
      sinks: { capture: (r: LogRecord) => records.push(r) },
      loggers: [
        { category: ["muninn", "wiki", "cross-wiki"], sinks: ["capture"], lowestLevel: "warning" },
        { category: ["logtape", "meta"], sinks: [], lowestLevel: "error" },
      ],
      reset: true,
    });
    try {
      await run();
    } finally {
      await configure({ sinks: {}, loggers: [{ category: ["logtape", "meta"], sinks: [], lowestLevel: "error" }], reset: true });
    }
    return records.filter((r) => r.level === "warning").map((r) => String(r.properties.error));
  }

  // A root of its own per test: the memo is module state keyed by root.
  function setup(dir: string) {
    const root = path.join(base, "log", dir, "flaky-root");
    const registry = [
      { name: "kode", root: kode },
      { name: "flaky", root },
    ];
    let fail: Error | null = null;
    const getIndex = async (r: string) => {
      if (r === root && fail) throw fail;
      return fakeIndex({ "x.md": "X" });
    };
    const open = () => crossWikiTargets({ registry, ownRoot: kode, text: "`flaky-root/x.md`", getIndex });
    const errno = (code: string) => Object.assign(new Error(`${code}: failed, scandir`), { code });
    return { open, setFail: (e: Error | null) => void (fail = e), errno };
  }

  test("the same error twice logs once", async () => {
    const t = setup("same");
    t.setFail(t.errno("EACCES"));
    const warns = await captureWarns(async () => {
      expect(await t.open()).toEqual([]);
      expect(await t.open()).toEqual([]);
    });
    expect(warns).toEqual(["EACCES: failed, scandir"]);
  });

  test("a success in between makes the next failure log again", async () => {
    const t = setup("recover");
    const warns = await captureWarns(async () => {
      t.setFail(t.errno("EACCES"));
      await t.open();
      t.setFail(null);
      expect((await t.open()).map((x) => x.wiki)).toEqual(["flaky"]);
      t.setFail(t.errno("EACCES"));
      await t.open();
    });
    expect(warns).toEqual(["EACCES: failed, scandir", "EACCES: failed, scandir"]);
  });

  test("a stale mount (ESTALE) is skipped as EACCES is", async () => {
    const t = setup("stale");
    t.setFail(t.errno("ESTALE"));
    const warns = await captureWarns(async () => {
      expect(await t.open()).toEqual([]);
    });
    expect(warns).toEqual(["ESTALE: failed, scandir"]);
  });
});
