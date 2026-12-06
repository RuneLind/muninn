import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectToServer } from "./mcp-tool-caller.ts";
import { testTempDirSync } from "../test/temp-dir.ts";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("a timed-out connect closes the child it spawned", async () => {
  // A child that never answers `initialize`, and records its pid.
  const dir = testTempDirSync(join(tmpdir(), "muninn-mcp-caller-"));
  const pidFile = join(dir, "pid");
  const config = { command: "/bin/sh", args: ["-c", `echo $$ > ${pidFile}; exec sleep 30`] };

  await expect(
    connectToServer(`caller-test-${crypto.randomUUID()}`, "mute", config, dir, { connectTimeoutMs: 500 }),
  ).rejects.toThrow(/MCP connect timed out/);

  const pid = Number(readFileSync(pidFile, "utf8").trim());
  expect(pid).toBeGreaterThan(0);
  expect(alive(pid)).toBe(false);
}, 10_000);
