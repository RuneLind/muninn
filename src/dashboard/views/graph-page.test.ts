/**
 * The graph page's detail panel links a node's `url`, which is the stored
 * document's url, of any scheme; it reaches the DOM by `innerHTML`. Its A3
 * href gate (architecture review 2026-11-16, #887) had no test, and no test
 * imported this page (2026-12-07 review, F3). The page's own `showDetail` and
 * the function bound to `graphSafeHref` are cut out of the rendered page by
 * brace matching, not by comments or indentation, and run against stubs with
 * the page's real `esc`, so the gate and the escape are tested as they ship.
 */
import { expect, test } from "bun:test";
import { renderGraphPage } from "./graph-page.ts";
import { escHtml } from "./components/escape.ts";
import { parseHtml } from "../../test/parsed-html.ts";

/** The source from `from` up to the `}` closing the first `{` after it,
 *  skipping strings, template literals and comments. */
function cutBraced(src: string, from: number): string {
  let depth = 0;
  for (let i = src.indexOf("{", from); i >= 0 && i < src.length; i++) {
    const c = src[i]!;
    if (c === "/" && src[i + 1] === "/") i = src.indexOf("\n", i);
    else if (c === "/" && src[i + 1] === "*") i = src.indexOf("*/", i) + 1;
    else if (c === "'" || c === '"' || c === "`") {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++;
    } else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return src.slice(from, i + 1);
    if (i < 0) break;
  }
  throw new Error("unbalanced braces");
}

async function loadShowDetail(): Promise<(node: Record<string, unknown>) => string> {
  const page = await renderGraphPage();
  const start = page.indexOf("function showDetail(");
  const gateDecl = /\bgraphSafeHref\s*=\s*/.exec(page);
  if (start < 0 || !gateDecl) throw new Error("showDetail or the graphSafeHref binding not found in the rendered page");
  const fn = cutBraced(page, start);
  // The bound value is a function expression (the page interpolates
  // `isSafeLinkHref.toString()`): cut it whole, whatever its name.
  const gate = cutBraced(page, gateDecl.index + gateDecl[0].length);
  const panel = { innerHTML: "", querySelectorAll: () => [] };
  const run = new Function(
    "panel",
    "esc",
    `var graphSafeHref = (${gate});
     var getNeighborData = function() { return []; };
     var catColor = function() { return '#000'; };
     var commColor = catColor;
     var communityMap = new Map();
     var selectedCollection = function() { return 'c'; };
     var detailContent = panel;
     var detailPanel = { classList: { add: function() {} } };
     ${fn}
     return showDetail;`,
  )(panel, escHtml) as (node: Record<string, unknown>) => void;
  return (node) => {
    run(node);
    return panel.innerHTML;
  };
}

test("a node's javascript: url renders no live href; an https one links, its quotes escaped", async () => {
  const show = await loadShowDetail();
  const source = (html: string) => {
    const parsed = parseHtml(html);
    expect(parsed.handlers).toEqual([]);
    return parsed.attr("href").filter((h) => !h.startsWith("/search/"));
  };
  const node = { id: "n1", title: "T", category: "ai" };
  expect(source(show({ ...node, url: "javascript:alert(1)" }))).toEqual([]);
  // The https url passes the gate, so only the escape keeps its `"` from
  // ending the href and opening a handler.
  const good = 'https://example.com/a?q=x" onmouseover="alert(1)';
  const html = show({ ...node, url: good });
  expect(source(html)).toEqual([good]);
  expect(html).toContain('href="https://example.com/a?q=x&quot; onmouseover=&quot;alert(1)"');
});
