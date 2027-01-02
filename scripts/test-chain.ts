/**
 * The test chain, worked out when it runs, and CI's three unit shards over it.
 *
 *   bun scripts/test-chain.ts run [--group unit|db|handlers]
 *                                                    run the links one after another, stop at the first that fails
 *   bun scripts/test-chain.ts run --shard <i>/<n>    run the links of shard i, one junit file per link
 *   bun scripts/test-chain.ts check [--junit <dir>] [--result <r>]… [--shard <i>/<n>]
 *                                                    the fan-in: every file ran once, mock and own-process files alone, no crash
 *   bun scripts/test-chain.ts changed <base-ref>     time the test files this branch adds or changes, alone (10 s bar)
 *   bun scripts/test-chain.ts refresh                time every chain file alone, write scripts/unit-timings.json
 *   bun scripts/test-chain.ts rebalance              regroup the groups and the unlisted files onto the shards by scripts/unit-timings.json
 *
 * package.json's `test`, `test:unit`, `test:db` and `test:handlers` are the constants
 * in `RUN_SCRIPTS`; the links stand in no file, so two branches that each add a test
 * file do not conflict. `scripts/test-par.ts` (`bun run test:par`) runs every link
 * locally, several at a time.
 *
 * The chain is built from six inputs: the files bun discovers without those git
 * ignores (`gitIgnored`), the `mock.module` scan
 * (each such file is a link of its own, see CLAUDE.md, Testing) and the own-process
 * scan (`ownProcessFiles`: happy-dom globals or boot module state, a link each the
 * same way), `PINNED` (whole
 * links kept for other reasons), the groups in `scripts/unit-shards.json` and
 * `EXCLUDED`. A group keeps its directory arguments, so a new test file under one
 * joins it with no edit; a directory is written out file by file only when its name
 * would also run a file that the link must not: one of another link, an excluded one or
 * one that git ignores. A file that none of them names runs as a link of its own, so a new
 * test file never needs an edit here; `rebalance` moves such files into the groups, except
 * those that open the test database. A name whose file is gone is a warning, in
 * `EXCLUDED` an error, and `rebalance` waits while `PINNED` holds one.
 *
 * bun reads a bare argument as a part of the file path, and EVERY argument as an exact
 * path, run in argument order, as soon as one starts with `./` (1.3.10). So only a link
 * with one argument has a `./`, and a file whose path is part of another test file's
 * (`twin`) never stands beside other arguments. `test` stays the serial list of exactly the processes CI runs, so
 * `bun run test` runs CI's file sets one after another and `mock-isolation.test.ts`
 * guards the partition CI really runs. `rebalance` moves files between the groups. By
 * hand a name only leaves a group, when its file is gone or gets a pin: bun's file order
 * depends on the set of files in a process (`mock-isolation.test.ts`).
 *
 * The table places the links it names on a shard; any other link goes to the
 * least-loaded one (`placeLinks`), worked out from the checkout alone, so every
 * runner and the fan-in agree. What only a wrong edit or merge of the table can give is
 * refused first (`storedTableProblems`).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { BUN_TEST_FILE, MOCK_MODULE_CALL, bunTestLinks, discoverTestFiles, expandLink, isPlaywrightSpec, ownProcessFiles } from "../src/test/mock-isolation.ts";

const ROOT = path.join(import.meta.dir, "..");
const SHARDS_PATH = path.join(ROOT, "scripts", "unit-shards.json");
const TIMINGS_PATH = path.join(ROOT, "scripts", "unit-timings.json");
const ALLOWLIST_PATH = path.join(ROOT, "scripts", "unit-slow-allowlist.txt");
const DEFAULT_JUNIT_DIR = "junit";

export const SHARD_TOTAL = 3;
/** The changed-file step's bar, and the margin within which a file is timed a second time. */
export const SLOW_FILE_SECONDS = 10;
export const RETIME_MARGIN_SECONDS = 2;
/** The fan-in warns when files missing from the timing table took more than this, by summed testcase time. */
export const UNTIMED_WARN_SECONDS = 60;
/** `refresh` and `changed` kill a file that runs longer than this. */
const ALONE_TIMEOUT_MS = 300_000;

const RUN = "bun --no-env-file scripts/test-chain.ts run";

/**
 * The scripts that run the chain, word for word as package.json must hold them. No env
 * file: each `bun test` loads its own, and a value the runner passed on would win over it.
 */
export const RUN_SCRIPTS = {
  test: RUN,
  "test:unit": `${RUN} --group unit`,
  "test:db": `${RUN} --group db`,
  "test:handlers": `${RUN} --group handlers`,
} as const;

export const CHAIN_GROUPS = ["unit", "db", "handlers"] as const;
export type ChainGroup = (typeof CHAIN_GROUPS)[number];

export interface PinnedLink {
  /** The link's key in `unit-shards.json`; defaults to its arguments joined by a space. */
  name?: string;
  args: string[];
  reason: string;
}

const DB_CHAIN = "opens the test database through `setupTestDb`";
const HANDLERS_CHAIN = "own link before A2; no other reason recorded";

/**
 * Links that are separate processes for reasons other than one `mock.module` file. Seeded
 * from the hand-written chain. A new file needs no entry to run alone (kind `unlisted`);
 * an entry keeps `rebalance` from moving it into a group.
 */
