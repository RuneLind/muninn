import { describe, expect, test } from "bun:test";
import { searchRowFacts, searchRowTitle } from "./search-result-view.ts";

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

test("searchRowFacts says when a document without a date of its own was updated", () => {
  const modifiedTime = "2026-07-05T23:30:00.000+0200";
  expect(searchRowFacts({ modifiedTime, metadata: { author: "Berit Quay" } })).toEqual(["updated 2026-07-05", "Berit Quay"]);
  expect(searchRowFacts({ modifiedTime, metadata: { date: "2025-01-02" } })).toEqual(["2025-01-02"]);
  expect(searchRowFacts({ modifiedTime: "last week" })).toEqual([]);
  expect(searchRowFacts({ modifiedTime: null })).toEqual([]);
});
