import { expect, test } from "bun:test";
import { homedir } from "node:os";
import path from "node:path";
import { appendOpened, openedLogDir, openedLogPath } from "./opened-log.ts";
import { testTempDir } from "../test/temp-dir.ts";

test("the folder is the setting's, or the page's own under ~/.muninn when it is unset or blank", () => {
  expect(openedLogDir(" /tmp/x ", "some-page")).toBe("/tmp/x");
  for (const none of [undefined, "", "  "]) expect(openedLogDir(none, "some-page")).toBe(path.join(homedir(), ".muninn", "some-page"));
});

test("each opening is a line of its own with the time, then the page's fields; the folder is made", async () => {
  const dir = path.join(await testTempDir("/tmp/opened-log-"), "nested", "page");
  await appendOpened(dir, {}, Date.UTC(2026, 10, 14, 12));
  await appendOpened(dir, { wiki: "a" }, Date.UTC(2026, 10, 15, 12));
  expect(await Bun.file(openedLogPath(dir)).text()).toBe('{"at":"2026-11-14T12:00:00.000Z"}\n{"at":"2026-11-15T12:00:00.000Z","wiki":"a"}\n');
});
