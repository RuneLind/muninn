/** The search of a wiki's first page, rule by rule: small invented pages where one rule alone decides the order or the hit. */
import { describe, expect, test } from "bun:test";
import { buildStartIndex } from "./start-search.ts";

type Page = [name: string, raw: string];
const build = (pages: Page[]) =>
  buildStartIndex(pages.map(([name, raw]) => ({ relPath: name, title: name, names: [name], read: async () => raw })));
const found = async (pages: Page[], q: string) => (await build(pages)).search(q).map((p) => p.relPath);
/** Pages alike in every other way come in the order they were read in, so the one that must win is read last. */
const inOrder = (...raws: string[]): Page[] => raws.map((raw, i) => [`P${i + 1}`, raw]);

/** «harbour», «chapel» and «over» stand on two pages and so weigh less; every other word that is asked for stands on one. */
const ISLAND: Page[] = [
  ["Zoo", "# Zoo\n\nThe zebra sleeps beside the tulip.\n\nA harbour with a chapel.\n"],
  ["Fort", "# Fort\n\nThe castle has a drum.\n\nA chapel over the harbour.\n"],
  ["Rules", "# Rules\n\n| Colour | Meaning | Season |\n|:---|---:|---|\n| purple flag | nobody swims | summer |\n| orange flag | swim with care | winter |\n"],
  ["Lamps", "# Lamps\n\nText over the box.\n> [!warning]- Broken lanterns upstairs\n> The keeper has spare ones.\n>\n> Ring the bell twice.\n"],
];

describe("which pages show, and which lines of them", () => {
  test.each<[q: string, pages: string[], lines: string]>([
    // Half of more than two words is enough, by their weight; of two words one is not.
    ["zebra tulip castle drum", ["Fort", "Zoo"], ""],
    ["zebra tulip castle", ["Zoo"], ""],
    ["harbour chapel purple", ["Zoo", "Fort"], ""],
    // Zoo and Fort have two of the four words, but the two that weigh less.
    ["harbour chapel purple summer", ["Rules"], ""],
    ["zebra castle", [], ""],
    ["zebra pumpkin lantern", [], ""],
    // A small word in capitals is not one of the words that must be there, so it lowers no limit.
    ["NOT zebra castle", [], ""],
    ["zebra tulip", ["Zoo"], ""],
    // A table's rows, without its heading row and the line under it.
    ["purple flag", ["Rules"], "<mark>purple</mark> <mark>flag</mark> · nobody swims · summer"],
    ["season", [], ""],
    ["colour meaning", [], ""],
    // A callout's title is a passage alone, and its kind is no word of it.
    ["broken lanterns", ["Lamps"], "<mark>Broken</mark> <mark>lanterns</mark> upstairs"],
    ["keeper spare", ["Lamps"], "The <mark>keeper</mark> has <mark>spare</mark> ones."],
    ["ring bell", ["Lamps"], "<mark>Ring</mark> the <mark>bell</mark> twice."],
    ["over the box", ["Lamps"], "Text <mark>over</mark> the <mark>box</mark>."],
    ["warning", [], ""],
  ])("«%s»: %j", async (q, pages, lines) => {
    const hits = (await build(ISLAND)).search(q);
    expect(hits.map((p) => p.relPath)).toEqual(pages);
    if (lines) expect(hits[0]!.html).toBe(lines);
  });

  test("a link in a table's cell is its label, and a bar in it ends no cell", async () => {
    const ix = await build([["Fees", "# Fees\n\n| h | i |\n|---|---|\n| zebra, see [[Late fee\\|the fee]] and [[Map]] | a \\| b, [[Fee|c]] |\n"]]);
    expect(ix.search("zebra")[0]!.html).toBe("<mark>zebra</mark>, see the fee and Map · a | b, c");
    // The heading row and the line under it are no passages.
    expect(ix.passages).toBe(1);
  });

  test("an empty # heading is not the page's title: the next one is", async () => {
    const ix = await build([["Airship", "# \n\n# Airship\n\nThe balloon lands at nine.\n\n## For developers\n\nThe zeppelin job runs here.\n"]]);
    expect(ix.search("balloon lands")[0]!.heading).toBe("");
    expect(ix.search("zeppelin")).toEqual([]);
  });
});

describe("which page comes first", () => {
  test("the one whose best passage is nearer the question", async () => {
    const far = "The zebra, which came with a boat from another town in the spring of that year, was shown a tulip by the mayor's youngest child during lunch.";
    expect(await found(inOrder(far, "The zebra ate the tulip."), "zebra tulip")).toEqual(["P2", "P1"]);
  });

  test("the one with the question's number, however it is written", async () => {
    const [other, same] = ["Adults pay at most 1 300 a year for zebra rides.", "Adults pay at most 1 200 a year for zebra rides."];
    expect(await found(inOrder(other, same), "adults pay zebra rides 1200")).toEqual(["P2", "P1"]);
  });

  test("the one that says it in more places", async () => {
    const [once, twice] = ["The zebra sleeps here.", "The zebra sleeps here.\n\nThe zebra sleeps here."];
    expect(await found(inOrder(once, twice, "The mayor eats lunch."), "zebra sleeps")).toEqual(["P2", "P1"]);
  });

  test("the one with the name that is asked for", async () => {
    expect(await found([["Boats", "The zebra tulip grows here."], ["Zebra tulip", "The zebra tulip grows here."]], "zebra tulip")).toEqual(["Zebra tulip", "Boats"]);
  });

  /** The words stand under the same last heading on both pages; only the one over it differs. */
  const under = (heading: string) => `# Hall\n\n## Visits\n\n### ${heading}\n\n#### Notes\n\nThe zebra sleeps here.`;
  test.each(["For developers", "Sources in the code", "Implementation history", "Kilder i koden", "For utviklere", "Se også", "Implementasjonshistorikk"])(
    "not the one that has it under «%s», further in", async (heading) => {
      expect(await found(inOrder(under(heading), under("For guests")), "zebra sleeps")).toEqual(["P2", "P1"]);
    },
  );
  test.each(["For developers and testers", "Se også disse"])("nor in a chapter whose heading says more than «%s»", async (heading) => {
    const chapter = (h: string) => `# Hall\n\n## ${h}\n\n### Notes\n\nThe zebra sleeps here.`;
    expect(await found(inOrder(chapter(heading), chapter("For guests")), "zebra sleeps")).toEqual(["P2", "P1"]);
  });
  test.each(["History", "Changelog (2025)", "Sources", "Code"])("«%s» further in counts as any other heading", async (heading) => {
    expect(await found(inOrder(under(heading), under("For guests")), "zebra sleeps")).toEqual(["P1", "P2"]);
  });
});
