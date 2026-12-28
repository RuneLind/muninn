import { describe, expect, test } from "bun:test";
import { escHtml } from "./escape.ts";
import { memsearchPanelScript } from "./memsearch-panel.ts";
import { searchRowFacts, searchRowTitle } from "./search-result-view.ts";
import { searchResultsScript } from "./search-results.ts";

describe("searchRowTitle", () => {
  test.each([
    ["the document's own title", { title: "2026-11-07-tides.mdx", metadata: { title: " Tides for agents " } }, "Tides for agents"],
    ["no title of its own: the file name without its extension", { title: "Tides, v1.2 explained.md", metadata: { date: "2026-01-01" } }, "Tides, v1.2 explained"],
    ["an .html file", { title: "tides.html" }, "tides"],
    ["a .txt file", { title: "tides.txt" }, "tides"],
    ["another kind of file keeps its extension", { title: "tides.json" }, "tides.json"],
    ["a title that is not text", { title: "tides.md", metadata: { title: ["a"] } }, "tides"],
    ["no metadata", { title: "tides.md" }, "tides"],
    ["nothing at all", { title: null, metadata: null }, "Untitled"],
  ])("%s", (_, row, title) => expect(searchRowTitle(row)).toBe(title));
});

test("searchRowFacts keeps the date and the author a document has, in that order", () => {
  expect(searchRowFacts({ metadata: { author: " Berit Quay ", date: "2026-07-05", category: "ai" } })).toEqual(["2026-07-05", "Berit Quay"]);
  expect(searchRowFacts({ metadata: { author: "", date: 7 } })).toEqual([]);
  expect(searchRowFacts({ metadata: null })).toEqual([]);
});

test("searchRowFacts leaves out huginn's modifiedTime, which is mostly when huginn wrote its own copy", () => {
  const row = { modifiedTime: "2026-07-05T23:30:00", metadata: { author: "Berit Quay" } };
  expect(searchRowFacts(row)).toEqual(["Berit Quay"]);
});

test("a collection, a memory's user and its tag may end in dots, and have the whole name as title", () => {
  const drawn = (script: string, call: string) => {
    const el = { innerHTML: "" };
    new Function("document", "esc", "onSectionActivate", `${script}\n${call}`)({ getElementById: () => el }, escHtml, () => {});
    return el.innerHTML;
  };
  const long = 'letters "from" the harbour';
  const whole = `title="${escHtml(long)}">${escHtml(long)}<`;
  expect(drawn(searchResultsScript(), `renderResults(${JSON.stringify([{ collection: long }])}, "", false)`)).toContain(`badge-collection" ${whole}`);
  const memory = drawn(memsearchPanelScript(), `msRenderResults(${JSON.stringify([{ username: long, tags: [long] }])}, "")`);
  expect(memory).toContain(`ms-badge-user" ${whole}`);
  expect(memory).toContain(`ms-badge-tag" ${whole}`);
});
