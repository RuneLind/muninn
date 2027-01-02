import { describe, expect, test } from "bun:test";
import { copyKeyOf, savedAtOf, type SavedAtFacts } from "./saved-at.ts";

const at = (text: string) => new Date(text).getTime();

describe("copyKeyOf", () => {
  test("every way to write one YouTube video gives one key", () => {
    for (const url of ["https://www.youtube.com/watch?v=abcDEF12_-3", "https://youtu.be/abcDEF12_-3?t=5", "https://youtube.com/shorts/abcDEF12_-3", "https://www.youtube.com/watch?list=x&v=abcDEF12_-3"])
      expect(copyKeyOf(url)).toBe("abcDEF12_-3");
  });
  test("another page is its own url, and no url has no key", () => {
    expect(copyKeyOf("https://example.com/a")).toBe("https://example.com/a");
    expect(copyKeyOf("")).toBeNull();
    expect(copyKeyOf(null)).toBeNull();
  });
});

describe("savedAtOf", () => {
  const facts: SavedAtFacts = {
    date: "2026-10-10",
    dateIsSources: false,
    modifiedTime: "2026-10-10T14:30:00.123456",
    firstPromptAt: null,
    candidateAt: null,
    now: at("2026-10-10T14:40:00"),
  };
  const savedAt = (over: Partial<SavedAtFacts>) => savedAtOf({ ...facts, ...over });

  test("the first capture prompt comes first", () => {
    expect(savedAt({ firstPromptAt: at("2026-10-10T14:20:00") })).toBe(at("2026-10-10T14:20:00"));
  });
  test("a prompt days after the document's day is a re-run, except where the day is the post's own", () => {
    const firstPromptAt = at("2026-10-20T09:00:00");
    const now = at("2026-10-21T00:00:00");
    expect(savedAt({ firstPromptAt, now })).toBe(at("2026-10-10T00:00:00"));
    expect(savedAt({ firstPromptAt, now, dateIsSources: true })).toBe(firstPromptAt);
  });
  test("a candidate's own time before the post's day", () => {
    expect(savedAt({ dateIsSources: true, candidateAt: at("2026-10-12T08:00:00") })).toBe(at("2026-10-12T08:00:00"));
  });
  test("the file's time only when it was written that day and is read soon after", () => {
    expect(savedAt({})).toBe(at("2026-10-10T14:30:00"));
    expect(savedAt({ modifiedTime: "2026-10-11T08:00:00" })).toBe(at("2026-10-10T00:00:00"));
    expect(savedAt({ now: at("2026-10-12T00:00:00") })).toBe(at("2026-10-10T00:00:00"));
  });
  test("a document with no day has its file's time, or now", () => {
    expect(savedAt({ date: null })).toBe(at("2026-10-10T14:30:00"));
    expect(savedAt({ date: null, modifiedTime: "" })).toBe(facts.now);
  });
});
