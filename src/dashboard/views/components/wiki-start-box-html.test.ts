/** The markup of the box on a wiki's first page: what a config or a page's title writes is text, never markup. */
import { expect, test } from "bun:test";
import { startBoxHtml, startBoxWords, startHitsHtml } from "./wiki-start-box-model.ts";

const TRAP = `<img src=x onerror="alert('1')"> & co`;
const SAFE = "&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt; &amp; co";
const w = startBoxWords("en");

test("the heading, the note and the examples are escaped", () => {
  const html = startBoxHtml({ heading: `H ${TRAP}`, note: `N ${TRAP}`, examples: [`A ${TRAP}`, `B ${TRAP}`], bot: "ola" }, w);
  for (const part of ["H", "N", "A", "B"]) expect(html).toContain(`>${part} ${SAFE}</`);
  expect(html).not.toContain("<img");
});

test("a found page's title, heading and address are escaped, and its lines keep the marks the server made", () => {
  const hit = { relPath: `a/${TRAP}.md`, title: `T ${TRAP}`, heading: `H ${TRAP}`, html: "late <mark>fee</mark> &amp; more" };
  const html = startHitsHtml([hit], (rel) => `/wiki?relPath=${rel}`, true, w);
  expect(html).toContain(`<b>T ${SAFE}</b>`);
  expect(html).toContain(`<i>H ${SAFE}</i>`);
  expect(html).toContain(`href="/wiki?relPath=a/${SAFE}.md" data-relpath="a/${SAFE}.md"`);
  expect(html).toContain("<em>late <mark>fee</mark> &amp; more</em>");
  expect(html).not.toContain("<img");
});
