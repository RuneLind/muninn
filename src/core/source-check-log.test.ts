import { expect, test } from "bun:test";
import { loggedOn } from "../test/logged.ts";
import { tellSourceCheck, type SourceCheckHook } from "./source-check.ts";

/** A listener that fails on what it was told, as the page's does when a tab is gone. */
const told = (profile: "nais" | "default") => {
  const hook = { bot: { name: "b" }, onUpdate: () => { throw new TypeError("cannot send: svar til Nordmann"); } } as unknown as SourceCheckHook;
  return loggedOn(profile, () => tellSourceCheck(hook, { messageId: "m1" } as Parameters<typeof tellSourceCheck>[1]));
};

test("a source check's news that fails: on nais the log has no word of the answer", async () => {
  const log = await told("nais");
  expect(log).toMatch(/Source check update failed: TypeError src\/core\/source-check-log\.test\.ts:\d+ /);
  expect(log).not.toContain("Nordmann");
  expect(await told("default")).toContain("Source check update failed: cannot send: svar til Nordmann ");
});
