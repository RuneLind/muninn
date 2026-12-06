import { describe, expect, test } from "bun:test";
import { PLAN_STATUS_VALUES } from "../wiki/store.ts";
import { PLAN_STATUSES } from "../plans/constants.ts";
import { daysSince } from "./calendar-day.ts";
import { HEAD_WORDS, KEY_SHEET_WORDS, PAGE_MARK_KINDS, PAGE_MARK_WORDS, PLAN_STATE_WORDS, READER_KEYS, blockedReason, dayCountWords, legendIds, planStateWord, relativeDayWords, statusAgeDays, statusLinePill, updatedWords, waitingForYouLabel } from "./quiet-header.ts";

const now = new Date(2026, 11, 3, 12);

describe("planStateWord", () => {
  test("the brief's words, both languages", () => {
    expect(["proposed", "ready", "in-flight", "shipped", "superseded"].map((s) => planStateWord(s, "no"))).toEqual([
      "Foreslått",
      "Klar",
      "Pågår",
      "Levert",
      "Erstattet",
    ]);
    expect(["proposed", "ready", "in-flight", "shipped", "superseded"].map((s) => planStateWord(s, "en"))).toEqual([
      "Proposed",
      "Ready",
      "In flight",
      "Shipped",
      "Superseded",
    ]);
  });

  test("every plan_status value the repo knows has a word in both languages", () => {
    for (const s of new Set([...PLAN_STATUS_VALUES, ...PLAN_STATUSES])) {
      expect(PLAN_STATE_WORDS.no[s]).toBeTruthy();
      expect(PLAN_STATE_WORDS.en[s]).toBeTruthy();
    }
  });

  test("an unknown value prints as written; none gives no item", () => {
    expect(planStateWord("parked", "no")).toBe("parked");
    expect(planStateWord("toString", "en")).toBe("toString");
    expect(planStateWord(undefined, "no")).toBeNull();
    expect(planStateWord("  ", "en")).toBeNull();
  });
});

describe("updatedWords", () => {
  test("Norwegian: day.month in the current year, the year otherwise", () => {
    expect(updatedWords("2026-11-16", "no", now)).toBe("oppdatert 16.11");
    expect(updatedWords("2025-11-16", "no", now)).toBe("oppdatert 16.11.2025");
  });
  test("English: the ISO day", () => {
    expect(updatedWords("2026-11-16", "en", now)).toBe("updated 2026-11-16");
    expect(updatedWords("2026-11-16T08:00:00Z", "en", now)).toBe("updated 2026-11-16");
  });
  test("not a day prints as written; none gives no item", () => {
    expect(updatedWords("last week", "no", now)).toBe("oppdatert last week");
    expect(updatedWords(undefined, "en", now)).toBeNull();
  });
  test("an impossible day prints as written, in both languages", () => {
    expect(updatedWords("2026-13-45", "no", now)).toBe("oppdatert 2026-13-45");
    expect(updatedWords("2026-02-30", "en", now)).toBe("updated 2026-02-30");
  });
  test("a real day with a time suffix still formats", () => {
    expect(updatedWords("2026-11-16T08:00:00Z", "no", now)).toBe("oppdatert 16.11");
    expect(updatedWords("2026-11-16 08:00", "no", now)).toBe("oppdatert 16.11");
  });
});

describe("statusLinePill", () => {
  const pills = [
    { kind: "waiting", label: "⏳ Venter på fag · 2" },
    { kind: "you", label: "✋ Utvikler · 3" },
    { kind: "draft", label: "✉ 1 not sent" },
  ];
  test("the first you pill, its own label when the lane is not the viewer's", () => {
    expect(statusLinePill(pills, null, "no")).toEqual({ pill: pills[1]!, label: "✋ Utvikler · 3" });
  });
  test("the viewer's lane reads waiting for you, with the viewer's count", () => {
    expect(statusLinePill(pills, 2, "no")!.label).toBe("✋ 2 venter på deg");
    expect(statusLinePill(pills, 2, "en")!.label).toBe("✋ 2 waiting for you");
    expect(waitingForYouLabel(1, "en")).toBe("✋ 1 waiting for you");
  });
  test("no you pill, nothing in the status line", () => {
    expect(statusLinePill([pills[0]!, pills[2]!], 3, "no")).toBeNull();
  });
  // The caller passes `mineCount` (the viewer's own `you` lanes' open steps)
  // or null; only a positive count turns the pill into «waiting for you».
  const table: [mineCount: number | null, lang: "no" | "en", label: string][] = [
    [2, "no", "✋ 2 venter på deg"],
    [2, "en", "✋ 2 waiting for you"],
    [1, "no", "✋ 1 venter på deg"],
    [0, "no", "✋ Utvikler · 3"],
    [0, "en", "✋ Utvikler · 3"],
    [null, "no", "✋ Utvikler · 3"],
    [null, "en", "✋ Utvikler · 3"],
  ];
  for (const [mineCount, lang, label] of table) {
    test(`mineCount ${mineCount} in ${lang}: «${label}», the same you pill`, () => {
      const pick = statusLinePill(pills, mineCount, lang)!;
      expect(pick.label).toBe(label);
      expect(pick.pill).toBe(pills[1]!);
    });
  }
});

