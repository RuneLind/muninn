/**
 * Every `var(--name)` without a fallback, or with a fixed colour as one, names
 * something a file under `src/` defines. A browser drops a rule with an unknown
 * name in silence, and a fixed colour is the same in every theme.
 *
 * It does not look at WHERE a name is defined: one defined on a wiki page only
 * passes on every page.
 */
import { expect, test } from "bun:test";
import { styleSources, withoutComments } from "../../../test/style-source.ts";

/** Names that code puts together, by how they start: what the rest can be, and why. */
const BUILT: Record<string, { rest: string[]; why: string }> = {
  "--pb-": { rest: ["p0", "p1", "p2", "p3"], why: "a plan card's ground, by its priority" },
  "--pb-on-": { rest: ["p0", "p1", "p2", "p3"], why: "the letters on that ground" },
};

const used = (code: string) => [...code.matchAll(/var\(\s*(--[\w-]+)\s*(?:\)|,\s*(?:#|rgb|hsl|okl|color-mix|(?!monospace)[a-z]+\s*\)))/g)].map((m) => m[1]!);
const built = (code: string) => [...code.matchAll(/var\(\s*(--[\w-]*)\$\{/g)].map((m) => m[1]!);
const defined = (code: string) => [...code.matchAll(/(--[\w-]+)["'`\]]*\s*:|setProperty\(\s*["'`](--[\w-]+)/g)].map((m) => m[1] ?? m[2]!);

test("every colour name a rule uses is defined somewhere", async () => {
  const files = await styleSources("src"), names = new Set([...files.values()].flatMap(defined));
  const missing = [...files].flatMap(([file, code]) => [...new Set(used(code))].filter((n) => !names.has(n)).map((n) => `${file} ${n}`));
  expect(missing).toEqual([]);
  expect(new Set([...files.values()].flatMap(built)), "names put together by code").toEqual(new Set(Object.keys(BUILT)));
  expect(Object.entries(BUILT).flatMap(([start, { rest }]) => rest.map((r) => start + r)).filter((n) => !names.has(n))).toEqual([]);
  expect(names.size).toBeGreaterThan(100);
});

test("a comment neither uses nor defines a name", () => {
  const code = withoutComments("/* var(--a) --b: 1 */\n// --c: 2\nroute('**/*'); x = `color: var(--d); border-color: var(--f, #d29922); font: var(--g, monospace) var(--h, orange) var(--i, color-mix(in srgb, red 5%, blue)) var(--j, var(--d)) var(--k, 300px); --e: 3`; /* end */");
  expect([used(code), defined(code)]).toEqual([["--d", "--f", "--h", "--i", "--d"], ["--e"]]);
});