export const PINNED: readonly PinnedLink[] = [
  { args: ["src/ai/connectors/openai-compat-request.test.ts"], reason: "rewrites `process.env.OPENAI_API_KEY`" },
  { args: ["src/ai/connectors/copilot-sdk.test.ts"], reason: "own link before A2; no other reason recorded" },
  { args: ["src/db/"], reason: "the DB suite: truncates the test database's tables" },
  { args: ["db/provision.test.ts"], reason: "creates databases and roles as an admin (CLAUDE.md, Testing)" },
  { args: ["src/dashboard/routes/summaries-transcript-check-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/summary-save-delete-race-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/wiki-answers-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/usage-routes-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/wiki-answers-export-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/wiki-decision-inbox-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/wiki-decision-close-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/wiki-step-done-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/wiki-gardener-drift-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/wiki-gardener-factcheck-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/wiki-discuss-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/wiki-discuss-apply-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/research-chat-wiki-thread-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/day-routes-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/routes/watchers-next-run-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/chat/wiki-thread-read-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/dashboard/self-check.test.ts"], reason: "stubs `fetch`, caches a fake Google token and rewrites `process.env.OPENAI_API_KEY`; reads the test database" },
  { args: ["src/dashboard/self-check-stop.test.ts"], reason: "stubs `fetch`, caches a fake Google token and rewrites `process.env.PATH`; counts the test process's children" },
  { args: ["src/chat/default-thread-db.test.ts"], reason: DB_CHAIN },
  { args: ["src/watchers/digest-sender.test.ts"], reason: DB_CHAIN },
  { args: ["src/watchers/digest-sender-stories.test.ts"], reason: DB_CHAIN },
  { args: ["src/watchers/best-save.test.ts"], reason: DB_CHAIN },
  { args: ["src/bot/handler.test.ts"], reason: HANDLERS_CHAIN },
  { args: ["src/bot/middleware.test.ts"], reason: HANDLERS_CHAIN },
  {
    name: "watchers",
    args: [
      "src/watchers/consolidation-gardener.test.ts",
      "src/watchers/run-health.test.ts",
      "src/watchers/runner.test.ts",
      "src/watchers/source-health.test.ts",
      "src/watchers/wiki-committer.test.ts",
      "src/watchers/wiki-drafting.test.ts",
      "src/watchers/wiki-gardener.test.ts",
      "src/watchers/wiki-linter.test.ts",
      "src/watchers/x-amplification.test.ts",
    ],
    reason: "`src/watchers/` without its mock files, one process since before A2",
  },
  { args: ["src/goals/detector.test.ts"], reason: HANDLERS_CHAIN },
  { args: ["src/observability/agent-status.test.ts"], reason: "own link before A2; no other reason recorded" },
  { args: ["src/dashboard/views/components/"], reason: "the components directory, one process since before A2" },
  {
    name: "views-pages",
    args: [
      "src/dashboard/views/models-page.test.ts",
      "src/dashboard/views/summaries-page.test.ts",
      "src/dashboard/views/research-page.test.ts",
    ],
    reason: "the page renderers, one process since before A2",
  },
  { args: ["src/tracing/agent-run-trace.test.ts"], reason: "own link before A2; no other reason recorded" },
  { args: ["src/chat/routes-owner-guard.test.ts"], reason: "bun panicked at teardown when it shared a process (file header)" },
  { args: ["src/ai/tool-surface-fence.test.ts"], reason: "rewrites `process.env` for the subprocesses it spawns (file header)" },
  { args: ["src/scheduler/haiku-fence.test.ts"], reason: "rewrites `process.env` for the subprocesses it spawns (file header)" },
  { args: ["src/hivemind/"], reason: "`test:hivemind`: most files open the test database" },
  {
    args: ["src/vimeo/captions.test.ts"],
    reason: "loaded before src/format/system-map.test.ts in one process, it makes that file's 240-map property test take 5 s instead of 1.1 s and time out (bisected 2026-11-07, A2)",
  },
];

/** Test files no chain link runs. */
export const EXCLUDED: readonly { file: string; reason: string }[] = [
  { file: "src/chat/integration.test.ts", reason: "sends real messages through a bot on 3010 (`test:integration`)" },
  { file: "scripts/wiki-export-html.browser.test.ts", reason: "launches headless Chromium through Playwright; run it by hand" },
];

/**
 * Files the fan-in accepts with no `<testsuite>` in any junit file: a file that
 * registers no tests writes none. Empty: an entry needs the junit run that shows it.
 */
export const NO_TESTS_EXEMPT: readonly string[] = [];

export interface ShardTable {
  /** Each group is one `bun test` link. */
  groups: Record<string, string[]>;
  /** Which shard runs each link, by key: `shards[i - 1]` is shard i. A link it does not name is placed by `placeLinks`. */
  shards: string[][];
}

export interface ChainLink {
  key: string;
  args: string[];
  /** `twin`: alone because its path is part of another test file's. `unlisted`: nothing names it. */
  kind: "group" | "pinned" | "mock" | "own" | "twin" | "unlisted";
}

export interface Tree {
  allTestFiles: readonly string[];
  /** Test files on disk that git ignores: in no link, but `bun test <dir>/` would run them. */
  ignoredFiles?: readonly string[];
  mockFiles: readonly string[];
  /** Files `ownProcessFiles` selects: alone like a mock file, for another reason. */
  ownProcessFiles?: readonly string[];
  /** Files `dbTestFiles` selects: they open the test database. */
  dbFiles?: readonly string[];
}

export interface GenerateOptions {
  pinned?: readonly PinnedLink[];
  excluded?: readonly string[];
}

export interface Generated {
  links: ChainLink[];
  /** Non-empty when the inputs conflict. */
  problems: string[];
  /** Names in the table's groups that stand for no file the group can run. */
  unused: string[];
  /** Names in `PINNED` with no test file. */
  gonePins: string[];
  /** Groups and pins that have no link only because each of their files is a `twin`. */
  allTwins: string[];
}

export function linkKey(p: PinnedLink): string {
  return p.name ?? p.args.join(" ");
}

/** The line about the paths in `EXCLUDED` or `PINNED` that are gone; none when there are none. Only the author knows which of the two ways out is right. */
function goneLine(list: "EXCLUDED" | "PINNED", gone: readonly string[], so: string): string[] {
  if (gone.length === 0) return [];
  return [`\`${list}\` in scripts/test-chain.ts names ${gone.length} path(s) with no test file (one that git ignores does not count). If the file or folder was renamed or moved, give the entry its new path; if it was deleted, take the path out. ${so}: ${gone.join(", ")}`];
}

/**
 * The chain's links from the tree and the table: groups first in table order,
 * then every other link by key. A file that no input names is a link of its own.
 */
export function generate(tree: Tree, table: ShardTable, opts: GenerateOptions = {}): Generated {
  const excluded = excludedFiles(tree, opts.excluded);
  const all = tree.allTestFiles.filter((f) => !excluded.has(f));
  // bun sees the ignored and the excluded files too.
  const disk = [...tree.allTestFiles, ...(tree.ignoredFiles ?? [])];
  const mock = new Set(tree.mockFiles);
  const own = new Set(tree.ownProcessFiles ?? []);
  const shareable = new Set(all.filter((f) => !mock.has(f) && !own.has(f)));
  const isTwin = (f: string) => disk.some((other) => other !== f && other.includes(f));
  const exact = (f: string) => (isTwin(f) ? `./${f}` : f);

  const problems = goneLine("EXCLUDED", [...excluded].filter((f) => !tree.allTestFiles.includes(f)), "Nothing runs until then, because the chain would start a renamed one");
  const owner = new Map<string, string>();
  const claim = (f: string, key: string) => {
    const prev = owner.get(f);
    if (prev !== undefined) problems.push(`${f} is in two links: ${prev} and ${key}; take its name out of one of them`);
    else owner.set(f, key);
  };
  const groups: ChainLink[] = [];
  const others: ChainLink[] = [];

  const unused: string[] = [];
  const allTwins: string[] = [];
  /** The link of a pin or a group, without the files `taken` by others; a twin gets a link of its own. */
  const addNamed = (key: string, names: readonly string[], kind: "pinned" | "group", taken: ReadonlySet<string>) => {
    let args: string[] = [];
    for (const name of names) {
      const isDir = name.endsWith("/");
      const files = isDir ? [...shareable].filter((f) => f.startsWith(name) && !taken.has(f)) : shareable.has(name) ? [name] : [];
      if (kind === "group" && files.length === 0) unused.push(name);
      for (const f of files) claim(f, key);
      args.push(...(isDir && files.length > 0 && disk.filter((f) => f.includes(name)).length === files.length ? [name] : files));
    }
    if (kind === "group" || args.length > 1) {
      const twins = args.filter((a) => !a.endsWith("/") && isTwin(a));
      args = args.filter((a) => !twins.includes(a));
      if (args.length === 0 && twins.length > 0) allTwins.push(key);
      for (const f of twins) {
        owner.set(f, f);
        others.push({ key: f, args: [`./${f}`], kind: "twin" });
      }
    } else {
      args = args.map((a) => (a.endsWith("/") ? a : exact(a)));
    }
    if (args.length > 0) (kind === "group" ? groups : others).push({ key, args, kind });
  };

  const pins = opts.pinned ?? PINNED;
  const gonePins = pins.flatMap((p) => p.args).filter((a) => !tree.allTestFiles.some((f) => (a.endsWith("/") ? f.startsWith(a) : f === a)));
  // A file that a pin names is not in the link of a pinned directory over it.
  const pinnedNames = new Set(pins.flatMap((p) => p.args));
  for (const p of pins) addNamed(linkKey(p), p.args, "pinned", pinnedNames);
  for (const f of all) {
    if (shareable.has(f)) continue;
    claim(f, f);
    others.push({ key: f, args: [exact(f)], kind: mock.has(f) ? "mock" : "own" });
  }
  // A file outside the groups is decided before any group expands a directory.
  const elsewhere = new Set(owner.keys());
  for (const [name, args] of Object.entries(table.groups)) addNamed(name, args, "group", elsewhere);
  for (const f of all) {
    if (owner.has(f)) continue;
    claim(f, f);
    others.push({ key: f, args: [`./${f}`], kind: isTwin(f) ? "twin" : "unlisted" });
  }

  others.sort((a, b) => a.key.localeCompare(b.key));
  return { links: [...groups, ...others], problems, unused, gonePins, allTwins };
}

