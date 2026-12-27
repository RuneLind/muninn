/** Reading an item-mode answer: pure, on invented posts. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { configure, reset as resetLogging, type LogRecord } from "@logtape/logtape";
import { pickItems } from "./digest-items.ts";

const listed = Array.from({ length: 12 }, (_, i) => ({ id: `p${i + 1}` }));
/** `p3: text` per pick, "block" for an answer that is no list, "failed" for one that picks nothing. */
function read(answer: string, posts = listed): string[] | "block" | "failed" {
  try {
    return pickItems(answer, posts, "Harbour")?.map((p) => `${p.post.id}: ${p.headline}`) ?? "block";
  } catch {
    return "failed";
  }
}
const LIST = '[{"n": 3, "headline": "Crane opens"}, {"n": 1, "headline": "Pier [B] closes"}]';
const PICKS = ["p3: Crane opens", "p1: Pier [B] closes"];

const ITEM = (n: number) => `{"n": ${n}, "headline": "Post ${n}"}`;

const WIDE = 100_000;

let logs: LogRecord[];
beforeEach(async () => {
  logs = [];
  await configure({
    sinks: { capture: (r: LogRecord) => logs.push(r) },
    loggers: [
      { category: ["muninn"], sinks: ["capture"], lowestLevel: "debug" },
      { category: ["logtape", "meta"], sinks: [], lowestLevel: "error" },
    ],
    reset: true,
  });
});
afterAll(async () => {
  await resetLogging();
});

