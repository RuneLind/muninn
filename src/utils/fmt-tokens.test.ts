import { expect, test } from "bun:test";
import { fmtTokens } from "./fmt-tokens.ts";

test("a number as it is, in thousands, in millions", () => {
  expect([0, 7, 999, 1000, 1049, 12_345].map(fmtTokens)).toEqual(["0", "7", "999", "1.0k", "1.0k", "12.3k"]);
  expect([1_000_000, 7_258_014, 1_234_567_890].map(fmtTokens)).toEqual(["1.0M", "7.3M", "1234.6M"]);
});

test("«1000.0k» is never written", () => {
  expect([999_949, 999_950, 999_999].map(fmtTokens)).toEqual(["999.9k", "1.0M", "1.0M"]);
});
