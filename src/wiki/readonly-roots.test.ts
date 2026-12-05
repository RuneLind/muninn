import { test, expect, describe, afterEach, beforeEach } from "bun:test";
import { rm, mkdir, symlink } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import path from "node:path";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import {
  __setModelWikiRootsForTest,
  __setReadonlyWikiRootsForTest,
  isModelWikiRoot,
  modelWikiRoots,
  refusedModelWikiRoots,
  WIKI_MODEL_ROOT_REASON,
  isReadonlyWikiRoot,
  parseReadonlyWikiRoots,
  readonlyWikiRoots,
  wikiNoEgressReason,
  sameWikiRoot,
  wikiReadonlyRootReason,
  WIKI_READONLY_ROOTS_ENV,
} from "./readonly.ts";
import { buildWikiRegistry } from "./registry.ts";
import { __resetWikiRegistryForTest, getWikiRegistry, unmatchedReadonlyWikiRoots } from "./registry-memo.ts";
import { writeWikiPage } from "./page-write.ts";
import { __resetWikiWriteQueueForTest } from "./queue.ts";
import { buildWikiIndex, __resetWikiCacheForTest } from "./store.ts";
import { applyWikiProposal } from "../gardener/apply.ts";
import { writePlanQueue } from "../plans/write.ts";
import { sha256 } from "../utils/date-hash.ts";
import type { BotConfig } from "../bots/config.ts";
import type { WikiProposal } from "../db/wiki-proposals.ts";
import { testTempDir } from "../test/temp-dir.ts";

/**
 * `WIKI_READONLY_ROOTS` — the PER-WIKI read-only mechanism, the sibling of the
 * instance-wide `MUNINN_WIKI_READONLY` (covered in
 * `dashboard/routes/wiki-readonly.test.ts`).
 *
 * Three levels, same shape as that suite:
 *   1. the PARSE — env → resolved roots, and the predicate over them;
 *   2. the SEAMS — all three content writers refuse BEFORE reading anything;
 *   3. the REGISTRY + STORE — the presentational flag, the drift warn, and the
 *      `include` scan filter the memory root needs.
 *
 * The set is always driven through `__setReadonlyWikiRootsForTest`, never the
 * process env, so a crashing test cannot leave the suite with a guarded root.
 */

const REPO = "/repo/muninn";
const bot = (name: string, wikiDir?: string): BotConfig =>
  ({ name, dir: `/bots/${name}`, wikiDir }) as unknown as BotConfig;

afterEach(() => __setReadonlyWikiRootsForTest());