/**
 * The one `test:*` script that runs a link: `db` when a file of it opens the test
 * database, `handlers` when it needs a process of its own, `unit` for the rest. The
 * shard groups are `unit` although a few of their files open the database: one link
 * cannot be split over two scripts.
 */
export function chainGroup(link: ChainLink, tree: Tree): ChainGroup {
  if (link.kind === "group") return "unit";
  const db = new Set(tree.dbFiles ?? []);
  if (expandLink(link.args, tree.allTestFiles).some((f) => db.has(f))) return "db";
  return link.kind === "unlisted" || link.kind === "twin" ? "unit" : "handlers";
}

const TEST_DB_MODULES = ["src/test/setup-db.ts", "src/test/test-db-url.ts"];
const RELATIVE_IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

/** The test files that import the test database's modules, directly or through a helper. `resolve` turns an imported folder into its index file. */
export function dbTestFiles(testFiles: readonly string[], readSource: (file: string) => string, resolve: (file: string) => string = (f) => f): string[] {
  const importsOf = new Map<string, string[]>();
  const imports = (f: string): string[] => {
    let hit = importsOf.get(f);
    if (!hit) {
      hit = [...readSource(f).matchAll(RELATIVE_IMPORT)].map((m) => resolve(path.posix.join(path.posix.dirname(f), m[1]!)));
      importsOf.set(f, hit);
    }
    return hit;
  };
  return testFiles.filter((file) => {
    const seen = new Set([file]);
    for (const f of seen) for (const to of imports(f)) seen.add(to);
    return TEST_DB_MODULES.some((m) => seen.has(m));
  });
}

/** `EXCLUDED` (or a fixture's list) plus Playwright's specs, which bun would discover but must never run. */
function excludedFiles(tree: Tree, explicit?: readonly string[]): Set<string> {
  return new Set([...(explicit ?? EXCLUDED.map((e) => e.file)), ...tree.allTestFiles.filter(isPlaywrightSpec)]);
}

export function chainScript(links: readonly ChainLink[]): string {
  return links.map((l) => `bun test ${l.args.join(" ")}`).join(" && ");
}

/** The file a link's junit report is written to, another one for each key (`a/b` and `a_b`). */
export function junitName(key: string): string {
  return `${encodeURIComponent(key)}.xml`;
}

const TABLE = "scripts/unit-shards.json";

const pinsGone = ({ gonePins }: Generated) => goneLine("PINNED", gonePins, "Until then a renamed one may share a process, and `rebalance` waits");

/**
 * What is wrong with the table as stored, read before `placeLinks` mends it. An error is
 * what would make the run wrong and only an edit by hand can cause. A name that stands for
 * nothing is a warning, and so is a file that has a time in `timings` but is named nowhere.
 */
export function storedTableProblems(generated: Generated, table: ShardTable, timings: Record<string, number>, total = SHARD_TOTAL): { problems: string[]; warnings: string[] } {
  const { links, unused, allTwins } = generated;
  const problems: string[] = [];
  const warnings: string[] = [];
  const mend = "undo the edit, or run `rebalance`";
  if (table.shards.length !== total) problems.push(`${TABLE} has ${table.shards.length} shards, not ${total}: ${mend}`);
  // An emptied group counts as gone. One whose files are all gone from disk does not: deleting files is no error.
  const groups = new Set(Object.keys(table.groups).filter((g) => table.groups[g]!.length > 0));
  const known = new Set([...links.map((l) => l.key), ...allTwins]);
  const shardsOf = new Map<string, number[]>();
  table.shards.forEach((keys, i) => {
    for (const k of keys) shardsOf.set(k, [...(shardsOf.get(k) ?? []), i + 1]);
    if (!keys.some((k) => groups.has(k))) problems.push(`shard ${i + 1} in ${TABLE} has no group: put the group back that was there, or run \`rebalance\` when its files are gone`);
  });
  for (const g of groups) if (known.has(g) && !shardsOf.has(g)) problems.push(`group ${g} is on no shard in ${TABLE}: ${mend}`);
  for (const [k, on] of shardsOf) if (known.has(k) && on.length > 1) problems.push(`${TABLE} names ${k} ${on.length} times (shards ${on.join(", ")}): ${mend}`);

  const left = [...new Set([...unused, ...[...shardsOf.keys()].filter((k) => !known.has(k))])];
  if (left.length > 0) warnings.push(`${TABLE} holds ${left.length} leftover name(s): the file or folder is gone, ignored by git or excluded, or it runs alone or in a group now. Every test file still runs. Delete or correct the names by hand, or run \`rebalance\`, which also moves many other files between the groups: ${left.join(", ")}`);
  warnings.push(...pinsGone(generated));
  const lost = links.filter((l) => l.kind === "unlisted" && !shardsOf.has(l.key) && typeof timings[l.key] === "number").map((l) => l.key);
  if (lost.length > 0) warnings.push(`${lost.length} test file(s) timed in scripts/unit-timings.json are named nowhere in ${TABLE} and run one process each; if it did not lose them by mistake, \`rebalance\` gives them a group, or a place on a shard when they open the test database: ${lost.join(", ")}`);
  return { problems, warnings };
}

/** Every link on exactly one shard, and the table names only links of the chain. Read after `placeLinks`; `storedTableProblems` reads the table before it. */
export function tableProblems(links: readonly ChainLink[], table: ShardTable, total = SHARD_TOTAL): string[] {
  const problems: string[] = [];
  if (table.shards.length !== total) problems.push(`the table has ${table.shards.length} shards, not ${total}`);
  const seen = new Map<string, number[]>();
  table.shards.forEach((keys, i) => {
    for (const k of keys) seen.set(k, [...(seen.get(k) ?? []), i + 1]);
  });
  const keys = new Set(links.map((l) => l.key));
  for (const l of links) {
    const on = seen.get(l.key) ?? [];
    if (on.length === 0) problems.push(`link ${l.key} is on no shard`);
    else if (on.length > 1) problems.push(`link ${l.key} is assigned ${on.length} times (shards ${on.join(", ")})`);
  }
  for (const k of seen.keys()) if (!keys.has(k)) problems.push(`the table names ${k}, which is not a link of the chain`);
  return problems;
}

