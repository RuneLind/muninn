import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { positiveEnvInt } from "../src/config.ts";
import { e2eEnv, schedulerOnEnv } from "./e2e-env.ts";

test("a spawned e2e muninn reads no developer triage log: DECISION_TRIAGE_DIR is set, absolute, and not under the home dir", () => {
  const dir = e2eEnv().DECISION_TRIAGE_DIR ?? "";
  // Blank means the default `~/.muninn/decision-triage` (`log.ts`), the developer's real log.
  expect(dir).not.toBe("");
  expect(path.isAbsolute(dir)).toBe(true);
  expect(dir.startsWith(path.join(homedir(), ".muninn"))).toBe(false);
});

test("a spawned e2e muninn appends no palette query to the developer's log: WIKI_FIND_LOG_DIR is set, absolute, and not under the home dir", () => {
  const dir = e2eEnv().WIKI_FIND_LOG_DIR ?? "";
  expect(dir).not.toBe("");
  expect(path.isAbsolute(dir)).toBe(true);
  expect(dir.startsWith(path.join(homedir(), ".muninn"))).toBe(false);
});

test("no test counts as an opening of the page map: WIKI_PAGE_MAP_LOG_DIR is set and not under the home dir, here and for a spawned e2e muninn", () => {
  for (const dir of [process.env.WIKI_PAGE_MAP_LOG_DIR ?? "", e2eEnv().WIKI_PAGE_MAP_LOG_DIR ?? ""]) {
    expect(dir).not.toBe("");
    expect(path.isAbsolute(dir)).toBe(true);
    expect(dir.startsWith(path.join(homedir(), ".muninn"))).toBe(false);
  }
});

test("no test counts as an opening of the plan board: PLAN_BOARD_LOG_DIR is set and not under the home dir, here and for a spawned e2e muninn", () => {
  for (const dir of [process.env.PLAN_BOARD_LOG_DIR ?? "", e2eEnv().PLAN_BOARD_LOG_DIR ?? ""]) {
    expect(dir).not.toBe("");
    expect(path.isAbsolute(dir)).toBe(true);
    expect(dir.startsWith(path.join(homedir(), ".muninn"))).toBe(false);
  }
});

test("no test asks a real model: the `claude` found here and by a spawned e2e muninn is a stand-in that fails, and the rest of PATH is kept", () => {
  for (const PATH of [process.env.PATH ?? "", e2eEnv().PATH ?? ""]) {
    const found = execFileSync("/bin/sh", ["-c", "command -v claude"], { env: { PATH }, encoding: "utf8" }).trim();
    const [first, ...rest] = PATH.split(path.delimiter);
    expect(first).toBe(path.dirname(found));
    expect(rest.length).toBeGreaterThan(0);
    const run = Bun.spawnSync(["claude", "--version"], { env: { PATH } });
    expect([run.exitCode, run.stdout.toString(), run.stderr.toString()]).toEqual([1, "", ""]);
  }
});

test("a spawned e2e muninn calls no model by itself after boot, on the nais profile too", () => {
  expect(e2eEnv().SELF_CHECK_AT_BOOT).toBe("0");
});

test("a scheduler-on spec server sets every configurable retention window of the hourly cleanup past any row of the shared test database", () => {
  const env = schedulerOnEnv();
  expect(env.SCHEDULER_ENABLED).toBe("true");
  // The cleanup runs whenever the scheduler is on (`startRetentionCleanup`), and the seed
  // trace `traces-waterfall` and `inspector` need keeps the date it was first seeded on.
  const names = ["TRACING_RETENTION_DAYS", "PROMPT_SNAPSHOTS_RETENTION_DAYS", "PROMPT_SNAPSHOTS_CAPTURE_RETENTION_DAYS"] as const;
  const saved = names.map((n) => process.env[n]);
  try {
    for (const n of names) {
      if (env[n] === undefined) delete process.env[n];
      else process.env[n] = env[n];
      expect(positiveEnvInt(n, 7), n).toBeGreaterThanOrEqual(36_500);
    }
  } finally {
    names.forEach((n, i) => (saved[i] === undefined ? delete process.env[n] : (process.env[n] = saved[i])));
  }
});
