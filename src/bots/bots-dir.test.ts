import { test, expect, describe, afterEach, spyOn } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { discoverAllBots, readBotsRoot, resolveBotsDir } from "./config.ts";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { AMBIENT_INSTANCE_ENV } from "../test/ambient-env.ts";
import { testTempDirSync } from "../test/temp-dir.ts";

/**
 * `MUNINN_BOTS_DIR` — the seam that lets a TEST give a process a bot roster
 * without writing into the repo's own `bots/`.
 *
 * That directory is process-external state shared with the developer's machine:
 * a spec that creates a bot there and is hard-killed leaves it behind, and the
 * next `bun run dev` discovers it. There is no ordering to hide behind —
 * `discoverBotsInternal` iterates raw `readdirSync` order — so
 * `resolveSummarizerBot`'s no-env fallback (the FIRST discovered bot) can land
 * on a throwaway pointing at a dead port.
 */

const created: string[] = [];

function tempBotsRoot(botName: string): string {
  const root = testTempDirSync(join(tmpdir(), "muninn-bots-dir-test-"));
  created.push(root);
  const dir = join(root, botName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "CLAUDE.md"), `Persona for ${botName}`);
  return root;
}

afterEach(() => {
  delete process.env.MUNINN_BOTS_DIR;
  while (created.length > 0) rmSync(created.pop()!, { recursive: true, force: true });
});

describe("resolveBotsDir", () => {

  test("honours an override, resolved to an absolute path", () => {
    const root = tempBotsRoot("someBot");
    process.env.MUNINN_BOTS_DIR = root;
    expect(resolveBotsDir()).toBe(resolve(root));
  });

  test("an EMPTY value is the default, not the working directory", () => {
    // `e2eEnv()` blanks every AMBIENT_INSTANCE_ENV name with an explicit "",
    // because a delete lets the child fall back to its own `.env`. `resolve("")`
    // is the CWD, so treating a blank as an override would point discovery at
    // the repo root and find no bots at all.
    process.env.MUNINN_BOTS_DIR = "";
    expect(resolveBotsDir()).toBe(resolve(import.meta.dir, "../../bots"));
    process.env.MUNINN_BOTS_DIR = "   ";
    expect(resolveBotsDir()).toBe(resolve(import.meta.dir, "../../bots"));
  });
});

test("a bot is logged when it is found and when its settings change, not on every read", async () => {
  const root = tempBotsRoot("tidebot");
  process.env.MUNINN_BOTS_DIR = root;
  const lines: string[] = [];
  await configure({
    sinks: { capture: (r: LogRecord) => { if (r.rawMessage.toString().startsWith("Discovered bot")) lines.push(r.rawMessage.toString()); } },
    loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }],
    reset: true,
  });
  try {
    discoverAllBots();
    discoverAllBots();
    expect(lines).toHaveLength(1);
    writeFileSync(join(root, "tidebot", "config.json"), JSON.stringify({ model: "invented-model" }));
    discoverAllBots();
    discoverAllBots();
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("model: invented-model");
  } finally {
    await reset();
  }
});

describe("resolveBotsDir REFUSES a value that would empty the roster", () => {
  /**
   * Both refusals fall back to the checkout's own `bots/`. Honouring either is a
   * silent roster of ZERO — `discoverBotsInternal` warns once and returns `[]`,
   * every bot goes offline, no Telegram poller starts and `resolveSummarizerBot`
   * has nothing to resolve — and the only visible symptom is an instance that
   * came up healthy and answers nothing.
   */
  test("a RELATIVE value is refused even when it names a REAL directory", () => {
    // `src` exists and resolves (against whatever cwd the process has — a
    // launchd service and a shell do not share one), which is exactly why it is
    // refused rather than resolved.
    process.env.MUNINN_BOTS_DIR = "src";
    expect(resolveBotsDir()).toBe(resolve(import.meta.dir, "../../bots"));
    process.env.MUNINN_BOTS_DIR = "./src";
    expect(resolveBotsDir()).toBe(resolve(import.meta.dir, "../../bots"));
  });

  test("an absolute value naming a directory that is NOT there is refused", () => {
    const root = tempBotsRoot("zzgonebot");
    rmSync(root, { recursive: true, force: true });
    process.env.MUNINN_BOTS_DIR = root;
    expect(resolveBotsDir()).toBe(resolve(import.meta.dir, "../../bots"));
  });

  test("an absolute value naming a FILE is refused, not crashed on", () => {
    // `existsSync` alone let `/etc/hosts` through, and `readdirSync` then threw
    // ENOTDIR out of discovery — a boot crash from a typo, the exact failure the
    // guard exists to prevent. The check is on directory-ness, not existence.
    const root = tempBotsRoot("zzfilebot");
    const file = join(root, "not-a-dir.txt");
    writeFileSync(file, "x");
    process.env.MUNINN_BOTS_DIR = file;
    expect(resolveBotsDir()).toBe(resolve(import.meta.dir, "../../bots"));
    expect(() => discoverAllBots()).not.toThrow();
  });

  test("so discovery still finds the checkout's own bots after a typo", () => {
    // The property the two cases above exist for, at the seam that matters:
    // a mistyped `.env` line degrades to the real roster, not to no bots at all.
    process.env.MUNINN_BOTS_DIR = join(tmpdir(), "muninn-no-such-bots-root-zz");
    expect(discoverAllBots().map((b) => b.name)).toContain("jarvis");
  });
});

