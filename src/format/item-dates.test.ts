import { describe, expect, test } from "bun:test";
import { itemDate, itemDateReference, itemDates, renderDay, resolveYearless } from "./item-dates.ts";
import shared from "./fixtures/reader-shared.json";

// D20/D22: the cases live in the shared fixture, which PR 5's plan-card port
// will read too, so both parsers answer the same inputs the same way.

interface ItemDateCase {
  name: string;
  text: string;
  statusDate: string | null;
  /** The render day: a later date is skipped (D49), and with no usable
   *  `statusDate` it is the reference for a yearless date. */
  today: string;
  expected: string | null;
}

const cases = shared.itemDateCases as ItemDateCase[];

describe("item dates (D20, D49), from the shared fixture", () => {
  for (const c of cases) {
    test(c.name, () => {
      expect(itemDate(c.text, itemDateReference(c.statusDate, c.today), c.today)).toBe(c.expected);
    });
  }
});
