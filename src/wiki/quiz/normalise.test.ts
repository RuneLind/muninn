import { describe, expect, test } from "bun:test";
import { flattenWikilinks, linkText, normaliseQuizText, quoteOccurs } from "./normalise.ts";
import table from "./lenketekst-table.json";

describe("parity with huginn-nav's lenketekst (D5)", () => {
  test("the committed table has cases", () => {
    expect(table.cases.length).toBeGreaterThan(20);
  });
  for (const c of table.cases) {
    test(JSON.stringify(c.input), () => {
      expect(flattenWikilinks(c.input)).toBe(c.flattened);
    });
  }
});

describe("normaliseQuizText", () => {
  test("folds white space and strips emphasis, keeping a snake_case underscore", () => {
    expect(normaliseQuizText("  The **rate**  is\n_low_ for  some_name  ~~old~~ *x* ")).toBe("The rate is low for some_name old x");
  });
  test("flattens links before matching", () => {
    expect(normaliseQuizText("See [[dir/Page|the page]] and [[#Heading]].")).toBe("See the page and Heading.");
  });
  test("linkText reads an alias after an escaped pipe", () => {
    expect(linkText("Page\\|alias")).toBe("alias");
  });
});

describe("quoteOccurs", () => {
  const page = "---\ntitle: X\n---\n# X\n\nThe **low rate** applies to\n[[members/Compulsory member|compulsory members]] only.\n";
  test("a quote written without the link or the emphasis still occurs", () => {
    expect(quoteOccurs("The low rate applies to compulsory members only.", page)).toBe(true);
  });
  test("a quote written with a different link form occurs too", () => {
    expect(quoteOccurs("applies to [[Compulsory member|compulsory members]]", page)).toBe(true);
  });
  test("an altered quote does not occur", () => {
    expect(quoteOccurs("The low rate applies to all members.", page)).toBe(false);
  });
  test("an empty quote never occurs", () => {
    expect(quoteOccurs("  ", page)).toBe(false);
  });
});