describe("discovery reads the override", () => {
  test("discoverAllBots finds EXACTLY the bots under MUNINN_BOTS_DIR", () => {
    const root = tempBotsRoot("zztestonlybot");
    process.env.MUNINN_BOTS_DIR = root;

    const names = discoverAllBots().map((b) => b.name);
    expect(names).toEqual(["zztestonlybot"]);
    // The checkout's own roster is NOT merged in — the override replaces it, so
    // a spec's throwaway cannot be picked over a real bot or vice versa.
    expect(names).not.toContain("jarvis");
    expect(discoverAllBots()[0]!.dir).toBe(join(root, "zztestonlybot"));
  });

  test("the override is re-read per call, not snapshotted at module load", () => {
    // A spawned server reads it once at boot; a test that sets it per case must
    // not be answered from the first case's snapshot.
    const a = tempBotsRoot("zzfirstbot");
    const b = tempBotsRoot("zzsecondbot");
    process.env.MUNINN_BOTS_DIR = a;
    expect(discoverAllBots().map((x) => x.name)).toEqual(["zzfirstbot"]);
    process.env.MUNINN_BOTS_DIR = b;
    expect(discoverAllBots().map((x) => x.name)).toEqual(["zzsecondbot"]);
  });
});

test("MUNINN_BOTS_DIR is an instance-profile flag no suite may inherit", () => {
  // Which bots this process has is the same class of value as which wikis it may
  // write: an ambient one would give every bot-resolution suite a different
  // roster on one machine than on the other.
  expect(AMBIENT_INSTANCE_ENV).toContain("MUNINN_BOTS_DIR");
});

describe("discovery survives a bots root the process may not READ", () => {
  /**
   * The residual `resolveBotsDir` documented: directory-ness is checked with
   * `stat`, which needs only search permission on the PARENT, so a directory
   * the process cannot read passes the guard and `readdirSync` threw EACCES out
   * of discovery — a boot crash, from a `.env` line. The guard for that class
   * sits around the `readdirSync` itself, and degrades the same way the other
   * refusals do: warn, then the checkout's own `bots/`.
   */
  // root reads everything; the property is not observable there — skipped
  // VISIBLY, not passed with zero assertions.
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

  test.skipIf(isRoot)("an unreadable MUNINN_BOTS_DIR warns and falls back to the checkout's bots/", async () => {
    const root = tempBotsRoot("zzlockedbot");
    chmodSync(root, 0o000);
    const records: LogRecord[] = [];
    await configure({
      sinks: { capture: (r: LogRecord) => records.push(r) },
      loggers: [{ category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" }],
      reset: true,
    });
    try {
      process.env.MUNINN_BOTS_DIR = root;
      let names: string[] = [];
      expect(() => { names = discoverAllBots().map((b) => b.name); }).not.toThrow();
      expect(names).toContain("jarvis");
      expect(names).not.toContain("zzlockedbot");
      // The root discovery READ is the fallback, and a second reader of the
      // root (`serenaManager.init()`) gets that one, not the override.
      expect(readBotsRoot().root).toBe(resolve(import.meta.dir, "../../bots"));

      // The warn is the operator's only signal that the roster was swapped —
      // once, naming the refused value, its code and the fallback.
      // Only THIS guard's warn: re-discovering the checkout's real roster can
      // emit config-validation warns of its own (a mistyped field in a
      // developer's `bots/`), and counting those would make the case fail on
      // one machine and pass on another.
      const botsDirWarns = (rs: LogRecord[]) =>
        rs.filter((r) => r.level === "warning" && r.message.some((m) => typeof m === "string" && m.includes("MUNINN_BOTS_DIR")));
      const warns = botsDirWarns(records);
      expect(warns).toHaveLength(1);
      const text = warns[0]!.message.map((m) => (typeof m === "string" ? m : String(m))).join("");
      expect(text).toContain(root);
      expect(text).toContain("EACCES");
      expect(text).toContain(resolve(import.meta.dir, "../../bots"));
      // Throttled per value: a second discovery does not warn again.
      discoverAllBots();
      expect(botsDirWarns(records)).toHaveLength(1);
    } finally {
      await reset();
      chmodSync(root, 0o755);
    }
  });
  test("only permission/type codes fall back; anything else rethrows", () => {
    // The refusal set is the whole decision, so it is pinned code by code: a
    // fault on a VALID root (EMFILE) must fail the call visibly rather than
    // answer with the checkout's roster, and a permission/type code on the
    // override must degrade. `spyOn` on the `node:fs` namespace reaches the
    // named import under Bun (measured; no `mock.module` needed).
    const root = tempBotsRoot("zzcodebot");
    process.env.MUNINN_BOTS_DIR = root;
    const real = fs.readdirSync;
    const failWith = (code: string) =>
      spyOn(fs, "readdirSync").mockImplementation(((...args: Parameters<typeof real>) => {
        if (String(args[0]) === resolve(root)) throw Object.assign(new Error(`${code}: simulated`), { code });
        return real(...args);
      }) as typeof real);
    try {
      for (const code of ["EMFILE", "EIO", "ENOMEM"]) {
        const spy = failWith(code);
        expect(() => discoverAllBots()).toThrow(code);
        spy.mockRestore();
      }
      for (const code of ["EACCES", "EPERM", "ENOTDIR", "ENOENT", "ELOOP"]) {
        const spy = failWith(code);
        expect(readBotsRoot().root).toBe(resolve(import.meta.dir, "../../bots"));
        spy.mockRestore();
      }
    } finally {
      spyOn(fs, "readdirSync").mockRestore();
    }
  });
});
