/**
 * D13's «what the others said» helper: the viewer's own row is left out by
 * author key. The route tests cover auth off (the owner's `name:` key); this
 * pins a signed-in viewer, whose key is `user:<id>`.
 */
import { expect, test } from "bun:test";
import { authorKeyOf } from "../../db/wiki-answers.ts";
import type { WikiQuizVerdict } from "../../db/wiki-quiz-verdicts.ts";
import { quizOthersByQuestion } from "./others.ts";
import { quizVerdictKey } from "./evaluate.ts";

const row = (userId: string, navIdent: string, name: string, comment: string): WikiQuizVerdict => ({
  id: crypto.randomUUID(),
  revision: 1,
  wiki: "w",
  bankFile: "harbour.md",
  questionId: "q1",
  questionHash: "abc",
  verdict: "stemmer",
  pickedOption: null,
  comment,
  author: { userId, oid: `oid-${userId}`, navIdent, name },
  createdAt: 1,
  updatedAt: 1,
  exportedAt: null,
});

test("a signed-in viewer's own row (key user:<id>) is left out; another member's row is kept", () => {
  const viewer = { userId: "u-viewer", oid: "oid-u-viewer", navIdent: "A111111", name: "Kari Test" };
  const groups = new Map([["fag", new Set(["A111111", "B222222"])]]);
  const rows = [row("u-viewer", "A111111", "Kari Test", "my own"), row("u-other", "B222222", "Ola Test", "theirs")];
  const others = quizOthersByQuestion(rows, groups, authorKeyOf(viewer)).get(quizVerdictKey("harbour.md", "q1", "abc"))!;
  expect(authorKeyOf(viewer)).toBe("user:u-viewer");
  expect(others.counts).toEqual([{ verdict: "stemmer", option: null, fag: 1, other: 0 }]);
  expect(others.comments.map((c) => [c.name, c.comment])).toEqual([["Ola Test", "theirs"]]);
});
