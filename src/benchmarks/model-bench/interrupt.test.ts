import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const FIXTURE = join(import.meta.dir, "fixtures", "interrupt-fixture.ts");

/** Start the fixture, send SIGINT once it is ready, and report whether it exited within `waitMs`. */
async function interrupt(mode: "armed" | "unarmed", waitMs: number): Promise<number | "alive"> {
  const proc = Bun.spawn(["bun", "--no-env-file", FIXTURE, mode], { stdout: "pipe", stderr: "ignore", detached: true });
  try {
    const reader = proc.stdout.getReader();
    let out = "";
    while (!out.includes("ready")) {
      const { value, done } = await reader.read();
      if (done) break;
      out += new TextDecoder().decode(value);
    }
    proc.kill("SIGINT");
    return await Promise.race([proc.exited, Bun.sleep(waitMs).then(() => "alive" as const)]);
  } finally {
    proc.kill("SIGKILL");
  }
}

describe("exitOnInterrupt", () => {
  test("without it, a process holding its own SIGINT listener keeps running (the Copilot client's case)", async () => {
    expect(await interrupt("unarmed", 1_500)).toBe("alive");
  });

  test("with it, SIGINT ends the round at once with 130, so no further run is sent", async () => {
    expect(await interrupt("armed", 3_000)).toBe(130);
  });
});
