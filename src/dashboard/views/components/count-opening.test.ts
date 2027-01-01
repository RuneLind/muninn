import { afterEach, expect, spyOn, test } from "bun:test";
import { openingCounts, sendOpening } from "./count-opening.ts";

function store(): Pick<Storage, "getItem" | "setItem"> {
  const kept = new Map<string, string>();
  return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) };
}
const refuses: Pick<Storage, "getItem" | "setItem"> = {
  getItem: () => { throw new Error("refused"); },
  setItem: () => { throw new Error("refused"); },
};

let spy: { mockRestore(): void } | undefined;
afterEach(() => spy?.mockRestore());

const UA = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
const PERSON = { webdriver: false, userAgent: UA };

test("an opening counts only with none of the three signs", () => {
  for (const off of [false, true])
    for (const webdriver of [false, true])
      for (const headless of [false, true]) {
        const nav = { webdriver, userAgent: headless ? UA.replace("Chrome/", "HeadlessChrome/") : UA };
        expect(openingCounts(off ? "?count=off" : "?repo=muninn", nav, store())).toBe(!off && !webdriver && !headless);
      }
});

test("count=off is kept for the tab, and for that tab only; another value is not it", () => {
  const tab = store();
  expect(openingCounts("?count=off&repo=muninn", PERSON, tab)).toBe(false);
  expect(openingCounts("?repo=muninn", PERSON, tab)).toBe(false);
  expect(openingCounts("", PERSON, store())).toBe(true);
  expect(openingCounts("?count=on", PERSON, store())).toBe(true);
});

test("a browser that refuses storage still obeys the address and counts the rest", () => {
  for (const s of [refuses, undefined]) {
    expect(openingCounts("?count=off", PERSON, s)).toBe(false);
    expect(openingCounts("", PERSON, s)).toBe(true);
  }
});

test("one JSON POST that names what was opened, and a fetch that throws at once does not get out", () => {
  // A fetch that fails later is in e2e/plans-still.spec.ts: `bun test` does not
  // report the unhandled rejection a page would.
  const sent: Array<[unknown, RequestInit | undefined]> = [];
  spy = spyOn(globalThis, "fetch").mockImplementation(((u: unknown, i?: RequestInit) => {
    sent.push([u, i]);
    throw new Error("at once");
  }) as never);
  expect(() => sendOpening("/api/x/opened", { page: "/x" })).not.toThrow();
  expect(sent).toHaveLength(1);
  expect(sent[0]![0]).toBe("/api/x/opened");
  expect(sent[0]![1]).toMatchObject({ method: "POST", headers: { "content-type": "application/json" }, body: '{"page":"/x"}' });
});