describe("WIKI_READONLY_ROOTS — parse + predicate", () => {
  test("resolves through the WIKI_EXTRA path dialect: ~, relative, absolute", () => {
    const roots = parseReadonlyWikiRoots(" ~/.claude/projects , ../mimir ,/abs/wiki ", REPO);
    expect(roots).toEqual([
      path.join(homedir(), ".claude/projects"),
      "/repo/mimir",
      "/abs/wiki",
    ]);
  });

  test("blank + duplicate entries are dropped, order preserved", () => {
    expect(parseReadonlyWikiRoots("/a,,/b, /a ,", REPO)).toEqual(["/a", "/b"]);
    expect(parseReadonlyWikiRoots(undefined, REPO)).toEqual([]);
    expect(parseReadonlyWikiRoots("   ", REPO)).toEqual([]);
  });

  test("a trailing separator is the SAME root — the two vars are hand-written", () => {
    expect(parseReadonlyWikiRoots("/a/b/", REPO)).toEqual(["/a/b"]);
    __setReadonlyWikiRootsForTest(["/a/b/"]);
    expect(isReadonlyWikiRoot("/a/b")).toBe(true);
    expect(isReadonlyWikiRoot("/a/b/")).toBe(true);
    expect(isReadonlyWikiRoot("/a/b/../b")).toBe(true);
  });

  test("an UNKNOWN root is writable — the default, so the mechanism is inert until used", () => {
    __setReadonlyWikiRootsForTest(["/ro"]);
    expect(isReadonlyWikiRoot("/ro")).toBe(true);
    expect(isReadonlyWikiRoot("/rw")).toBe(false);
    // A prefix is not a match: `/ro-other` is a different wiki.
    expect(isReadonlyWikiRoot("/ro-other")).toBe(false);
    expect(isReadonlyWikiRoot("/ro/sub")).toBe(false);
    expect(isReadonlyWikiRoot(undefined)).toBe(false);
    expect(isReadonlyWikiRoot("")).toBe(false);
  });

  test("nothing configured ⇒ every root writable", () => {
    __setReadonlyWikiRootsForTest([]);
    expect(readonlyWikiRoots()).toEqual([]);
    expect(isReadonlyWikiRoot("/anything")).toBe(false);
  });

  test("a SYMLINKED spelling of the same directory still matches", async () => {
    // The registry and this var are configured independently; one naming the
    // symlink and the other the real path must not open the guard.
    const base = await testTempDir(path.join(tmpdir(), "ro-symlink-"));
    try {
      const real = path.join(base, "real");
      const link = path.join(base, "link");
      await mkdir(real);
      await symlink(real, link);
      __setReadonlyWikiRootsForTest([link]);
      expect(isReadonlyWikiRoot(real)).toBe(true);
      __setReadonlyWikiRootsForTest([real]);
      expect(isReadonlyWikiRoot(link)).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("the refusal copy does NOT reuse the instance sentence", () => {
    // `WIKI_READONLY_REASON` hard-codes MUNINN_WIKI_READONLY=1, which is a false
    // claim about the whole instance on a write-owning host.
    expect(wikiReadonlyRootReason("/ro")).toContain(WIKI_READONLY_ROOTS_ENV);
    expect(wikiReadonlyRootReason("/ro")).not.toContain("MUNINN_WIKI_READONLY");
    // The egress sentence names the WIKI and says what it refuses, since
    // "read-only" reads as "you can still ask it questions".
    expect(wikiNoEgressReason("memory", "/ro")).toContain("memory");
    expect(wikiNoEgressReason("memory", "/ro")).toMatch(/model|web/);
    expect(wikiNoEgressReason("memory", "/ro")).not.toContain("MUNINN_WIKI_READONLY");
  });

  test("the seam refusal names NO filesystem path — it lands in an HTTP body", () => {
    // This string is the seam outcome's `reason` AND the 403 body's `error`, so
    // interpolating the root published an absolute home-directory path on a
    // reader-facing API (the `wikis[].root` / `base_url` rule).
    const reason = wikiReadonlyRootReason("/Users/rune/.claude/projects");
    expect(reason).not.toContain("/Users/rune");
    expect(reason).not.toContain(".claude");
    expect(reason).not.toContain("/");
    expect(reason).toContain(WIKI_READONLY_ROOTS_ENV);
  });

  test("the egress sentence drops the quoted name when there is none (WIKI_DIR override)", () => {
    // A bare `/wiki` served from `WIKI_DIR` resolves NO registry entry, so the
    // route has no name to pass — `the "" wiki is …` would be the alternative.
    expect(wikiNoEgressReason("", null)).not.toContain('""');
    expect(wikiNoEgressReason("", null)).toContain("this wiki is");
    expect(wikiNoEgressReason("   ", null)).toContain("this wiki is");
  });

  test("sameWikiRoot matches through a symlink, both directions", async () => {
    const base = await testTempDir(path.join(tmpdir(), "wiki-sameroot-"));
    try {
      const real = path.join(base, "real");
      const link = path.join(base, "link");
      await mkdir(real, { recursive: true });
      await symlink(real, link);
      expect(sameWikiRoot(real, link)).toBe(true);
      expect(sameWikiRoot(link, real)).toBe(true);
      expect(sameWikiRoot(link + "/", real)).toBe(true);
      expect(sameWikiRoot(real, path.join(base, "other"))).toBe(false);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe("WIKI_READONLY_ROOTS — write seams", () => {
  beforeEach(() => __resetWikiWriteQueueForTest());

  test("writeWikiPage refuses BEFORE the read, on the root — not the instance flag", async () => {
    const touched: string[] = [];
    const res = await writeWikiPage({
      wikiDir: "/ro",
      relPath: "page.md",
      baseHash: sha256("body\n"),
      transform: (c) => `${c}more\n`,
      collections: ["wiki"],
      logKind: "factcheck",
      logTitle: "Page",
      logLine: "line",
      now: () => 0,
      readFile: async (p) => {
        touched.push(`read ${p}`);
        return "body\n";
      },
      writeFile: async (p) => {
        touched.push(`write ${p}`);
      },
      refreshIndex: async () => {},
      reindex: async () => {},
      // The INSTANCE owns writes — this is the whole point of the second mechanism.
      isReadonly: () => false,
      isReadonlyRoot: (root) => root === "/ro",
    });
    expect(res.outcome).toBe("forbidden");
    expect(res.outcome === "forbidden" && res.reason).toBe(wikiReadonlyRootReason("/ro"));
    expect(touched).toEqual([]);
  });

  test("writeWikiPage still writes to a root that is NOT listed", async () => {
    const files: Record<string, string> = { "/rw/page.md": "body\n" };
    const res = await writeWikiPage({
      wikiDir: "/rw",
      relPath: "page.md",
      baseHash: sha256(files["/rw/page.md"]!),
      transform: (c) => `${c}more\n`,
      collections: [],
      logKind: "factcheck",
      logTitle: "Page",
      logLine: "line",
      now: () => 0,
      readFile: async (p) => files[p] ?? null,
      writeFile: async (p, c) => {
        files[p] = c;
      },
      refreshIndex: async () => {},
      reindex: async () => {},
      isReadonly: () => false,
      isReadonlyRoot: (root) => root === "/ro",
    });
    expect(res.outcome).toBe("written");
    expect(files["/rw/page.md"]).toBe("body\nmore\n");
  });

  test("the seam DEFAULTS to the shared predicate — a caller passing nothing is guarded", async () => {
    __setReadonlyWikiRootsForTest(["/ro"]);
    const res = await writeWikiPage({
      wikiDir: "/ro",
      relPath: "page.md",
      baseHash: "x",
      transform: (c) => c,
      collections: [],
      logKind: "k",
      logTitle: "t",
      logLine: "l",
      now: () => 0,
      readFile: async () => {
        throw new Error("must not read");
      },
      writeFile: async () => {
        throw new Error("must not write");
      },
      refreshIndex: async () => {},
      reindex: async () => {},
      isReadonly: () => false,
    });
    expect(res.outcome).toBe("forbidden");
  });

  test("applyWikiProposal refuses before the write queue is entered", async () => {
    const proposal = {
      id: "p1",
      botName: "jarvis",
      topicKey: "widgets",
      kind: "concept",
      mode: "create",
      targetPath: "concepts/Widgets.md",
      draft: "---\ntitle: Widgets\n---\n\nBody.\n",
      status: "approved",
    } as unknown as WikiProposal;
    let read = 0;
    const res = await applyWikiProposal(proposal, {
      wikiDir: "/ro",
      now: () => 0,
      readFile: async () => {
        read++;
        return null;
      },
      writeFile: async () => {
        throw new Error("must not write");
      },
      getWikiIndex: async () => {
        read++;
        return null;
      },
      refreshIndex: async () => {},
      reindex: async () => {},
      isReadonly: () => false,
      isReadonlyRoot: (root) => root === "/ro",
    });
    expect(res.outcome).toBe("forbidden");
    expect(res.outcome === "forbidden" && res.reason).toBe(wikiReadonlyRootReason("/ro"));
    expect(read).toBe(0);
  });

  test("writePlanQueue refuses before the file is opened", async () => {
    const res = await writePlanQueue({
      wikiDir: "/ro",
      baseHash: "",
      buildContent: () => {
        throw new Error("must not build");
      },
      readQueue: async () => {
        throw new Error("must not read");
      },
      writeFile: async () => {
        throw new Error("must not write");
      },
      isReadonly: () => false,
      isReadonlyRoot: (root) => root === "/ro",
    });
    expect(res.outcome).toBe("forbidden");
    expect(res.outcome === "forbidden" && res.reason).toBe(wikiReadonlyRootReason("/ro"));
  });
});

describe("WIKI_READONLY_ROOTS — registry flag + drift detection", () => {
  test("the options-object signature stamps `readonly` on the matching entry only", () => {
    const reg = buildWikiRegistry({
      bots: [bot("jarvis", "/w")],
      extra: "memory=/ro,mimir=../mimir",
      repoRoot: REPO,
      isReadonlyRoot: (root) => root === "/ro",
    });
    expect(reg).toEqual([
      { name: "jarvis", root: "/w", source: "bot" },
      { name: "memory", root: "/ro", source: "extra", readonly: true },
      { name: "mimir", root: "/repo/mimir", source: "extra" },
    ]);
  });

  test("without the readonly predicate the registry is byte-identical to before", () => {
    // Enforcement never reads the flag, so a registry built without it (or a
    // stale memo) is safe — and must not gain a field.
    const reg = buildWikiRegistry({ bots: [], extra: "memory=/ro", repoRoot: REPO });
    expect(reg).toEqual([{ name: "memory", root: "/ro", source: "extra" }]);
  });

  test("a root matching no registered wiki is reported — and guards nothing", () => {
    const reg = buildWikiRegistry({
      bots: [],
      extra: "mimir=../mimir",
      repoRoot: REPO,
      isReadonlyRoot: (root) => root === "/typo",
    });
    // Fails CLOSED for itself: it names a root nothing writes.
    expect(reg.some((e) => e.readonly)).toBe(false);
    expect(unmatchedReadonlyWikiRoots(reg, ["/typo"])).toEqual(["/typo"]);
  });

  test("a matching root is NOT reported", () => {
    const reg = buildWikiRegistry({
      bots: [],
      extra: "memory=/ro",
      repoRoot: REPO,
      isReadonlyRoot: (root) => root === "/ro",
    });
    expect(unmatchedReadonlyWikiRoots(reg, ["/ro"])).toEqual([]);
  });

  test("a SYMLINKED root is not reported as unmatched — the measured false warn", async () => {
    // The builder's own normalize-only `sameRoot` compared the two spellings as
    // strings, so on macOS (`/tmp` → `/private/tmp`) a wiki registered through
    // the symlink warned "matches no registered wiki root" while its entry
    // carried `readonly: true` — the diagnostic contradicting the guard.
    const base = await testTempDir(path.join(tmpdir(), "wiki-rodrift-"));
    try {
      const real = path.join(base, "real");
      const link = path.join(base, "link");
      await mkdir(real, { recursive: true });
      await symlink(real, link);
      __setReadonlyWikiRootsForTest([real]);
      const reg = buildWikiRegistry({
        bots: [],
        // Registered through the SYMLINK; configured read-only by the REAL path.
        extra: `memory=${link}`,
        repoRoot: REPO,
        isReadonlyRoot: isReadonlyWikiRoot,
      });
      // The guard itself already agreed the two are one root…
      expect(reg[0]!.readonly).toBe(true);
      // …and now the drift report agrees with the guard.
      expect(unmatchedReadonlyWikiRoots(reg, [real])).toEqual([]);
    } finally {
      __setReadonlyWikiRootsForTest();
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe(".wiki-reader.json `include` — scan scope", () => {
  let root: string;

  beforeEach(async () => {
    __resetWikiCacheForTest();
    root = await testTempDir(path.join(tmpdir(), "wiki-include-"));
    await mkdir(path.join(root, "proj-a", "memory"), { recursive: true });
    await mkdir(path.join(root, "proj-b", "memory"), { recursive: true });
    await mkdir(path.join(root, "abc-uuid", "session-memory"), { recursive: true });
    await mkdir(path.join(root, "abc-uuid", "tool-results"), { recursive: true });
    await Bun.write(path.join(root, "proj-a", "memory", "MEMORY.md"), "# A hub\n");
    await Bun.write(path.join(root, "proj-a", "memory", "note.md"), "# A note\n");
    await Bun.write(path.join(root, "proj-b", "memory", "MEMORY.md"), "# B hub\n");
    await Bun.write(path.join(root, "abc-uuid", "session-memory", "summary.md"), "# stray\n");
    await Bun.write(path.join(root, "abc-uuid", "tool-results", "artifact-1.html"), "<p>x</p>");
  });
  afterEach(async () => {
    __resetWikiCacheForTest();
    await rm(root, { recursive: true, force: true });
  });

  const rels = async () => (await buildWikiIndex(root)).pages.map((p) => p.relPath).sort();

  test("absent ⇒ everything is scanned (today's behaviour, byte-identical)", async () => {
    expect(await rels()).toEqual([
      "abc-uuid/session-memory/summary.md",
      "abc-uuid/tool-results/artifact-1.html",
      "proj-a/memory/MEMORY.md",
      "proj-a/memory/note.md",
      "proj-b/memory/MEMORY.md",
    ]);
  });

  test("present ⇒ only matching paths, and the config is read BEFORE the scan", async () => {
    // If the read still happened after the glob, `include` could not scope it and
    // the strays would be in the index regardless of this file.
    await Bun.write(
      path.join(root, ".wiki-reader.json"),
      JSON.stringify({ include: ["*/memory/**"] }),
    );
    __resetWikiCacheForTest();
    expect(await rels()).toEqual([
      "proj-a/memory/MEMORY.md",
      "proj-a/memory/note.md",
      "proj-b/memory/MEMORY.md",
    ]);
  });

  test("multiple entries are ANY-match, not all-match", async () => {
    await Bun.write(
      path.join(root, ".wiki-reader.json"),
      JSON.stringify({ include: ["proj-a/**", "proj-b/**"] }),
    );
    __resetWikiCacheForTest();
    expect(await rels()).toEqual([
      "proj-a/memory/MEMORY.md",
      "proj-a/memory/note.md",
      "proj-b/memory/MEMORY.md",
    ]);
  });

  test("a bad `include` degrades to unscoped + warns, and keeps the other keys", async () => {
    const records: LogRecord[] = [];
    await configure({
      sinks: { capture: (r: LogRecord) => records.push(r) },
      loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }],
      reset: true,
    });
    try {
      await Bun.write(
        path.join(root, ".wiki-reader.json"),
        JSON.stringify({ include: "*/memory/**", typeLabels: { project: "Project" } }),
      );
      __resetWikiCacheForTest();
      const index = await buildWikiIndex(root);
      expect(index.pages.length).toBe(5); // unscoped — validate-warn-DEGRADE
      expect(index.readerConfig?.typeLabels).toEqual({ project: "Project" });
      const warns = records.filter((r) => r.level === "warning");
      expect(warns.some((r) => r.message.join("").includes("include"))).toBe(true);
    } finally {
      await reset();
    }
  });

  test("a blank entry is DROPPED, not fatal — the surviving globs still scope", async () => {
    // A stray "" (a trailing comma, an editor's empty row) used to invalidate
    // the WHOLE list and silently un-scope the scan: the loudest consequence for
    // the quietest typo, on the one root where un-scoping is the failure.
    await Bun.write(
      path.join(root, ".wiki-reader.json"),
      JSON.stringify({ include: ["  ", "*/memory/**", ""] }),
    );
    __resetWikiCacheForTest();
    expect(await rels()).toEqual([
      "proj-a/memory/MEMORY.md",
      "proj-a/memory/note.md",
      "proj-b/memory/MEMORY.md",
    ]);
  });

  test("a list of nothing BUT blanks degrades to unscoped (no globs to apply)", async () => {
    await Bun.write(path.join(root, ".wiki-reader.json"), JSON.stringify({ include: ["  ", ""] }));
    __resetWikiCacheForTest();
    expect((await buildWikiIndex(root)).pages.length).toBe(5);
  });

  test("a leading `./` is stripped — the scan's paths carry none", async () => {
    // `Bun.Glob` matches the wiki-RELATIVE path, which never starts with `./`,
    // so `./*/memory/**` matched nothing while looking exactly right.
    await Bun.write(
      path.join(root, ".wiki-reader.json"),
      JSON.stringify({ include: ["./*/memory/**"] }),
    );
    __resetWikiCacheForTest();
    expect(await rels()).toEqual([
      "proj-a/memory/MEMORY.md",
      "proj-a/memory/note.md",
      "proj-b/memory/MEMORY.md",
    ]);
  });

  test("an `include` that matches NOTHING warns — an empty wiki looks like a broken one", async () => {
    const records: LogRecord[] = [];
    await configure({
      sinks: { capture: (r: LogRecord) => records.push(r) },
      loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }],
      reset: true,
    });
    try {
      await Bun.write(
        path.join(root, ".wiki-reader.json"),
        JSON.stringify({ include: ["no-such-dir/**"] }),
      );
      __resetWikiCacheForTest();
      const index = await buildWikiIndex(root);
      expect(index.pages.length).toBe(0);
      const warns = records.filter((r) => r.level === "warning");
      expect(warns.some((r) => r.message.join("").includes("matched no files"))).toBe(true);
    } finally {
      await reset();
    }
  });

  test("a read-only root whose config names no `include` warns — file PRESENT", async () => {
    // The first cut keyed the warn on a missing FILE. Measured: a `{}` config
    // re-admitted all eleven strays with no warn at all — and so do `[]`, a
    // wrong-typed `"include": "x"` (degraded to none) and a list of blanks.
    // The test is the EFFECTIVE glob list.
    for (const cfg of [{}, { include: [] }, { include: "*/memory/**" }, { include: ["  "] }]) {
      const records: LogRecord[] = [];
      await configure({
        sinks: { capture: (r: LogRecord) => records.push(r) },
        loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }],
        reset: true,
      });
      try {
        await Bun.write(path.join(root, ".wiki-reader.json"), JSON.stringify(cfg));
        __setReadonlyWikiRootsForTest([root]);
        __resetWikiCacheForTest();
        const index = await buildWikiIndex(root);
        expect(`${JSON.stringify(cfg)} → ${index.pages.length}`).toBe(
          `${JSON.stringify(cfg)} → 5`,
        );
        const warned = records
          .filter((r) => r.level === "warning")
          .some((r) => r.message.join("").includes("no `include` globs"));
        expect(`${JSON.stringify(cfg)} → warned ${warned}`).toBe(
          `${JSON.stringify(cfg)} → warned true`,
        );
      } finally {
        await reset();
        __setReadonlyWikiRootsForTest();
      }
    }
  });

  test("the unscoped warn fires once per root, not on every rebuild", async () => {
    // A bucket-mirror root is rebuilt on every poll that changed something and
    // on every TTL read; a warn per build buried the mirror's own warnings.
    const records: LogRecord[] = [];
    await configure({
      sinks: { capture: (r: LogRecord) => records.push(r) },
      loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }],
      reset: true,
    });
    const unscopedWarns = () =>
      records.filter((r) => r.level === "warning" && r.message.join("").includes("no `include` globs")).length;
    try {
      __setReadonlyWikiRootsForTest([root]);
      __resetWikiCacheForTest();
      for (let i = 0; i < 3; i++) await buildWikiIndex(root);
      expect(unscopedWarns()).toBe(1);
      // A test reset (or a new process) re-arms it.
      __resetWikiCacheForTest();
      await buildWikiIndex(root);
      expect(unscopedWarns()).toBe(2);
    } finally {
      await reset();
      __setReadonlyWikiRootsForTest();
    }
  });

  test("a read-only root with no readable config warns — the scan is unscoped", async () => {
    const records: LogRecord[] = [];
    await configure({
      sinks: { capture: (r: LogRecord) => records.push(r) },
      loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }],
      reset: true,
    });
    try {
      __setReadonlyWikiRootsForTest([root]);
      __resetWikiCacheForTest();
      const index = await buildWikiIndex(root);
      // The GUARD is unaffected — that is the whole point of keeping it in the env.
      expect(isReadonlyWikiRoot(root)).toBe(true);
      expect(index.pages.length).toBe(5);
      const warns = records.filter((r) => r.level === "warning");
      expect(warns.some((r) => r.message.join("").includes(".wiki-reader.json"))).toBe(true);
    } finally {
      await reset();
      __setReadonlyWikiRootsForTest();
    }
  });
});

describe("WIKI_MODEL_ROOTS — accepted only beside WIKI_READONLY_ROOTS", () => {
  const prevEnv = process.env.WIKI_MODEL_ROOTS;
  afterEach(() => {
    if (prevEnv === undefined) delete process.env.WIKI_MODEL_ROOTS;
    else process.env.WIKI_MODEL_ROOTS = prevEnv;
    __setModelWikiRootsForTest();
    __setReadonlyWikiRootsForTest();
  });

  test("an entry not in WIKI_READONLY_ROOTS is refused: listed for the boot warn, never model-allowed", () => {
    __setReadonlyWikiRootsForTest(["/ro/fag"]);
    __setModelWikiRootsForTest(["/ro/fag", "/rw/notes"]);
    expect(modelWikiRoots()).toEqual(["/ro/fag"]);
    expect(refusedModelWikiRoots().map((r) => r.root)).toEqual(["/rw/notes"]);
    expect(isModelWikiRoot("/ro/fag")).toBe(true);
    expect(isModelWikiRoot("/rw/notes")).toBe(false);
    // The refusal does not make the root read-only either.
    expect(isReadonlyWikiRoot("/rw/notes")).toBe(false);
  });

  test("read from the env, memo dropped by the setter; each refusal names its reason", () => {
    __setReadonlyWikiRootsForTest(["/ro/fag"]);
    process.env.WIKI_MODEL_ROOTS = " /ro/fag/ , /rw/notes , ~/fag, ro/fag,";
    __setModelWikiRootsForTest();
    expect(modelWikiRoots()).toEqual(["/ro/fag"]);
    const refused = refusedModelWikiRoots();
    expect(refused.map((r) => r.root)).toEqual(["/rw/notes", "~/fag", "ro/fag"]);
    expect(refused[0]!.reason).toContain("not in WIKI_READONLY_ROOTS as the same absolute path");
    expect(refused[1]!.reason).toContain("starts with ~");
    expect(refused[2]!.reason).toContain("relative");
  });

  test("a root matches on its resolved, normalized form only — no realpath, as the bot's tool compares", async () => {
    const base = await testTempDir(path.join(tmpdir(), "wiki-model-match-"));
    try {
      const real = path.join(base, "real");
      const link = path.join(base, "link");
      await mkdir(real);
      await symlink(real, link);
      __setReadonlyWikiRootsForTest([real]);
      __setModelWikiRootsForTest([real]);
      expect(isModelWikiRoot(real)).toBe(true);
      expect(isModelWikiRoot(real + "/")).toBe(true);
      expect(isModelWikiRoot(path.join(real, "..", "real"))).toBe(true);
      // The read-only guard follows the symlink; the model flag does not.
      expect(isReadonlyWikiRoot(link)).toBe(true);
      expect(isModelWikiRoot(link)).toBe(false);
      expect(isModelWikiRoot(path.join(base, "other"))).toBe(false);
      expect(isModelWikiRoot(null)).toBe(false);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("the egress refusal picks its sentence by root and never prints the path", () => {
    __setReadonlyWikiRootsForTest(["/Users/someone/fag", "/Users/someone/memory"]);
    __setModelWikiRootsForTest(["/Users/someone/fag"]);
    const allowed = wikiNoEgressReason("fag", "/Users/someone/fag");
    expect(allowed).toBe(WIKI_MODEL_ROOT_REASON);
    expect(allowed).not.toContain("/Users");
    expect(allowed).not.toContain("never sent");
    const closed = wikiNoEgressReason("memory", "/Users/someone/memory");
    expect(closed).toContain("never sent to a model");
    expect(closed).not.toContain("/Users");
    // No root (or one that is not listed read-only): the old sentence.
    expect(wikiNoEgressReason("fag", null)).toContain("never sent to a model");
  });
});

// The bot's search tool decides on its own whether it serves a root. This is a
// copy of `liste` + `rotGodkjent` in muninn-nais `build/wiki-sok-kjerne.ts`
// (another repo, so it cannot be imported): plain `path.resolve` on both comma
// lists and on the root, no `~` expansion, no symlink resolution. `cwd` is the
// tool's own working directory, which is not muninn's repo root.
function toolServesRoot(root: string, env: Record<string, string | undefined>, cwd: string): boolean {
  const liste = (v: string | undefined) =>
    (v ?? "").split(",").map((s) => s.trim()).filter((s) => s.length > 0).map((s) => path.resolve(cwd, s));
  const r = path.resolve(cwd, root);
  return liste(env.WIKI_MODEL_ROOTS).includes(r) && liste(env.WIKI_READONLY_ROOTS).includes(r);
}

describe("WIKI_MODEL_ROOTS — muninn's verdict against the bot's tool's", () => {
  const keys = ["WIKI_MODEL_ROOTS", "WIKI_READONLY_ROOTS"] as const;
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
    __setModelWikiRootsForTest();
    __setReadonlyWikiRootsForTest();
  });

  type Case = { name: string; ro: string; mo: string; served: string };
  const verdicts = (cases: Case[], toolCwd: string) =>
    cases.map((c) => {
      process.env.WIKI_READONLY_ROOTS = c.ro;
      process.env.WIKI_MODEL_ROOTS = c.mo;
      __setReadonlyWikiRootsForTest();
      __setModelWikiRootsForTest();
      return { name: c.name, muninn: isModelWikiRoot(c.served), tool: toolServesRoot(c.served, process.env, toolCwd) };
    });

  test("absolute spellings: exact, trailing slash, //, .., symlink vs realpath in either list — the same verdict", async () => {
    const base = await testTempDir(path.join(tmpdir(), "wiki-model-contract-"));
    try {
      const real = path.join(base, "real");
      const link = path.join(base, "link");
      const toolCwd = path.join(base, "tool-cwd");
      await mkdir(real);
      await mkdir(toolCwd);
      await symlink(real, link);
      // String-built so path.join does not normalize them away.
      const doubled = `${base}//real`;
      const dotdot = `${real}/../real`;
      const cases: Case[] = [
        { name: "exact", ro: real, mo: real, served: real },
        { name: "trailing slash in readonly", ro: real + "/", mo: real, served: real },
        { name: "trailing slash in model", ro: real, mo: real + "/", served: real },
        { name: "// in model", ro: real, mo: doubled, served: real },
        { name: "// served", ro: real, mo: real, served: doubled },
        { name: ".. in readonly", ro: dotdot, mo: real, served: real },
        { name: ".. in model", ro: real, mo: dotdot, served: real },
        { name: "symlink in readonly, realpath in model", ro: link, mo: real, served: real },
        { name: "realpath in readonly, symlink in model", ro: real, mo: link, served: link },
        { name: "realpath in readonly, symlink in model, real served", ro: real, mo: link, served: real },
        { name: "both realpath, served through the symlink", ro: real, mo: real, served: link },
        { name: "both symlink", ro: link, mo: link, served: link },
        { name: "model not read-only", ro: path.join(base, "other"), mo: real, served: real },
      ];
      const got = verdicts(cases, toolCwd);
      expect(got.filter((g) => g.muninn !== g.tool)).toEqual([]);
      // Not vacuous: these spellings are allowed by both.
      expect(got.filter((g) => g.tool).map((g) => g.name)).toEqual([
        "exact",
        "trailing slash in readonly",
        "trailing slash in model",
        "// in model",
        "// served",
        ".. in readonly",
        ".. in model",
        "both symlink",
      ]);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("relative and ~ entries in either list: muninn refuses whatever the tool would do", async () => {
    // The tool resolves a relative entry against its own cwd, so whether it
    // accepts one depends on where it runs; muninn never says "may send" there.
    const base = await testTempDir(path.join(tmpdir(), "wiki-model-relative-"));
    try {
      const real = path.join(base, "real");
      await mkdir(real);
      // `~` cases use the home directory itself (Bun caches os.homedir(), so
      // $HOME cannot be pointed at the temp dir); nothing is written there.
      const home = homedir();
      const rel = path.relative(process.cwd(), real);
      const cases: Case[] = [
        { name: "relative model", ro: real, mo: rel, served: real },
        { name: "./relative model", ro: real, mo: "./" + rel, served: real },
        { name: "relative readonly", ro: rel, mo: real, served: real },
        { name: "~/ in model", ro: home, mo: "~/", served: home },
        { name: "~ in model", ro: home, mo: "~", served: home },
        { name: "~/ in readonly", ro: "~/", mo: home, served: home },
      ];
      // `/` as the tool's cwd is where a relative entry lands back on `real`.
      expect(verdicts(cases, "/").filter((g) => g.muninn)).toEqual([]);
      expect(refusedModelWikiRoots().length).toBe(1);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("building the registry warns for an accepted model root no wiki is model-allowed through, and only for it", async () => {
    const base = await testTempDir(path.join(tmpdir(), "wiki-model-warn-"));
    const prevExtra = process.env.WIKI_EXTRA;
    const records: LogRecord[] = [];
    await configure({
      sinks: { capture: (r: LogRecord) => records.push(r) },
      loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }],
      reset: true,
    });
    try {
      const real = path.join(base, "real");
      const link = path.join(base, "link");
      const matched = path.join(base, "matched");
      await mkdir(real);
      await mkdir(matched);
      await symlink(real, link);
      // `fag` is registered through the symlink, so the tool would not serve it.
      process.env.WIKI_EXTRA = `fag=${link},ok=${matched}`;
      __setReadonlyWikiRootsForTest([real, matched]);
      __setModelWikiRootsForTest([real, matched]);
      __resetWikiRegistryForTest();
      getWikiRegistry();
      const warned = records
        .filter((r) => r.level === "warning" && r.message.join("").includes("WIKI_MODEL_ROOTS"))
        .map((r) => r.properties.root);
      expect(warned).toEqual([real]);
    } finally {
      await reset();
      if (prevExtra === undefined) delete process.env.WIKI_EXTRA;
      else process.env.WIKI_EXTRA = prevExtra;
      __resetWikiRegistryForTest();
      await rm(base, { recursive: true, force: true });
    }
  });
});