describe("pickItems", () => {
  const cases: [string, string, ReturnType<typeof read>][] = [
    // An array of objects.
    ["a list, in the model's order", LIST, PICKS],
    ["a number as a string", '[{"n": "2", "headline": "Crane opens"}]', ["p2: Crane opens"]],
    ["a headline over two lines", '[{"n": 2, "headline": " Crane\\n opens "}]', ["p2: Crane opens"]],
    ["no headline, a blank one, one of another type", '[{"n": 1}, {"n": 2, "headline": " "}, {"n": 3, "headline": 7}]', ["p1: null", "p2: null", "p3: null"]],
    ["numbers outside the batch", '[{"n": 0, "headline": "a"}, {"n": 13, "headline": "b"}, {"n": 2.5, "headline": "c"}, {"n": true, "headline": "d"}, {"n": 4, "headline": "e"}]', ["p4: e"]],
    ["the same number twice", '[{"n": 2, "headline": "first"}, {"n": 2, "headline": "second"}]', ["p2: first"]],
    ["seven picks", JSON.stringify([7, 1, 2, 3, 4, 5, 6].map((n) => ({ n, headline: "x" }))), ["p7: x", "p1: x", "p2: x", "p3: x", "p4: x"]],
    ["no number in the batch", '[{"n": 99, "headline": "x"}]', "failed"],
    ["items without a number", '[{"headline": "x"}]', "failed"],
    // Any other array.
    ["an empty list", " [ ]\n", []],
    ["a list of bare numbers", "[3, 1]", "block"],
    ["a list with one bare number", `[${ITEM(1)}, 3]`, "block"],
    ["a list with a null", `[${ITEM(1)}, null]`, "block"],
    ["a list in a list", `[[${ITEM(1)}]]`, "block"],
    // An object.
    ["a list alone in an object", `{"items": ${LIST}}`, PICKS],
    ["an empty list alone in an object", '{"items": []}', []],
    ["bare numbers alone in an object", '{"items": [3, 1]}', "block"],
    ["an item alone in an object", `{"items": ${ITEM(1)}}`, "block"],
    ["numbers in text, beside an empty list", '{"items": "1, 3", "skipped": []}', "block"],
    ["a list beside a count", `{"count": 2, "items": ${LIST}}`, "block"],
    ["a list before a note", `{"items": ${LIST}, "note": "two of twelve"}`, "block"],
    ["an empty list beside a note", '{"items": [], "note": "nothing new"}', "block"],
    ["the skipped and the picked", `{"skipped": [${ITEM(1)}], "items": [${ITEM(2)}]}`, "block"],
    ["one bare item", ITEM(2), "block"],
    ["one bare item with an empty list in it", '{"n": 2, "title": "Crane opens", "tags": []}', "block"],
    ["an empty object", "{}", "block"],
    // A scalar, and what is not JSON.
    ["null", "null", "block"],
    ["a number", "3", "block"],
    ["a list in a JSON string", JSON.stringify(LIST), "block"],
    ["a digest in prose", "**Top Picks**\n- [Crane opens](https://example.com/1) [1]", "block"],
    ["a sentence before a list", `Here they are:\n${LIST}`, "block"],
    ["a list that was cut", LIST.slice(0, -5), "block"],

    ["a fenced list", "```json\n" + LIST + "\n```", PICKS],
    ["a fenced empty list", "```json\n[]\n```", []],
    ["a list in a fence of tildes, with a language after a space", "~~~ JSON\r\n" + LIST + "\r\n~~~\n", PICKS],
    ["a list in a longer fence", "````\n" + LIST + "\n````", PICKS],
    ["a list with zero-width characters around it and in its fence", "\u200B```json\n\uFEFF[]\u2060\n```\u200B", []],
    ["a list after the language, on one line", "```json " + LIST + "```", PICKS],
    ["a list right after the marks, on one line", "~~~" + LIST + "~~~", PICKS],
    ["an empty list after the language, on one line", "```json[]```", []],
    ["a list that starts on the fence's first line", "```json [" + ITEM(1) + ",\n" + ITEM(2) + "]\n```", ["p1: Post 1", "p2: Post 2"]],
    ["an empty list on the fence's first line", "```json []\n```", []],
    ["a list in a fence with a longer closing fence", "```json\n" + LIST + "\n`````", PICKS],
    ["an odd language on the fence's first line", "```c++\n[]\n```", "block"],
    ["a sentence in a fence on one line", "```Nothing```", "block"],
    ["an empty fence with an odd language", "```c++\n```", "failed"],
    ["an empty fence with a sentence for a language", "``` {.md} title=x\n```", "failed"],
    ["a fence in a fence", "````\n```json\n[]\n```\n````", "block"],
    ["two fenced lists", `\`\`\`json\n[${ITEM(1)}]\n\`\`\`\n\`\`\`json\n[${ITEM(2)}]\n\`\`\``, "block"],
    ["a fence that is not closed", "```json\n[]", "block"],
    ["a fence closed with other marks", "```json\n[]\n~~~", "block"],
    ["two backticks", "``[]``", "block"],
    ["a sentence before a fenced empty list", "Nothing is worth a line.\n```json\n[]\n```", "block"],
    ["a word before fence marks", "Hmm```", "block"],
    ["a sentence on the fence's first line", "```Crane opens today\n[]\n```", "block"],
    ["a sentence in a fence", "```\nNothing\n```", "block"],

    ["a blank answer", " \n ", "failed"],
    ["no answer", "", "failed"],
    ["zero-width and control characters", "\u200B\uFEFF\u2060\u0000", "failed"],
    ["an empty fence", "```\n \n```", "failed"],
    ["an empty fence with a language", "```json\n```", "failed"],
    ["an empty fence with a language in capitals", "```JSON\n```", "failed"],
    ["an empty fence with a space before the language", "``` json\n```", "failed"],
    ["an empty fence with a space after the language", "```json \n```", "failed"],
    ["an empty fence of tildes", "~~~json\n~~~", "failed"],
    ["an empty fence on one line", "```json```", "failed"],
    ["an empty fence that is not closed", "```json\n", "failed"],
    ["fence marks and nothing else", "``````", "failed"],
    ["an empty fence with zero-width characters", "\u200B```json\n\u200B\n```", "failed"],
  ];
  test.each(cases)("%s", (_, answer, result) => {
    expect(read(answer)).toEqual(result);
  });

  test.each([
    ["spaces in a fence that is not closed", "```" + " ".repeat(WIDE) + "x"],
    ["spaces in a fence", "```json\n" + " ".repeat(WIDE) + "x\n```"],
    ["spaces in the middle", "x" + " ".repeat(WIDE) + "x"],
    ["only spaces", " ".repeat(WIDE)],
    ["only zero-width characters", "\u200B".repeat(WIDE)],
    ["backticks", "`".repeat(WIDE) + "x"],
    ["brackets", "[".repeat(WIDE)],
    ["list openings", "[{".repeat(WIDE / 2)],
    ["one long word", "```" + "a".repeat(WIDE)],
    ["items with no number", `[${"{},".repeat(WIDE / 3)}{}]`],
  ])("an answer of 100,000 characters is read at once: %s", (_, answer) => {
    const start = performance.now();
    read(answer);
    expect(performance.now() - start).toBeLessThan(250); // a few ms here, and room for a busy CI runner
  });

  test("picks after the fifth are logged by number, once", () => {
    const answer = (...ns: number[]) => `[${ns.map(ITEM).join(",")}]`;
    const cut = () => logs.filter((l) => l.level === "warning").map((l) => [l.properties.name, l.properties.dropped, l.properties.numbers]);
    read(answer(7, 1, 2, 3, 4));
    expect(cut()).toEqual([]);
    read(answer(7, 1, 2, 3, 4, 7, 12, 6));
    expect(cut()).toEqual([["Harbour", 2, "12, 6"]]);
  });

  test("items with a number that fits nothing are one warning, however many", () => {
    read(`[${ITEM(99)}, ${ITEM(1)}]`);
    read(`[${"{},".repeat(50)}${ITEM(99)}, ${ITEM(1)}]`);
    expect(logs.map((l) => [l.level, l.properties.name, l.properties.dropped, l.properties.count])).toEqual([["warning", "Harbour", 1, 12], ["warning", "Harbour", 51, 12]]);
  });

  test("two numbers of the same post are one item", () => {
    expect(read('[{"n": 2, "headline": "first"}, {"n": 1, "headline": "second"}]', [{ id: "same" }, { id: "same" }])).toEqual(["same: first"]);
  });
});