export function shardLinks(links: readonly ChainLink[], table: ShardTable, index: number): ChainLink[] {
  const mine = new Set(table.shards[index - 1] ?? []);
  return links.filter((l) => mine.has(l.key));
}

/**
 * The table with every link on a shard: keys that are no longer links are dropped
 * and each link it does not name goes to the shard with the least time by
 * `timings`. Groups and the placement of the named links are left alone.
 */
export function placeLinks(links: readonly ChainLink[], table: ShardTable, tree: Tree, timings: Record<string, number>, total = SHARD_TOTAL): ShardTable {
  const keys = new Set(links.map((l) => l.key));
  const shards = Array.from({ length: total }, (_, i) => (table.shards[i] ?? []).filter((k) => keys.has(k)));
  const placed = new Set(shards.flat());
  const cost = linkCost(tree, timings);
  const load = shards.map((ks) => ks.reduce((a, k) => a + cost(links.find((l) => l.key === k)!), 0));
  for (const l of links) {
    if (placed.has(l.key)) continue;
    const i = load.indexOf(Math.min(...load));
    shards[i]!.push(l.key);
    load[i]! += cost(l);
  }
  return { groups: table.groups, shards };
}

function median(xs: number[]): number {
  if (xs.length === 0) return 1;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** A link's cost: the table seconds of its files, the median for a file the table lacks. */
export function linkCost(tree: Tree, timings: Record<string, number>): (l: { args: string[] }) => number {
  const fallback = median(Object.values(timings));
  return (l) => expandLink(l.args, tree.allTestFiles).reduce((a, f) => a + (timings[f] ?? fallback), 0);
}

/**
 * Regroup the group arguments onto `total` shards by measured time: every group
 * argument (a directory stays whole) that still stands for something, every unlisted
 * file that opens no database and every other link is packed longest first onto the
 * least-loaded shard, and the arguments and files that land on shard k become group `unit-k`.
 */
export function rebalance(tree: Tree, table: ShardTable, timings: Record<string, number>, opts: GenerateOptions = {}, total = SHARD_TOTAL): { table: ShardTable; loads: number[] } {
  const { links, unused } = generate(tree, table, opts);
  const db = new Set(tree.dbFiles ?? []);
  const joins = (l: ChainLink) => l.kind === "unlisted" && !db.has(l.key);
  const groupFiles = new Set(links.filter((l) => l.kind === "group" || joins(l)).flatMap((l) => expandLink(l.args, tree.allTestFiles)));
  const fallback = median(Object.values(timings));
  const out = new Set([...unused, ...links.filter((l) => l.kind === "twin").map((l) => l.key)]);
  const units = [...new Set([...Object.values(table.groups).flat(), ...links.filter(joins).map((l) => l.key)])].filter((u) => !out.has(u));
  type Item = { key: string; cost: number; unit: boolean };
  const items: Item[] = [
    ...units.map((u) => ({
      key: u,
      unit: true,
      cost: expandLink([u], tree.allTestFiles)
        .filter((f) => groupFiles.has(f))
        .reduce((a, f) => a + (timings[f] ?? fallback), 0),
    })),
    ...links.filter((l) => l.kind !== "group" && !joins(l)).map((l) => ({ key: l.key, unit: false, cost: linkCost(tree, timings)(l) })),
  ];
  items.sort((a, b) => b.cost - a.cost || a.key.localeCompare(b.key));
  const loads = Array.from({ length: total }, () => 0);
  const unitsOn: string[][] = Array.from({ length: total }, () => []);
  const linksOn: string[][] = Array.from({ length: total }, () => []);
  for (const it of items) {
    const i = loads.indexOf(Math.min(...loads));
    loads[i]! += it.cost;
    (it.unit ? unitsOn : linksOn)[i]!.push(it.key);
  }
  const groups: Record<string, string[]> = {};
  const shards: string[][] = [];
  for (let i = 0; i < total; i++) {
    const mine = units.filter((u) => unitsOn[i]!.includes(u));
    const s: string[] = [];
    if (mine.length > 0) {
      groups[`unit-${i + 1}`] = mine;
      s.push(`unit-${i + 1}`);
    }
    shards.push([...s, ...linksOn[i]!.sort()]);
  }
  return { table: { groups, shards }, loads };
}

// --- junit ---

export interface JunitFile {
  file: string;
  /** Summed testcase seconds: test bodies and beforeEach, not module load or beforeAll. */
  testcaseSeconds: number;
}

function xmlAttr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  if (!m) return undefined;
  return m[1]!.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** The file-level `<testsuite>`s of one bun junit report: the direct children of `<testsuites>`. */
export function parseJunit(xml: string): JunitFile[] {
  const out: JunitFile[] = [];
  let depth = 0;
  let cur: JunitFile | null = null;
  for (const m of xml.matchAll(/<(\/?)(testsuite|testcase)\b[^>]*?(\/?)>/g)) {
    const [tag, close, name, selfClose] = m;
    if (name === "testsuite") {
      if (close) {
        depth--;
        if (depth === 0) cur = null;
        continue;
      }
      if (depth === 0) {
        cur = { file: xmlAttr(tag, "name") ?? "", testcaseSeconds: 0 };
        out.push(cur);
      }
      if (!selfClose) depth++;
      else if (depth === 0) cur = null;
    } else if (!close && cur) {
      cur.testcaseSeconds += Number(xmlAttr(tag, "time") ?? 0) || 0;
    }
  }
  return out;
}

export interface CheckInput {
  links: readonly ChainLink[];
  table: ShardTable;
  tree: Tree;
  /** Junit file name → its contents; a name that is absent was never written. */
  junit: ReadonlyMap<string, string>;
  /** The shards whose links are checked: all of them in the fan-in, one for a local run. */
  shards: readonly number[];
  /** Each matrix result the fan-in was given (`needs.<job>.result`); anything but `success` fails. */
  results: readonly string[];
  timings: Record<string, number>;
  exempt?: readonly string[];
  excluded?: readonly string[];
  total?: number;
}

export interface CheckResult {
  problems: string[];
  warnings: string[];
  ran: number;
}

/** The fan-in's gate over the shards' junit files. */
export function check(input: CheckInput): CheckResult {
  const { links, table, tree, junit, timings } = input;
  const exempt = new Set(input.exempt ?? NO_TESTS_EXEMPT);
  const excluded = excludedFiles(tree, input.excluded);
  const mock = new Set(tree.mockFiles);
  const own = new Set(tree.ownProcessFiles ?? []);
  const linked = new Set(links.flatMap((l) => expandLink(l.args, tree.allTestFiles)));
  const problems: string[] = [...tableProblems(links, table, input.total ?? SHARD_TOTAL), ...tree.allTestFiles.filter((f) => !excluded.has(f) && !linked.has(f)).map((f) => `${f} is in no link`)];
  const warnings: string[] = [];
  for (const r of input.results) if (r !== "success") problems.push(`a unit shard finished ${r || "(no result)"}`);

  const expectedBy = new Map<string, string>();
  const crashed = new Set<string>();
  const ranIn = new Map<string, string[]>();
  const testcaseSeconds = new Map<string, number>();
  for (const shard of input.shards) {
    for (const l of shardLinks(links, table, shard)) {
      const files = expandLink(l.args, tree.allTestFiles).filter((f) => !excluded.has(f));
      for (const f of files) expectedBy.set(f, l.key);
      const xml = junit.get(junitName(l.key));
      if (xml === undefined) {
        problems.push(`crash: link ${l.key} on shard ${shard} exited without writing ${junitName(l.key)} (a process.exit or a crash), so its ${files.length} file(s) are unaccounted for`);
        for (const f of files) crashed.add(f);
        continue;
      }
      const suites = parseJunit(xml);
      for (const s of suites) {
        ranIn.set(s.file, [...(ranIn.get(s.file) ?? []), l.key]);
        testcaseSeconds.set(s.file, (testcaseSeconds.get(s.file) ?? 0) + s.testcaseSeconds);
        if ((mock.has(s.file) || own.has(s.file)) && suites.length > 1) {
          const why = mock.has(s.file) ? "calls mock.module" : "needs a process of its own (ownProcessFiles)";
          problems.push(`${s.file} ${why} and shared its process with ${suites.length - 1} other file(s) (link ${l.key})`);
        }
      }
    }
  }

  let ran = 0;
  for (const [f, key] of [...expectedBy].sort(([a], [b]) => a.localeCompare(b))) {
    const runs = ranIn.get(f) ?? [];
    if (runs.length === 1) ran++;
    if (exempt.has(f)) {
      if (runs.length > 0) problems.push(`${f} is in NO_TESTS_EXEMPT but ran: drop it from the list`);
      continue;
    }
    if (runs.length === 0 && !crashed.has(f)) problems.push(`never ran: ${f} (link ${key})`);
    if (runs.length > 1) problems.push(`ran ${runs.length} times: ${f} (links ${runs.join(", ")})`);
  }
  for (const f of ranIn.keys()) if (!expectedBy.has(f)) problems.push(`ran, but no checked link runs it: ${f}`);

  const untimed = [...testcaseSeconds].filter(([f]) => typeof timings[f] !== "number");
  const untimedTotal = untimed.reduce((a, [, s]) => a + s, 0);
  if (untimedTotal > UNTIMED_WARN_SECONDS) {
    const list = untimed.sort(([, a], [, b]) => b - a).map(([f, s]) => `${f} ${s.toFixed(1)} s`).join(", ");
    warnings.push(`files missing from scripts/unit-timings.json took ${untimedTotal.toFixed(0)} s by testcase time: ${list}. Refresh the table (the unit-timings job) and rebalance in a PR of its own.`);
  }
  return { problems, warnings, ran };
}

// --- the changed-file step ---

/** The test files a diff adds or changes that the chain runs. */
export function changedTestFiles(diffNames: string, chainFiles: ReadonlySet<string>): string[] {
  return diffNames
    .split("\n")
    .map((l) => l.trim())
    .filter((f) => BUN_TEST_FILE.test(f) && !isPlaywrightSpec(f) && chainFiles.has(f))
    .sort();
}

/** `path  # reason` lines; a line with no reason is an error. */
export function parseAllowlist(text: string): { files: Set<string>; problems: string[] } {
  const files = new Set<string>();
  const problems: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [file, ...reason] = line.split("#");
    if (reason.join("#").trim() === "") problems.push(`allowlist entry without a reason: ${line}`);
    files.add(file!.trim());
  }
  return { files, problems };
}