describe("legendIds", () => {
  test("the wiki's own nouns, the question prefix it names", () => {
    expect(legendIds({ D: { one: "Vedtak", other: "vedtak" }, O: { one: "Åpent punkt", other: "åpne punkter" } }, "no")).toEqual([
      { id: "D7", noun: "Vedtak" },
      { id: "O4", noun: "Åpent punkt" },
    ]);
  });
  test("the language's nouns without labels", () => {
    expect(legendIds(undefined, "en")).toEqual([
      { id: "D7", noun: "Decision" },
      { id: "S4", noun: "Question" },
    ]);
  });
});

describe("«Mer»'s titles", () => {
  // Overview: «Mer» shows the tools and the legend; All: only the legend.
  test("Norwegian: the tools and the legend in Overview, the legend only otherwise", () => {
    expect(HEAD_WORDS.no.moreTitle).toBe("Flere verktøy, og hva som er på siden");
    expect(HEAD_WORDS.no.moreTitleLegend).toBe("Hva som er på siden");
    expect(HEAD_WORDS.no.moreTitleLegend).not.toMatch(/verktøy/i);
  });
  test("English: the tools and the legend in Overview, the legend only otherwise", () => {
    expect(HEAD_WORDS.en.moreTitle).toBe("More tools, and what is on this page");
    expect(HEAD_WORDS.en.moreTitleLegend).toBe("What is on this page");
    expect(HEAD_WORDS.en.moreTitleLegend).not.toMatch(/tool/i);
  });
});

describe("relativeDayWords (Overview's one bar date, D8)", () => {
  test("today, one day, many days, in both languages", () => {
    expect(["2026-12-03", "2026-12-02", "2026-11-21"].map((d) => relativeDayWords(d, "en", now))).toEqual(["today", "1 day ago", "12 days ago"]);
    expect(["2026-12-03", "2026-12-02", "2026-11-21"].map((d) => relativeDayWords(d, "no", now))).toEqual(["i dag", "for 1 dag siden", "for 12 dager siden"]);
  });
  test("counts calendar days in the viewer's zone, not 24-hour spans", () => {
    expect(daysSince("2026-12-02", new Date(2026, 11, 3, 0, 5))).toBe(1);
    expect(daysSince("2026-12-03", new Date(2026, 11, 3, 23, 55))).toBe(0);
  });
  test("a day with a time after it reads as that day (fix round 1 batch 4)", () => {
    expect(relativeDayWords("2026-12-02 10:30", "en", now)).toBe("1 day ago");
    expect(relativeDayWords("2026-12-02T10:30:00Z", "no", now)).toBe("for 1 dag siden");
  });
  test("a future or unreadable day prints as written", () => {
    expect(relativeDayWords("2026-12-09", "en", now)).toBe("2026-12-09");
    expect(relativeDayWords("2026-13-45", "no", now)).toBe("2026-13-45");
    expect(daysSince("someday", now)).toBeNull();
  });
});

describe("the ? sheet's keys", () => {
  test("lists the reader's keys in this order, with both languages for each", () => {
    expect(READER_KEYS.map((k) => k.keys.join(" "))).toEqual(["/ ⌘K", "v", "m", "g", "f", "]", "t", "⇧M", "?", "Esc"]);
    for (const k of READER_KEYS) expect(k.what.no && k.what.en).toBeTruthy();
    expect(KEY_SHEET_WORDS.no.title && KEY_SHEET_WORDS.en.title).toBeTruthy();
  });
});

