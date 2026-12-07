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
import { mkdtempSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./docker-entrypoint.sh", import.meta.url));

function runWithFakeBun(failOn?: string): { code: number; calls: string[] } {
  const dir = mkdtempSync(join(tmpdir(), "entrypoint-order-"));
  const log = join(dir, "calls.log");
  writeFileSync(
    join(dir, "bun"),
    `#!/bin/sh\necho "$*" >> "${log}"\n${failOn ? `[ "$*" = "${failOn}" ] && exit 1\n` : ""}exit 0\n`,
  );
  chmodSync(join(dir, "bun"), 0o755);
  writeFileSync(log, "");
  const proc = Bun.spawnSync(["sh", SCRIPT, "true"], {
    env: { PATH: `${dir}:/usr/bin:/bin`, DATABASE_URL: "postgres://unused" },
  });
  return { code: proc.exitCode ?? -1, calls: readFileSync(log, "utf8").trim().split("\n") };
}

describe("scripts/docker-entrypoint.sh", () => {
  test("checks the schema, migrates, then checks it again before handing over", () => {
    const { code, calls } = runWithFakeBun();
    expect(code).toBe(0);
    expect(calls).toEqual(["db/require-provisioned.ts", "db/migrate.ts", "db/require-provisioned.ts"]);
  });

  test("a failing check stops the container before the migrator", () => {
    // The fake fails every require-provisioned call; the first one already
    // stops the script, so the migrator never runs.
    const { code, calls } = runWithFakeBun("db/require-provisioned.ts");
    expect(code).not.toBe(0);
    expect(calls).toEqual(["db/require-provisioned.ts"]);
  });
});
