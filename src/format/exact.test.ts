import { describe, expect, test } from "bun:test";

import { compare, decimal, decimalsOf, floorOf, isSame, least, minus, most, over, plus, powerOf, roundTo, simplest, startCount, tenTo, times, TooLong, toNumber, ZERO, type Exact } from "./exact.ts";

const part = (top: number | bigint, bottom: number | bigint): Exact => over(decimal(BigInt(top)), decimal(BigInt(bottom)));

describe("exact numbers", () => {
  test("a third and a sixth, whatever the bottoms, the tens and the signs", () => {
    expect(isSame(plus(part(1, 3), part(1, 6)), decimal(5n, 1))).toBe(true);
    expect(isSame(minus(part(1, 3), part(1, 6)), part(1, 6))).toBe(true);
    expect(isSame(times(part(-2, 3), decimal(15n, 1)), decimal(-1n))).toBe(true);
    expect(isSame(over(decimal(3n), decimal(-25n, 1)), decimal(-12n, 1))).toBe(true);
    expect(isSame(over(part(1, 3), part(-2, 9)), decimal(-15n, 1))).toBe(true);
    expect(isSame(over(decimal(5n, 1), decimal(25n, 3)), decimal(20n))).toBe(true);
  });
  test("compares, also below 0 and with another bottom", () => {
    expect([compare(part(1, 3), decimal(33n, 2)), compare(part(-1, 3), decimal(-33n, 2)), compare(decimal(50n, 2), part(1, 2))].map(Math.sign)).toEqual([1, -1, 0]);
    const many = [decimal(2n), part(-7, 3), decimal(21n, 1), decimal(-2n)];
    expect([least(...many), most(...many)].map(toNumber)).toEqual([-7 / 3, 2.1]);
  });
  test("goes down to a whole number, and rounds half away from 0", () => {
    expect([part(7, 2), part(-7, 2), decimal(-4n), decimal(399n, 2), ZERO].map(floorOf)).toEqual([3n, -4n, -4n, 3n, 0n]);
    expect([part(1, 8), part(-1, 8), part(1, 3), part(-2, 3)].map((x) => roundTo(x, 2))).toEqual([13n, -13n, 33n, -67n]);
    expect(roundTo(decimal(5n), 2)).toBe(500n);
  });
  test("counts the decimals a number needs, and finds its first digit", () => {
    expect([decimal(1250n, 3), decimal(300n, 2), decimal(5n), ZERO].map(decimalsOf)).toEqual([2, 0, 0, 0]);
    expect([decimal(999n), decimal(1000n), part(1, 3), decimal(-5n, 3), part(200, 3), part(100, 1)].map(powerOf)).toEqual([2, 3, -1, -3, 1, 2]);
    expect([tenTo(3), tenTo(-2)].map(toNumber)).toEqual([1000, 0.01]);
  });
  test("for the drawing it is the nearest Number", () => {
    expect([decimal(1n, 1), part(1, 3), part(-22, 7), decimal(10n ** 30n, 25), plus(decimal(10n ** 20n), part(1, 3))].map(toNumber)).toEqual([0.1, 1 / 3, -22 / 7, 100000, 1e20]);
  });
  test("the simplest fraction between two", () => {
    const s = (a: Exact, b: Exact) => simplest(a, b);
    for (const [a, b, want] of [
      [decimal(333n, 3), decimal(334n, 3), part(1, 3)],
      [decimal(334n, 3), decimal(333n, 3), part(1, 3)],
      [decimal(-334n, 3), decimal(-333n, 3), part(-1, 3)],
      [decimal(31415n, 4), decimal(31416n, 4), part(333, 106)],
      [decimal(-1n, 1), decimal(1n, 1), ZERO],
      [decimal(25n, 1), decimal(39n, 1), decimal(3n)],
      [decimal(4n), decimal(45n, 1), decimal(4n)],
    ] as const) expect(isSame(s(a, b), want)).toBe(true);
  });
  test("is told as too long past its limits, and not before", () => {
    startCount();
    let x = part(1, 3);
    for (let i = 0; i < 9; i++) x = times(x, x);
    expect(isSame(times(x, over(decimal(1n), x)), decimal(1n))).toBe(true);
    expect(() => times(times(x, x), x)).toThrow(TooLong);
    expect(() => times(decimal(1n, 400), decimal(1n, 201))).toThrow(TooLong);
    // Each of these is shortened, and the steps that takes add up.
    const back = over(decimal(1n), x);
    expect(() => {
      for (let i = 0; i < 20000; i++) times(times(back, part(5n ** 80n, 7n ** 100n)), x);
    }).toThrow(TooLong);
    startCount();
    expect(isSame(times(x, over(decimal(1n), x)), decimal(1n))).toBe(true);
  });
});
