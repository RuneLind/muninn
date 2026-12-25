import { describe, expect, test } from "bun:test";
import { truncateOutput } from "../ai/truncate-output.ts";
import { cutPage, fetchedPieces, onlyGaveError, returnedText } from "./pieces.ts";

const PAGE = `# Loans

You may keep a book for **three weeks**.

## Prices

| Thing | Late fee | Note |
|---|---|---|
| Book | 5 kr | per day |
| Film | 10 kr | |

<Callout title="x">
- A child never pays.
</Callout>

\`\`\`
first line of code
second line of code
\`\`\`

## Rooms
A room is free for two hours.`;

const kept = (...returned: string[]) => fetchedPieces(cutPage(PAGE), returned).map(({ heading, text }) => ({ heading, text }));

describe("cutPage", () => {
  test("a row with its column names, a bullet and a sentence, each under its heading", () => {
    expect(kept(PAGE)).toEqual([
      { heading: "Loans", text: "You may keep a book for **three weeks**." },
      { heading: "Prices", text: "Thing: Book · Late fee: 5 kr · Note: per day" },
      { heading: "Prices", text: "Thing: Film · Late fee: 10 kr · Note: –" },
      { heading: "Prices", text: "- A child never pays." },
      { heading: "Rooms", text: "A room is free for two hours." },
    ]);
  });

  test("a long paragraph is cut where a sentence ends, never after «nr.»", () => {
    const a = "The reading room is open every day of the week from nine in the morning, see rule nr. 5 on the board.";
    const b = "It closes at eight in the evening, and the lights go out ten minutes later.";
    expect(cutPage(`${a} ${b}`).pieces.map((p) => p.text)).toEqual([a, b]);
  });

  test("a bar inside a cell or a wikilink does not split it, and a last bar may be missing", () => {
    expect(cutPage("| A | B |\n|---|---|\n| x \\| y | [[Loans|the loans]]").pieces[0]!.row).toEqual({ columns: ["A", "B"], cells: ["x | y", "[[the loans]]"] });
  });

  test("an unclosed fence hides nothing", () => {
    expect(cutPage("```\nThe rest is text.").pieces.map((p) => p.text)).toContain("The rest is text.");
  });
});

describe("fetchedPieces", () => {
  test("a line that no tool returned is left out, also when a part of it was", () => {
    expect(kept("  3: You may keep a book for **three", "## Rooms\nA room is free for two hours.")).toEqual([{ heading: "Rooms", text: "A room is free for two hours." }]);
  });

  test("a heading that no tool returned is left out of the prompt, and the piece still has it", () => {
    const [one] = fetchedPieces(cutPage(PAGE), ["Rooms.md:22: A room is free for two hours."]);
    expect(one).toMatchObject({ heading: "", piece: { heading: "Rooms" } });
  });

  test("a row whose column names no tool returned has its cells alone", () => {
    const [row] = fetchedPieces(cutPage(PAGE), ["## Prices", "| Book | 5 kr | per day |"]);
    expect(row).toMatchObject({ heading: "Prices", text: "Book · 5 kr · per day", piece: { row: { columns: ["Thing", "Late fee", "Note"] } } });
  });

  test("a code block fetched in half gives no piece", () => {
    expect(kept("second line of code\n```\n\n## Rooms\nA room is free for two hours.")).toEqual([{ heading: "Rooms", text: "A room is free for two hours." }]);
  });

  test("an empty text fetches nothing", () => expect(kept("")).toEqual([]));
});

describe("what a tool returned", () => {
  test("a text over 16 KB comes out of its wrapper, without its last line", () => {
    const text = `A whole line.\n${"x".repeat(17_000)}\nThe end.`;
    expect(returnedText(truncateOutput(text)!)).toBe("A whole line.");
    expect(returnedText(truncateOutput("y".repeat(17_000))!)).toBe("");
    expect(returnedText("A short text.\nIts last line.")).toBe("A short text.\nIts last line.");
  });

  test("only an error counts for nothing", () => {
    expect(onlyGaveError({ output: '{"error":"Unknown tool: library_find"}' })).toBe(true);
    expect(onlyGaveError({ output: '{"error":"late","rows":[1]}' })).toBe(false);
    expect(onlyGaveError({ output: "{ not json" })).toBe(false);
    expect(onlyGaveError({ output: undefined })).toBe(false);
  });
});