/** Over the bar fails, unless a second timing within the margin comes in under it. */
export function needsRetime(seconds: number): boolean {
  return seconds > SLOW_FILE_SECONDS && seconds <= SLOW_FILE_SECONDS + RETIME_MARGIN_SECONDS;
}

// --- I/O ---

/** What `stat` says of a path that names no file; an import path found in a comment or a fixture can be any text. */
const NO_SUCH_FILE = new Set(["ENOENT", "ENOTDIR", "ENAMETOOLONG", "ELOOP"]);

/**
 * Reads the sources under `root` for the scans. A path that is no file in the repo (an
 * extensionless or quoted specifier, a folder, a broken link) reads as nothing; a file
 * that is there and cannot be read is an error that names it.
 */
function sourceReader(root: string): { read: (file: string) => string; resolve: (file: string) => string } {
  const sources = new Map<string, string>();
  const guard = <T>(f: string, fn: () => T): T | undefined => {
    try {
      return fn();
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (NO_SUCH_FILE.has(err.code ?? "")) return undefined;
      throw new Error(`cannot read ${f}, a test file or one that a test file imports: ${err.message}`);
    }
  };
  const stat = (f: string) => (f.startsWith("../") || f.includes("\0") ? undefined : guard(f, () => statSync(path.join(root, f))));
  const read = (f: string): string => {
    let hit = sources.get(f);
    if (hit === undefined) {
      hit = (stat(f)?.isFile() && guard(f, () => readFileSync(path.join(root, f), "utf8"))) || "";
      sources.set(f, hit);
    }
    return hit;
  };
  const resolve = (f: string): string => (stat(f)?.isDirectory() ? ["index.ts", "index.tsx"].map((i) => path.posix.join(f, i)).find((i) => stat(i)?.isFile()) : undefined) ?? f;
  return { read, resolve };
}

/**
 * The files of `files` that git ignores, from one git call; a tracked file is never one.
 * None where `root` is no checkout of its own (an export). In a checkout a git that gives
 * no answer is an error: the list would hold other files than every other checkout's.
 */
export function gitIgnored(root: string, files: readonly string[]): string[] {
  if (files.length === 0 || !existsSync(path.join(root, ".git"))) return [];
  // A git hook sets these, and they can point at another repository than `root`.
  const { GIT_DIR: _d, GIT_WORK_TREE: _w, GIT_INDEX_FILE: _i, ...env } = process.env;
  let why: string;
  try {
    const r = Bun.spawnSync(["git", "check-ignore", "-z", "--stdin"], { cwd: root, env, stdin: Buffer.from(files.join("\0") + "\0"), stdout: "pipe", stderr: "pipe" });
    // 0: some are ignored, 1: none is.
    if (r.exitCode === 0 || r.exitCode === 1) return r.stdout.toString().split("\0").filter(Boolean);
    why = `exit ${r.exitCode}: ${r.stderr.toString().trim()}`;
  } catch (e) {
    why = (e as Error).message;
  }
  throw new Error(`could not ask git which test files it ignores (git check-ignore, ${why}). They are no part of the chain, so it does not run without the answer: make \`git status\` work in ${root}`);
}

