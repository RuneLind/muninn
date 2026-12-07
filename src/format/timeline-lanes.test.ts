/**
 * The lanes view's labels are the page's own text (a Timeline item, a Query
 * id) and its HTML reaches the reader by `innerHTML`. #948 deleted this file;
 * this pins only the escape (architecture review 2026-12-07, F2).
 */
import { expect, test } from "bun:test";
import { parseBlocks } from "./markdown-ast.ts";
import { timelineLanesHtml } from "./timeline-lanes.ts";
import { parseHtml } from "../test/parsed-html.ts";

const DAYS = { ref: "2026-10-01", today: "2026-10-01" };

test("a hostile Timeline item and Query id reach the lanes as text, in the title and the visible label", () => {
  const md = [
    "<Timeline>",
    "",
    "- **2026-09-01** — Opened `<img src=x onerror=alert(1)>`",
    '- **2026-09-15** — Renewal "rule" &lt;b&gt;',
    '- **2026-09-20** — Closed x" onmouseover="alert(1)',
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
  // A raw `"` would end the title and make the rest an attribute: read as the
  // browser reads it, no element carries a handler and the title holds the
  // whole label, its quotes written as `&quot;`.
  const parsed = parseHtml(html);
  expect(parsed.handlers).toEqual([]);
  expect(parsed.attr("title")).toContain('2026-09-20: Closed x" onmouseover="alert(1)');
  expect(html).toContain('title="2026-09-20: Closed x&quot; onmouseover=&quot;alert(1)"');
  expect(parsed.attr("title")).toContain("2026-09-10: Q<img src=x onerror=alert(1)>");
});
