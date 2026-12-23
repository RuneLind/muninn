import { expect, test } from "bun:test";
import { changed } from "./log-on-change.ts";

test("a value counts once, until it is another one", () => {
  const seen = ["", "a", "a", "b", "", "", "b"].map((v) => changed("change-test:1", v));
  expect(seen).toEqual([false, true, false, true, true, false, true]);
  expect(changed("change-test:2", "b")).toBe(true);
});
