import { expect, test } from "bun:test";
import { holdsIdentityNumber } from "./identity-number.ts";

// Synthetic: the first six digits are no date.
const VALID = "00000000191";

test("an 11-digit number with right check digits, whole or split after the sixth digit, anywhere in a text", () => {
  for (const text of [VALID, `sak ${VALID}, ny`, `**${VALID}**`, "000000 00191", "000000\u00a000191", "000000-00191", "(000000.00191)", `12345678901 ${VALID}`, "０００００００0191"]) expect([text, holdsIdentityNumber(text)]).toEqual([text, true]);
});

test("wrong check digits, another length, or digits that belong to a longer number are not one", () => {
  for (const text of ["", "00000000190", "00000000181", `1${VALID}`, `${VALID}2`, "0000000019", "000000  00191", "00000 000191", "commit 1234567890123"]) expect([text, holdsIdentityNumber(text)]).toEqual([text, false]);
});
