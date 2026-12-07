/**
 * The head card's word sets (D4 in mimir `plans/muninn-wiki-effort-line-and-page-chain`):
 * each set holds the same words in `no` and `en`, and the Norwegian ones are
 * the plan's.
 */
import { describe, expect, test } from "bun:test";
import { ACTIVITY_WORDS, cardDay, COST_WORDS, countOf, EFFORT_STATE_WORDS, HEAD_CARD_WORDS } from "./quiet-header.ts";

const keys = (o: object) => Object.keys(o).sort();

describe("head card words (D4)", () => {
  test("HEAD_CARD_WORDS: the cards' words, Norwegian on a no wiki", () => {
    expect(keys(HEAD_CARD_WORDS.no)).toEqual(keys(HEAD_CARD_WORDS.en));
    const no = HEAD_CARD_WORDS.no;
    expect([no.line, no.effort, no.needsYou, no.next, no.series, no.continueAt, no.editSeries, no.workMapFrom]).toEqual([
      "ARBEIDET", "Innsats", "Trenger deg", "Neste", "Serie", "fortsett på", "rediger serie", "Arbeidskart fra",
    ]);
    expect([no.notInEffort, no.livePart, no.thisPage, no.noStatus, no.open, no.lastWorked, no.inEffort]).toEqual([
      "ikke del av en innsats", "Levende del", "denne siden", "ingen status", "Åpne", "sist jobbet", "i innsatsen",
    ]);
    expect(no.livePartOf(2, countOf(3, no.page), "Prod")).toBe("Levende del: 2 av 3 sider er i «Prod»");
    expect(HEAD_CARD_WORDS.en.livePartOf(1, countOf(3, HEAD_CARD_WORDS.en.page), "Prod")).toBe("Live part: 1 of 3 pages is in «Prod»");
    expect(HEAD_CARD_WORDS.en.line).toBe("EFFORT");
  });

  test("EFFORT_STATE_WORDS: every state in both languages", () => {
    expect(keys(EFFORT_STATE_WORDS.no)).toEqual(keys(EFFORT_STATE_WORDS.en));
    expect(EFFORT_STATE_WORDS.no).toEqual({ active: "Aktiv", quiet: "Stille", cooling: "Hviler", shipped: "Levert", blocked: "Blokkert", proposed: "Foreslått" });
  });

  test("ACTIVITY_WORDS: the strip's heading, runs, summary and legend", () => {
    expect(keys(ACTIVITY_WORDS.no)).toEqual(keys(ACTIVITY_WORDS.en));
    const no = ACTIVITY_WORDS.no;
    expect(no.heading).toBe("Aktivitet, siste 28 dager");
    expect(no.since("30.11")).toBe("fra 30.11 · commits og økter");
    expect(no.commitsOn(countOf(4, no.commit), countOf(1, no.day))).toBe("4 commits på 1 dag");
    expect(no.sessionsSince(countOf(1, no.session), "30.11")).toBe("1 økt fra 30.11");
    expect(no.before("30.11")).toBe("Dager før 30.11 teller bare commits.");
    expect(ACTIVITY_WORDS.en.heading).toBe("Activity, last 28 days");
  });

  test("COST_WORDS: the cost line's forms and the effort line's three", () => {
    expect(keys(COST_WORDS.no)).toEqual(keys(COST_WORDS.en));
    const no = COST_WORDS.no;
    expect(no.complete(7, "$157.67")).toBe("de 7 øktene som skrev siden kostet $157.67 til sammen");
    expect(no.complete(1, "$1.00")).toBe("økten som skrev siden kostet $1.00 til sammen");
    expect(no.headComplete("$157.67", 7)).toBe("$157.67 · 7 økter skrev siden");
    expect(no.headOver("$9.00", 2, 3)).toBe("$9.00 · 2 av 3 økter priset");
    expect(no.headPartial("$9.00", 2, 3)).toBe("≥ $9.00 · 2 av 3 økter");
    expect(COST_WORDS.en.headComplete("$157.67", 7)).toBe("$157.67 · the 7 sessions that wrote this page");
    // The backfill day reads dd.mm on no, as `cardDay` prints it; en keeps the day as written.
    expect(no.backfilled("2026-10-14")).toBe(" · utledet fra historikken 14.10");
    expect(COST_WORDS.en.backfilled("2026-10-14")).toBe(" · inferred from history 2026-10-14");
  });

  test("cardDay: dd.mm on no, the day as written on en", () => {
    expect(cardDay("2026-11-30", "no")).toBe("30.11");
    expect(cardDay("2026-11-30", "en")).toBe("2026-11-30");
    expect(cardDay("not a day", "no")).toBe("not a day");
  });
});
