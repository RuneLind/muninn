import { describe, test, expect } from "bun:test";
import { parseIntParam, isValidUuid, clampIntQuery } from "./route-utils.ts";

describe("isValidUuid", () => {
  test("returns true for valid UUID v4", () => {
    expect(isValidUuid("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
  });

  test("returns true for uppercase UUID", () => {
    expect(isValidUuid("550E8400-E29B-41D4-A716-446655440000")).toBe(true);
  });

  test("returns false for empty string", () => {
    expect(isValidUuid("")).toBe(false);
  });

  test("returns false for non-UUID string", () => {
    expect(isValidUuid("not-a-uuid")).toBe(false);
  });

  test("returns false for partial UUID", () => {
    expect(isValidUuid("550e8400-e29b-41d4-a716")).toBe(false);
  });

  test("returns false for UUID with extra characters", () => {
    expect(isValidUuid("550e8400-e29b-41d4-a716-446655440000-extra")).toBe(false);
  });
});

/**
 * Ported verbatim from the two byte-identical copies this replaced — `clampDays` in
 * `dashboard/claude-usage-overview.ts` (mirroring claude-usage's upstream `clampInt`)
 * and `clampRecentWindowDays` in `db/summary-candidates.ts`. Both call sites keep their
 * own min/max/fallback; only the parse rule is shared.
 */
describe("clampIntQuery", () => {
  const USAGE = { min: 1, max: 90, fallback: 14 };
  const WINDOW = { min: 1, max: 90, fallback: 7 };

  test("Number()+round semantics, not parseInt", () => {
    // parseInt would read these as 1, 12 and 7 — i.e. answer a different window than the
    // query string asked for, and (for claude-usage) a different one than the service.
    expect(clampIntQuery("1e2", USAGE)).toBe(90); // parseInt reads "1"
    expect(clampIntQuery("7.9", USAGE)).toBe(8); // parseInt truncates to 7
    expect(clampIntQuery("12abc", USAGE)).toBe(14); // parseInt reads 12
    expect(clampIntQuery("1e9", USAGE)).toBe(90);
    expect(clampIntQuery("0x5a", USAGE)).toBe(90); // Number("0x5a") === 90, upstream's own semantics
    expect(clampIntQuery(" 5 ", USAGE)).toBe(5);
  });
});
