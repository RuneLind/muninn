/**
 * Rule D's line rule and the Oslo offset's seconds (`status-day.ts`), cells the
 * whole-grid test in `verdict-rules.test.ts` does not reach.
 */
import { describe, expect, test } from "bun:test";
import { statusDayOf, writtenStatusDate } from "./status-day.ts";

const page = (...fm: string[]) => ["---", "title: P", ...fm, "---", "", "Body."].join("\n");

describe("writtenStatusDate: the last top-level status_date: line with a value", () => {
  test("two valued lines: the last wins", () => {
    expect(writtenStatusDate(page("status_date: 2026-11-01", "status_date: 2026-12-01"))).toBe("2026-12-01");
  });
  test("an empty status_date: line after a valued one does not clear it", () => {
    expect(writtenStatusDate(page("status_date: 2026-12-01", "status_date:"))).toBe("2026-12-01");
  });
  test("a CRLF page reads the value without its \\r", () => {
    expect(writtenStatusDate(page("status_date: 2026-12-01", "status_date:").replace(/\n/g, "\r\n"))).toBe("2026-12-01");
  });
  test("an indented (nested) status_date: line is not top-level", () => {
    expect(writtenStatusDate(page("status_date: 2026-12-01", "meta:", "  status_date: 2026-11-01"))).toBe("2026-12-01");
  });
});

describe("the Oslo offset keeps its seconds (+00:53:28 local mean time)", () => {
  test("13 s past an LMT midnight is the next day", () => {
    expect(statusDayOf("0050-01-01T23:06:45Z")).toBe("0050-01-02");
  });
  test("1 s before an LMT midnight is the same day", () => {
    expect(statusDayOf("0050-01-01T23:06:31Z")).toBe("0050-01-01");
  });
});
