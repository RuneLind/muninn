import { describe, expect, test } from "bun:test";
import { frameWords } from "./wiki-frame-words.ts";

const [en, no] = [frameWords("en"), frameWords("no")];

describe("the words of the frame", () => {
  test("a status, a type and a relation the table knows are said in Norwegian; any other stands as written", () => {
    expect(["in-flight", "shipped", "cooling", "retired", "3 proposed", "zq", "constructor"].map(no.state)).toEqual(["pågår", "levert", "hviler", "utgått", "3 foreslått", "zq", "constructor"]);
    expect(["concept", "Report", "zq"].map(no.type)).toEqual(["begrep", "rapport", "zq"]);
    expect(["file name", "zq"].map(no.relation)).toEqual(["filnavn", "zq"]);
    expect(["in-flight", "concept"].map(en.state)).toEqual(["in-flight", "concept"]);
  });

  test("a type's heading: the built-in word is translated, one that is not built in stands", () => {
    expect([no.typeLabel("concept", "Concepts"), no.typeLabel("zq", "Zq"), no.typeLabel("zq", "zq"), en.typeLabel("concept", "Concepts")]).toEqual(["Begreper", "Zq", "zq", "Concepts"]);
  });

  test("the wiki's own word for a type, one and many, also when it is the type itself; English wikis have the words they had", () => {
    const page = globalThis as { __WIKI_TYPE_LABELS__?: Record<string, string> };
    page.__WIKI_TYPE_LABELS__ = { concept: "Zqideer", report: "Report", source: " " };
    try {
      expect(["concept", "Concept", "report", "source", "constructor"].map(no.type)).toEqual(["Zqideer", "Zqideer", "Report", "kilde", "constructor"]);
      expect([no.typeLabel("concept", "Concepts"), no.typeLabel("report", "Report"), no.typeLabel("source", "Sources")]).toEqual(["Zqideer", "Report", "Kilder"]);
      expect(no.activityWhy({ why: "", kind: "new", via: "Zq", type: "concept", age: "now" })).toBe("Zqideer «Zq» laget nå nettopp");
      expect([en.type("concept"), en.typeLabel("concept", "Concepts")]).toEqual(["concept", "Concepts"]);
    } finally {
      delete page.__WIKI_TYPE_LABELS__;
    }
  });

  test("an age, alone and in a sentence", () => {
    const ages = ["now", "3h", "1d", "2d", "2026-05-26"];
    expect(ages.map(no.age)).toEqual(["nå", "3 t", "1 d", "2 d", "2026-05-26"]);
    expect(ages.map(no.ago)).toEqual(["nå nettopp", "for 3 t siden", "i går", "for 2 dager siden", "2026-05-26"]);
    expect(ages.map(en.ago)).toEqual(["just now", "3h ago", "1d ago", "2d ago", "on 2026-05-26"]);
  });

  test("one and many", () => {
    expect([no.nPages(1), no.nPages(2), no.nSeries(1), en.nPages(1), en.nPages(2)]).toEqual(["1 side", "2 sider", "1 serie", "1 page", "2 pages"]);
  });

  test("why a row is in Activity: the change and its age, without the score", () => {
    const row = { why: "zq scored 4.2", kind: "changed" as const, via: "", type: "", age: "2d" };
    expect(no.activityWhy(row)).toBe("Endret for 2 dager siden");
    expect(no.activityWhy({ ...row, kind: "new", via: "Zq", type: "report", age: "now" })).toBe("Rapport «Zq» laget nå nettopp");
    expect(en.activityWhy(row)).toBe("zq scored 4.2");
  });

  test("a score has the comma or point of its language", () => {
    expect([no.decimal(1.25), en.decimal(1.25)]).toEqual(["1,3", "1.3"]);
  });
});