/** The line that says what `gitIgnored` left out; undefined when nothing was. */
export function ignoredNote(tree: Tree): string | undefined {
  const files = tree.ignoredFiles ?? [];
  return files.length === 0 ? undefined : `left out ${files.length} test file(s) that git ignores; the first is ${files[0]}`;
}

/** The tree as on disk: every test file git does not ignore, and what the three scans select. `root` is for tests. */
export function readTree(root = ROOT): Tree {
  const disk = discoverTestFiles(root);
  const ignored = new Set(gitIgnored(root, disk));
  const all = disk.filter((f) => !ignored.has(f));
  const { read, resolve } = sourceReader(root);
  return {
    allTestFiles: all,
    ignoredFiles: disk.filter((f) => ignored.has(f)),
    mockFiles: all.filter((f) => MOCK_MODULE_CALL.test(read(f))),
    ownProcessFiles: ownProcessFiles(all, read),
    dbFiles: dbTestFiles(all, read, resolve),
  };
}

/** A JSON file of the repo; a parse error names the file, as after a merge that left its conflict marks in. */
function readJson<T>(file: string): T {
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new Error(`${path.relative(ROOT, file)}: ${(e as Error).message}`);
  }
}

export function readTable(): ShardTable {
  return readJson<ShardTable>(SHARDS_PATH);
}

export function readTimings(): Record<string, number> {
  if (!existsSync(TIMINGS_PATH)) return {};
  return readJson<{ seconds: Record<string, number> }>(TIMINGS_PATH).seconds;
}

function packageScripts(): Record<string, string> {
  return readJson<{ scripts: Record<string, string> }>(path.join(ROOT, "package.json")).scripts;
}

/** What is wrong with the scripts that run the chain: each must be its `RUN_SCRIPTS` constant. */
export function scriptProblems(scripts: Record<string, string>): string[] {
  return Object.entries(RUN_SCRIPTS)
    .filter(([name, want]) => scripts[name] !== want)
    .map(([name, want]) => `package.json's \`${name}\` must be \`${want}\`: the links are worked out when it runs (scripts/test-chain.ts)`);
}

/** The links, refusing when package.json's scripts do not run them or the stored table is wrong, and the table with each link on a shard. */
export function loadChain(): { tree: Tree; table: ShardTable; links: ChainLink[]; warnings: string[] } {
  const tree = readTree();
  const stored = readTable();
  const timings = readTimings();
  const generated = generate(tree, stored);
  const { links } = generated;
  const ofTable = storedTableProblems(generated, stored, timings);
  const problems = [...generated.problems, ...ofTable.problems, ...scriptProblems(packageScripts())];
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return { tree, table: placeLinks(links, stored, tree, timings), links, warnings: ofTable.warnings };
}

/** package.json's scripts with the chain's four written out as the `bun test` links they run, for the readers of the `test*` chains. */
export function expandedScripts({ tree, links } = loadChain()): Record<string, string> {
  const of = (g: ChainGroup) => chainScript(links.filter((l) => chainGroup(l, tree) === g));
  return { ...packageScripts(), test: chainScript(links), "test:unit": of("unit"), "test:db": of("db"), "test:handlers": of("handlers") };
}

function parseShard(arg: string): { index: number; total: number } {
  const m = arg.match(/^(\d+)\/(\d+)$/);
  if (!m) throw new Error(`--shard takes <i>/<n>, got ${arg}`);
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (total !== SHARD_TOTAL) throw new Error(`the table has ${SHARD_TOTAL} shards, --shard says ${total}`);
  if (index < 1 || index > total) throw new Error(`shard ${index} is outside 1..${total}`);
  return { index, total };
}

/**
 * A command's `<flag> <value>` arguments. Refused, with what the command takes: any other
 * argument, a flag with no value, and one given twice unless it is in `many`.
 */
export function parseFlags(takes: string, argv: readonly string[], once: readonly string[], many: readonly string[] = []): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const refuse = (why: string): never => {
    throw new Error(`${takes}, got "${argv.join(" ")}": ${why}`);
  };
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]!;
    const value = argv[i + 1];
    if (!once.includes(name) && !many.includes(name)) refuse(`it does not take ${name || "an empty argument"}`);
    if (value === undefined || value.startsWith("--")) refuse(`${name} has no value`);
    if (out[name] && !many.includes(name)) refuse(`${name} is given twice`);
    (out[name] ??= []).push(value!);
  }
  return out;
}

export interface AloneRun {
  seconds: number;
  code: number;
  output: string;
  /** Killed at the timeout: its seconds are not a timing. */
  timedOut: boolean;
  /** Set when the group kill failed (except ESRCH after the child exited) or the child outlived the wait after the kill. */
  killWarning?: string;
}

export type KillFn = (pid: number, signal: NodeJS.Signals) => void;

/**
 * SIGKILL the child's process group. When that fails with any error (ESRCH
 * included) and the child still runs, the child itself is killed; an exited child's pid is never
 * touched, since it may already belong to another process. The returned warning
 * says what was and was not killed.
 */
export function killGroup(proc: { pid: number; exitCode: number | null; signalCode: NodeJS.Signals | number | null }, kill: KillFn = process.kill.bind(process)): string | undefined {
  const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? String(e);
  let groupCode: string;
  try {
    kill(-proc.pid, "SIGKILL");
    return undefined;
  } catch (e) {
    groupCode = codeOf(e);
  }
  const failed = `killing process group ${proc.pid} failed (${groupCode})`;
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return groupCode === "ESRCH" ? undefined : `${failed} after the child exited; grandchildren may still run`;
  }
  try {
    kill(proc.pid, "SIGKILL");
  } catch (e) {
    return `${failed} and killing the child failed (${codeOf(e)})`;
  }
  return `${failed}; killed only the child, grandchildren may still run`;
}

/** How long to wait for the child after the kill: no kill may have landed. */
const KILL_WAIT_MS = 5_000;

/** How long the pipes may stay open after the run ends: a grandchild that inherited them can hold them for good. */
const PIPE_GRACE_MS = 1_000;

async function drain(stream: ReadableStream<Uint8Array>, sink: string[]): Promise<void> {
  const dec = new TextDecoder();
  const reader = stream.getReader();
  for (let r = await reader.read(); !r.done; r = await reader.read()) sink.push(dec.decode(r.value, { stream: true }));
}

/** `./` makes the argument an exact path; a bare one is a substring filter that also hits `x.test.tsx` and `sub/x.test.ts`. */
export function aloneArgv(file: string): string[] {
  return ["bun", "test", `./${file}`];
}

/**
 * One file alone in its own `bun test` process, wall clock. The process gets its
 * own group and the whole group is killed when it ends, so neither a timeout nor a
 * leaked grandchild holding the pipes can keep this waiting. `argv`, `cwd`,
 * `timeoutMs`, `killWaitMs` and `kill` are for tests.
 */
