/**
 * The graph page's detail panel links a node's `url`, which is the stored
 * document's url, of any scheme; it reaches the DOM by `innerHTML`. Its A3
 * href gate (architecture review 2026-11-16, #887) had no test, and no test
 * imported this page (2026-12-07 review, F3). The page's own `showDetail` and
 * `graphSafeHref` are cut out of the rendered page and run against stubs, so
 * the gate is tested as it ships.
 */
import { expect, test } from "bun:test";
import { renderGraphPage } from "./graph-page.ts";

async function loadShowDetail(): Promise<(node: Record<string, unknown>) => string> {
  const page = await renderGraphPage();
  // The gate is a function's source, several lines long; the comment after it ends it.
  const gate = /var graphSafeHref = [\s\S]*?\n\s*\/\/ Category colors/.exec(page)?.[0];
  const start = page.indexOf("function showDetail(node) {");
  // The function ends at the first line holding only its four-space-indented `}`.
  const end = page.indexOf("\n    }\n", start);
  if (!gate || start < 0 || end < 0) throw new Error("showDetail or graphSafeHref not found in the rendered page");
  const fn = page.slice(start, end + "\n    }".length);
  const panel = { innerHTML: "", querySelectorAll: () => [] };
  const run = new Function(
    "panel",
    `var esc = function(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
     ${gate}
     var getNeighborData = function() { return []; };
     var catColor = function() { return '#000'; };
     var commColor = catColor;
     var communityMap = new Map();
     var selectedCollection = function() { return 'c'; };
     var detailContent = panel;
     var detailPanel = { classList: { add: function() {} } };
     ${fn}
     return showDetail;`,
  )(panel) as (node: Record<string, unknown>) => void;
  return (node) => {
    run(node);
    return panel.innerHTML;
  };
}

test("a node's javascript: url renders no live href; an https one links", async () => {
  const show = await loadShowDetail();
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!);
  const node = { id: "n1", title: "T", category: "ai" };
  expect(hrefs(show({ ...node, url: "javascript:alert(1)" })).filter((h) => !h.startsWith("/search/"))).toEqual([]);
  expect(hrefs(show({ ...node, url: "https://example.com/a" })).filter((h) => !h.startsWith("/search/"))).toEqual(["https://example.com/a"]);
});
