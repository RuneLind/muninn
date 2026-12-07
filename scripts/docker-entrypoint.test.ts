/**
 * The order scripts/docker-entrypoint.sh runs its steps in. The boot check lets
 * through a database behind its image only because the entrypoint runs the
 * check again after the migrator; without that second run, a migration that
 * did not create its table would boot the server on an incomplete schema.
 *
 * Runs the real script under `sh` with a stand-in `bun` first on PATH that
 * records each call, so the test needs no database.
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./docker-entrypoint.sh", import.meta.url));

/** Runs the script with a stand-in `bun` that logs each call and exits 1 on
 *  the `failOnCall`-th call (1-based), or never. */
function runWithFakeBun(failOnCall = 0): { code: number; calls: string[] } {
  const dir = mkdtempSync(join(tmpdir(), "entrypoint-order-"));
  try {
    const log = join(dir, "calls.log");
    writeFileSync(
      join(dir, "bun"),
      `#!/bin/sh\necho "$*" >> "${log}"\n[ "$(wc -l < "${log}")" -eq ${failOnCall} ] && exit 1\nexit 0\n`,
    );
    chmodSync(join(dir, "bun"), 0o755);
    writeFileSync(log, "");
    const proc = Bun.spawnSync(["sh", SCRIPT, "true"], {
      env: { PATH: `${dir}:/usr/bin:/bin`, DATABASE_URL: "postgres://unused" },
    });
    return { code: proc.exitCode ?? -1, calls: readFileSync(log, "utf8").trim().split("\n") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("scripts/docker-entrypoint.sh", () => {
  test("checks the schema, migrates, then checks it again before handing over", () => {
    const { code, calls } = runWithFakeBun();
    expect(code).toBe(0);
    expect(calls).toEqual(["db/require-provisioned.ts", "db/migrate.ts", "db/require-provisioned.ts"]);
  });

  test("a failing check stops the container before the migrator", () => {
    const { code, calls } = runWithFakeBun(1);
    expect(code).not.toBe(0);
    expect(calls).toEqual(["db/require-provisioned.ts"]);
  });

  test("a failing check after the migrator stops the container before the CMD", () => {
    const { code, calls } = runWithFakeBun(3);
    expect(code).not.toBe(0);
    expect(calls).toEqual(["db/require-provisioned.ts", "db/migrate.ts", "db/require-provisioned.ts"]);
  });
});