export async function timeAlone(file: string, opts: { argv?: string[]; cwd?: string; timeoutMs?: number; killWaitMs?: number; kill?: KillFn } = {}): Promise<AloneRun> {
  const t0 = performance.now();
  const proc = Bun.spawn(opts.argv ?? aloneArgv(file), { cwd: opts.cwd ?? ROOT, stdout: "pipe", stderr: "pipe", detached: true });
  const out: string[] = [];
  const err: string[] = [];
  const pipes = Promise.all([drain(proc.stdout, out), drain(proc.stderr, err)]).catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ended = await Promise.race([
    proc.exited.then(() => "exited" as const),
    new Promise<"timeout">((resolve) => (timer = setTimeout(() => resolve("timeout"), opts.timeoutMs ?? ALONE_TIMEOUT_MS))),
  ]);
  clearTimeout(timer);
  const seconds = (performance.now() - t0) / 1000;
  let killWarning = killGroup(proc, opts.kill);
  let waitTimer: ReturnType<typeof setTimeout> | undefined;
  const exitedAfterKill = await Promise.race([
    proc.exited.then(() => true),
    new Promise<false>((resolve) => (waitTimer = setTimeout(() => resolve(false), opts.killWaitMs ?? KILL_WAIT_MS))),
  ]);
  clearTimeout(waitTimer);
  const code = exitedAfterKill ? await proc.exited : -1;
  if (!exitedAfterKill) killWarning = `${killWarning ?? `process ${proc.pid} was killed`}; it did not exit within ${(opts.killWaitMs ?? KILL_WAIT_MS) / 1000} s, stopped waiting`;
  await Promise.race([pipes, Bun.sleep(PIPE_GRACE_MS)]);
  return { seconds, code, output: `${out.join("")}${err.join("")}`, timedOut: ended === "timeout", ...(killWarning ? { killWarning } : {}) };
}

function tail(text: string, n = 40): string {
  return text.trimEnd().split("\n").slice(-n).join("\n");
}

/** One link as its own `bun test` process on this terminal; its exit code. */
async function runLink(args: readonly string[], flags: readonly string[] = [], cwd = ROOT): Promise<number> {
  return await Bun.spawn(["bun", "test", ...flags, ...args], { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
}

/** The links one after another; the first failing link's exit code, and nothing after it runs. `cwd` is for tests. */
export async function runSerial(links: readonly ChainLink[], cwd?: string): Promise<number> {
  for (const [i, l] of links.entries()) {
    console.error(`\n▶ [${i + 1}/${links.length}] ${l.key}`);
    const code = await runLink(l.args, [], cwd);
    if (code !== 0) {
      console.error(`\n✗ link ${l.key} exited ${code}; ${links.length - i - 1} link(s) after it did not run`);
      return code;
    }
  }
  return 0;
}

/** `run`'s arguments without `--shard`: nothing for the whole chain, or `--group <g>`. Anything else is refused, so a file name is never ignored. */
export function parseGroup(argv: readonly string[]): ChainGroup | undefined {
  if (argv.length === 0) return undefined;
  const group = CHAIN_GROUPS.find((g) => g === argv[1]);
  if (argv[0] !== "--group" || argv.length !== 2 || !group) {
    throw new Error(`run takes --group ${CHAIN_GROUPS.join("|")} or --shard <i>/<n>, got "${argv.join(" ")}"; run one file with \`bun test ./<file>\``);
  }
  return group;
}

/** What a run says before it starts: the files git ignores, and the stored table's warnings. */
export function sayNotes({ tree, warnings }: { tree: Tree; warnings: readonly string[] }): void {
  const note = ignoredNote(tree);
  if (note) console.error(note);
  for (const w of warnings) console.error(`::warning::${w}`);
}

async function cmdRun(argv: string[]): Promise<number> {
  if (!argv.includes("--shard")) {
    const group = parseGroup(argv);
    const chain = loadChain();
    const { tree, links } = chain;
    sayNotes(chain);
    return await runSerial(group ? links.filter((l) => chainGroup(l, tree) === group) : links);
  }
  const flags = parseFlags("run --shard <i>/<n> takes only --junit <dir> beside it", argv, ["--shard", "--junit"]);
  const { index, total } = parseShard(flags["--shard"]![0]!);
  const junitDir = path.resolve(ROOT, flags["--junit"]?.[0] ?? DEFAULT_JUNIT_DIR);
  const chain = loadChain();
  const { tree, table, links } = chain;
  sayNotes(chain);
  const tp = tableProblems(links, table, total);
  if (tp.length > 0) throw new Error(tp.join("\n"));
  mkdirSync(junitDir, { recursive: true });
  const mine = shardLinks(links, table, index);
  const rows: { key: string; seconds: number; code: number; junit: boolean }[] = [];
  const files = new Set(mine.flatMap((l) => expandLink(l.args, tree.allTestFiles)));
  console.log(`shard ${index}/${total}: ${mine.length} links, ${files.size} files`);
  for (const l of mine) {
    const out = path.join(junitDir, junitName(l.key));
    rmSync(out, { force: true });
    console.log(`\n▶ ${l.key}`);
    const t0 = performance.now();
    const code = await runLink(l.args, ["--reporter=junit", `--reporter-outfile=${out}`]);
    rows.push({ key: l.key, seconds: (performance.now() - t0) / 1000, code, junit: existsSync(out) });
  }
  console.log(`\nshard ${index}/${total}, by link:`);
  for (const r of rows) console.log(`  ${r.seconds.toFixed(1).padStart(6)} s  exit ${r.code}${r.junit ? "" : "  NO JUNIT"}  ${r.key}`);
  console.log(`  ${rows.reduce((a, r) => a + r.seconds, 0).toFixed(1).padStart(6)} s  total`);
  const bad = rows.filter((r) => r.code !== 0 || !r.junit);
  for (const r of bad) console.log(`::error::link ${r.key} exited ${r.code}${r.junit ? "" : " without a junit file"}`);
  return bad.length === 0 ? 0 : 1;
}

async function cmdCheck(argv: string[]): Promise<number> {
  const flags = parseFlags("check takes --junit <dir>, --shard <i>/<n> and any number of --result <r>", argv, ["--junit", "--shard"], ["--result"]);
  const junitDir = path.resolve(ROOT, flags["--junit"]?.[0] ?? DEFAULT_JUNIT_DIR);
  const shardArg = flags["--shard"]?.[0];
  const shards = shardArg !== undefined ? [parseShard(shardArg).index] : Array.from({ length: SHARD_TOTAL }, (_, i) => i + 1);
  const { tree, table, links, warnings: ofTable } = loadChain();
  const junit = new Map<string, string>();
  if (existsSync(junitDir)) {
    for (const f of new Bun.Glob("*.xml").scanSync({ cwd: junitDir })) junit.set(f, readFileSync(path.join(junitDir, f), "utf8"));
  }
  const { problems, warnings, ran } = check({ links, table, tree, junit, shards, results: flags["--result"] ?? [], timings: readTimings() });
  console.log(`${ran} files ran once across shard(s) ${shards.join(", ")} (${junit.size} junit files)`);
  for (const w of [...ofTable, ...warnings]) console.log(`::warning::${w}`);
  for (const p of problems) console.log(`::error::${p}`);
  return problems.length === 0 ? 0 : 1;
}

async function cmdChanged(argv: string[]): Promise<number> {
  const base = argv[0];
  if (!base || base.startsWith("-") || argv.length > 1) throw new Error(`changed takes one base ref, e.g. origin/main, got "${argv.join(" ")}"`);
  const { tree, links } = loadChain();
  const chainFiles = new Set(links.flatMap((l) => expandLink(l.args, tree.allTestFiles)));
  const diff = Bun.spawnSync(["git", "diff", "--name-only", "--diff-filter=d", `${base}...HEAD`], { cwd: ROOT });
  if (diff.exitCode !== 0) throw new Error(`git diff against ${base} failed: ${diff.stderr.toString()}`);
  const files = changedTestFiles(diff.stdout.toString(), chainFiles);
  const allow = parseAllowlist(existsSync(ALLOWLIST_PATH) ? readFileSync(ALLOWLIST_PATH, "utf8") : "");
  console.log(`${files.length} test file(s) added or changed against ${base}`);
  const problems = [...allow.problems, ...(await timeChangedFiles(files, allow.files))];
  for (const p of problems) console.log(`::error::${p}`);
  return problems.length === 0 ? 0 : 1;
}

/** The changed-file step's verdicts, one problem per file that timed out, failed or is over the bar. `time` is for tests. */
export async function timeChangedFiles(files: readonly string[], allowed: ReadonlySet<string>, time: (f: string) => Promise<AloneRun> = (f) => timeAlone(f)): Promise<string[]> {
  const problems: string[] = [];
  for (const f of files) {
    let r = await time(f);
    let line = `${r.seconds.toFixed(1).padStart(6)} s  ${f}`;
    if (!r.timedOut && r.code === 0 && needsRetime(r.seconds) && !allowed.has(f)) {
      r = await time(f);
      line += `  (again: ${r.seconds.toFixed(1)} s)`;
    }
    console.log(line);
    if (r.killWarning) console.log(`::warning::${f}: ${r.killWarning}`);
    if (r.timedOut) {
      problems.push(`${f} timed out: killed after ${ALONE_TIMEOUT_MS / 1000} s alone`);
      console.log(tail(r.output));
    } else if (r.code !== 0) {
      problems.push(`${f} fails when run alone (exit ${r.code})`);
      console.log(tail(r.output));
    } else if (r.seconds > SLOW_FILE_SECONDS && !allowed.has(f)) {
      problems.push(`${f} took ${r.seconds.toFixed(1)} s alone, over the ${SLOW_FILE_SECONDS} s bar: speed it up, or add it with a reason to scripts/unit-slow-allowlist.txt`);
    }
  }
  return problems;
}

/** The timing table `refresh` writes from its runs, and the files that failed. */
export function refreshTimings(runs: readonly { file: string; run: AloneRun }[]): { seconds: Record<string, number>; failed: string[]; timedOut: string[] } {
  const seconds: Record<string, number> = {};
  const failed: string[] = [];
  const timedOut: string[] = [];
  for (const { file, run } of runs) {
    if (run.timedOut) timedOut.push(file);
    else if (run.code !== 0) failed.push(file);
    else seconds[file] = Math.round(run.seconds * 10) / 10;
  }
  return { seconds, failed, timedOut };
}

/** `refresh`'s runs, one per file, printed as they finish. `time` is for tests. */
export async function timeRefreshFiles(files: readonly string[], time: (f: string) => Promise<AloneRun> = (f) => timeAlone(f)): Promise<{ file: string; run: AloneRun }[]> {
  const runs: { file: string; run: AloneRun }[] = [];
  for (const [i, f] of files.entries()) {
    const r = await time(f);
    runs.push({ file: f, run: r });
    console.log(`[${i + 1}/${files.length}] ${r.seconds.toFixed(1).padStart(6)} s${r.timedOut ? "  TIMED OUT" : r.code === 0 ? "" : `  exit ${r.code}`}  ${f}`);
    if (r.killWarning) console.log(`::warning::${f}: ${r.killWarning}`);
    if (r.timedOut || r.code !== 0) console.log(tail(r.output));
  }
  return runs;
}

async function cmdRefresh(argv: string[]): Promise<number> {
  parseFlags("refresh takes no argument", argv, []);
  const { tree, links } = loadChain();
  const files = [...new Set(links.flatMap((l) => expandLink(l.args, tree.allTestFiles)))].sort();
  const { seconds, failed, timedOut } = refreshTimings(await timeRefreshFiles(files));
  const sha = process.env.GITHUB_SHA ?? Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: ROOT }).stdout.toString().trim();
  const source = `refresh: each file alone, wall clock, on ${process.env.GITHUB_ACTIONS ? "a CI runner" : hostname()} at ${sha.slice(0, 8)}, ${new Date().toISOString().slice(0, 10)}`;
  writeFileSync(TIMINGS_PATH, JSON.stringify({ source, seconds }, null, 2) + "\n");
  console.log(`wrote ${Object.keys(seconds).length} of ${files.length} files to scripts/unit-timings.json; a file that failed or timed out gets no entry`);
  for (const f of failed) console.log(`::error::${f} failed when run alone (no timing recorded)`);
  for (const f of timedOut) console.log(`::error::${f} timed out after ${ALONE_TIMEOUT_MS / 1000} s alone (no timing recorded)`);
  return failed.length + timedOut.length === 0 ? 0 : 1;
}

