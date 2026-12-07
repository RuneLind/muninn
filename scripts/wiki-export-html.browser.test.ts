/**
 * The exporter's self-check in real Chromium, as the driver runs it
 * (`checkExport`): what happy-dom cannot show about how Chromium parses the file.
 * Not in the `test` chains (it launches a browser); run it with
 * `bun test scripts/wiki-export-html.browser.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chromium, type Browser } from "@playwright/test";
import { buildStandaloneHtml, checkExport, cleanExport } from "./wiki-export-html-lib.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
});
afterAll(async () => {
  await browser?.close();
});

const head = '<div class="wiki-article-head"><h1>T</h1></div>';

function exported(inner: string, css = ""): string {
  const cleaned = cleanExport({ headHtml: head, articleHtml: `<div class="wiki-article lens-all">${inner}</div>`, darkSvgs: [] });
  return buildStandaloneHtml({ title: "t", description: "", css, ...cleaned, source: "w/p", date: "d" });
}

describe("checkExport in Chromium", () => {
  test("passes a cleaned export whose SVGs hold styles and reader links, and quotes in prose", async () => {
    const html = exported(
      '<svg class="sm"><style>.sm-node>rect{fill:red}</style><a class="sm-node" href="/wiki?wiki=mimir&amp;relPath=x.md"><rect/></a></svg>' +
        '<a href="http://rune-mini-m4:3010/wiki?wiki=mimir&amp;relPath=x.md">m</a>' +
        '<figure class="embed"><iframe title="E" src="/api/wiki/html?relPath=x.html"></iframe></figure><p>quotes src="http://localhost:3010/x"</p>',
    );
    expect(await checkExport(browser, html)).toEqual([]);
  });

  test("a closing style tag in the CSS stays text: the head gains no element", async () => {
    // A synthetic stylesheet text, fed straight to the lib.
    const html = exported("<p>x</p>", ".a{}</style><script>document.title='ran'</script><style>.b{}");
    expect(await checkExport(browser, html)).toEqual([]);
  });

  test("fails a file with an inline script that is not the exporter's, without running it", async () => {
    // What the head <style> escape prevents, built by hand: the self-check is the
    // second wall, and a failed check means the driver writes nothing.
    const html = exported("<p>x</p>").replace("</style>", "</style><script>document.querySelectorAll('script').forEach((s) => s.remove())</script>");
    const problems = await checkExport(browser, html);
    expect(problems).toEqual(["<script> (inline, not the exporter's)"]);
  });
});
