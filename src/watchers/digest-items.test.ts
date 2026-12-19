/** Reading an item-mode answer: pure, on invented posts. */
import { describe, expect, test } from "bun:test";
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

describe("pickItems", () => {
  const cases: [string, string, ReturnType<typeof read>][] = [
    ["a list, in the model's order", LIST, PICKS],
    ["a fenced list", "```json\n" + LIST + "\n```", PICKS],
    ["a list after a sentence with brackets", `Post [1] and [Crane](https://example.com) stood out:\n\n${LIST}\nDone.`, PICKS],
    ["a fenced list after prose", "Here they are:\n```json\n" + LIST + "\n```", PICKS],
    ["a list in an object", `{"items": ${LIST}}`, PICKS],
    ["a list in an object with other keys", `{"count": 2, "items": ${LIST}}`, PICKS],
    ["one bare item", '{"n": 2, "headline": "Crane opens"}', ["p2: Crane opens"]],
    ["a number as a string", '[{"n": "2", "headline": "Crane opens"}]', ["p2: Crane opens"]],
    ["a headline over two lines", '[{"n": 2, "headline": " Crane\\n opens "}]', ["p2: Crane opens"]],
    ["no headline, a blank one, one of another type", '[{"n": 1}, {"n": 2, "headline": " "}, {"n": 3, "headline": 7}]', ["p1: null", "p2: null", "p3: null"]],
    ["numbers outside the batch", '[{"n": 0, "headline": "a"}, {"n": 13, "headline": "b"}, {"n": 2.5, "headline": "c"}, {"n": true, "headline": "d"}, {"n": 4, "headline": "e"}]', ["p4: e"]],
    ["the same number twice", '[{"n": 2, "headline": "first"}, {"n": 2, "headline": "second"}]', ["p2: first"]],
    ["seven picks", JSON.stringify([7, 1, 2, 3, 4, 5, 6].map((n) => ({ n, headline: "x" }))), ["p7: x", "p1: x", "p2: x", "p3: x", "p4: x"]],

    ["an empty list", " [ ]\n", []],
    ["a fenced empty list", "```json\n[]\n```", []],
    ["an empty list in an object", '{"items": []}', []],
    ["an empty list after a sentence", "Nothing is worth a line.\n\n```json\n[]\n```", []],

    ["prose", "**Top Picks**\n- Crane opens", "block"],
    ["prose with a number in brackets", "Crane opens [1]", "block"],
    ["prose with a link", "- [Crane opens](https://example.com/1)", "block"],
    ["prose with an open checkbox", "- [ ] Crane opens", "block"],
    ["one post with a link, and an empty list", "Crane opens https://example.com/1\n[]", "block"],
    ["two posts and an empty list", "Crane opens\nPier closes\n[]", "block"],
    ["a list of bare numbers", "[3, 1]", "block"],
    ["what was skipped, beside an empty list", '[]\nSkipped: [{"n": 1, "reason": "ad"}]', "block"],
    ["a list that was cut", LIST.slice(0, -5), "block"],

    ["a blank answer", " \n ", "failed"],
    ["no number in the batch", '[{"n": 99, "headline": "x"}]', "failed"],
    ["items without a number", '[{"headline": "x"}]', "failed"],
  ];
  test.each(cases)("%s", (_, answer, result) => {
    expect(read(answer)).toEqual(result);
  });

  test("two numbers of the same post are one item", () => {
    expect(read('[{"n": 2, "headline": "first"}, {"n": 1, "headline": "second"}]', [{ id: "same" }, { id: "same" }])).toEqual(["same: first"]);
  });
});
