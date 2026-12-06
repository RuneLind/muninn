import { describe, expect, test } from "bun:test";
import { QUESTION_NOT_SURE } from "../../format/question.ts";
import { inboxBornMs, inboxLane, sortByAge, type LaneFacts } from "./inbox.ts";

const card = (over: Partial<LaneFacts> = {}): LaneFacts => ({ wiki: "mimir", answers: [], hinted: false, ownerAsked: true, ...over });

describe("inboxLane", () => {
  test("a choice answer goes to close", () => {
    expect(inboxLane(card({ answers: [{ choice: "A" }] }))).toBe("close");
  });
  test("targets that leave out the owner go to pass", () => {
    expect(inboxLane(card({ ownerAsked: false }))).toBe("pass");
    expect(inboxLane(card({ wiki: "melosys-kode-wiki", ownerAsked: false }))).toBe("pass");
  });
});

describe("age order", () => {
  const now = Date.parse("2026-11-06T12:00:00Z");
  test("the commit date first, then the lane's since, then now", () => {
    expect(inboxBornMs({ added: "2026-10-01T10:00:00+02:00", laneSince: "2026-09-01" }, now)).toBe(Date.parse("2026-10-01T08:00:00Z"));
    expect(inboxBornMs({ added: null, laneSince: "2026-09-01" }, now)).toBe(Date.parse("2026-09-01"));
    expect(inboxBornMs({ added: null, laneSince: null }, now)).toBe(now);
    expect(inboxBornMs({ added: "not a date", laneSince: null }, now)).toBe(now);
  });
  test("oldest first; a card with no commit sorts by its lane, else as today", () => {
    const cards = [
      { id: "today", added: null, laneSince: null },
      { id: "c-oct", added: "2026-10-15T00:00:00Z", laneSince: null },
      { id: "lane-sep", added: null, laneSince: "2026-09-20" },
      { id: "c-aug", added: "2026-08-01T00:00:00Z", laneSince: "2026-11-01" },
    ];
    expect(sortByAge(cards, now).map((c) => c.id)).toEqual(["c-aug", "lane-sep", "c-oct", "today"]);
  });
});
