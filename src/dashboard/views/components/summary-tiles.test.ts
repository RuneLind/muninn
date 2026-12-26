import { expect, test } from "bun:test";
import { escHtml } from "./escape.ts";
import { summaryTilesScript } from "./summary-tiles.ts";

type Tile = { label?: unknown; value?: unknown; sub?: unknown; tone?: string };

/** The builder as a page gets it: with the shared `esc`, and with its own where that is missing. */
function builder(esc?: typeof escHtml): (t: Tile) => string {
  const window: { esc?: typeof escHtml; tileHtml?: (t: Tile) => string } = esc ? { esc } : {};
  new Function("window", summaryTilesScript())(window);
  return window.tileHtml!;
}

for (const [name, tileHtml] of [["the shared esc", builder(escHtml)], ["no shared esc", builder()]] as const) {
  const value = (v: unknown) => /s-tile-value">([^<]*)</.exec(tileHtml({ label: "Goals", value: v }))![1];

  test(`a 0 is written, nothing is nothing: ${name}`, () => {
    expect([0, 12, "0", "", null, undefined].map(value)).toEqual(["0", "12", "0", "", "", ""]);
  });

  test(`the small line: a 0 is one, an empty text is none: ${name}`, () => {
    expect(tileHtml({ label: "Goals", value: 1, sub: 0 })).toContain('<div class="s-tile-sub">0</div>');
    for (const sub of ["", null, undefined]) expect(tileHtml({ label: "Goals", value: 1, sub })).not.toContain("s-tile-sub");
  });

  test(`text is escaped: ${name}`, () => {
    expect(tileHtml({ label: "<b>", value: "<i>", sub: "&" })).toBe(
      '<div class="s-tile"><div class="s-tile-label">&lt;b&gt;</div><div class="s-tile-value">&lt;i&gt;</div><div class="s-tile-sub">&amp;</div></div>',
    );
  });
}
