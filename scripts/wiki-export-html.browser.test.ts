/**
 * The exporter's self-check in real Chromium, as the driver runs it
 * (`checkExport`): what happy-dom cannot show about how Chromium parses the file.
 * Not in the `test` chains (it launches a browser); run it with
 * `bun test scripts/wiki-export-html.browser.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { testTempDirSync } from "../src/test/temp-dir.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "@playwright/test";
import * as lib from "./wiki-export-html-lib.ts";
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

  test("passes prose in attributes a browser never loads: the page description, titles, data attributes", async () => {
    // The description of a real mimir page, which a URL scan of every attribute read as `http://`.
    const html = buildStandaloneHtml({
      title: "t",
      description: "Agent-native plan: the /visual-plan // /visual-recap skills",
      css: "",
      ...cleanExport({
        headHtml: head,
        articleHtml:
          '<div class="wiki-article lens-all"><span title="a // b">1</span><span title="use url(x) in CSS">2</span><img src="data:image/png;base64,AA==" alt="Data:Overview">' +
          '<span title="see http://localhost:3010/wiki" data-question-choices="Keep http://localhost:3010 | //drop it">3</span></div>',
        darkSvgs: [],
        readerOrigin: READER,
      }),
      source: "w/p",
      date: "d",
    });
    expect(await checkExport(browser, html, READER)).toEqual([]);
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
    dir = testTempDirSync(join(tmpdir(), "wiki-export-file-"));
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
    // CSS in a style attribute and in an SVG presentation attribute.
    ["style background-image", () => `<div style="background-image:url(${priv()}/s-bg)">x</div>`],
    ["style image-set string", () => `<div style="background-image:image-set(&quot;${priv()}/s-set&quot; 1x)">x</div>`],
    ["style list-style-image", () => `<ul><li style="list-style-image:url('${priv()}/s-list')">x</li></ul>`],
    ["style content", () => `<div style="content:url(${priv()}/s-content)">x</div>`],
    ["style escaped url", () => `<div style="background:\\75 rl(${priv()}/s-esc)">x</div>`],
    ["svg fill url", () => `<svg><rect width="9" height="9" fill="url(${priv()}/s-fill.svg#g)"></rect></svg>`],
    ["svg mask url", () => `<svg><rect width="9" height="9" mask="url(${priv()}/s-mask.svg#m)"></rect></svg>`],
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

// The enumeration's proof. Every attribute name a browser might know, each put alone
// on a representative element with a loopback URL as its value (raw, and as CSS
// `url(…)`), in a file opened from file:// with nothing checked first. The loopback
// server records which element and attribute each request came from. A clickable
// element carries every attribute at once and is clicked; the attributes that fired
// are removed and it is clicked again, so one that another masks (`href` over
// `xlink:href`) still shows. Every attribute that caused a request must be on
// URL_ATTRIBUTES, and checkExport must fail the element that carries it.
describe("URL_ATTRIBUTES covers every attribute Chromium loads or navigates from", () => {
  const hits = new Set<string>();
  let server: ReturnType<typeof Bun.serve>;
  let dir: string;
  beforeAll(() => {
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (hits.add(decodeURIComponent(new URL(req.url).pathname)), new Response("", { status: 204 })) });
    dir = testTempDirSync(join(tmpdir(), "wiki-export-enum-"));
  });
  afterAll(() => {
    server?.stop(true);
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  // HTML's attribute index, its obsolete and non-conforming features, Chromium's own,
  // SVG 2 and MathML attributes, and names no browser knows.
  const NAMES = [
    "abbr accept accept-charset accesskey action allow allowfullscreen alpha alt as async autocapitalize autocomplete autocorrect autofocus autoplay blocking charset checked cite class closedby color colorspace cols colspan command commandfor content contenteditable controls coords crossorigin data datetime decoding default defer dir dirname disabled download draggable enctype enterkeyhint fetchpriority for form formaction formenctype formmethod formnovalidate formtarget headers height hidden high href hreflang http-equiv id imagesizes imagesrcset inert inputmode integrity is ismap itemid itemprop itemref itemscope itemtype kind label lang list loading loop low max maxlength media method min minlength multiple muted name nomodule nonce novalidate open optimum pattern ping placeholder playsinline popover popovertarget popovertargetaction poster preload readonly referrerpolicy rel required reversed rows rowspan sandbox scope selected shadowrootmode shape size sizes slot span spellcheck src srcdoc srclang srcset start step style tabindex target title translate type usemap value width wrap writingsuggestions",
    "align alink archive axis background bgcolor border bordercolor cellpadding cellspacing char charoff classid clear code codebase codetype compact declare dynsrc event face frame frameborder hspace language link longdesc lowsrc manifest marginheight marginwidth nohref noshade nowrap profile rev rules scheme scrolling standby summary text urn valign valuetype version vlink vspace datasrc datafld icon radiogroup pluginspage pluginurl xml:base xmlns",
    "attributionsrc sharedstoragewritable browsingtopics adauctionheaders credentialless csp anonymous privatetoken allowpaymentrequest disablepictureinpicture disableremoteplayback controlslist webkitdirectory incremental results autosave focusgroup interestfor anchor elementtiming part exportparts virtualkeyboardpolicy",
    "xlink:href xlink:role xlink:arcrole xlink:show xlink:actuate requiredExtensions systemLanguage clip-path mask filter fill stroke marker-start marker-mid marker-end cursor color-profile from to by values attributeName begin dur transform viewBox d x y path rotate result in in2 preserveAspectRatio mathbackground mathcolor display mathvariant actiontype",
    "x-made-up url uri source image imgsrc data-src data-href data-url aria-label aria-describedby aria-details role",
  ]
    .join(" ")
    .split(" ");

  // Per element, its markup with `{A}` where the attribute goes and `{N}` for a unique id.
  const LOAD: Record<string, string> = {
    img: '<img {A} width="8" height="8">',
    "input-image": '<input type="image" {A}>',
    iframe: "<iframe {A}></iframe>",
    object: "<object {A}></object>",
    embed: "<embed {A}>",
    video: "<video {A}></video>",
    audio: "<audio {A}></audio>",
    "picture-source": '<picture><source {A}><img width="8" height="8"></picture>',
    "video-source": "<video><source {A}></video>",
    track: '<video><track default kind="subtitles" {A}></video>',
    script: "<script {A}></script>",
    "link-stylesheet": '<link rel="stylesheet" {A}>',
    "link-icon": '<link rel="icon" {A}>',
    "link-preload": '<link rel="preload" as="image" {A}>',
    "link-prefetch": '<link rel="prefetch" {A}>',
    "link-modulepreload": '<link rel="modulepreload" {A}>',
    table: "<table {A}><tr><td>x</td></tr></table>",
    td: "<table><tr><td {A}>x</td><th>y</th></tr></table>",
    th: "<table><tr><th {A}>x</th></tr></table>",
    blockquote: "<blockquote {A}>x</blockquote>",
    div: "<div {A}>x</div>",
    a: "<a {A}>x</a>",
    form: "<form {A}><button>x</button></form>",
    button: "<form><button {A}>x</button></form>",
    input: "<input {A}>",
    "svg-root": '<svg {A} width="8" height="8"></svg>',
    "svg-image": '<svg><image {A} width="8" height="8"></image></svg>',
    "svg-use": "<svg><use {A}></use></svg>",
    "svg-feimage": '<svg><filter id="f{N}"><feImage {A}></feImage></filter><rect width="8" height="8" filter="url(#f{N})"></rect></svg>',
    "svg-rect": '<svg><rect {A} width="8" height="8"></rect></svg>',
    "svg-text": '<svg><text {A} y="8">x</text></svg>',
    "svg-textpath": '<svg><path id="p{N}" d="M0 8L80 8"></path><text><textPath {A}>x</textPath></text></svg>',
    "svg-mpath": '<svg><circle r="2"><animateMotion dur="1s"><mpath {A}></mpath></animateMotion></circle></svg>',
    "svg-lineargradient": '<svg><linearGradient id="g{N}" {A}></linearGradient><rect width="8" height="8" fill="url(#g{N})"></rect></svg>',
    "svg-radialgradient": '<svg><radialGradient id="r{N}" {A}></radialGradient><rect width="8" height="8" fill="url(#r{N})"></rect></svg>',
    "svg-pattern": '<svg><pattern id="t{N}" width="8" height="8" {A}></pattern><rect width="8" height="8" fill="url(#t{N})"></rect></svg>',
    "svg-filter": '<svg><filter id="i{N}" {A}></filter><rect width="8" height="8" filter="url(#i{N})"></rect></svg>',
    "svg-script": "<svg><script {A}></script></svg>",
    "svg-a": '<svg><a {A}><text y="8">x</text></a></svg>',
    "svg-set-fill": '<svg><rect width="8" height="8"><set attributeName="fill" {A}></set></rect></svg>',
    "svg-animate-filter": '<svg><rect width="8" height="8"><animate attributeName="filter" dur="1s" {A}></animate></rect></svg>',
    math: "<math {A}><mi>x</mi></math>",
    "math-mi": "<math><mi {A}>x</mi></math>",
  };
  const CLICK: Record<string, string> = {
    a: '<a id="go" {A}>x</a>',
    "svg-a": '<svg width="80" height="40"><a id="go" {A}><text y="20">xxxxx</text></a></svg>',
    form: '<form {A}><button id="go">x</button></form>',
    button: '<form><button id="go" {A}>x</button></form>',
    "input-submit": '<form><input id="go" type="submit" {A}></form>',
    "input-image": '<form><input id="go" type="image" alt="go" {A}></form>',
    area: '<img id="go" usemap="#m" width="40" height="40" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><map name="m"><area shape="rect" coords="0,0,40,40" {A}></map>',
    math: '<math id="go" {A}><mi>xxxxx</mi></math>',
    "math-mrow": '<math><mrow id="go" {A}><mi>xxxxx</mi></mrow></math>',
  };
  // The document's own elements, which a file has once: every attribute at once, as
  // the clicked elements, and the tag in an export it goes on.
  const ROOT: Record<string, [doc: string, exportTag: string]> = {
    body: ['<!DOCTYPE html><html><head><meta charset="utf-8"></head><body {A}><p>x</p></body></html>', "<body>"],
    html: ['<!DOCTYPE html><html {A}><head><meta charset="utf-8"></head><body><p>x</p></body></html>', '<html lang="en">'],
    head: ['<!DOCTYPE html><html><head {A}><meta charset="utf-8"></head><body><p>x</p></body></html>', "<head>"],
  };
  // Left off the clicked and root elements because they stop the click or the paint
  // (hide, disable, detach from the form, make editable, turn the button into a
  // command, fail SVG's conditional processing) or are the element's fixed markup;
  // each is on the load matrix above.
  const NO_CLICK = new Set(["hidden", "inert", "disabled", "popover", "contenteditable", "form", "command", "commandfor", "interestfor", "requiredExtensions", "systemLanguage", "type", "id", "usemap", "shape", "coords"]);

  type Variant = "raw" | "css";
  const VARIANTS: Variant[] = ["raw", "css"];
  const lo = () => `http://127.0.0.1:${server.port}`;
  const value = (v: Variant, path: string) => (v === "raw" ? `${lo()}${path}` : `url(${lo()}${path})`);
  const attr = (name: string, v: string) => `${name}="${v.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`;

  async function open(html: string, click: boolean): Promise<void> {
    const file = join(dir, `e-${Math.random().toString(36).slice(2)}.html`);
    writeFileSync(file, html.startsWith("<!DOCTYPE") ? html : `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`);
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await page.goto(`file://${file}`, { waitUntil: "load", timeout: 20_000 }).catch(() => {});
      if (click) await page.click("#go", { noWaitAfter: true, timeout: 2_000 }).catch(() => {});
      await page.waitForTimeout(click ? 600 : 1_500);
    } finally {
      await ctx.close();
    }
  }

  // Each request reaches the server as `/<variant>/<element>/<attribute>`.
  type Hit = { variant: Variant; element: string; name: string; click: boolean };
  const found: Hit[] = [];
  const parse = (h: string) => h.split("/") as [string, Variant, string, string];

  test("every attribute that made Chromium send a request is on URL_ATTRIBUTES", async () => {
    for (const [element, tpl] of Object.entries(LOAD)) {
      hits.clear();
      let n = 0;
      const body = NAMES.flatMap((name) => VARIANTS.map((v) => tpl.replaceAll("{N}", String(n++)).replace("{A}", attr(name, value(v, `/${v}/${element}/${name}`))))).join("\n");
      await open(body, false);
      for (const h of hits) {
        const [, variant, el, name] = parse(h);
        if (el === element && name) found.push({ variant, element, name, click: false });
      }
    }
    // Every attribute at once; those that fired come off and the rest go again.
    const peeled: Array<[element: string, tpl: string, click: boolean]> = [
      ...Object.entries(CLICK).map(([e, t]): [string, string, boolean] => [e, t, true]),
      ...Object.entries(ROOT).map(([e, [t]]): [string, string, boolean] => [e, t, false]),
    ];
    for (const [element, tpl, click] of peeled) {
      for (const variant of VARIANTS) {
        const names = NAMES.filter((x) => !NO_CLICK.has(x));
        for (let round = 0; round < 8; round++) {
          hits.clear();
          await open(tpl.replace("{A}", names.map((name) => attr(name, value(variant, `/${variant}/${element}/${name}`))).join(" ")), click);
          const fresh = [...hits].map(parse).filter(([, v, el, name]) => v === variant && el === element && names.includes(name)).map(([, , , name]) => name);
          if (fresh.length === 0) break;
          for (const name of new Set(fresh)) {
            found.push({ variant, element, name, click });
            names.splice(names.indexOf(name), 1);
          }
        }
      }
    }
    const listed = new Set([...lib.URL_ATTRIBUTES.whole, ...lib.URL_ATTRIBUTES.srcset, ...lib.URL_ATTRIBUTES.css].map((x) => x.toLowerCase()));
    const loaded = [...new Set(found.map((h) => h.name.toLowerCase()))].sort();
    console.log(`loaded or navigated from: ${loaded.join(", ")}\n${found.map((h) => `${h.click ? "click" : "load"} ${h.variant} ${h.element} ${h.name}`).sort().join("\n")}`);
    // The matrix ran: the attributes everyone knows fired.
    expect(loaded).toEqual(expect.arrayContaining(["src", "href", "srcset", "poster", "data", "action", "formaction", "ping", "attributionsrc", "background"]));
    expect(loaded.filter((name) => !listed.has(name))).toEqual([]);
  }, 600_000);

  test("checkExport fails every element and attribute that made Chromium send a request", async () => {
    expect(found.length).toBeGreaterThan(0);
    const passed: string[] = [];
    for (const h of found) {
      const a = attr(h.name, value(h.variant, `/${h.variant}/${h.element}/${h.name}`));
      const root = ROOT[h.element];
      const html = root
        ? exported("<p>x</p>").replace(root[1], root[1].replace(">", ` ${a}>`))
        : exported("<p>slot</p>").replace("<p>slot</p>", ((h.click ? CLICK : LOAD)[h.element] ?? "").replaceAll("{N}", "0").replace("{A}", a));
      if ((await checkExport(browser, html, READER)).length === 0) passed.push(`${h.click ? "click" : "load"} ${h.variant} ${h.element} ${h.name}`);
    }
    expect(passed).toEqual([]);
  }, 600_000);
});
