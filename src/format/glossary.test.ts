import { describe, expect, test } from "bun:test";
import { parseBlocks } from "./markdown-ast.ts";
import { glossaryKey, glossaryTerms, isMarkableTerm, readGlossaries } from "./glossary.ts";

// Invented pages only: a lending library.

const read = (md: string) => readGlossaries(parseBlocks(md));
const block = (body: string) => ["<Glossary>", "", body, "", "</Glossary>", ""].join("\n");

describe("the list shape", () => {
  test.each([
    ["bold with the colon inside", "- **Hold:** a book kept back", "Hold", "a book kept back"],
    ["bold with the colon after", "- **Hold**: a book kept back", "Hold", "a book kept back"],
    ["bold with an em dash", "- **Hold** — a book kept back", "Hold", "a book kept back"],
    ["bold with an en dash", "- **Hold** – a book kept back", "Hold", "a book kept back"],
    ["bold with a spaced hyphen", "- **Hold** - a book kept back", "Hold", "a book kept back"],
    ["italic", "- *Hold* — a book kept back", "Hold", "a book kept back"],
    ["underscore bold", "- __Hold:__ a book kept back", "Hold", "a book kept back"],
    ["a numbered list", "1. **Hold:** a book kept back", "Hold", "a book kept back"],
    ["a definition with emphasis and code", "- **Hold:** a *reserved* book, `held=true`", "Hold", "a reserved book, held=true"],
    ["a two-word term", "- **Renewal period:** the weeks added", "Renewal period", "the weeks added"],
  ])("%s", (_name, item, term, definition) => {
    const [r] = read(block(item));
    expect(r?.entries.map((e) => [e.term, e.definition])).toEqual([[term, definition]]);
    expect(r?.findings).toEqual([]);
  });
});

describe("the paragraph shape", () => {
  test("a sentence's lead span is a term; its definition runs to the next term's sentence, without the term", () => {
    const [r] = read(block("**Words on the page:** A **Hold** is a book kept back. It lasts a week. **Renewal:** two weeks more."));
    expect(r?.entries.map((e) => [e.term, e.definition])).toEqual([
      ["Hold", "is a book kept back. It lasts a week."],
      ["Renewal", "two weeks more."],
    ]);
  });

  test.each([
    ["a copula", "A **Hold** is a book kept back.", "Hold", "is a book kept back."],
    ["a Norwegian copula", "Et **Lån** er en avtale.", "Lån", "er en avtale."],
    ["Den and a copula", "Den **Fornyelsen** er et nytt lån.", "Fornyelsen", "er et nytt lån."],
    ["a plural copula", "The *Renewals* are new loans.", "Renewals", "are new loans."],
    ["a colon", "A **Hold**: a book kept back.", "Hold", "a book kept back."],
    ["an em dash", "The *Renewal* — a new loan.", "Renewal", "a new loan."],
  ])("an article-led term followed by %s is a term", (_name, para, term, definition) => {
    const [r] = read(block(para));
    expect(r?.entries.map((e) => [e.term, e.definition])).toEqual([[term, definition]]);
  });
});
