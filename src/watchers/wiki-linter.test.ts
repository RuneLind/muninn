import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkWikiLinter } from "./wiki-linter.ts";
import { __resetWikiCacheForTest } from "../wiki/store.ts";
import { __setReadonlyWikiRootsForTest } from "../wiki/readonly.ts";
import type { Watcher } from "../types.ts";
import type { BotConfig } from "../bots/config.ts";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { testTempDir } from "../test/temp-dir.ts";

/**
 * Checker guards + alert shape. Uses real temp-dir wikis via the store (the
 * checker resolves `wikiDir` through `getWikiIndex`); the store cache is reset
 * between cases so each test sees its own tree.
 */
const watcher = { id: "w1", userId: "u1", name: "Wiki Linter" } as unknown as Watcher;

function botConfig(overrides: Partial<BotConfig>): BotConfig {
  return { name: "testbot", ...overrides } as BotConfig;
}

/** The seeding seam, recorded. Every case injects it: the checker seeds on any
 *  writable wiki now, and the real seeder would reach for a DB this suite has
 *  no connection to. */
function seedSpy() {
  const calls: Array<{ findings: number }> = [];
  return {
    calls,
    seed: async (findings: readonly unknown[]) => {
      calls.push({ findings: findings.length });
      return { proposed: 0, rows: 0, skipped: 0, claimed: 0, refused: 0, staled: 0, settled: 0, held: 0, refusals: [] };
    },
  };
}

/** The lint's registry in every case that reaches the lint: none. The real one
 *  holds every bot wiki on the machine, and checks 31-32 would index each of
 *  them per case. */
const noRegistry = () => [];

