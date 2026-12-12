import { expect, test } from "bun:test";
import { statusSweepEnv } from "../../config.ts";

test("STATUS_SWEEP_BIN expands a leading ~/ against the home dir; STATUS_SWEEP_WIKIS splits on commas", () => {
  expect(statusSweepEnv({}, "/h")).toEqual({ statusSweepBin: null, statusSweepWikis: [] });
  expect(statusSweepEnv({ STATUS_SWEEP_BIN: " ~/.claude/skills/plan-status-sweep/scripts/sweep.ts ", STATUS_SWEEP_WIKIS: " mimir, kode ," }, "/h")).toEqual({
    statusSweepBin: "/h/.claude/skills/plan-status-sweep/scripts/sweep.ts",
    statusSweepWikis: ["mimir", "kode"],
  });
  expect(statusSweepEnv({ STATUS_SWEEP_BIN: "/abs/sweep.ts" }, "/h").statusSweepBin).toBe("/abs/sweep.ts");
  // Only a leading `~/` is expanded; anything else is kept and refused at run time if not absolute.
  expect(statusSweepEnv({ STATUS_SWEEP_BIN: "~other/sweep.ts" }, "/h").statusSweepBin).toBe("~other/sweep.ts");
});
