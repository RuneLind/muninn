import { describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  EXCLUDED,
  NO_TESTS_EXEMPT,
  PINNED,
  RUN_SCRIPTS,
  SHARD_TOTAL,
  aloneArgv,
  chainGroup,
  chainScript,
  changedTestFiles,
  check,
  dbTestFiles,
  expandedScripts,
  generate,
  ignoredNote,
  junitName,
  killGroup,
  linkKey,
  needsRetime,
  parseAllowlist,
  parseFlags,
  parseGroup,
  parseJunit,
  placeLinks,
  readTable,
  readTree,
  rebalance,
  refreshTimings,
  runSerial,
  scriptProblems,
  storedTableProblems,
  tableProblems,
  timeAlone,
  timeChangedFiles,
  timeRefreshFiles,
  type AloneRun,
  type ChainLink,
  type CheckInput,
  type ShardTable,
  type Tree,
} from "./test-chain.ts";
import { OWN_PROCESS_DIRS, expandLink, isPlaywrightSpec } from "../src/test/mock-isolation.ts";
import { testTempDirSync } from "../src/test/temp-dir.ts";

const ROOT = path.join(import.meta.dir, "..");

/** A bun junit report with one file-level suite per file, each holding one testcase. */
function junit(files: string[], seconds = 0.01): string {
  const suites = files
    .map(
      (f) => `  <testsuite name="${f}" file="${f}" tests="1" time="0">
    <testsuite name="describe" file="${f}" line="3" tests="1" time="0">
      <testcase name="a" classname="describe" time="${seconds}" file="${f}" line="4" assertions="1" />
    </testsuite>
  </testsuite>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="bun test" tests="${files.length}">\n${suites}\n</testsuites>\n`;
}

const live = readTree();

describe("the live chain", () => {
  const filesOf = (args: string[]) => expandLink(args, [...live.allTestFiles, ...(live.ignoredFiles ?? [])]);
  const excludedLive = EXCLUDED.map((e) => e.file);

  test("the links run every test file once and nothing else, and package.json's four scripts are the constants that run them", () => {
    const { links, problems } = generate(live, readTable());
    expect(problems).toEqual([]);
    expect(links.flatMap((l) => filesOf(l.args)).sort()).toEqual(live.allTestFiles.filter((f) => !excludedLive.includes(f) && !isPlaywrightSpec(f)).sort());
    const { scripts } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(scriptProblems(scripts)).toEqual([]);
    for (const name of ["test", "test:unit", "test:db", "test:handlers"]) {
      expect(scriptProblems({ ...scripts, [name]: `${scripts[name]} && bun test src/a.test.ts` })).toHaveLength(1);
    }
  });

  test("no link that shares a process has a `./`", () => {
    expect(generate(live, readTable()).links.filter((l) => l.args.length > 1 && l.args.some((a) => a.startsWith("./")))).toEqual([]);
  });

  test("`test:unit`, `test:db` and `test:handlers` share no link and together are `test`", () => {
    const scripts = expandedScripts();
    const links = (name: string) => scripts[name]!.split(" && ");
    const [unit, db, handlers] = ["test:unit", "test:db", "test:handlers"].map(links) as [string[], string[], string[]];
    for (const g of [unit, db, handlers]) expect(g.length).toBeGreaterThan(0);
    expect([...unit, ...db, ...handlers].sort()).toEqual(links("test").sort());
    expect(new Set(links("test")).size).toBe(links("test").length);
  });

  test(`once placed, every link is on exactly one of the ${SHARD_TOTAL} shards`, () => {
    const { links } = generate(live, readTable());
    expect(tableProblems(links, placeLinks(links, readTable(), live, {}))).toEqual([]);
  });

  test("every pinned link has a reason, and no path stands in `PINNED` twice", () => {
    for (const p of PINNED) expect(p.reason.trim(), linkKey(p)).not.toBe("");
    const paths = PINNED.flatMap((p) => p.args);
    expect(new Set(paths).size).toBe(paths.length);
  });

  // Through `readTree`, the scan `run` and `check` themselves use: a copy of it
  // here would leave its `ownProcessFiles` wiring unexercised.
  test("the wiki boot tests are own-process links: each alone, and in no other link", () => {
    const boots = live.ownProcessFiles ?? [];
    for (const dir of OWN_PROCESS_DIRS) {
      const there = live.allTestFiles.filter((f) => f.startsWith(dir));
      expect(there.length, `no test file in ${dir}: when the folder was renamed, \`OWN_PROCESS_DIRS\` needs its new path`).toBeGreaterThan(0);
      expect(there.filter((f) => !boots.includes(f))).toEqual([]);
    }
    const { links } = generate(live, readTable());
    for (const boot of boots) {
      const running = links.filter((l) => filesOf(l.args).includes(boot));
      // A boot that also calls mock.module is alone as a mock link.
      const kind = live.mockFiles.includes(boot) ? "mock" : "own";
      expect(running.map((l) => `${l.kind}:${filesOf(l.args)}`)).toEqual([`${kind}:${boot}`]);
    }
  });

  test("the file of `test:integration` is excluded, and no link runs an excluded file", () => {
    const { scripts } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(excludedLive.map((f) => `bun test ${f}`)).toContain(scripts["test:integration"]!);
    const ran = generate(live, readTable()).links.flatMap((l) => filesOf(l.args));
    expect(ran.filter((f) => excludedLive.includes(f))).toEqual([]);
  });

  test("the no-tests exemption list starts empty", () => {
    expect(NO_TESTS_EXEMPT).toEqual([]);
  });

  test("the slow-file allowlist names test files on disk, each with a reason", () => {
    const { files, problems } = parseAllowlist(readFileSync(path.join(ROOT, "scripts/unit-slow-allowlist.txt"), "utf8"));
    expect(problems).toEqual([]);
    expect(files.size).toBeGreaterThan(0);
    const onDisk = new Set(live.allTestFiles);
    for (const f of files) expect(onDisk.has(f), `${f} is no test file: give its line the new path, or take the line out when the file was deleted`).toBe(true);
  });
});

// --- fixtures ---

const tree: Tree = {
  allTestFiles: ["src/a/one.test.ts", "src/a/two.test.ts", "src/b/m.test.ts", "src/b/three.test.ts", "src/p.test.ts", "src/x.test.ts"],
  mockFiles: ["src/b/m.test.ts"],
};
const pinned = [{ args: ["src/p.test.ts"], reason: "fixture" }];
const excluded = ["src/x.test.ts"];
const opts = { pinned, excluded };
const table: ShardTable = {
  groups: { g1: ["src/a/"], g2: ["src/b/"] },
  shards: [["g1"], ["g2", "src/b/m.test.ts"], ["src/p.test.ts"]],
};

const goneTodo = "(one that git ignores does not count). If the file or folder was renamed or moved, give the entry its new path; if it was deleted, take the path out.";

describe("generate", () => {
  test("a directory stays a directory unless a file under it belongs to another link; mock files run alone", () => {
    const { links, problems } = generate(tree, table, opts);
    expect(problems).toEqual([]);
    expect(links.map((l) => `${l.kind}:${l.key}:${l.args.join(",")}`)).toEqual([
      "group:g1:src/a/",
      "group:g2:src/b/three.test.ts",
      "mock:src/b/m.test.ts:src/b/m.test.ts",
      "pinned:src/p.test.ts:src/p.test.ts",
    ]);
    expect(chainScript(links)).toBe("bun test src/a/ && bun test src/b/three.test.ts && bun test src/b/m.test.ts && bun test src/p.test.ts");
  });

  test("an own-process file runs alone like a mock file, also where a group or a pin names it or its directory", () => {
    const t: Tree = { ...tree, ownProcessFiles: ["src/a/two.test.ts"] };
    const { links, problems } = generate(t, table, opts);
    expect(problems).toEqual([]);
    expect(links.map((l) => `${l.kind}:${l.key}:${l.args.join(",")}`)).toEqual([
      "group:g1:src/a/one.test.ts",
      "group:g2:src/b/three.test.ts",
      "own:src/a/two.test.ts:src/a/two.test.ts",
      "mock:src/b/m.test.ts:src/b/m.test.ts",
      "pinned:src/p.test.ts:src/p.test.ts",
    ]);
    const byName = generate(t, { ...table, groups: { g1: ["src/a/one.test.ts", "src/a/two.test.ts"], g2: ["src/b/"] } }, opts);
    expect(byName).toEqual({ links, problems: [], unused: ["src/a/two.test.ts"], gonePins: [], allTwins: [] });
    const pin = generate(t, { ...table, groups: { g2: ["src/b/"] } }, { pinned: [...pinned, { args: ["src/a/"], reason: "x" }, { args: ["src/a/two.test.ts"], reason: "x" }], excluded });
    expect(pin.problems).toEqual([]);
    expect(pin.gonePins).toEqual([]);
    expect(pin.links.filter((l) => l.key.startsWith("src/a/")).map((l) => `${l.kind}:${l.args}`)).toEqual(["pinned:src/a/one.test.ts", "own:src/a/two.test.ts"]);
  });

  test("a name that stands for nothing is no problem: a leftover in a group when gone, excluded or a mock file; gone in a pin only when no file has it", () => {
    const names = ["src/gone.test.ts", "src/x.test.ts", "src/b/m.test.ts", "gone/"];
    const r = generate(tree, { ...table, groups: { g1: ["src/a/", ...names], g2: ["src/b/"], g3: ["gone/"] } }, { pinned: [...pinned, { name: "w", args: names, reason: "x" }], excluded });
    expect(r).toEqual({ ...generate(tree, table, opts), unused: [...names, "gone/"], gonePins: ["src/gone.test.ts", "gone/"] });
  });

  test("an excluded path with no test file is a problem that says what to do", () => {
    const { links, problems } = generate(tree, table, { pinned, excluded: [...excluded, "src/gone.test.ts"] });
    expect(problems).toEqual([`\`EXCLUDED\` in scripts/test-chain.ts names 1 path(s) with no test file ${goneTodo} Nothing runs until then, because the chain would start a renamed one: src/gone.test.ts`]);
    expect(links).toEqual(generate(tree, table, opts).links);
  });

  test("a pin on a file takes it out of a group's directory and out of a pinned one", () => {
    const one = { args: ["src/a/one.test.ts"], reason: "x" };
    for (const [groups, pins] of [[table.groups, [one]], [{ g2: ["src/b/"] }, [{ name: "g1", args: ["src/a/"], reason: "x" }, one]]] as [ShardTable["groups"], typeof pinned][]) {
      const r = generate(tree, { ...table, groups }, { pinned: [...pinned, ...pins], excluded });
      expect(r.problems).toEqual([]);
      expect(r.links.filter((l) => l.args.some((a) => a.startsWith("src/a/"))).map((l) => `${l.key}:${l.args}`)).toEqual(["g1:src/a/two.test.ts", "src/a/one.test.ts:src/a/one.test.ts"]);
    }
  });

  test("a file that no group, pin or scan names runs as a link of its own; an excluded one does not", () => {
    const { links, problems } = generate(tree, { ...table, groups: { g1: ["src/a/"] } }, opts);
    expect(problems).toEqual([]);
    expect(links.map((l) => `${l.kind}:${l.key}:${l.args.join(",")}`)).toEqual([
      "group:g1:src/a/",
      "mock:src/b/m.test.ts:src/b/m.test.ts",
      "unlisted:src/b/three.test.ts:./src/b/three.test.ts",
      "pinned:src/p.test.ts:src/p.test.ts",
    ]);
  });

  test("an excluded file under a group directory writes that directory out file by file, so bun never runs it", () => {
    const t: Tree = { ...tree, allTestFiles: [...tree.allTestFiles, "src/a/x.test.ts"].sort() };
    const { links, problems } = generate(t, table, { pinned, excluded: [...excluded, "src/a/x.test.ts"] });
    expect(problems).toEqual([]);
    expect(links.find((l) => l.key === "g1")!.args).toEqual(["src/a/one.test.ts", "src/a/two.test.ts"]);
  });

  test("a Playwright spec is not bun's: in no link is fine, and a group directory over it is written out file by file", () => {
    const t: Tree = { allTestFiles: ["e2e/a.test.ts", "e2e/x.spec.ts"], mockFiles: [] };
    const { links, problems } = generate(t, { groups: { g: ["e2e/"] }, shards: [["g"], [], []] }, { pinned: [], excluded: [] });
    expect(problems).toEqual([]);
    expect(links.map((l) => l.args)).toEqual([["e2e/a.test.ts"]]);
  });

  test("a directory whose name is part of a path elsewhere is written out file by file, in a group and in a pin", () => {
    for (const mock of [[], ["e2e/fixtures/src/a/m.test.ts"]]) {
      const t: Tree = { allTestFiles: ["e2e/fixtures/src/a/m.test.ts", ...tree.allTestFiles], mockFiles: [...tree.mockFiles, ...mock] };
      const asPin = { pinned: [...pinned, { args: ["src/a/"], reason: "x" }], excluded };
      for (const r of [generate(t, table, opts), generate(t, { ...table, groups: { g2: ["src/b/"] } }, asPin)]) {
        expect(r.problems).toEqual([]);
        expect(r.links.find((l) => ["g1", "src/a/"].includes(l.key))!.args).toEqual(["src/a/one.test.ts", "src/a/two.test.ts"]);
        expect(r.links.filter((l) => l.key === "e2e/fixtures/src/a/m.test.ts")).toHaveLength(1);
      }
    }
  });

  test("a file whose path is part of another one's leaves the links that share a process; alone it is exact", () => {
    const more = ["sub/src/b/m.test.ts", "src/p.test.tsx", "src/a/two.test.tsx", "src/b/three.test.tsx", "src/p2.test.ts", "src/p2.test.tsx"];
    const t: Tree = { ...tree, allTestFiles: [...tree.allTestFiles, ...more].sort(), ownProcessFiles: ["src/a/two.test.tsx"] };
    const pins = { pinned: [...pinned, { name: "two", args: ["src/p2.test.ts", "src/p2.test.tsx"], reason: "x" }], excluded: [...excluded, "src/b/three.test.tsx"] };
    const r = generate(t, { ...table, groups: { g1: ["src/a/"], g2: ["src/b/three.test.ts"], g3: ["sub/"] } }, pins);
    expect({ ...r, links: Object.fromEntries(r.links.map((l) => [l.key, `${l.kind}:${l.args}`])) }).toEqual({
      links: {
        g1: "group:src/a/one.test.ts",
        g3: "group:sub/",
        "src/a/two.test.ts": "twin:./src/a/two.test.ts",
        "src/a/two.test.tsx": "own:src/a/two.test.tsx",
        "src/b/m.test.ts": "mock:./src/b/m.test.ts",
        "src/b/three.test.ts": "twin:./src/b/three.test.ts",
        "src/p.test.ts": "pinned:./src/p.test.ts",
        "src/p.test.tsx": "unlisted:./src/p.test.tsx",
        "src/p2.test.ts": "twin:./src/p2.test.ts",
        two: "pinned:src/p2.test.tsx",
      },
      problems: [],
      unused: [],
      gonePins: [],
      allTwins: ["g2"],
    });
  });

  test("a file that two links name is a problem", () => {
    const { problems } = generate(tree, { ...table, groups: { g1: ["src/a/", "src/p.test.ts"], g2: ["src/b/", "src/a/one.test.ts"] } }, opts);
    expect(problems).toEqual(["src/p.test.ts is in two links: src/p.test.ts and g1; take its name out of one of them", "src/a/one.test.ts is in two links: g1 and g2; take its name out of one of them"]);
  });
});

/** A temp tree of files; `git init`ed when it has a `.gitignore`, with nothing added. */
function fixtureTree(files: Record<string, string>, gone: readonly string[] = []): string {
  const dir = testTempDirSync(path.join(tmpdir(), "chain-tree-"));
  const kept = Object.entries(files).filter(([f]) => !gone.includes(f));
  for (const d of new Set(kept.map(([f]) => path.dirname(f)))) mkdirSync(path.join(dir, d), { recursive: true });
  for (const [f, body] of kept) writeFileSync(path.join(dir, f), body);
  if (".gitignore" in files) expect(fixtureGit(dir, "init", "-q")).toBe(0);
  return dir;
}
const fixtureGit = (dir: string, ...args: string[]) => Bun.spawnSync(["git", "-C", dir, ...args], { env: { PATH: process.env.PATH!, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" } }).exitCode;
const EMPTY_TEST = 'import { test } from "bun:test";\ntest("t", () => {});\n';
const noPins = { pinned: [], excluded: [] };
const plainFile = { "a.test.ts": EMPTY_TEST };

/** Every file each link really runs, by bun's own junit report. */
async function bunRunsOf(dir: string, links: readonly ChainLink[]): Promise<string[]> {
  const runs = links.map(async (l) => {
    const out = path.join(testTempDirSync(path.join(tmpdir(), "chain-junit-")), "r.xml");
    await Bun.spawn(["bun", "test", "--reporter=junit", `--reporter-outfile=${out}`, ...l.args], { cwd: dir, stdout: "ignore", stderr: "ignore" }).exited;
    return parseJunit(readFileSync(out, "utf8")).map((s) => s.file);
  });
  return (await Promise.all(runs)).flat().sort();
}

describe("a path that is part of another one's", () => {
  test("bun runs each file of such pairs exactly once, whether a group, a pin or nothing names the other", async () => {
    const files = ["db/activity.test.ts", "src/a.test.ts", "src/a.test.tsx", "src/db/activity.test.ts", "src/dir/b.test.ts", "src/p.test.ts", "x/src/dir/c.test.ts", "x/src/p.test.ts"];
    const dir = fixtureTree(Object.fromEntries(files.map((f) => [f, EMPTY_TEST])));
    const t = readTree(dir);
    const { links, problems } = generate(t, { groups: { g: ["src/a.test.ts", "db/activity.test.ts", "src/dir/"] }, shards: [] }, { pinned, excluded: [] });
    expect(problems).toEqual([]);
    expect(await bunRunsOf(dir, links)).toEqual(files);
  }, 30_000);
});

describe("readTree: files that git ignores", () => {
  const files = { ".gitignore": "out/\n", "src/a/one.test.ts": EMPTY_TEST, "src/a/out/two.test.ts": EMPTY_TEST, "out/src/a/one.test.ts": EMPTY_TEST, "out/page.test.ts": EMPTY_TEST, "src/new.test.ts": EMPTY_TEST };
  const ignored = ["out/page.test.ts", "out/src/a/one.test.ts", "src/a/out/two.test.ts"];

  test("they are in no link and are counted; a file only not yet added is in one", () => {
    const t = readTree(fixtureTree(files));
    expect(t.allTestFiles).toEqual(["src/a/one.test.ts", "src/new.test.ts"]);
    expect(t.ignoredFiles).toEqual(ignored);
    expect(ignoredNote(t)).toBe("left out 3 test file(s) that git ignores; the first is out/page.test.ts");
    expect(ignoredNote({ ...t, ignoredFiles: [] })).toBeUndefined();
  });

  test("bun runs none of them, also where a group's or a pin's directory holds one, and `rebalance` writes none", async () => {
    const dir = fixtureTree(files);
    const t = readTree(dir);
    for (const [groups, pins] of [[{ g: ["src/a/"] }, []], [{}, [{ args: ["src/a/"], reason: "x" }]]] as [Record<string, string[]>, typeof pinned][]) {
      const { links, problems } = generate(t, { groups, shards: [] }, { pinned: pins, excluded: [] });
      expect(problems).toEqual([]);
      expect(await bunRunsOf(dir, links)).toEqual(["src/a/one.test.ts", "src/new.test.ts"]);
    }
    const { table: written } = rebalance(t, { groups: { g: ["src/a/"] }, shards: [] }, {}, noPins);
    expect(Object.values(written.groups).flat().sort()).toEqual(["src/a/", "src/new.test.ts"]);
  }, 30_000);

  test("a table that names one holds a leftover name, as in a checkout without the file", () => {
    const t = readTree(fixtureTree(files));
    expect(generate(t, { groups: { g: ["out/page.test.ts"], h: ["src/a/out/"] }, shards: [] }, noPins)).toMatchObject({ problems: [], unused: ["out/page.test.ts", "src/a/out/"] });
  });

  test("a tracked file that an ignore line matches stays in the list", () => {
    const dir = fixtureTree(files);
    expect(fixtureGit(dir, "add", "-f", "out/page.test.ts")).toBe(0);
    expect(readTree(dir).allTestFiles).toContain("out/page.test.ts");
  });

  test("without a .git the list is the disk, also inside a checkout that ignores the folder", () => {
    const { ".gitignore": _, ...plain } = files;
    expect(readTree(fixtureTree(plain)).allTestFiles).toHaveLength(5);
    expect(readTree(path.join(fixtureTree(files), "out")).allTestFiles).toEqual(["page.test.ts", "src/a/one.test.ts"]);
  });

  test("a git that gives no answer is an error, not another list", () => {
    const dir = fixtureTree({ ...plainFile, ".git": "gitdir: /nowhere\n" });
    expect(() => readTree(dir)).toThrow(/could not ask git which test files it ignores \(git check-ignore, exit 128: fatal: ./);
  });

  test("the answer is the checkout's own, also under a git hook's GIT_DIR", () => {
    const dir = fixtureTree(files);
    const before = process.env.GIT_DIR;
    process.env.GIT_DIR = "/nowhere";
    try {
      expect(readTree(dir).ignoredFiles).toEqual(ignored);
    } finally {
      if (before === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = before;
    }
  });
});
describe("readTree: what an import path can name", () => {
  const DB = 'import { setupTestDb } from "../test/setup-db.ts";\n';

  test("a folder reads as its index file, from the folder; one without an index reads as nothing", () => {
    const t = readTree(
      fixtureTree({
        "src/a/ts.test.ts": 'import { x } from "../wiki";\n',
        "src/a/tsx.test.ts": 'import { x } from "../page/";\n',
        "src/a/comment.test.ts": '// see import x from "../plain"\n',
        "src/wiki/index.ts": 'export * from "./helper.ts";\n',
        "src/wiki/helper.ts": DB,
        "src/page/index.tsx": DB,
        "src/plain/other.ts": DB,
      }),
    );
    expect(t.dbFiles).toEqual(["src/a/ts.test.ts", "src/a/tsx.test.ts"]);
  });

  test("a path no file has reads as nothing: a broken link, a loop, a name too long, a file used as a folder, a NUL, a path out of the repo", () => {
    const dir = fixtureTree({
      "repo/a.test.ts": ["./broken.ts", "./loop.ts", `./${"x".repeat(5000)}`, "./b.ts/c.ts", "./n\0ul", "../outside.ts"].map((p) => `import "${p}";\n`).join("") + 'import "./b.ts";\n',
      "repo/b.ts": 'import "./src/test/setup-db.ts";\n',
      "outside.ts": "",
    });
    chmodSync(path.join(dir, "outside.ts"), 0);
    symlinkSync("gone.ts", path.join(dir, "repo/broken.ts"));
    symlinkSync("loop.ts", path.join(dir, "repo/loop.ts"));
    expect(readTree(path.join(dir, "repo")).dbFiles).toEqual(["a.test.ts"]);
  });

  test.skipIf(process.getuid?.() === 0)("a file that is there and cannot be read is an error that names it", () => {
    const dir = fixtureTree({ "src/a.test.ts": 'import "./secret.ts";\n', "src/secret.ts": "" });
    chmodSync(path.join(dir, "src/secret.ts"), 0);
    expect(() => readTree(dir)).toThrow(/^cannot read src\/secret\.ts, a test file or one that a test file imports: EACCES/);
  });
});

describe("chainGroup", () => {
  const t: Tree = { ...tree, ownProcessFiles: ["src/a/two.test.ts"], dbFiles: ["src/a/one.test.ts", "src/b/m.test.ts"] };
  const groupsOf = (t: Tree, over: Partial<ShardTable>) => Object.fromEntries(generate(t, { ...table, ...over }, opts).links.map((l) => [l.key, chainGroup(l, t)]));

  test("a link that opens the test database is db, one that needs its own process is handlers, the rest is unit", () => {
    expect(groupsOf(t, { groups: { g2: ["src/b/"] } })).toEqual({
      g2: "unit",
      "src/a/one.test.ts": "db",
      "src/a/two.test.ts": "handlers",
      "src/b/m.test.ts": "db",
      "src/p.test.ts": "handlers",
    });
    expect(groupsOf({ ...t, dbFiles: [] }, { groups: { g2: ["src/b/"] } })["src/a/one.test.ts"]).toBe("unit");
  });

  test("a shard group is unit, also with a file that opens the database", () => {
    expect(groupsOf(t, {}).g1).toBe("unit");
  });
});

describe("dbTestFiles", () => {
  test("selects a file that reaches the test database's modules, through a helper and a cycle too, and not one that only names them", () => {
    const src: Record<string, string> = {
      "src/a/direct.test.ts": 'import { setupTestDb } from "../test/setup-db.ts";',
      "src/a/url.test.ts": 'import {\n  TEST_DATABASE_URL,\n} from "../test/test-db-url.ts";',
      "src/a/helper.test.ts": 'import { page } from "./harness.ts";',
      "src/a/harness.ts": 'import "./cycle.ts";',
      "src/a/cycle.ts": 'import "./harness.ts";\nimport { setupTestDb } from "../test/setup-db.ts";',
      "src/a/dynamic.test.ts": 'const m = await import("../test/setup-db.ts");',
      "src/a/prose.test.ts": "// setupTestDb in ../test/setup-db.ts",
      "src/a/other.test.ts": 'import { x } from "./setup-db.ts";',
    };
    const files = Object.keys(src).filter((f) => f.endsWith(".test.ts"));
    expect(dbTestFiles(files, (f) => src[f] ?? "")).toEqual(["src/a/direct.test.ts", "src/a/url.test.ts", "src/a/helper.test.ts", "src/a/dynamic.test.ts"]);
  });
});

describe("run without --shard", () => {
  test("links run one after another and stop at the first that fails, with its exit code", async () => {
    const dir = testTempDirSync(path.join(tmpdir(), "chain-run-"));
    const body = (name: string, end: string) => `import { test } from "bun:test";\ntest("t", async () => { await Bun.write(${JSON.stringify(path.join(dir, name))}, "ran"); ${end} });\n`;
    writeFileSync(path.join(dir, "a.test.ts"), body("a.ran", ""));
    writeFileSync(path.join(dir, "b.test.ts"), body("b.ran", "process.exit(7);"));
    writeFileSync(path.join(dir, "c.test.ts"), body("c.ran", ""));
    const links = ["a", "b", "c"].map((n): ChainLink => ({ key: n, args: [`./${n}.test.ts`], kind: "unlisted" }));
    // Its lines are kept out of this run's own log, where a «✗» would read as a failure.
    const lines: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((s: unknown) => void lines.push(String(s).trim()));
    try {
      expect(await runSerial(links, dir)).toBe(7);
      expect(lines).toEqual(["▶ [1/3] a", "▶ [2/3] b", "✗ link b exited 7; 1 link(s) after it did not run"]);
      expect(["a.ran", "b.ran", "c.ran"].map((f) => existsSync(path.join(dir, f)))).toEqual([true, true, false]);
      expect(await runSerial([links[0]!, links[2]!], dir)).toBe(0);
    } finally {
      spy.mockRestore();
    }
  }, 20_000);

  test("takes no argument or one group, and refuses the rest instead of ignoring it", () => {
    expect(parseGroup([])).toBeUndefined();
    expect(parseGroup(["--group", "db"])).toBe("db");
    for (const argv of [["src/a.test.ts"], ["--group"], ["--group", "fast"], ["--group", "db", "src/a.test.ts"]]) expect(() => parseGroup(argv)).toThrow("run takes --group unit|db|handlers");
  });
});

describe("parseFlags", () => {
  const parse = (args: string) => () => parseFlags("x takes --a and any number of --b", args.split(" "), ["--a"], ["--b"]);
  test("reads each flag with its values", () => {
    expect(parse("--b 1 --a 2 --b 3")()).toEqual({ "--a": ["2"], "--b": ["1", "3"] });
  });
  test.each([
    ["--a 1 side.test.ts", "it does not take side.test.ts"],
    ["--a 1 --a 2", "--a is given twice"],
    ["--b 1 --a", "--a has no value"],
    ["--a --b 1", "--a has no value"],
  ])("`%s` is refused, with what the command takes", (args, why) => {
    expect(parse(args)).toThrow(`x takes --a and any number of --b, got "${args}": ${why}`);
  });
});

describe("tableProblems", () => {
  const { links } = generate(tree, table, opts);
  test("green on a table that places each link once", () => {
    expect(tableProblems(links, table)).toEqual([]);
  });
  test("a link dropped from the table", () => {
    expect(tableProblems(links, { ...table, shards: [["g1"], ["g2"], ["src/p.test.ts"]] })).toEqual(["link src/b/m.test.ts is on no shard"]);
  });
  test("a link assigned twice", () => {
    expect(tableProblems(links, { ...table, shards: [["g1", "src/p.test.ts"], ["g2", "src/b/m.test.ts"], ["src/p.test.ts"]] })).toEqual([
      "link src/p.test.ts is assigned 2 times (shards 1, 3)",
    ]);
  });
  test("a key that is not a link", () => {
    expect(tableProblems(links, { ...table, shards: [["g1", "gone"], ["g2", "src/b/m.test.ts"], ["src/p.test.ts"]] })).toEqual([
      "the table names gone, which is not a link of the chain",
    ]);
  });
});

describe("storedTableProblems", () => {
  const [one, two, three] = table.shards as [string[], string[], string[]];
  const { g2: _, ...withoutG2 } = table.groups;
  const noGroup = "shard 2 in scripts/unit-shards.json has no group: put the group back that was there, or run `rebalance` when its files are gone";
  const mend = ": undo the edit, or run `rebalance`";
  test.each<[string, Partial<ShardTable>, string[]]>([
    ["nothing wrong", {}, []],
    ["a fourth shard", { shards: [one, two, three, ["g4"]], groups: { ...table.groups, g4: ["gone/"] } }, [`scripts/unit-shards.json has 4 shards, not 3${mend}`]],
    ["a link on two shards", { shards: [[...one, "src/p.test.ts"], two, three] }, [`scripts/unit-shards.json names src/p.test.ts 2 times (shards 1, 3)${mend}`]],
    ["a group that is gone", { groups: withoutG2 }, [noGroup]],
    ["a group that is gone from its shard too", { groups: withoutG2, shards: [one, ["src/b/m.test.ts"], three] }, [noGroup]],
    ["a group that is emptied", { groups: { ...table.groups, g2: [] } }, [noGroup]],
    ["a group whose files are all gone from disk", { groups: { ...table.groups, g2: ["gone/"] } }, []],
    ["a gone name on two shards", { shards: [[...one, "old.test.ts"], two, [...three, "old.test.ts"]] }, []],
    ["a group whose files are all gone, on no shard", { groups: { ...table.groups, g4: ["gone/"] } }, []],
    ["a group on no shard", { groups: { ...table.groups, g4: ["src/b/three.test.ts"], g2: ["gone/"] } }, [`group g4 is on no shard in scripts/unit-shards.json${mend}`]],
  ])("%s", (_name, over, problems) => {
    const t = { ...table, ...over };
    const stored = { groups: { ...t.groups, g3: ["gone/"] }, shards: t.shards.map((s, i) => (i === 2 ? [...s, "g3"] : s)) };
    const r = storedTableProblems(generate(tree, stored, opts), stored, {});
    expect(r.problems).toEqual(problems);
    expect(r.warnings[0]).toMatch(/ between the groups: gone\/.*\bg3\b/);
  });

  test("a group and a pin whose files are all twins are no leftovers; such a group still needs its shard", () => {
    const t: Tree = { ...tree, ignoredFiles: ["copy/src/b/three.test.ts", "copy/src/p.test.ts", "copy/src/p2.test.ts"], allTestFiles: [...tree.allTestFiles, "src/p2.test.ts"] };
    const pins = { pinned: [{ name: "pair", args: ["src/p.test.ts", "src/p2.test.ts"], reason: "x" }], excluded };
    const stored = { ...table, shards: [["g1"], ["g2", "src/b/m.test.ts"], ["pair"]] };
    // Shard 3 has no group; that is the fixture's, not what this is about.
    const read = (s: ShardTable) => storedTableProblems(generate(t, s, pins), s, {});
    expect(read(stored).warnings).toEqual([]);
    expect(read({ ...stored, shards: [["g1"], ["g1"], ["pair"]] }).problems).toContain(`group g2 is on no shard in scripts/unit-shards.json${mend}`);
  });
});

describe("check (the fan-in)", () => {
  const { links } = generate(tree, table, opts);
  const greenJunit = () =>
    new Map([
      [junitName("g1"), junit(["src/a/one.test.ts", "src/a/two.test.ts"])],
      [junitName("g2"), junit(["src/b/three.test.ts"])],
      [junitName("src/b/m.test.ts"), junit(["src/b/m.test.ts"])],
      [junitName("src/p.test.ts"), junit(["src/p.test.ts"])],
    ]);
  const input = (over: Partial<CheckInput> = {}): CheckInput => ({
    links,
    table,
    tree,
    junit: greenJunit(),
    shards: [1, 2, 3],
    results: ["success"],
    timings: Object.fromEntries(tree.allTestFiles.map((f) => [f, 1])),
    excluded,
    ...over,
  });

  test("green when every file ran once, mock files alone, every shard succeeded", () => {
    expect(check(input())).toEqual({ problems: [], warnings: [], ran: 5 });
  });

  test("red on a link dropped from the table", () => {
    const r = check(input({ table: { ...table, shards: [["g1"], ["g2"], ["src/p.test.ts"]] } }));
    expect(r.problems).toContain("link src/b/m.test.ts is on no shard");
  });

  test("red on a link assigned twice", () => {
    const r = check(input({ table: { ...table, shards: [["g1", "src/p.test.ts"], ["g2", "src/b/m.test.ts"], ["src/p.test.ts"]] } }));
    expect(r.problems).toContain("link src/p.test.ts is assigned 2 times (shards 1, 3)");
    expect(r.problems).toContain("ran 2 times: src/p.test.ts (links src/p.test.ts, src/p.test.ts)");
  });

  test("red on a test file on disk that no link runs", () => {
    const r = check(input({ tree: { ...tree, allTestFiles: [...tree.allTestFiles, "src/lost.test.ts"] } }));
    expect(r.problems).toEqual(["src/lost.test.ts is in no link"]);
  });

  test("red on a mock.module file put into a group", () => {
    const groupLinks: ChainLink[] = links.map((l) => (l.key === "g2" ? { ...l, args: ["src/b/three.test.ts", "src/b/m.test.ts"] } : l)).filter((l) => l.key !== "src/b/m.test.ts");
    const j = greenJunit();
    j.set(junitName("g2"), junit(["src/b/three.test.ts", "src/b/m.test.ts"]));
    j.delete(junitName("src/b/m.test.ts"));
    const r = check(input({ links: groupLinks, junit: j, table: { ...table, shards: [["g1"], ["g2"], ["src/p.test.ts"]] } }));
    expect(r.problems).toEqual(["src/b/m.test.ts calls mock.module and shared its process with 1 other file(s) (link g2)"]);
  });

  test("red on an own-process file that shared its process", () => {
    const r = check(input({ tree: { ...tree, ownProcessFiles: ["src/a/two.test.ts"] } }));
    expect(r.problems).toEqual(["src/a/two.test.ts needs a process of its own (ownProcessFiles) and shared its process with 1 other file(s) (link g1)"]);
  });

  test("a link that exits without junit is named as a crash, not as missing files", () => {
    const j = greenJunit();
    j.delete(junitName("g1"));
    const r = check(input({ junit: j }));
    expect(r.problems).toEqual(["crash: link g1 on shard 1 exited without writing g1.xml (a process.exit or a crash), so its 2 file(s) are unaccounted for"]);
  });

  test("red on a shard result that is not success", () => {
    expect(check(input({ results: ["failure"] })).problems).toEqual(["a unit shard finished failure"]);
    expect(check(input({ results: ["cancelled"] })).problems).toEqual(["a unit shard finished cancelled"]);
  });

  test("red on a file that never ran, and on one no link runs", () => {
    const j = greenJunit();
    j.set(junitName("g1"), junit(["src/a/one.test.ts", "src/elsewhere.test.ts"]));
    const r = check(input({ junit: j }));
    expect(r.problems).toEqual(["never ran: src/a/two.test.ts (link g1)", "ran, but no checked link runs it: src/elsewhere.test.ts"]);
  });

  test("an exempt file may write no suite, and an exempt file that ran is red", () => {
    const j = greenJunit();
    j.set(junitName("g1"), junit(["src/a/one.test.ts"]));
    expect(check(input({ junit: j, exempt: ["src/a/two.test.ts"] })).problems).toEqual([]);
    expect(check(input({ exempt: ["src/a/two.test.ts"] })).problems).toEqual(["src/a/two.test.ts is in NO_TESTS_EXEMPT but ran: drop it from the list"]);
  });

  test("one shard checks only its own links", () => {
    const only1 = new Map([[junitName("g1"), junit(["src/a/one.test.ts", "src/a/two.test.ts"])]]);
    expect(check(input({ junit: only1, shards: [1], results: [] }))).toEqual({ problems: [], warnings: [], ran: 2 });
  });

  test("warns, without failing, when files missing from the timing table took over 60 s", () => {
    const j = greenJunit();
    j.set(junitName("src/p.test.ts"), junit(["src/p.test.ts"], 61));
    const r = check(input({ junit: j, timings: { "src/a/one.test.ts": 1 } }));
    expect(r.problems).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("src/p.test.ts 61.0 s");
    expect(check(input({ junit: j })).warnings).toEqual([]);
  });
});

describe("parseJunit", () => {
  test("reads the file-level suites of a bun report and sums their testcase time", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3" time="0.5">
  <testsuite name="src/a.test.ts" file="src/a.test.ts" tests="2" time="0" hostname="h">
    <testsuite name="outer" file="src/a.test.ts" line="3" tests="2" time="0">
      <testcase name="x" classname="outer" time="0.25" file="src/a.test.ts" line="4" assertions="1" />
      <testsuite name="inner &apos;q&apos;" file="src/a.test.ts" line="9" tests="1" time="0">
        <testcase name="y" classname="inner" time="0.5" file="src/a.test.ts" line="10" assertions="1">
          <failure message="boom" type="AssertionError" />
        </testcase>
      </testsuite>
    </testsuite>
  </testsuite>
  <testsuite name="src/b &amp; c.test.ts" file="src/b.test.ts" tests="1" time="0" hostname="h">
    <testcase name="z" classname="" time="1" file="src/b.test.ts" line="2" assertions="1" />
  </testsuite>
</testsuites>
`;
    expect(parseJunit(xml)).toEqual([
      { file: "src/a.test.ts", testcaseSeconds: 0.75 },
      { file: "src/b & c.test.ts", testcaseSeconds: 1 },
    ]);
  });
});

describe("rebalance", () => {
  const big: Tree = {
    allTestFiles: ["src/d/a.test.ts", "src/d/b.test.ts", "src/e.test.ts", "src/f.test.ts", "src/g.test.ts", "src/b/m.test.ts"],
    mockFiles: ["src/b/m.test.ts"],
  };
  const timings = { "src/d/a.test.ts": 30, "src/d/b.test.ts": 30, "src/e.test.ts": 50, "src/f.test.ts": 10, "src/g.test.ts": 10, "src/b/m.test.ts": 40 };
  const start: ShardTable = { groups: { "unit-1": ["src/d/", "src/e.test.ts", "src/f.test.ts", "src/g.test.ts"] }, shards: [["unit-1", "src/b/m.test.ts"], [], []] };

  test("packs longest first, keeps a directory whole, and places every link once", () => {
    const { table: t, loads } = rebalance(big, start, timings, { pinned: [], excluded: [] });
    expect(t.groups).toEqual({ "unit-1": ["src/d/"], "unit-2": ["src/e.test.ts", "src/g.test.ts"], "unit-3": ["src/f.test.ts"] });
    expect(t.shards).toEqual([["unit-1"], ["unit-2"], ["unit-3", "src/b/m.test.ts"]]);
    expect(loads).toEqual([60, 60, 50]);
    const { links, problems } = generate(big, t, { pinned: [], excluded: [] });
    expect(problems).toEqual([]);
    expect(tableProblems(links, t)).toEqual([]);
  });

  test("an unlisted file moves into a group; one that opens the test database and one that is part of another path keep a link of their own", () => {
    const more: Tree = { ...big, allTestFiles: [...big.allTestFiles, "src/f.test.tsx", "src/new/a.test.ts", "src/new/b.test.ts", "src/new/c.test.ts", "src/new/c.test.tsx"], dbFiles: ["src/new/b.test.ts"] };
    const { table: t } = rebalance(more, start, timings, { pinned: [], excluded: [] });
    expect(Object.values(t.groups).flat().sort()).toEqual(["src/d/", "src/e.test.ts", "src/f.test.tsx", "src/g.test.ts", "src/new/a.test.ts", "src/new/c.test.tsx"]);
    const { links, problems } = generate(more, t, { pinned: [], excluded: [] });
    expect(problems).toEqual([]);
    expect(tableProblems(links, t)).toEqual([]);
    expect(links.filter((l) => l.kind === "unlisted").map((l) => l.key)).toEqual(["src/new/b.test.ts"]);
  });

  test("a directory costs the time of its own group files, not of a mock file in it", () => {
    const t: Tree = { ...big, mockFiles: ["src/d/b.test.ts", "src/b/m.test.ts"] };
    // Every file once: 30 + 30 + 50 + 10 + 10 + 40.
    expect(rebalance(t, start, timings, { pinned: [], excluded: [] }).loads.reduce((a, b) => a + b)).toBe(170);
  });
});

describe("placeLinks", () => {
  test("a new link goes to the least-loaded shard and a vanished key is dropped", () => {
    const { links } = generate(tree, table, opts);
    const stale: ShardTable = { ...table, shards: [["g1", "gone"], ["g2"], ["src/p.test.ts"]] };
    const timings = { "src/a/one.test.ts": 50, "src/a/two.test.ts": 50, "src/b/three.test.ts": 20, "src/p.test.ts": 5, "src/b/m.test.ts": 3 };
    expect(placeLinks(links, stale, tree, timings).shards).toEqual([["g1"], ["g2"], ["src/p.test.ts", "src/b/m.test.ts"]]);
  });
});

describe("the changed-file step", () => {
  test("keeps the test files the chain runs, so excluded and non-test files drop out", () => {
    const chain = new Set(["src/a/one.test.ts", "src/p.test.ts"]);
    expect(changedTestFiles("src/p.test.ts\nsrc/x.test.ts\nsrc/a/one.ts\nsrc/a/one.test.ts\n", chain)).toEqual(["src/a/one.test.ts", "src/p.test.ts"]);
  });

  test("any bun test file name counts, as discovery reads it; Playwright specs do not", () => {
    const chain = new Set(["src/a/x.test.tsx", "src/a/y_test.ts", "src/a/z.spec.ts", "e2e/o.spec.ts"]);
    expect(changedTestFiles("src/a/x.test.tsx\nsrc/a/y_test.ts\nsrc/a/z.spec.ts\ne2e/o.spec.ts\nsrc/a/w.ts\n", chain)).toEqual(["src/a/x.test.tsx", "src/a/y_test.ts", "src/a/z.spec.ts"]);
  });

  test("a chain file whose name is not a bun test file name drops out", () => {
    expect(changedTestFiles("src/a/helper.ts\nsrc/a/one.test.ts\n", new Set(["src/a/helper.ts", "src/a/one.test.ts"]))).toEqual(["src/a/one.test.ts"]);
  });

  test("a timed-out file is reported as a timeout, not as a failure, and is not timed again", async () => {
    const calls: string[] = [];
    const run: AloneRun = { seconds: 300, code: 137, output: "", timedOut: true };
    const problems = await timeChangedFiles(["src/a.test.ts"], new Set(), async (f) => (calls.push(f), run));
    expect(problems).toEqual(["src/a.test.ts timed out: killed after 300 s alone"]);
    expect(calls).toEqual(["src/a.test.ts"]);
  });

  test("a file within 2 s over the 10 s bar is timed again; under the bar or further over is not", () => {
    expect(needsRetime(9.9)).toBe(false);
    expect(needsRetime(10)).toBe(false); // exactly on the bar passes (the step fails only `> 10`), so no second timing
    expect(needsRetime(10.1)).toBe(true);
    expect(needsRetime(12)).toBe(true);
    expect(needsRetime(12.1)).toBe(false);
  });

  test("an allowlist entry needs a reason", () => {
    const { files, problems } = parseAllowlist("# header\nsrc/a.test.ts  # real ffmpeg\nsrc/b.test.ts\n");
    expect([...files]).toEqual(["src/a.test.ts", "src/b.test.ts"]);
    expect(problems).toEqual(["allowlist entry without a reason: src/b.test.ts"]);
  });
});

// From here to `timeAlone's kill` the tests that wait run side by side: this file has a 10 s bar of its own (`changed`).
/**
 * The real command in a small repo, with a stand-in `bun` first on PATH that logs its
 * arguments, writes the junit file it is asked for and exits `FAIL_CODE` for a link that
 * names `FAIL_ON`; for one that names `NO_REPORT_ON` there is no junit file. `side.test.ts` is in no group, so it is a link of its own.
 */
const STAND_IN = `#!/bin/sh
echo "$*" >> "$BUN_LOG"
case "$*" in *"\${NO_REPORT_ON:-no such link}"*) exit 0 ;; esac
for a in "$@"; do case "$a" in --reporter-outfile=*) : > "\${a#--reporter-outfile=}" ;; esac; done
case "$*" in *"\${FAIL_ON:-no such link}"*) exit "$FAIL_CODE" ;; esac
`;
const source = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const excludedFiles = EXCLUDED.map((e) => e.file);
const pinFiles = PINNED.flatMap((p) => p.args).map((a) => (a.endsWith("/") ? `${a}x.test.ts` : a));
const repoTable: ShardTable = {
  groups: { "unit-1": ["src/g1/"], "unit-2": ["src/g2/"], "unit-3": ["src/g3/"] },
  shards: [["unit-1"], ["unit-2"], ["unit-3", ...PINNED.map(linkKey)]],
};
const repoSeconds: Record<string, number> = { ...Object.fromEntries(pinFiles.map((f) => [f, 0])), "src/g1/a.test.ts": 100, "src/g2/a.test.ts": 50, "src/g3/a.test.ts": 10 };
const repoFiles: Record<string, string> = {
  "scripts/test-chain.ts": source("scripts/test-chain.ts"),
  "src/test/mock-isolation.ts": source("src/test/mock-isolation.ts"),
  ...Object.fromEntries(["src/g1/a.test.ts", "src/g2/a.test.ts", "src/g3/a.test.ts", "side.test.ts", ...pinFiles, ...excludedFiles].map((f) => [f, ""])),
  "src/db/x.test.ts": 'import "../test/setup-db.ts";\n',
};

interface RepoOptions {
  /** The script the commands go to; `scripts/test-chain.ts` when absent. */
  script?: string;
  table?: Partial<ShardTable>;
  seconds?: Record<string, number>;
  files?: Record<string, string>;
  scripts?: Record<string, string>;
  /** Files of `repoFiles` that are not there. */
  gone?: string[];
}
type Ran = { code: number; out: string; err: string; links: string[] };

/** One stand-in for every repo: macOS checks each new program file at its first start. */
const standIn = testTempDirSync(path.join(tmpdir(), "chain-bin-"));
writeFileSync(path.join(standIn, "bun"), STAND_IN);
chmodSync(path.join(standIn, "bun"), 0o755);

/** Such a repo in `dir`; `run` runs `bun <script> <args>` there. `links` is what the stand-in was started with, junit flags left out. */
function repoAt(o: RepoOptions = {}): { dir: string; run: (args: string, env?: Record<string, string>) => Promise<Ran> } {
  const dir = fixtureTree({
    ...repoFiles,
    "package.json": JSON.stringify({ scripts: { ...RUN_SCRIPTS, ...o.scripts } }),
    "scripts/unit-shards.json": JSON.stringify({ ...repoTable, ...o.table }),
    "scripts/unit-timings.json": JSON.stringify({ seconds: { ...repoSeconds, ...o.seconds } }),
    ...o.files,
  }, o.gone);
  let runs = 0;
  const run = async (args: string, env: Record<string, string> = {}): Promise<Ran> => {
    const log = path.join(dir, `bun-${++runs}.log`);
    const PATH = `${standIn}:${path.dirname(Bun.which("git")!)}`;
    const argv = [process.execPath, "--no-env-file", o.script ?? "scripts/test-chain.ts", ...args.split(" ")];
    const proc = Bun.spawn(argv, { cwd: dir, env: { PATH, HOME: dir, BUN_LOG: log, ...env }, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const lines = existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
    return { code, out, err, links: lines.map((l) => l.replace(/^test /, "").replace(/--reporter\S* /g, "")) };
  };
  return { dir, run };
}
const repo = (o?: RepoOptions) => repoAt(o).run;
const plainRepo = repo();
const refused = { code: 1, links: [] as string[] };
const onShard = (i: number, keys: string[]) => ({ shards: repoTable.shards.map((s, j) => (j === i - 1 ? keys : s)) });

describe("the command", () => {
  /** Each starts many processes at once, so on a busy machine bun's own 5 s limit is too short. */
  const command = (name: string, run: () => Promise<void>) => test.concurrent(name, run, 30_000);
  const wholeChain = ["src/g1/", "src/g2/", "src/g3/", "./side.test.ts", ...PINNED.map((p) => p.args.join(" "))];

  command("`run` starts every link once and exits 0; `--group` starts only that group's", async () => {
    const [all, unit, db, handlers] = await Promise.all(["run", "run --group unit", "run --group db", "run --group handlers"].map((a) => plainRepo(a)));
    expect(all!.code).toBe(0);
    expect(all!.err).not.toContain("::");
    expect([...all!.links].sort()).toEqual([...wholeChain].sort());
    expect(unit!.links).toEqual(["src/g1/", "src/g2/", "src/g3/", "./side.test.ts"]);
    expect(db!.links).toEqual(["src/db/"]);
    expect([...unit!.links, ...db!.links, ...handlers!.links].sort()).toEqual([...all!.links].sort());
  });

  command("`run` stops at the first link that fails, with its exit code; a shard runs on and exits 1", async () => {
    const env = { FAIL_ON: "src/g2/", FAIL_CODE: "7" };
    const [run, shard] = await Promise.all([plainRepo("run", env), repo({ files: { "late.test.ts": "" }, table: onShard(2, ["unit-2", "late.test.ts"]) })("run --shard 2/3", env)]);
    expect([run.code, run.links]).toEqual([7, ["src/g1/", "src/g2/"]]);
    expect([shard.code, shard.links]).toEqual([1, ["src/g2/", "./late.test.ts"]]);
  });

  command("the three shards start the whole chain, and a link the table does not name goes where the timings leave most room", async () => {
    const start = repo({ files: { "more.test.ts": "" }, seconds: { "more.test.ts": 60 } });
    const [one, two, three] = await Promise.all(["run --shard 1/3", "run --shard 2/3", "run --shard 3/3"].map((a) => start(a)));
    for (const r of [one, two, three]) expect(r!.code).toBe(0);
    expect([...one!.links, ...two!.links, ...three!.links].sort()).toEqual([...wholeChain, "./more.test.ts"].sort());
    // Shard loads are 100, 50 and 10 s: `more` takes the third to 70 s, so `side` goes to the second.
    expect(one!.links).toEqual(["src/g1/"]);
    expect(two!.links).toEqual(["src/g2/", "./side.test.ts"]);
    expect(three!.links).toContain("./more.test.ts");
  });

  command("a hand-written script starts nothing; `a/b` and `a_b` each get a junit file", async () => {
    const twins = repo({ files: { "a/b.test.ts": "", "a_b.test.ts": "" }, table: onShard(1, ["unit-1", "a/b.test.ts", "a_b.test.ts"]) });
    const [script, shard] = await Promise.all([repo({ scripts: { "test:db": "bun test src/db/" } })("run"), twins("run --shard 1/3")]);
    expect(script).toMatchObject(refused);
    expect(script!.err).toContain("package.json's `test:db` must be");
    expect(shard).toMatchObject({ code: 0, links: ["src/g1/", "./a_b.test.ts", "./a/b.test.ts"] });
    expect(junitName("a/b.test.ts")).not.toBe(junitName("a_b.test.ts"));
  });

  command("a stored table that lost a shard's groups starts nothing and says so", async () => {
    const { "unit-2": _, ...groups } = repoTable.groups;
    const r = await repo({ table: { groups } })("run");
    expect(r).toMatchObject(refused);
    expect(r.err).toContain("shard 2 in scripts/unit-shards.json has no group");
  });

  command("a shard writes one report for each of its links, and a link that leaves none fails it", async () => {
    const { dir, run } = repoAt({ table: onShard(2, ["unit-2", "side.test.ts"]) });
    const [all, lost] = await Promise.all([run("run --shard 2/3 --junit j"), run("run --shard 2/3 --junit lost", { NO_REPORT_ON: "side" })]);
    expect([all.code, readdirSync(path.join(dir, "j")).sort()]).toEqual([0, ["side.test.ts.xml", "unit-2.xml"]]);
    expect([lost.code, lost.links]).toEqual([1, ["src/g2/", "./side.test.ts"]]);
    expect(lost.out).toContain("::error::link side.test.ts exited 0 without a junit file\n");
  });

  command("`check` exits 0 when every file is in a report, with `--shard` when that shard's are, and 1 when one is missing", async () => {
    const { dir, run } = repoAt();
    const report = (to: string, key: string, files: string[]) => writeFileSync(path.join(dir, to, junitName(key)), junit(files));
    for (const d of ["all", "one"]) mkdirSync(path.join(dir, d));
    for (const p of PINNED) report("all", linkKey(p), expandLink(p.args, pinFiles));
    for (const g of ["1", "2", "3"]) report("all", `unit-${g}`, [`src/g${g}/a.test.ts`]);
    report("all", "side.test.ts", ["side.test.ts"]);
    report("one", "unit-1", ["src/g1/a.test.ts"]);
    const [all, one, missing] = await Promise.all(["check --junit all --result success", "check --junit one --shard 1/3", "check --junit one"].map((a) => run(a)));
    expect([all!.code, all!.out]).toEqual([0, `${pinFiles.length + 4} files ran once across shard(s) 1, 2, 3 (${PINNED.length + 4} junit files)\n`]);
    expect([one!.code, one!.out]).toEqual([0, "1 files ran once across shard(s) 1 (1 junit files)\n"]);
    expect(missing!.code).toBe(1);
  });

  command("a path in `EXCLUDED` with no file stops every command, and one in `PINNED` stops `rebalance`; the table stays as it was", async () => {
    const [excluded, pin] = [repoAt({ gone: excludedFiles.slice(0, 1), files: { "src/g1/moved.test.ts": "" } }), repoAt({ gone: ["src/bot/handler.test.ts"], files: { "src/bot/renamed.test.ts": "" } })];
    const before = readFileSync(path.join(pin.dir, "scripts/unit-shards.json"), "utf8");
    const all = await Promise.all([...["run", "check", "changed main", "rebalance"].map((a) => excluded.run(a)), pin.run("rebalance")]);
    for (const r of all) expect(r).toMatchObject(refused);
    for (const r of all.slice(0, 4)) expect(r.err).toContain(`::error::\`EXCLUDED\` in scripts/test-chain.ts names 1 path(s) with no test file ${goneTodo} Nothing runs until then, because the chain would start a renamed one: ${excludedFiles[0]}\n`);
    expect(all[4]!.err).toBe(`::error::\`PINNED\` in scripts/test-chain.ts names 1 path(s) with no test file ${goneTodo} Until then a renamed one may share a process, and \`rebalance\` waits: src/bot/handler.test.ts\n\`rebalance\` wrote nothing\n`);
    for (const r of [excluded, pin]) expect(readFileSync(path.join(r.dir, "scripts/unit-shards.json"), "utf8")).toBe(before);
  });

  /** What a deleted, renamed or moved file, a retired folder and a file that now must run alone leave behind, and the pin's file is gone too. */
  const leftBehind = {
    files: { "new.test.ts": "", "mocks.test.ts": `mock.${"module"}("x", () => ({}));\n` },
    gone: ["src/bot/handler.test.ts", "src/hivemind/x.test.ts"],
    // A mock file with a time of its own is not a lost one.
    seconds: { "mocks.test.ts": 1 },
    table: {
      groups: { ...repoTable.groups, "unit-1": ["src/g1/", "src/gone.test.ts", "retired/", "mocks.test.ts"], extra: [] },
      shards: repoTable.shards.map((s, i) => [...s, ...[["old.test.ts", "src/dbb/"], ["extra"], []][i]!]),
    },
  };
  const names = (line: string) => line.split(": ").at(-1)!.split(", ").sort();

  command("a name that stands for nothing stops neither a run nor a shard nor `check`: one line names those of the table, one those of `PINNED`; `check` takes every `--result`", async () => {
    const start = repo(leftBehind);
    const [run, one, check] = await Promise.all(["run --group unit", "run --shard 1/3", "check --junit none --result success --result failure --result cancelled"].map((a) => start(a)));
    expect([run!.code, one!.code]).toEqual([0, 0]);
    for (const line of ["::error::a unit shard finished failure\n", "::error::a unit shard finished cancelled\n"]) expect(check!.out).toContain(line);
    expect([...run!.links].sort()).toEqual(["./new.test.ts", "./side.test.ts", "src/g1/", "src/g2/", "src/g3/"]);
    // No junit file is there, so `check` names every link of the chain, once.
    const pins = PINNED.map(linkKey).filter((k) => !["src/bot/handler.test.ts", "src/hivemind/"].includes(k));
    expect([...check!.out.matchAll(/^::error::crash: link (\S+) /gm)].map((m) => m[1]!).sort()).toEqual(["mocks.test.ts", "new.test.ts", "side.test.ts", ...Object.keys(repoTable.groups), ...pins].sort());
    for (const said of [run!.err, one!.err, check!.out]) {
      const [table, pinned, ...rest] = said.split("\n").filter((l) => l.startsWith("::warning::"));
      expect(table).toMatch(/^::warning::scripts\/unit-shards\.json holds 8 leftover name\(s\).* Delete or correct the names by hand, or run `rebalance`, which also moves many other files between the groups: /);
      expect(names(table!)).toEqual(["extra", "mocks.test.ts", "old.test.ts", "retired/", "src/bot/handler.test.ts", "src/dbb/", "src/gone.test.ts", "src/hivemind/"]);
      expect(pinned).toMatch(/^::warning::`PINNED` in scripts\/test-chain\.ts names 2 path\(s\) with no test file .*and `rebalance` waits: /);
      expect(names(pinned!)).toEqual(["src/bot/handler.test.ts", "src/hivemind/"]);
      expect(rest).toEqual([]);
    }
  });

  command("files the table names nowhere run, and a warning names them when they have a time, also one that opens the database", async () => {
    const own = { "own.test.ts": 'import "./src/test/setup-db.ts";\n', "placed.test.ts": 'import "./src/test/setup-db.ts";\n' };
    const lost = { files: { "src/g2/b.test.ts": "", ...own }, seconds: { "src/g2/b.test.ts": 1, "own.test.ts": 1, "placed.test.ts": 1 } };
    const r = await repo({ ...lost, table: { groups: { ...repoTable.groups, "unit-2": ["src/g2/a.test.ts"] }, ...onShard(2, ["unit-2", "placed.test.ts"]) } })("run --group unit");
    expect(r.code).toBe(0);
    expect(r.links).toContain("./src/g2/b.test.ts");
    expect(r.err).toMatch(/^::warning::2 test file\(s\) timed in scripts\/unit-timings\.json are named nowhere .*: own\.test\.ts, src\/g2\/b\.test\.ts$/m);
  });

  command("a JSON file with conflict marks in it is named, by `run`, `check` and `test:count`", async () => {
    const broken = (file: string, script = "scripts/test-chain.ts") => repo({ files: { "scripts/count-tests.ts": source("scripts/count-tests.ts"), [file]: "<<<<<<< HEAD\n{}\n" }, script });
    const table = "scripts/unit-shards.json";
    const runs = [broken(table)("run"), broken(table)("check"), broken(table, "scripts/count-tests.ts")("--json"), broken("scripts/unit-timings.json")("run"), broken("package.json")("run")];
    const said = (file: string) => `::error::${file}: JSON Parse error: Unrecognized token '<'\n`;
    expect((await Promise.all(runs)).map((r) => [r.code, r.err])).toEqual([table, table, table, "scripts/unit-timings.json", "package.json"].map((f) => [1, said(f)]));
  });

  command("`run` and a shard say how many files git ignores; without git nothing starts", async () => {
    const start = repo({ files: { ".gitignore": "out/\n", "out/a.test.ts": "", "out/b.test.ts": "" } });
    const [run, shard, noGit] = await Promise.all([start("run --group db"), start("run --shard 1/3"), start("run --shard 1/3", { PATH: standIn })]);
    for (const said of [run, shard]) {
      expect(said.code).toBe(0);
      expect(said.err).toContain("left out 2 test file(s) that git ignores; the first is out/a.test.ts");
    }
    expect(noGit).toMatchObject(refused);
    expect(noGit.err).toContain("::error::could not ask git which test files it ignores");
  });

  test.concurrent.each([
    ["run --group db --shard 1/3", "run --shard <i>/<n> takes only --junit <dir> beside it", "it does not take --group"],
    ["check --result success --result", "check takes --junit <dir>, --shard <i>/<n> and any number of --result <r>", "--result has no value"],
    ["check --junit a --junit b", "check takes --junit <dir>, --shard <i>/<n> and any number of --result <r>", "--junit is given twice"],
    ["check junit", "check takes --junit <dir>, --shard <i>/<n> and any number of --result <r>", "it does not take junit"],
    ["changed main side.test.ts", "changed takes one base ref", "main side.test.ts"],
    ["changed --all", "changed takes one base ref", "--all"],
    ["refresh side.test.ts", "refresh takes no argument", "it does not take side.test.ts"],
    ["rebalance --dry", "rebalance takes no argument", "it does not take --dry"],
  ])("`%s` is refused in one line that says what it takes", async (args, takes, why) => {
    const r = await plainRepo(args);
    expect(r).toMatchObject(refused);
    expect(r.err.trimEnd().split("\n")).toHaveLength(1);
    expect(r.err).toContain(`::error::${takes}`);
    expect(r.err).toContain(why);
  }, 30_000);

  command("`rebalance` takes every leftover name out of the table, and names the files it moves into a shared process", async () => {
    const files = { ...leftBehind.files, "own.test.ts": 'import "./src/test/setup-db.ts";\n', "x/src/g2/a.test.ts": "" };
    const start = repo({ ...leftBehind, gone: [], files, seconds: { "x/src/g2/a.test.ts": 40 } });
    const first = await start("rebalance");
    expect(first.code).toBe(0);
    expect(first.out).toContain("moved 3 file(s) that ran alone into a group, where they share a process:\n  new.test.ts\n  side.test.ts\n  x/src/g2/a.test.ts\n");
    expect(first.out).toContain("\nif one of them must run alone, take it out of its group in scripts/unit-shards.json and add it to `PINNED` in scripts/test-chain.ts\n");
    expect(first.out).not.toContain("own.test.ts");
    const after = await start("run --group unit");
    expect(after.code).toBe(0);
    expect(after.err).not.toContain("unit-shards.json");
    // Its path is part of `x/src/g2/a.test.ts`, so it has a link of its own; no other link has a `./`.
    expect(after.links.filter((l) => l.includes("./"))).toEqual(["./src/g2/a.test.ts"]);
    const second = await start("rebalance");
    expect(second.code).toBe(0);
    expect(second.out).not.toMatch(/moved|PINNED/);
  });

  command("a copy of the repo that git ignores makes no name a leftover, and `rebalance` writes the table of a checkout without it", async () => {
    const bare = { ".gitignore": "dist/\n" };
    const copies = Object.fromEntries(Object.keys(repoFiles).filter((f) => f.endsWith(".test.ts")).map((f) => [`dist/copy/${f}`, ""]));
    const [without, withCopy] = [repoAt({ files: bare }), repoAt({ files: { ...bare, ...copies } })];
    const run = await withCopy.run("run --group unit");
    expect([run.code, run.err.includes("::")]).toEqual([0, false]);
    const twins = PINNED.filter((p) => p.args.length > 1).flatMap((p) => p.args.map((a) => `./${a}`));
    expect([...run.links].sort()).toEqual(["./side.test.ts", "./src/g1/a.test.ts", "./src/g2/a.test.ts", "./src/g3/a.test.ts", ...twins].sort());
    expect((await Promise.all([without, withCopy].map((r) => r.run("rebalance")))).map((r) => r.code)).toEqual([0, 0]);
    const [a, b] = [without, withCopy].map((r) => readFileSync(path.join(r.dir, "scripts/unit-shards.json"), "utf8"));
    expect(b).toBe(a!);
  });

  command("`test:count` ends with the chain's own message and exit 1, not with a stack trace", async () => {
    const counter = { script: "scripts/count-tests.ts", files: { "scripts/count-tests.ts": source("scripts/count-tests.ts") } };
    const script = `package.json's \`test:db\` must be \`${RUN_SCRIPTS["test:db"]}\`: the links are worked out when it runs (scripts/test-chain.ts)`;
    const [edited, table, noGit] = await Promise.all([
      repo({ ...counter, scripts: { "test:db": "bun test src/db/" } })("--json"),
      repo({ ...counter, table: onShard(1, ["unit-1", "src/db/"]) })("--json"),
      repo({ ...counter, files: { ...counter.files, ".gitignore": "out/\n" } })("--json", { PATH: standIn }),
    ]);
    expect(edited).toEqual({ code: 1, out: "", err: `::error::${script}\n`, links: [] });
    expect(table).toEqual({ code: 1, out: "", err: "::error::scripts/unit-shards.json names src/db/ 2 times (shards 1, 3): undo the edit, or run `rebalance`\n", links: [] });
    expect([noGit.code, noGit.out]).toEqual([1, ""]);
    expect(noGit.err).toMatch(/^::error::could not ask git which test files it ignores .*\n$/);
  });
});

describe("timeAlone", () => {
  // A grandchild that inherits the pipes keeps them open after its parent dies.
  const fixture = (body: string) => {
    const f = path.join(testTempDirSync(path.join(tmpdir(), "time-alone-")), "fixture.ts");
    writeFileSync(f, body);
    return f;
  };

  test.concurrent("a timed-out run returns at the timeout, reported as a timeout, though a grandchild holds the pipes", async () => {
    const f = fixture(`Bun.spawn(["sleep", "8"], { stdout: "inherit", stderr: "inherit" });\nsetInterval(() => {}, 1000);\n`);
    const t0 = performance.now();
    const r = await timeAlone(f, { argv: ["bun", f], timeoutMs: 1500 });
    expect((performance.now() - t0) / 1000).toBeLessThan(4);
    expect(r.timedOut).toBe(true);
  }, 15_000);

  test.concurrent("a run that exits while a grandchild outside its group holds the pipes returns promptly, not as a timeout", async () => {
    const f = fixture(`Bun.spawn(["sleep", "8"], { stdout: "inherit", stderr: "inherit", detached: true }).unref();\nconsole.log("done");\n`);
    const t0 = performance.now();
    const r = await timeAlone(f, { argv: ["bun", f], timeoutMs: 6000 });
    expect((performance.now() - t0) / 1000).toBeLessThan(4);
    expect(r.timedOut).toBe(false);
    expect(r.code).toBe(0);
    expect(r.output).toContain("done");
  }, 15_000);
});

describe("timeAlone's kill", () => {
  const fixture = (body: string) => {
    const dir = testTempDirSync(path.join(tmpdir(), "time-alone-kill-"));
    writeFileSync(path.join(dir, "fixture.ts"), body);
    return dir;
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  test.concurrent("the whole process group is killed: a grandchild in it does not outlive the run", async () => {
    const dir = fixture(`const c = Bun.spawn(["sleep", "30"], { stdout: "ignore", stderr: "ignore" });\nawait Bun.write(import.meta.dir + "/pid", String(c.pid));\nsetInterval(() => {}, 1000);\n`);
    const r = await timeAlone("x", { argv: ["bun", path.join(dir, "fixture.ts")], timeoutMs: 1500 });
    expect(r.timedOut).toBe(true);
    const pid = Number(readFileSync(path.join(dir, "pid"), "utf8"));
    for (let i = 0; i < 20 && alive(pid); i++) await Bun.sleep(100);
    const survived = alive(pid);
    if (survived) process.kill(pid, "SIGKILL");
    expect(survived).toBe(false);
  }, 15_000);

  test.concurrent("when the group kill fails with other than ESRCH, the child itself is killed and the run says so", async () => {
    const dir = fixture("setInterval(() => {}, 1000);\n");
    const calls: number[] = [];
    const kill = (pid: number, sig: NodeJS.Signals) => {
      calls.push(pid);
      if (pid < 0) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      process.kill(pid, sig);
    };
    const t0 = performance.now();
    const r = await timeAlone("x", { argv: ["bun", path.join(dir, "fixture.ts")], timeoutMs: 1000, kill });
    expect((performance.now() - t0) / 1000).toBeLessThan(5);
    expect(r.timedOut).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBe(-calls[1]!);
    expect(r.killWarning).toContain("(EPERM)");
  }, 10_000);

  test("killGroup: ESRCH after the child exited is a gone group, no fallback; a failed kill of an exited child does not touch its pid", () => {
    const calls: number[] = [];
    const throwing = (code: string) => (pid: number) => {
      calls.push(pid);
      if (pid < 0) throw Object.assign(new Error(code), { code });
    };
    expect(killGroup({ pid: 7, exitCode: 0, signalCode: null }, throwing("ESRCH"))).toBeUndefined();
    expect(calls).toEqual([-7]);
    calls.length = 0;
    expect(killGroup({ pid: 7, exitCode: 0, signalCode: null }, throwing("EPERM"))).toContain("(EPERM)");
    expect(calls).toEqual([-7]);
  });

  test("killGroup: ESRCH while the child still runs kills the child", () => {
    const calls: number[] = [];
    const w = killGroup({ pid: 7, exitCode: null, signalCode: null }, (pid) => {
      calls.push(pid);
      if (pid < 0) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    });
    expect(calls).toEqual([-7, 7]);
    expect(w).toContain("killed only the child");
  });

  test("killGroup's warning never claims a kill that did not happen", () => {
    const fail = (pid: number) => {
      throw Object.assign(new Error("x"), { code: pid < 0 ? "EPERM" : "EACCES" });
    };
    const exited = killGroup({ pid: 7, exitCode: 0, signalCode: null }, fail);
    expect(exited).not.toContain("killed only the child");
    expect(exited).toContain("after the child exited");
    const both = killGroup({ pid: 7, exitCode: null, signalCode: null }, fail);
    expect(both).not.toContain("killed only the child");
    expect(both).toContain("(EACCES)");
  });

  test.concurrent("the wait after the kill is bounded even when no kill lands", async () => {
    let pid = 0;
    const noKill = (p: number) => {
      pid = Math.abs(p);
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    };
    try {
      const t0 = performance.now();
      const r = await timeAlone("x", { argv: ["sleep", "30"], timeoutMs: 300, killWaitMs: 500, kill: noKill });
      expect((performance.now() - t0) / 1000).toBeLessThan(3);
      expect(r.timedOut).toBe(true);
      expect(r.killWarning).toContain("stopped waiting");
    } finally {
      if (pid) process.kill(-pid, "SIGKILL");
    }
  }, 8_000);
});

describe("the changed-file step prints a kill warning", () => {
  test("a run with killWarning yields a ::warning:: line naming the file", async () => {
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((s: unknown) => void lines.push(String(s)));
    try {
      await timeChangedFiles(["src/a.test.ts"], new Set(), async () => ({ seconds: 1, code: 0, output: "", timedOut: false, killWarning: "group kill failed" }));
    } finally {
      spy.mockRestore();
    }
    expect(lines).toContain("::warning::src/a.test.ts: group kill failed");
  });
});

describe("refresh prints a kill warning", () => {
  test("a run with killWarning yields a ::warning:: line naming the file", async () => {
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((s: unknown) => void lines.push(String(s)));
    let runs: Awaited<ReturnType<typeof timeRefreshFiles>> = [];
    try {
      runs = await timeRefreshFiles(["src/a.test.ts"], async () => ({ seconds: 1, code: 0, output: "", timedOut: false, killWarning: "group kill failed" }));
    } finally {
      spy.mockRestore();
    }
    expect(lines).toContain("::warning::src/a.test.ts: group kill failed");
    expect(runs.map((r) => r.file)).toEqual(["src/a.test.ts"]);
  });
});

describe("timeAlone's default argv", () => {
  test("without argv it runs aloneArgv: only the named file, not its .tsx twin", async () => {
    const dir = testTempDirSync(path.join(tmpdir(), "time-alone-argv-"));
    for (const f of ["src/a/x.test.ts", "src/a/x.test.tsx"]) {
      mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
      writeFileSync(path.join(dir, f), 'import { test } from "bun:test";\ntest("t", () => {});\n');
    }
    const r = await timeAlone("src/a/x.test.ts", { cwd: dir, timeoutMs: 15_000 });
    expect(r.code).toBe(0);
    expect(r.output).toContain("Ran 1 test across 1 file.");
  }, 20_000);
});

describe("aloneArgv", () => {
  test("bun runs only the named file, not a .tsx twin or a deeper path that ends the same", () => {
    const dir = testTempDirSync(path.join(tmpdir(), "alone-argv-"));
    for (const f of ["src/a/x.test.ts", "src/a/x.test.tsx", "sub/src/a/x.test.ts"]) {
      mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
      writeFileSync(path.join(dir, f), 'import { test } from "bun:test";\ntest("t", () => {});\n');
    }
    const report = path.join(dir, "report.xml");
    Bun.spawnSync([...aloneArgv("src/a/x.test.ts"), "--reporter=junit", `--reporter-outfile=${report}`], { cwd: dir, stdout: "ignore", stderr: "ignore" });
    expect([...new Set([...readFileSync(report, "utf8").matchAll(/ file="([^"]+)"/g)].map((m) => m[1]))]).toEqual(["src/a/x.test.ts"]);
  }, 20_000);
});

describe("refreshTimings", () => {
  test("a failed or timed-out file gets no timing entry and is reported", () => {
    const r = refreshTimings([
      { file: "ok.test.ts", run: { seconds: 1.23, code: 0, output: "", timedOut: false } },
      { file: "fail.test.ts", run: { seconds: 2, code: 1, output: "", timedOut: false } },
      { file: "slow.test.ts", run: { seconds: 300, code: 137, output: "", timedOut: true } },
    ]);
    expect(r.seconds).toEqual({ "ok.test.ts": 1.2 });
    expect(r.failed).toEqual(["fail.test.ts"]);
    expect(r.timedOut).toEqual(["slow.test.ts"]);
  });
});
