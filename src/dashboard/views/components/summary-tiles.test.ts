import { join } from "node:path";
import { expect, test } from "bun:test";
import { summaryTilesHtml, summaryTilesScript, tileHtml, type Tile } from "./summary-tiles.ts";

/** The function as a page gets it: from its source. */
function inThePage(): (t: Tile) => string {
  const window: { tileHtml?: (t: Tile) => string } = {};
  new Function("window", summaryTilesScript())(window);
  return window.tileHtml!;
}

for (const [name, tile] of [["on the server", tileHtml], ["in the page", inThePage()]] as const) {
  const value = (v: unknown) => /s-tile-value">([^<]*)</.exec(tile({ label: "Goals", value: v }))![1];

  test(`a 0 is written, nothing is nothing: ${name}`, () => {
    expect([0, 12, "0", "", null, undefined].map(value)).toEqual(["0", "12", "0", "", "", ""]);
  });

  test(`the small line: a 0 is one, an empty text is none: ${name}`, () => {
    expect(tile({ label: "Goals", value: 1, sub: 0 })).toContain('<div class="s-tile-sub">0</div>');
    for (const sub of ["", null, undefined]) expect(tile({ label: "Goals", value: 1, sub })).not.toContain("s-tile-sub");
  });

  test(`a small line with an id is there to be filled: ${name}`, () => {
    expect(tile({ label: "Goals", value: 1, sub: "", subId: "later" })).toContain('<div class="s-tile-sub" id="later"></div>');
  });

  test(`text is escaped: ${name}`, () => {
    expect(tile({ label: "<b>", value: "<i>", sub: "&" })).toBe(
      '<div class="s-tile"><div class="s-tile-label">&lt;b&gt;</div><div class="s-tile-value">&lt;i&gt;</div><div class="s-tile-sub">&amp;</div></div>',
    );
  });

  test(`a box to press is a button with only what a button may hold: ${name}`, () => {
    expect(tile({ label: "Failed", value: 2, id: "n", labelId: "l", tone: "error", onclick: "show('a')", title: 'Say "what"' })).toBe(
      '<button type="button" class="s-tile s-tile-error" onclick="show(&#39;a&#39;)" title="Say &quot;what&quot;">' +
        '<span class="s-tile-label" id="l">Failed</span><span class="s-tile-value" id="n">2</span></button>',
    );
  });
}

test("the strip holds its boxes, or none until the page has its numbers", () => {
  expect(summaryTilesHtml("bar", [{ label: "A", value: 1 }])).toBe(`<div class="summary-tiles" id="bar">${tileHtml({ label: "A", value: 1 })}</div>`);
  expect(summaryTilesHtml("bar")).toBe('<div class="summary-tiles" id="bar"></div>');
});

test("no page writes a box of its own", async () => {
  const views = join(import.meta.dir, ".."), writers: string[] = [];
  for await (const file of new Bun.Glob("**/*.ts").scan(views)) {
    if (!file.endsWith(".test.ts") && /["'` ]s-tile-value["'` ]/.test(await Bun.file(join(views, file)).text())) writers.push(file);
  }
  expect(writers).toEqual(["components/summary-tiles.ts"]);
});
