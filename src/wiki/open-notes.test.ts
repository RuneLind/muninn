import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testTempDir } from "../test/temp-dir.ts";
import { __forgetOpenNotesForTest, OPEN_NOTE_TOPIC_MAX, openNotesOf, openNoteTopics } from "./open-notes.ts";
import type { WikiPageMeta } from "./store.ts";

const topics = (raw: string) => openNoteTopics(raw, "Not settled yet");

describe("which notes count", () => {
  test("the words in the heading or in the lines, in any case, over a line break, with markup in them", () => {
    expect(topics("> [!warning] Yeast — NOT SETTLED YET\n> The recipe says two.")).toEqual(["Yeast"]);
    expect(topics("> [!note] Oven heat\n> The two books differ. This is not\n> settled yet.")).toEqual(["Oven heat"]);
    expect(topics("> [!info]- Salt\n> It is not **settled** yet.")).toEqual(["Salt"]);
    expect(topics("Text\n\n  > [!warning] Flour\r\n  > Not settled\r\n  >  yet.\r\n")).toEqual(["Flour"]);
  });

  test("another note, a plain quote, plain text and a code block do not", () => {
    expect(topics("> [!warning] Yeast\n> It is settled.")).toEqual([]);
    expect(topics("> Not settled yet")).toEqual([]);
    expect(topics("Not settled yet\n\n# Not settled yet")).toEqual([]);
    expect(topics("```md\n> [!warning] Yeast — not settled yet\n```\n")).toEqual([]);
    expect(topics("---\nnote: |\n  > [!warning] Yeast — not settled yet\n---\nBread")).toEqual([]);
    // The words belong to the next paragraph, not to the note.
    expect(topics("> [!warning] Yeast\n> Two spoons.\n\nNot settled yet.")).toEqual([]);
  });

  test("each note once, in the page's order, also after a closed code block", () => {
    expect(topics("> [!warning] A — not settled yet\n> Not settled yet.\n\n~~~\n```\n~~~\n\n> [!warning] B\n> Not settled yet.")).toEqual(["A", "B"]);
  });

  test("the words are text, not a pattern", () => {
    expect(openNoteTopics("> [!warning] Price (open?)\n> x", "(open?)")).toEqual(["Price"]);
    expect(openNoteTopics("> [!warning] Price ope\n> x", "(open?)")).toEqual([]);
  });
});

describe("what a note is about", () => {
  test.each([
    ["The heat is not settled yet", "The heat"],
    ["Not settled yet: the heat (not settled yet)", "The heat"],
    ["[[Rye bread|Rye]] and `feeId` — not settled yet", "Rye and feeId"],
    ["14. March, not settled yet", "14. March"],
  ])("«%s» is «%s»", (heading, topic) => {
    expect(topics(`> [!warning] ${heading}\n> Lines.`)).toEqual([topic]);
  });

  test("a heading without the words stands as it is written", () => {
    expect(topics("> [!warning] `feeId` in the till.\n> Not settled yet.")).toEqual(["feeId in the till."]);
  });

  test("a heading with nothing else, or none: the first sentence that says something", () => {
    expect(topics("> [!warning] Not settled yet\n> The bakery opens at six. The sign says seven.")).toEqual(["The bakery opens at six"]);
    expect(topics("> [!warning]\n> Not settled yet. the sign says seven.")).toEqual(["The sign says seven"]);
    expect(topics("> [!warning] Not settled yet")).toEqual(["Not settled yet"]);
  });

  test("80 characters at most, cut between two words", () => {
    const [topic] = topics(`> [!warning] 🍞 ${"loaf ".repeat(20)}\n> Not settled yet.`);
    expect([...topic!].length).toBeLessThanOrEqual(OPEN_NOTE_TOPIC_MAX);
    expect(topic).toEndWith("loaf…");
    expect(topics(`> [!warning] ${"x".repeat(80)}\n> Not settled yet.`)).toEqual(["x".repeat(80)]);
  });
});

describe("a wiki's notes", () => {
  let root = "";
  const note = (...about: string[]) => about.map((a) => `> [!warning] ${a} — not settled yet\n> Text.\n`).join("\n");
  const page = (relPath: string, mtimeMs: number, more: Partial<WikiPageMeta> = {}) => ({ relPath, title: path.basename(relPath, ".md"), mtimeMs, ...more }) as WikiPageMeta;
  const put = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), text);
  };
  beforeEach(async () => {
    __forgetOpenNotesForTest();
    root = await testTempDir(path.join(tmpdir(), "open-notes-"));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  test("the page with most first, then by title; a retired page, a gone one and an explainer left out", async () => {
    await put("b.md", note("One"));
    await put("a.md", note("Two"));
    await put("deep/most.mdx", note("Three", "Four"));
    await put("old.md", note("Five"));
    await put("calm.md", "Bread");
    await put("x.html", note("Six"));
    const pages = [page("b.md", 1), page("a.md", 1), page("deep/most.mdx", 1), page("old.md", 1, { culled: true }), page("calm.md", 1), page("x.html", 1), page("gone.md", 1)];
    const got = await openNotesOf({ root, pages }, "not settled yet");
    expect(got.notes).toBe(4);
    expect(got.pages.map((p) => [p.relPath, p.topics])).toEqual([["deep/most.mdx", ["Three", "Four"]], ["a.md", ["Two"]], ["b.md", ["One"]]]);
  });

  test("a page is read again only when it changed, or when the words did", async () => {
    await put("a.md", note("One"));
    await put("b.md", note("Two"));
    const about = async (a: number, words = "not settled yet") => (await openNotesOf({ root, pages: [page("a.md", a), page("b.md", 1)] }, words)).pages.map((p) => p.topics[0]);
    expect(await about(1)).toEqual(["One", "Two"]);
    await put("a.md", note("Three"));
    await put("b.md", note("Four"));
    await utimes(path.join(root, "b.md"), 1, 1);
    expect(await about(2)).toEqual(["Three", "Two"]);
    expect(await about(2, "settled yet")).toEqual(["Three — not", "Four — not"]);
  });
});
