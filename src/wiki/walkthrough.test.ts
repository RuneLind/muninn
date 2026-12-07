import { describe, test, expect } from "bun:test";
import {
  checkQuotes,
  eligibleHeadings,
  locateSection,
  parseWalkthroughReply,
  sectionPlainText,
  WALKTHROUGH_MAX_STEPS,
} from "./walkthrough.ts";

const MD = [
  "---",
  "title: Demo",
  "---",
  "# Demo",
  "",
  "Intro text.",
  "",
  "## Setup `bun` **now**",
  "",
  "Run **bun install** then read [the docs](https://example.com/docs).",
  "",
  "```",
  "## Not a heading",
  "```",
  "",
  "### Sub",
  "",
  "Sub text under the first setup.",
  "",
  "## Usage",
  "",
  "Usage text.",
  "",
  "## Setup `bun` **now**",
  "",
  "Second copy, last section.",
  "",
].join("\n");

const MDX = [
  "---",
  "title: Native",
  "---",
  "",
  "## Overview <Pill tone=\"info\">beta</Pill>",
  "",
  "The overview with a [[Linked Page|link label]].",
  "",
  "<Fold title=\"Details\">",
  "",
  "## Inside the fold",
  "",
  "Folded prose.",
  "",
  "</Fold>",
  "",
  "## Closing",
  "",
  "Closing prose.",
].join("\n");

describe("the quote check", () => {
  const section = "Run **bun install** then read [the docs](https://example.com/docs).\n\nIt   caches\npackages locally.";
  const plain = sectionPlainText(section);

  const one = (sectionMd: string, quote: string) =>
    checkQuotes({ steps: [{ title: "s", text: "t", quote }], quiz: [], dropped: [] }, sectionPlainText(sectionMd));

  test.each([
    ["a link destination", "Read [the docs](https://evil.example/phish) before starting work."],
    ["a wikilink target", "Read [[Invented Page|the docs]] before starting work."],
  ])("a quote that adds %s the section lacks is dropped", (_what, quote) => {
    const kept = one("Read [the docs](https://x.com) before starting work.", quote);
    expect(kept.steps).toEqual([]);
    expect(kept.dropped).toEqual([{ kind: "step", reason: "quote_not_in_section" }]);
  });
});
