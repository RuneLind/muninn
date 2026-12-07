/**
 * The wiki home's Stale tab reaches the DOM by `innerHTML`, so a page's title
 * and path (author-controlled) must arrive escaped. Restored after #948, which
 * deleted this file and with it the only escaping test (architecture review
 * 2026-12-07, F2).
 */
import { expect, test } from "bun:test";
import { staleHomeBodyHtml } from "./wiki-stale-summary.ts";

const HOSTILE = `<img src=x onerror=alert(1)>"'`;

test("the home tab escapes a page's title, path and the error text", () => {
  const html = staleHomeBodyHtml({
    pages: [{ relPath: `plans/${HOSTILE}.md`, title: HOSTILE, staleLines: 1, toCheck: 0, changed: true }],
    totals: { staleLines: 1, toCheck: 0 },
  });
  // The row rendered at all (the test is not vacuous) …
  expect(html).toContain("wiki-stale-home-row");
  // … and no hostile tag or attribute break-out reached it.
  expect(html).not.toContain("<img");
  expect(html).not.toMatch(/data-relpath="[^"]*"'/);
  expect(staleHomeBodyHtml({ error: HOSTILE })).not.toContain("<img");
});