async function cmdRebalance(argv: string[]): Promise<number> {
  parseFlags("rebalance takes no argument", argv, []);
  // Without the ignored files: a copy of the repo among them makes twins that no other checkout has.
  const tree: Tree = { ...readTree(), ignoredFiles: [] };
  const stored = readTable();
  const { table, loads } = rebalance(tree, stored, readTimings());
  const after = generate(tree, table);
  const problems = [...after.problems, ...pinsGone(after)];
  if (problems.length > 0) throw new Error(`${problems.join("\n")}\n\`rebalance\` wrote nothing`);
  writeFileSync(SHARDS_PATH, JSON.stringify(table, null, 2) + "\n");
  loads.forEach((s, i) => console.log(`shard ${i + 1}: ~${s.toFixed(0)} s by the table`));
  const unlisted = (ls: readonly ChainLink[]) => ls.filter((l) => l.kind === "unlisted").map((l) => l.key);
  const stillAlone = new Set(unlisted(after.links));
  const moved = unlisted(generate(tree, stored).links).filter((f) => !stillAlone.has(f));
  if (moved.length > 0) {
    console.log(`moved ${moved.length} file(s) that ran alone into a group, where they share a process:\n${moved.map((f) => `  ${f}`).join("\n")}`);
    console.log(`if one of them must run alone, take it out of its group in ${TABLE} and add it to \`PINNED\` in scripts/test-chain.ts`);
  }
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    if (cmd === "run") return await cmdRun(rest);
    if (cmd === "check") return await cmdCheck(rest);
    if (cmd === "changed") return await cmdChanged(rest);
    if (cmd === "refresh") return await cmdRefresh(rest);
    if (cmd === "rebalance") return await cmdRebalance(rest);
  } catch (e) {
    console.error(`::error::${(e as Error).message}`);
    return 1;
  }
  console.error("usage: bun scripts/test-chain.ts run [--group unit|db|handlers] | run --shard <i>/<n> [--junit <dir>] | check [--junit <dir>] [--result <r>]… [--shard <i>/<n>] | changed <base-ref> | refresh | rebalance");
  return 2;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
