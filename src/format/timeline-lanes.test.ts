/**
 * The lanes view's labels are the page's own text (a Timeline item, a Query
 * id) and its HTML reaches the reader by `innerHTML`. #948 deleted this file;
 * this pins only the escape (architecture review 2026-12-07, F2).
 */
import { expect, test } from "bun:test";
import { parseBlocks } from "./markdown-ast.ts";
import { timelineLanesHtml } from "./timeline-lanes.ts";

const DAYS = { ref: "2026-10-01", today: "2026-10-01" };

test("a hostile Timeline item and Query id reach the lanes as text, in the title and the visible label", () => {
  const md = [
    "<Timeline>",
    "",
    "- **2026-09-01** — Opened `<img src=x onerror=alert(1)>`",
    '- **2026-09-15** — Renewal "rule" &lt;b&gt;',
    "",
    "</Timeline>",
    "",
    `<Query id="Q<img src=x onerror=alert(1)>" question="How many?" run="2026-09-10" />`,
    "",
    `<Query id="Q-2" question="How many?" run="2026-09-12" />`,
    "",
  ].join("\n");
  const html = timelineLanesHtml(parseBlocks(md), DAYS, "en", (t) => t);
  // The view drew both lanes (the test is not vacuous) …
  expect(html).toContain("tll-timeline");
  expect(html).toContain("tll-queries");
  // … and no hostile tag or attribute break-out reached it.
  expect(html).not.toMatch(/<img|<b>/);
  for (const [, title] of html.matchAll(/title="([^"]*)"/g)) expect(title).not.toMatch(/[<>]/);
});
