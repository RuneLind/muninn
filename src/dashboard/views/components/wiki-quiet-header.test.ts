/**
 * The status line reaches the DOM by `innerHTML`, and a blocked plan's reason
 * is cut out of the author's `status_note`, unescaped (`blockedReason` says
 * so). #948 deleted the only test that held its escape (architecture review
 * 2026-12-07, F2); the note's `title` attribute is covered by
 * `e2e/wiki-status-facet.spec.ts`.
 */
import { expect, test } from "bun:test";
import { SL_REASON_CLASS, statusLineHtml } from "./wiki-quiet-header.ts";

test("a blocked plan's reason reaches the status line escaped", () => {
  const html = statusLineHtml(
    { plan_status: "blocked", status_date: "2026-11-01", status_note: "blocked on <img src=x onerror=alert(1)> review" },
    "en",
    new Date("2026-12-01T12:00:00Z"),
  );
  // The reason span rendered (the test is not vacuous) …
  expect(html).toContain(SL_REASON_CLASS);
  // … and the note's tag did not.
  expect(html).not.toContain("<img");
});
