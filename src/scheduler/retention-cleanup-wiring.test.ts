import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

/**
 * The retention cleanup's wiring in `src/index.ts` is invisible to every other
 * test: a start moved back under the Telegram scheduler would leave a nais pod
 * keeping every trace and prompt snapshot, silently. Read from the file, as
 * `src/wiki/answer-retention-wiring.test.ts` does.
 */
const INDEX = "src/index.ts";

describe("src/index.ts: retention cleanup wiring", () => {
  test("the cleanup starts at top level, so on every profile and without a Telegram bot, and logs its boot line", async () => {
    const text = await readFile(INDEX, "utf8");
    // Unindented: a call inside any `if (…)` block or the scheduler's setTimeout would be indented.
    expect(text).toMatch(/^if \(startRetentionCleanup\(config\)\) \{\n  log\.info\("\{line\}", \{ line: retentionCleanupBootLine\(config\) \}\);\n\}$/m);
    expect(text.indexOf("startRetentionCleanup(config)")).toBeGreaterThan(text.indexOf("await setupLogging("));
  });

  test("each chat-text warning is logged once, after the start", async () => {
    const text = await readFile(INDEX, "utf8");
    const warn = text.search(/^for \(const line of chatTextRetentionWarnings\(config, config\.schedulerEnabled\)\) log\.warn\("\{line\}", \{ line \}\);$/m);
    expect(warn).toBeGreaterThan(text.indexOf("startRetentionCleanup(config)"));
    expect(text.split("chatTextRetentionWarnings(").length - 1).toBe(1);
  });

  test("shutdown stops the timers first and awaits the stop before closing the pool", async () => {
    const text = await readFile(INDEX, "utf8");
    const shutdown = text.indexOf("async function shutdown()");
    const stop = text.indexOf("const retentionCleanupStopped = stopRetentionCleanup()", shutdown);
    const awaited = text.indexOf("await retentionCleanupStopped;", shutdown);
    const close = text.indexOf("await closeDb(", shutdown);
    expect(shutdown).toBeGreaterThan(-1);
    expect(stop, "shutdown() must call stopRetentionCleanup()").toBeGreaterThan(shutdown);
    expect(awaited, "shutdown() must await the retention cleanup stop").toBeGreaterThan(stop);
    expect(close).toBeGreaterThan(awaited);
  });

  test("the Stale check's confirm loop starts beside the cleanup at top level and is stopped and awaited before the pool closes (D16)", async () => {
    const text = await readFile(INDEX, "utf8");
    expect(text).toMatch(/^const staleConfirmWikis = startStaleConfirmLoop\(config\);$/m);
    expect(text.indexOf("startStaleConfirmLoop(config)")).toBeGreaterThan(text.indexOf("startRetentionCleanup(config)"));
    const shutdown = text.indexOf("async function shutdown()");
    const stop = text.indexOf("const staleConfirmStopped = stopStaleConfirmLoop()", shutdown);
    const awaited = text.indexOf("await staleConfirmStopped;", shutdown);
    expect(stop).toBeGreaterThan(shutdown);
    expect(awaited).toBeGreaterThan(stop);
    expect(text.indexOf("await closeDb(", shutdown)).toBeGreaterThan(awaited);
  });

  test("shutdown stops the checks of answers before its first wait, so none starts while it waits for the rest", async () => {
    const text = await readFile(INDEX, "utf8");
    const shutdown = text.slice(text.indexOf("async function shutdown()"));
    const stop = shutdown.search(/^  sourceCheckQueue\.stop\(\);$/m);
    expect(stop).toBeGreaterThan(-1);
    expect(stop).toBeLessThan(shutdown.search(/\bawait /));
  });

  test("shutdown closes the pool with a timeout, so a statement blocked on a lock cannot hold the exit", async () => {
    const text = await readFile(INDEX, "utf8");
    const shutdown = text.indexOf("async function shutdown()");
    expect(text.slice(shutdown)).toMatch(/await closeDb\(\{ timeoutSeconds: \d+ \}\)/);
  });

  test("the per-bot scheduler tick no longer runs the cleanup, so it runs once per hour process-wide", async () => {
    const text = await readFile("src/scheduler/runner.ts", "utf8");
    for (const fn of [
      "harvestSearchSignals",
      "cleanupOldTraces",
      "cleanupOldSnapshots",
      "cleanupThreadCitations",
      "runRetentionCleanup",
      "retention-cleanup",
    ]) {
      expect(text, `src/scheduler/runner.ts must not call ${fn}`).not.toContain(fn);
    }
  });
});
