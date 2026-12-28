import { test, expect } from "bun:test";
import { componentBlockCss } from "../../../format/component-styles.ts";
import { getWikiAssets } from "../wiki-page.ts";
import { renderWikiGardenerPage } from "../wiki-gardener-page.ts";
import { formatWebHtml } from "../../../web/web-format.ts";

// Fix round 1, item 4: every `renderWikiHtml` caller gets the reader markup,
// so a decision's date cell and a case's compact line must be hidden wherever
// the lens CSS is absent — the gardener preview and the digest — or the date
// shows twice.

const HIDE = (scope: string) => `${scope} :is(.dl-when, .cb-line) { display: none; }`;

test("the shared component CSS hides the compact parts by default", () => {
  expect(componentBlockCss(".wiki-article")).toContain(HIDE(".wiki-article"));
});

test("the gardener preview hides the compact parts its reader-path render carries", async () => {
  const preview = formatWebHtml("<DecisionLog>\n\n- **D1** — Regelen gjelder alle saker. Fag, 28.09 (runde 1).\n\n</DecisionLog>", {
    reader: true,
  });
  expect(preview).toContain('class="dl-when"');
  expect(await renderWikiGardenerPage()).toContain(HIDE(".gard-preview"));
});

test("the wiki reader keeps its own sizes and capitals in the boxes the chat and /research share with it", async () => {
  const css = (await getWikiAssets()).css.body, names = ["--box-text-least", "--box-label-case", "--box-label-space"];
  const used = [...css.matchAll(/\.wiki-article [^{}]*\{[^{}]*var\(--box-(?:text|label)-[^{}]*\}/g)].map(([rule]) => rule.replace(/\s+/g, " "));
  // Taken where the reader sets none of the names: 0px is no lower bound.
  expect(used.flatMap((rule) => [...rule.matchAll(/(?:font-size|letter-spacing|text-transform): ([^;]+);/g)].map((m) => m[1]))).toEqual([
    "max(0.75em, var(--box-text-least, 0px))",
    ...Array(2).fill(["max(0.78em, var(--box-text-least, 0px))", "var(--box-label-space, 0.06em)", "var(--box-label-case, uppercase)"]).flat(),
    "max(0.75em, var(--box-text-least, 0px))", "max(0.85em, var(--box-text-least, 0px))",
  ]);
  expect(names.filter((name) => css.includes(`${name}:`)), "set by the reader").toEqual([]);
});
