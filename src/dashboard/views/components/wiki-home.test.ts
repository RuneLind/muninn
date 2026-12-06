import { describe, expect, test } from "bun:test";
import {
  lastWikiRedirect,
  parseStartTab,
  rememberWikiName,
  resolveStartTab,
  sameStartUrl,
  startTabKey,
  startUrl,
  urlNamesWiki,
} from "./wiki-home.ts";

const KNOWN = ["jarvis", "mimir", "memory"] as const;
const base = { search: "", stored: "mimir", rendered: "jarvis", known: KNOWN };

describe("lastWikiRedirect", () => {
  test("a stored name is encoded, never a second param", () => {
    const known = ["a&wiki=b", "jarvis"];
    expect(lastWikiRedirect({ ...base, stored: "a&wiki=b", known })).toBe("/wiki?wiki=a%26wiki%3Db");
  });
});
