/** What counts as a blank model answer: every shape of one code fence around it, on invented text. */
import { describe, expect, test } from "bun:test";
import { answerText, fencedAfterWord } from "./answer-text.ts";

const MARKS = ["```", "````", "~~~", "~~~~"];
const INFOS = ["", "markdown", " markdown", "c++", "objective-c", "shell-session", "{.md}", " js title=x", "Nothing new today."];
const BLANK = ["", "\n", " \t\n", "\u200b\n", "\u2060\n\ufeff\n"];
const TEXT = ["Nothing", "++", "\u200b x \n\n y ", "a ``` b", "**Top**\n- one", "```js\nx\n```", "~~~\nx\n~~~"];
const seen = (text: string) => text.replace(/^[\s\u200b]+|[\s\u200b]+$/g, "");

describe("answerText", () => {
  for (const marks of MARKS)
    for (const info of INFOS)
      test(`a fence over several lines: ${marks}${info}`, () => {
        for (const eol of ["\n", "\r\n"]) {
          const open = marks + info + eol;
          for (const body of BLANK) for (const close of [marks, `${marks} `, marks + marks[0], ""]) expect([body, close, answerText(open + body + close)]).toEqual([body, close, ""]);
          for (const body of TEXT) {
            expect(answerText(`${open}${body}${eol}${marks}`)).toBe(seen(body));
            expect(answerText(`${open}${body}${eol}${marks}${marks[0]}`)).toBe(seen(body));
          }
          // Not closed: the answer as it stands.
          for (const body of ["Nothing", "a\n\nb"]) expect(answerText(open + body)).toBe(open + body);
        }
      });

  for (const marks of MARKS)
    test(`a fence on one line: ${marks}`, () => {
      for (const text of ["Nothing", "Nothing new today.", "hello, **you**", "c++", "{.md}", "\u200bx"]) {
        expect(answerText(marks + text + marks)).toBe(seen(text));
        expect(answerText(`${marks} ${text} ${marks}\n`)).toBe(seen(text));
      }
      for (const blank of ["", " ", "\u200b"]) expect(answerText(marks + blank + marks)).toBe("");
      // Nothing closes it: what stands after the marks is the info string of an empty fence.
      for (const info of INFOS) expect(answerText(marks + info)).toBe("");
      // More text after it: not a fence around the answer.
      for (const rest of [" is new", " is new\nand more", ` and ${marks}that${marks}`]) expect(answerText(`${marks}this${marks}${rest}`)).toBe(`${marks}this${marks}${rest}`);
    });

  test("no fence, and marks that are none", () => {
    for (const blank of ["", " \n", "\u200b\n\u2060"]) expect(answerText(blank)).toBe("");
    for (const text of ["Nothing", "``a``", "``", "~~a~~", "a\n```", "#", "&nbsp;"]) expect(answerText(` ${text}\u200b\n`)).toBe(text);
    // A closing fence is of the same marks, and at least as many.
    for (const text of ["```\n~~~", "````\n```", "~~~\n```"]) expect(answerText(text)).toBe(text);
  });

  test("a very long answer is read in linear time", () => {
    const start = performance.now();
    for (const c of ["`", "~", " ", "\u200b"]) answerText(`\`\`\`${c.repeat(300_000)}x${c.repeat(300_000)}`);
    expect(performance.now() - start).toBeLessThan(4_000);
  });
});

test("fencedAfterWord reads from the opening line, after one word, and only in a fence that is closed", () => {
  for (const [answer, inside] of [
    ["```json [1]```", "[1]"], ["```[1]```", "[1]"], ["~~~ json\u200b\n[1]\n~~~", "[1]"], ["```json [1,\n2]\n````", "[1,\n2]"],
    ["```c++\n[1]\n```", "++\n[1]"], ["```json\n```", ""], ["```json\n[1]", null], ["[1]", null],
  ] as const) expect(fencedAfterWord(answer)).toBe(inside);
});
