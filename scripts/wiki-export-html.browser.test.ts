/**
 * The exporter's self-check in real Chromium, as the driver runs it
 * (`checkExport`): what happy-dom cannot show about how Chromium parses the file.
 * Not in the `test` chains (it launches a browser); run it with
 * `bun test scripts/wiki-export-html.browser.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const READER = "http://localhost:3010";

function exported(inner: string, css = ""): string {
  const cleaned = cleanExport({ headHtml: head, articleHtml: `<div class="wiki-article lens-all">${inner}</div>`, darkSvgs: [], readerOrigin: READER });
  return buildStandaloneHtml({ title: "t", description: "", css, ...cleaned, source: "w/p", date: "d" });
}

describe("checkExport in Chromium", () => {
  test("passes a cleaned export whose SVGs hold styles and reader links, and quotes in prose", async () => {
    const html = exported(
      '<svg class="sm"><style>.sm-node>rect{fill:red}</style><a class="sm-node" href="/wiki?wiki=mimir&amp;relPath=x.md"><rect/></a></svg>' +
        '<a href="http://rune-mini-m4:3010/wiki?wiki=mimir&amp;relPath=x.md">m</a>' +
        '<figure class="embed"><iframe title="E" src="/api/wiki/html?relPath=x.html"></iframe></figure><p>quotes src="http://localhost:3010/x"</p>',
    );
    expect(await checkExport(browser, html, READER)).toEqual([]);
  });

  test("a closing style tag in the CSS stays text: the head gains no element", async () => {
    // A synthetic stylesheet text, fed straight to the lib.
    const html = exported("<p>x</p>", ".a{}</style><script>document.title='ran'</script><style>.b{}");
    expect(await checkExport(browser, html, READER)).toEqual([]);
  });

  test("fails a file with an inline script that is not the exporter's, without running it", async () => {
    // What the head <style> escape prevents, built by hand: the self-check is the
    // second wall, and a failed check means the driver writes nothing.
    const html = exported("<p>x</p>").replace("</style>", "</style><script>document.querySelectorAll('script').forEach((s) => s.remove())</script>");
    const problems = await checkExport(browser, html, READER);
    expect(problems).toEqual(["<script> (inline, not the exporter's)"]);
  });

  // Well-known active-content vectors, each put into the file past the cleanup, as
  // Chromium parses them with scripts off. Each must fail the check on its own.
  const vectors = [
    '<div><template shadowrootmode="open"><img src="x" onerror="1"></template></div>',
    '<div><template shadowrootmode="closed"><img src="x" onerror="1"></template></div>',
    '<iframe srcdoc="&lt;p&gt;x"></iframe>',
    '<iframe src="data:text/html,x"></iframe>',
    '<object data="data:text/html,x"></object>',
    '<embed src="data:image/svg+xml,x">',
    '<svg><a><set attributeName="href" to="javascript:void 0"></set><text y="9">x</text></a></svg>',
    '<svg><a><animate attributeName="xlink:href" values="javascript:void 0"></animate><text y="9">x</text></a></svg>',
    "<noscript><p>x</p></noscript>",
    '<meta http-equiv="refresh" content="0;url=http://localhost:3010/wiki">',
    '<base href="https://example.com/">',
    '<a href="https://example.com/" ping="http://localhost:3010/p">a</a>',
    '<img srcset="https://example.com/a.png 1x, http://192.168.1.2/b.png 2x">',
    '<img srcset="https://example.com/a.png 1x ((x), http://127.0.0.1:9/srcset.gif 2x">',
    '<img srcset="https://example.com/a.png, http://10.0.0.1/b.png 2x">',
    '<img src="https://example.com/a.png" attributionsrc="http://10.0.0.1/r">',
    '<a href="https://example.com/" attributionsrc="http://10.0.0.1/r">a</a>',
    '<div style="background:url(http://10.0.0.1/b.png)">x</div>',
    '<div x-made-up="see http://10.0.0.1/a">x</div>',
    '<img srcset="https://example.com/a.png 1x ((x), /wiki/b.png 2x">',
    '<img srcset="https://example.com/a.png, /wiki/b.png 2x">',
    '<img src="https://example.com/a.png" attributionsrc="">',
    '<div style="background:\\75 rl(\\68 ttp://10.0.0.1/b)">x</div>',
    '<div style="background:\\75 rl(\\68\\74\\74\\70:\\2f\\2f 10.0.0.1/b)">x</div>',
  ];
  test("fails a file carrying any known active-content vector", async () => {
    const slipped: string[] = [];
    for (const v of vectors) if ((await checkExport(browser, exported("<p>slot</p>").replace("<p>slot</p>", v), READER)).length === 0) slipped.push(v);
    expect(slipped).toEqual([]);
  });

  test("a link on the export's own origin fails the check; a reader path on another public host passes", async () => {
    const origin = "https://muninn.team.example";
    const own = exported("<p>slot</p>").replace("<p>slot</p>", `<a href="${origin}/%77iki?wiki=mimir">a</a>`);
    expect(await checkExport(browser, own, origin)).toHaveLength(1);
    expect(await checkExport(browser, exported('<a href="https://reader.team.example/wiki?wiki=mimir&amp;relPath=x.md">b</a>'), origin)).toEqual([]);
  });
});

// The driver's gate, end to end: a vector Chromium acts on from a file:// page.
// A loopback server stands in for a private host and counts what reaches it; each
// vector is opened twice, once ungated (the control: it does fetch) and once only
// if checkExport passes it, as the driver writes a file only then.
describe("an export opened from file:// makes no request to a private host", () => {
  const hits: string[] = [];
  let server: ReturnType<typeof Bun.serve>;
  let dir: string;
  beforeAll(() => {
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (hits.push(new URL(req.url).pathname), new Response("", { status: 204 })) });
    dir = mkdtempSync(join(tmpdir(), "wiki-export-file-"));
  });
  afterAll(() => {
    server?.stop(true);
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const priv = () => `http://127.0.0.1:${server.port}`;
  const cases: Array<[name: string, vector: () => string, click?: string]> = [
    ["srcset after ((", () => `<img srcset="https://example.invalid/a.png 1x ((x), ${priv()}/srcset.gif 2x">`],
    ["attributionsrc on img", () => `<img src="https://example.invalid/a.png" attributionsrc="${priv()}/attr-img">`],
    ["attributionsrc on a", () => `<a id="go" href="https://example.invalid/" attributionsrc="${priv()}/attr-a">a</a>`, "#go"],
  ];

  async function openFile(html: string, click?: string): Promise<void> {
    const file = join(dir, `x-${Math.random().toString(36).slice(2)}.html`);
    writeFileSync(file, html);
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await page.goto(`file://${file}`);
      if (click) await page.click(click, { noWaitAfter: true }).catch(() => {});
      await page.waitForTimeout(800);
    } finally {
      await ctx.close();
    }
  }

  for (const [name, vector, click] of cases) {
    test(name, async () => {
      const html = exported("<p>slot</p>").replace("<p>slot</p>", vector());
      hits.length = 0;
      await openFile(html, click);
      // The control: the vector does reach the private host when the file is opened.
      expect(hits.length).toBeGreaterThan(0);
      hits.length = 0;
      const problems = await checkExport(browser, html, READER);
      if (problems.length === 0) await openFile(html, click);
      expect(hits).toEqual([]);
    });
  }
});
