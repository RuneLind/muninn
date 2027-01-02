import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyKeyOf, dayOf, savedAtOf, type SavedAtFacts } from "./saved-at.ts";

const at = (text: string) => new Date(text).getTime();

describe("copyKeyOf", () => {
  test("every way to write one YouTube video gives one key", () => {
    for (const url of ["https://www.youtube.com/watch?v=abcDEF12_-3", "https://youtu.be/abcDEF12_-3?t=5", "https://youtube.com/shorts/abcDEF12_-3", "https://www.youtube.com/watch?list=x&v=abcDEF12_-3", "https://www.youtube.com/live/abcDEF12_-3?si=x", "https://www.youtube.com/embed/abcDEF12_-3"])
      expect(copyKeyOf(url)).toBe("abcDEF12_-3");
  });
  test("another page is its own url, and no url has no key", () => {
    expect(copyKeyOf("https://example.com/a")).toBe("https://example.com/a");
    for (const url of ["https://example.com/a?v=20261010abc", "https://example.com/a?rev=abcdefghijk", "https://example.com/shorts/abcdefghijk"]) expect(copyKeyOf(url)).toBe(url);
    expect(copyKeyOf("")).toBeNull();
    expect(copyKeyOf(null)).toBeNull();
  });
});

test("the day of a date, with or without a time after it", () => {
  expect(["2026-10-10", "2026-10-10T09:00:00Z", "October", null].map(dayOf)).toEqual(["2026-10-10", "2026-10-10", null, null]);
});

/** Runs the tests of `body` with the machine's clock in `zone`; `bun test` itself runs in UTC. */
function inZone(zone: string, body: () => void) {
  describe(zone, () => {
    // Put back by name: after a `delete` Bun keeps the zone that was set.
    const before = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
    beforeAll(() => {
      process.env.TZ = zone;
    });
    afterAll(() => {
      process.env.TZ = before;
    });
    body();
  });
}

const savedAt = (over: Partial<SavedAtFacts>) =>
  savedAtOf({
    date: "2026-10-10",
    dateIsSources: false,
    modifiedTime: "2026-10-10T14:30:00.123456",
    promptsAt: [],
    candidateAt: null,
    now: at("2026-10-10T14:40:00"),
    ...over,
  });

for (const zone of ["UTC", "Europe/Oslo"]) {
  inZone(zone, () => {
    const startOfDay = () => at("2026-10-10T00:00:00");

    test("the first capture prompt comes first", () => {
      expect(savedAt({ promptsAt: [at("2026-10-10T14:20:00Z"), at("2026-10-10T14:25:00Z")] })).toBe(at("2026-10-10T14:20:00Z"));
    });
    test("a prompt counts from a day before the document's day to a day after it", () => {
      const now = at("2027-01-01T00:00:00Z");
      for (const near of ["2026-10-09T00:00:00Z", "2026-10-11T23:59:59Z"]) expect(savedAt({ promptsAt: [at(near)], now })).toBe(at(near));
      for (const far of ["2026-08-01T12:00:00Z", "2026-10-08T23:59:59Z", "2026-10-12T00:00:00Z"]) expect(savedAt({ promptsAt: [at(far)], now })).toBe(startOfDay());
    });
    test("of several prompts, the first that is near", () => {
      const promptsAt = ["2026-08-01T12:00:00Z", "2026-10-10T09:00:00Z", "2026-10-10T10:00:00Z"].map(at);
      expect(savedAt({ promptsAt })).toBe(promptsAt[1]!);
    });
    test("the day is the post's own: the candidate's time first, whatever was prompted", () => {
      const candidateAt = at("2026-10-12T08:00:00Z");
      for (const prompt of ["2026-10-11T08:00:00Z", "2026-12-20T08:00:00Z"])
        expect(savedAt({ dateIsSources: true, candidateAt, promptsAt: [at(prompt)] })).toBe(candidateAt);
    });
    test("the day is the post's own, no candidate: the first prompt from that day on, however late", () => {
      const now = at("2027-01-01T00:00:00Z");
      const promptsAt = ["2026-10-09T23:59:59Z", "2026-12-20T08:00:00Z", "2026-12-21T08:00:00Z"].map(at);
      expect(savedAt({ dateIsSources: true, promptsAt, now })).toBe(promptsAt[1]!);
      expect(savedAt({ dateIsSources: true, promptsAt: promptsAt.slice(0, 1), now })).toBe(startOfDay());
    });
    test("the file's time only when it was written that day and is read soon after", () => {
      expect(savedAt({})).toBe(at("2026-10-10T14:30:00"));
      expect(savedAt({ modifiedTime: "2026-10-11T08:00:00" })).toBe(startOfDay());
      expect(savedAt({ now: at("2026-10-11T23:59:59Z") })).toBe(at("2026-10-10T14:30:00"));
      expect(savedAt({ now: at("2026-10-12T00:00:00Z") })).toBe(startOfDay());
    });
    test("a document with no day has its first prompt, its file's time, or now", () => {
      expect(savedAt({ date: null, promptsAt: [at("2026-08-01T12:00:00Z")] })).toBe(at("2026-08-01T12:00:00Z"));
      expect(savedAt({ date: null })).toBe(at("2026-10-10T14:30:00"));
      expect(savedAt({ date: null, modifiedTime: "", now: 5 })).toBe(5);
    });
  });
}

// The document's day is a UTC day, and the file's time is in the machine's clock.
inZone("Europe/Oslo", () => {
  test("saved half an hour after midnight, when the UTC day is still the one before", () => {
    expect(savedAt({ modifiedTime: "2026-10-11T00:30:00", now: at("2026-10-11T00:40:00") })).toBe(at("2026-10-10T22:30:00Z"));
  });
  test("a file written in the first hour of the local day is from the UTC day before", () => {
    expect(savedAt({ modifiedTime: "2026-10-10T00:30:00" })).toBe(at("2026-10-10T00:00:00"));
  });
});
inZone("America/New_York", () => {
  test("saved in the evening, when the UTC day is the next one", () => {
    expect(savedAt({ modifiedTime: "2026-10-09T22:00:00", now: at("2026-10-09T22:10:00") })).toBe(at("2026-10-10T02:00:00Z"));
  });
});