describe("checkWikiLinter", () => {
  let root: string;

  beforeEach(async () => {
    __resetWikiCacheForTest();
    root = await testTempDir(path.join(tmpdir(), "wiki-linter-check-"));
    await mkdir(path.join(root, "concepts"), { recursive: true });
  });

  afterEach(async () => {
    __resetWikiCacheForTest();
    await rm(root, { recursive: true, force: true });
  });

  test("no wikiDir → skips with no alerts", async () => {
    const alerts = await checkWikiLinter(watcher, botConfig({}));
    expect(alerts).toEqual([]);
  });

  test("unreadable wiki → skips with no alerts", async () => {
    const alerts = await checkWikiLinter(
      watcher,
      botConfig({ wikiDir: path.join(root, "does-not-exist") }),
    );
    expect(alerts).toEqual([]);
  });

  test("one story with several faults is told as problems, not as stories", async () => {
    const story = (rows: string) => `---\ntype: concept\ntitle: A\nupdated: 2026-06-01\nsources: [x]\n---\n\n<Story>\n\n| Step | Who | What |\n|---|---|---|\n${rows}\n\n| Case | Path | Short |\n|---|---|---|\n| Tea | Boil | You wait. |\n\n</Story>\n`;
    const text = async (rows: string) => {
      __resetWikiCacheForTest();
      await Bun.write(path.join(root, "concepts/A.md"), story(rows));
      return (await checkWikiLinter(watcher, botConfig({ wikiDir: root }), { seed: seedSpy().seed, registry: noRegistry }))[0]!.summary;
    };
    expect(await text("| Boil | You | It boils. |\n| Steep | You | It steeps. |\n| Pour | You | You pour. |")).toContain("2 story problems");
    expect(await text("| Boil | You | It boils. |\n| Pour | You | You pour. |")).toMatch(/\b1 story problem\b/);
  });

  test("one rule with several faults is told as problems, not as rules", async () => {
    const text = async (examples: string) => {
      __resetWikiCacheForTest();
      await Bun.write(path.join(root, "concepts/A.md"), `---\ntype: concept\ntitle: A\nupdated: 2026-06-01\nsources: [x]\n---\n\n<TryRule>\n\n| Name | Rule |\n|---|---|\n| Days | 0–20 |\n| **Fee** | $3 × Days |\n\n| Example | Days | Fee |\n|---|---|---|\n${examples}\n\n</TryRule>\n`);
      return (await checkWikiLinter(watcher, botConfig({ wikiDir: root }), { seed: seedSpy().seed, registry: noRegistry }))[0]!.summary;
    };
    expect(await text("| Two | 2 | $7 |\n| Five | 5 | $16 |")).toContain("2 problems in rules to try");
    expect(await text("| Two | 2 | $7 |\n| Five | 5 | $15 |")).toMatch(/\b1 problem in a rule to try\b/);
  });

  test("clean wiki → no alerts", async () => {
    // Two pages linking each other, valid updated:, sources: frontmatter — and a
    // `series:` on both, because a mutually-linked pair with no series IS a
    // check-8 finding and this fixture's claim is that the wiki is clean.
    await Bun.write(
      path.join(root, "concepts/A.md"),
      "---\ntype: concept\ntitle: A\nupdated: 2026-06-01\nseries: ab\nsources: [x]\n---\n\nSee [[B]].",
    );
    await Bun.write(
      path.join(root, "concepts/B.md"),
      "---\ntype: concept\ntitle: B\nupdated: 2026-06-01\nseries: ab\nsources: [x]\n---\n\nSee [[A]].",
    );
    const spy = seedSpy();
    const alerts = await checkWikiLinter(watcher, botConfig({ wikiDir: root }), { seed: spy.seed, registry: noRegistry });
    expect(alerts).toEqual([]);
    // THE SELF-HEAL. A wiki with no fixable finding is exactly the state where
    // every live draft group has been superseded — the seeder's first rule
    // retires them, and it only runs if it is CALLED.
    expect(spy.calls).toEqual([{ findings: 0 }]);
  });

  test("a wiki whose findings carry no fix still runs the self-heal", async () => {
    // One orphan with a broken link: four findings, none of them check 8's.
    await Bun.write(
      path.join(root, "concepts/Messy.md"),
      "---\ntype: concept\ntitle: Messy\n---\n\nSee [[Missing Page]].",
    );
    const spy = seedSpy();
    await checkWikiLinter(watcher, botConfig({ wikiDir: root }), { seed: spy.seed, registry: noRegistry });
    expect(spy.calls).toEqual([{ findings: 0 }]);
  });

  test("a read-only wiki root is NOT seeded — the write owner retires its own groups", async () => {
    const spy = seedSpy();
    __setReadonlyWikiRootsForTest([root]);
    try {
      await checkWikiLinter(watcher, botConfig({ wikiDir: root }), { seed: spy.seed, registry: noRegistry });
    } finally {
      __setReadonlyWikiRootsForTest();
    }
    expect(spy.calls).toEqual([]);
  });

  // Pins `CHECK_ORDER`'s derivation from `LINT_CHECKS`: `summarizeCounts` walks
  // the ORDER, not the label map, so a hand-kept order list missing a check
  // drops it from the sentence while the counts still carry it.
  test("a newly added check reaches the alert sentence", async () => {
    await Bun.write(
      path.join(root, "concepts/Cut.md"),
      "---\ntype: concept\ntitle: Cut\nupdated: 2026-06-01\nsources: [x]\n---\n\nA line cut at [[Some Long Page",
    );
    const alerts = await checkWikiLinter(watcher, botConfig({ wikiDir: root }), { seed: seedSpy().seed, registry: noRegistry });
    expect(alerts[0]!.summary).toContain("1 truncated wikilink");
  });

  test("checks 31-32 read the registry the deps name, not the process's", async () => {
    const other = await testTempDir(path.join(tmpdir(), "wiki-linter-other-"));
    try {
      await Bun.write(path.join(other, "Here.md"), "---\ntitle: Here\n---\n\nBody.");
      await Bun.write(
        path.join(root, "concepts/Paths.md"),
        `---\ntype: concept\ntitle: Paths\nupdated: 2026-06-01\nsources: [x]\n---\n\nSee \`${other}/Gone.md\`.`,
      );
      const alerts = await checkWikiLinter(watcher, botConfig({ wikiDir: root }), {
        seed: seedSpy().seed,
        registry: () => [{ name: "testbot", root }, { name: "other", root: other }],
      });
      expect(alerts[0]!.summary).toContain("1 dead path into another wiki");
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  // An info-severity finding (check 9's long-page-no-fold) is a suggestion:
  // it stays on /wiki/gardener and never reaches the alert.
  describe("info-severity findings stay out of the alert", () => {
    const longPlan = async () => {
      const filler = Array.from({ length: 700 }, (_, i) => `line ${i}`).join("\n");
      await Bun.write(
        path.join(root, "concepts/A.md"),
        "---\ntype: concept\ntitle: A\nupdated: 2026-06-01\nseries: ab\nsources: [x]\n---\n\nSee [[B]] and [[Long]].",
      );
      await Bun.write(
        path.join(root, "concepts/B.md"),
        "---\ntype: concept\ntitle: B\nupdated: 2026-06-01\nseries: ab\nsources: [x]\n---\n\nSee [[A]].",
      );
      await mkdir(path.join(root, "plans"), { recursive: true });
      await Bun.write(
        path.join(root, "plans/Long.md"),
        `---\ntitle: Long\nupdated: 2026-06-01\nsources: [x]\n---\n\nSee [[A]].\n\n${filler}\n`,
      );
    };

    test("a wiki whose only finding is info raises no alert", async () => {
      await longPlan();
      expect(await checkWikiLinter(watcher, botConfig({ wikiDir: root }), { seed: seedSpy().seed, registry: noRegistry })).toEqual([]);
    });

    test("beside a warning, the info finding is left out of the sentence", async () => {
      await longPlan();
      await Bun.write(
        path.join(root, "concepts/Cut.md"),
        "---\ntype: concept\ntitle: Cut\nupdated: 2026-06-01\nsources: [x]\n---\n\nSee [[A]]. A line cut at [[Some Long Page",
      );
      const alerts = await checkWikiLinter(watcher, botConfig({ wikiDir: root }), { seed: seedSpy().seed, registry: noRegistry });
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.summary).toContain("truncated wikilink");
      expect(alerts[0]!.summary).not.toContain("Fold");
    });
  });
});
