import { expect, test } from "bun:test";
import { oneLine } from "../../../summaries/slide-words.ts";
import { slidesLineScript } from "./search-switch.ts";

/** What the script of `/search` defines, run as it stands there: with nothing from the module it comes from. */
const inPage = new Function("document", `${slidesLineScript()}\nreturn { oneLine, slidesAddress };`)({
  getElementById: () => ({ addEventListener() {} }),
}) as { oneLine: typeof oneLine; slidesAddress: (query: string) => string };

const BOAT = "\u{1f6a2}";
const y = (letters: number) => "y".repeat(letters);

test.each<[string, string]>([
  ["", ""],
  ["  \n\t ", ""],
  ["crane", "crane"],
  ["  crane ", "crane"],
  ["crane  ship", "crane ship"],
  [`crane${" ".repeat(700)}ship`, "crane ship"],
  ["crane\nship", "crane ship"],
  ["crane\r\n\r\n ship\r", "crane ship"],
  ["crane\tship\u00a0kite", "crane ship kite"],
  [y(599), y(599)],
  [y(600), y(600)],
  [y(601), y(600)],
  [`${y(598)}${BOAT}`, `${y(598)}${BOAT}`],
  [`${y(599)}${BOAT}`, y(599)],
  [`${y(600)}${BOAT}`, y(600)],
  [`${y(598)} ${BOAT}`, y(598)],
  [`${y(599)} crane`, y(599)],
  [`${"crane ".repeat(100)}ship`, "crane ".repeat(100).trim()],
])("a question is one line of at most 600 letters, here and in the page's script: %j", (typed, kept) => {
  for (const make of [oneLine, inPage.oneLine]) {
    expect(make(typed, 600)).toBe(kept);
    expect(make(kept, 600)).toBe(kept);
  }
  // The address says the same when it is read again.
  expect(new URLSearchParams(inPage.slidesAddress(typed).split("?")[1]).get("q") ?? "").toBe(kept);
});

test("without a question the address has none", () => {
  for (const query of ["", "   "]) expect(inPage.slidesAddress(query)).toBe("/search/slides");
});