describe("blockedReason (D6: the status line's reason on a blocked plan)", () => {
  // Real notes, as the pages carried them on 2026-12-06 (cut to what the rule reads).
  const FAG_RAG =
    "BLOCKED 2026-09-16 on ROS approval: PRs 1-2 landed in huginn 2026-09-15, PR 3 is a draft and gate prep is done.";
  // claude-usage-skuld-rewrite-and-rename until its re-baseline that day.
  const SKULD_BEFORE =
    "BLOCKED 2026-09-27 on Rune's go/no-go for --arm; preflight and dry run passed 2026-09-04, nothing has moved since.";
  const SKULD_NOW = "STALE 2026-12-06: main moved 103 commits past the clone's baseline (8e6f915 → c8bc560).";
  const JARVIS = "Blocked on tier-1 subscribe decision.";
  const RAIL_GROUPING = "Campaign 2 session 2 (2026-09-20, the laptop): PR C landed as muninn #563 (4 finders, 3 verified fix rounds).";
  const PDF_IFRAME = "MELOSYS-8405 ligger til avklaring og venter på at fag prioriterer den. Ingen PR før det.";

  test.each([
    ["melosys-fag-rag-local-first", FAG_RAG, "on ROS approval"],
    ["claude-usage-skuld-rewrite-and-rename (before 12-06)", SKULD_BEFORE, "on Rune's go/no-go for --arm"],
    ["claude-usage-skuld-rewrite-and-rename (12-06)", SKULD_NOW, null],
    ["muninn-jarvis-wiki-sources", JARVIS, "on tier-1 subscribe decision"],
    ["muninn-wiki-rail-grouping", RAIL_GROUPING, null],
    ["kode-wiki 2026-11-04-pdf-iframe-laster-hele-melosys", PDF_IFRAME, null],
    ["a synthetic Norwegian note", "BLOCKED 2026-11-01 venter på fag.", "venter på fag"],
  ])("%s", (_page, note, reason) => {
    expect(blockedReason(note)).toBe(reason);
  });

  test("cut at the first `:`, `;`, `. ` or ` — `", () => {
    expect(blockedReason("Blocked pending review — then ship")).toBe("pending review");
    expect(blockedReason("blocked waiting on CI. Next: merge")).toBe("waiting on CI");
    expect(blockedReason("Blocked on v1.2.3 release")).toBe("on v1.2.3 release");
  });

  test("past 60 characters it is cut at a word boundary with «…»", () => {
    const r = blockedReason(`Blocked on ${"the longest possible approval ".repeat(4)}`)!;
    expect(r.length).toBeLessThanOrEqual(61);
    expect(r.endsWith("…")).toBe(true);
    expect(r).toBe("on the longest possible approval the longest possible…");
  });

  test("no reason without «blocked» first, a known lead word after it, or any note", () => {
    expect(blockedReason("Waiting on ROS")).toBeNull();
    expect(blockedReason("Blocked because of ROS")).toBeNull();
    expect(blockedReason("blockedon ROS")).toBeNull();
    expect(blockedReason("Blocked 2026-09-16")).toBeNull();
    expect(blockedReason("")).toBeNull();
    expect(blockedReason(undefined)).toBeNull();
  });
});

describe("statusAgeDays and dayCountWords (D6: the state's age)", () => {
  const NOW = new Date(2026, 11, 6, 12);
  test("days since status_date, on any status but proposed", () => {
    expect(statusAgeDays("blocked", "2026-09-16", NOW)).toBe(81);
    expect(statusAgeDays("in-flight", "2026-12-06", NOW)).toBe(0);
    expect(statusAgeDays("shipped", "2026-12-05T10:00", NOW)).toBe(1);
    expect(statusAgeDays("proposed", "2026-09-16", NOW)).toBeNull();
  });
  test("no status, no or unreadable date, or a future one: no age", () => {
    expect(statusAgeDays(undefined, "2026-09-16", NOW)).toBeNull();
    expect(statusAgeDays("blocked", undefined, NOW)).toBeNull();
    expect(statusAgeDays("blocked", "16.09.2026", NOW)).toBeNull();
    expect(statusAgeDays("blocked", "2026-12-07", NOW)).toBeNull();
  });
  test("one and many, in both languages", () => {
    expect(dayCountWords(1, "no")).toBe("1 dag");
    expect(dayCountWords(81, "no")).toBe("81 dager");
    expect(dayCountWords(1, "en")).toBe("1 day");
    expect(dayCountWords(0, "en")).toBe("0 days");
  });
});

describe("«On this page»'s words (D4)", () => {
  test("every chip kind has a legend line in both languages, in one order", () => {
    expect([...PAGE_MARK_KINDS]).toEqual(["you", "decisions", "open", "queries", "cases", "checklists", "folds"]);
    for (const lang of ["no", "en"] as const) {
      for (const k of PAGE_MARK_KINDS) expect(PAGE_MARK_WORDS[lang].titles[k].length).toBeGreaterThan(0);
    }
  });
});

describe("blockedReason's cut (fix round 1 batch 3)", () => {
  test("a reason whose 61st character is a space keeps its 60-character prefix whole", () => {
    const note = "Blocked on approval from the security architect and the privacy team lead today";
    expect("on approval from the security architect and the privacy team".length).toBe(60);
    expect(blockedReason(note)).toBe("on approval from the security architect and the privacy team…");
  });
});
