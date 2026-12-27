/** Which texts with numbers in them the box on a wiki's first page keeps in the browser. */
import { describe, expect, test } from "bun:test";
import { holdsIdentityNumber } from "../../../utils/identity-number.ts";
import { hasLongNumber } from "./wiki-start-box-model.ts";

/** Nobody's: 31 December 2039, a made-up individual number for that century (500 or more), and the two control digits
 *  worked out from them. A day or a month past 40 is what the number's kind adds to it. */
const NUMBERS: [kind: string, number: string][] = [
  ["a birth number", "31123950057"],
  ["a D-number", "71123950040"],
  ["an H-number", "31523950110"],
  ["a synthetic one, month + 80", "31923950012"],
  ["a synthetic one, month + 65", "31773950086"],
  ["a synthetic D-number, month + 80", "71923950006"],
  ["a synthetic D-number, month + 65", "71773950150"],
];
/** Where people put signs: ddmmyy/nnnnn, dd/mm/yy/nnnnn, dd/mm/yy/nnn/nn, and between all. */
const GROUPS = [[6, 5], [2, 2, 2, 5], [2, 2, 2, 3, 2], Array<number>(11).fill(1)];
const SIGNS = ["", " ", ".", "-", "\u2013", "/", ",", "_", "|", "·", ":", ";", "(", ")", "*", "+", "\u00a0", "\u200b", ", "];
const written = (number: string, sign: string) =>
  GROUPS.map((group) => {
    let at = 0;
    return group.map((n) => number.slice(at, (at += n))).join(sign);
  });
const slashed = (number: string) => written(number, "/")[1]!;
const BIRTH = NUMBERS[0]![1];
/** The last digit one more than it should be. */
const wrongEnd = (number: string) => number.slice(0, -1) + ((Number(number.at(-1)) + 1) % 10);

describe("an identity number is held back", () => {
  test.each(NUMBERS)("%s, with any sign between its groups and other digits around it", (_, number) => {
    const passed: string[] = [];
    for (const sign of SIGNS) {
      for (const n of written(number, sign)) {
        for (const text of [n, `sak ${n}?`, `7/${n}`, `${n}/7`, `§ 2, 15/${n}, 3 (4)`]) if (!hasLongNumber(text)) passed.push(text);
      }
    }
    expect(passed).toEqual([]);
  });

  test.each([["wide", 0xff10], ["Arabic", 0x0660], ["Devanagari", 0x0966], ["mathematical, sans-serif", 0x1d7e2]])("in %s digits too", (_, zero) => {
    const other = (s: string) => s.replace(/\d/g, (d) => String.fromCodePoint(zero + Number(d)));
    expect(hasLongNumber(other(slashed(BIRTH)))).toBe(true);
    expect(hasLongNumber(other(slashed(wrongEnd(BIRTH))))).toBe(false);
  });

  test("the last day of a month, and 29 February", () => {
    expect([BIRTH, "29023650078"].map((n) => hasLongNumber(slashed(n)))).toEqual([true, true]);
  });
});

/** What stands between two parts, in the table below. */
const BETWEEN = ["", " ", ".", "-", "/", ",", ":", "|", ")(", "[", "\n", "\u200b", ", ", " / ", "./", "\u200b/"];
/** The date as people write it, its parts joined by `sign`. */
const DATE: [name: string, write: (d: string, m: string, y: string, sign: string) => string][] = [
  ["ddmmyy", (d, m, y, sign) => [d, m, y].join(sign)],
  ["ddmmyyyy", (d, m, y, sign) => [d, m, `20${y}`].join(sign)],
  ["yyyymmdd", (d, m, y, sign) => [`20${y}`, m, d].join(sign)],
];
const FIVE: [name: string, write: (five: string) => string][] = [
  ["nnnnn", (n) => n], ["n nnnn", (n) => `${n.slice(0, 1)} ${n.slice(1)}`], ["nn nnn", (n) => `${n.slice(0, 2)} ${n.slice(2)}`], ["nnnn n", (n) => `${n.slice(0, 4)} ${n.slice(4)}`],
  ["nnn nn", (n) => `${n.slice(0, 3)} ${n.slice(3)}`], ["nnn/nn", (n) => `${n.slice(0, 3)}/${n.slice(3)}`],
];
const partsOf = (n: string) => [n.slice(0, 2), n.slice(2, 4), n.slice(4, 6), n.slice(6)] as const;

/** The five digits after a date, the control digits worked out here: for a day in 2039, so nobody's either. */
function fiveFor(date: string): string {
  for (let individual = 500; ; individual++) {
    const digits = [...`${date}${individual}`].map(Number);
    for (const weights of [[3, 7, 6, 1, 8, 9, 4, 5, 2], [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]]) digits.push((11 - (weights.reduce((sum, w, i) => sum + w * digits[i]!, 0) % 11)) % 11);
    if (!digits.includes(10)) return digits.slice(6).join("");
  }
}

describe("the table: each way to write the date, what stands between, and each way to write the five", () => {
  for (const [date, write] of DATE) {
    test.each(NUMBERS)(`${date}, %s: held whatever the signs`, (_, number) => {
      const [d, m, y, five] = partsOf(number);
      const passed: string[] = [];
      for (const inDate of BETWEEN) for (const before of BETWEEN) for (const [, writeFive] of FIVE) {
        const text = `${write(d, m, y, inDate)}${before}${writeFive(five)}`;
        if (!hasLongNumber(text)) passed.push(text);
      }
      expect(passed).toEqual([]);
    });
  }

  // Digits and signs too, but a shorter date fits more harmless texts: read when the five stand together.
  test.each([
    ["d/mm/yy", "011239", (d: string, m: string, y: string) => `${+d}/${m}/${y}`], ["dd/m/yy", "310139", (d: string, m: string, y: string) => `${d}/${+m}/${y}`],
    ["d/m/yy", "010239", (d: string, m: string, y: string) => `${+d}/${+m}/${y}`], ["d/mm/yyyy", "011239", (d: string, m: string, y: string) => `${+d}/${m}/20${y}`],
    ["dd/m/yyyy", "310139", (d: string, m: string, y: string) => `${d}/${+m}/20${y}`], ["d/m/yyyy", "010239", (d: string, m: string, y: string) => `${+d}/${+m}/20${y}`],
    ["yyyy/m/dd", "310139", (d: string, m: string, y: string) => `20${y}/${+m}/${d}`], ["yyyy/mm/d", "011239", (d: string, m: string, y: string) => `20${y}/${m}/${+d}`],
    ["yyyy/m/d", "010239", (d: string, m: string, y: string) => `20${y}/${+m}/${+d}`], ["yy/mm/dd", "311239", (d: string, m: string, y: string) => `${y}/${m}/${d}`],
  ])("a zero left out, or the year first in two digits: %s", (_, date, write) => {
    const [d, m, y] = partsOf(date);
    const five = fiveFor(date);
    const texts = BETWEEN.filter((sign) => sign !== "" && sign !== "\u200b").map((sign) => `${write(d, m, y).replaceAll("/", sign)}/${five}`);
    expect(texts.filter((text) => !hasLongNumber(text))).toEqual([]);
    // The five written in two parts, wherever they are cut: not read.
    expect([1, 2, 3, 4].filter((cut) => hasLongNumber(`${write(d, m, y)}/${five.slice(0, cut)}/${five.slice(cut)}`))).toEqual([]);
  });

  test("passes: a date that needs letters or another country's order read, a digit more at an end, a year of no birth", () => {
    const [d, m, y, five] = partsOf(BIRTH);
    for (const text of [
      `${d}. desember 20${y}, ${five}`, `Dec ${d}, 20${y}, ${five}`, `${m}/${d}/20${y}/${five}`, `${d}/${m}/${y} nr. ${five}`,
      `1${d}/${m}/20${y}/${five}`, `${d}/${m}/20${y}/${five.slice(0, 3)}/${five.slice(3)}1`, `${d}/${m}/21${y}/${five}`, `${d}/${m}/17${y}/${five}`,
      // One digit that does not stand alone is no day and no month.
      `11239/${fiveFor("011239")}`, `31/139/${fiveFor("310139")}`, `311/39/${fiveFor("310139")}`,
    ]) expect([text, hasLongNumber(text)]).toEqual([text, false]);
    for (const century of ["18", "19", "20"]) expect([century, hasLongNumber(`${d}/${m}/${century}${y}/${five}`)]).toEqual([century, true]);
  });

  test("what the server's check finds never leaves, also when letters or no date stand in it", () => {
    const [d, m, y, five] = partsOf(BIRTH);
    for (const text of [[d, m, y, five].join("&nbsp;"), `${d}<b>${m}</b> ${y} ${five}`, "00&nbsp;00&nbsp;00&nbsp;00191", "00~00~00~00191"]) {
      expect([text, holdsIdentityNumber(text), hasLongNumber(text)]).toEqual([text, true, true]);
    }
  });
});

describe("a question with numbers goes through", () => {
  test.each([
    "Forskjellen på 883/2004, 987/2009", "883/2004 (987/2009)", "2023, 2024, 2025", "2023/2024, 2024/2025",
    "art. 11, 12, 13, 14, 15, 16", "artikkel 11.3, 12.1, 13.1, 16.1", "§§ 2-1, 2-5, 2-8, 2-9, 2-10", "kl. 10:30-11:45 (1/12)",
    "1/2/2023, 15,000 kr", "12,500 + 7,300 + 14,250", "31/12/2023 (31/1/2024)", "kap. 2, 5, 8, 10, 11, 12, 14, 22",
  ])("%s", (text) => expect(hasLongNumber(text)).toBe(false));

  test("every pair of these EU regulations, in any order", () => {
    const acts = ["883/2004", "987/2009", "1408/71", "574/72", "859/2003", "1231/2010", "465/2012"];
    const held: string[] = [];
    for (const a of acts) for (const b of acts) for (const text of [`${a}, ${b}`, `${a} (${b})?`]) if (hasLongNumber(text)) held.push(text);
    expect(held).toEqual([]);
  });

  test("dates, times and years in a list, whatever they are: a number starts and ends where a group of digits does", () => {
    const two = (n: number) => String(n).padStart(2, "0");
    const held: string[] = [];
    for (let day = 1; day <= 31; day++) for (let month = 1; month <= 12; month++) for (let year = 1990; year < 2030; year += 3) {
      const date = `${two(day)}/${two(month)}/${year}`;
      const texts = [`${date}, ${two(month)}/${two(day % 28 + 1)}/${year + 1}`, `${year}/${two(month)}/${two(day)} | ${year + 1}/${two(month)}/${two(day)}`, `${date}, ${two(day % 24)}:${two(month)}`, `${year}, ${year + day}, ${year - month}, ${year + 1}, ${year + 2}`, `${year}/${year + 1}, ${year + day}/${year + month}`];
      for (const text of texts) if (hasLongNumber(text)) held.push(text);
    }
    expect(held).toEqual([]);
  });

  test("one wrong digit anywhere, a first part that is no date, or a letter between", () => {
    for (let i = 0; i < BIRTH.length; i++) {
      const wrong = BIRTH.slice(0, i) + ((Number(BIRTH[i]) + 1) % 10) + BIRTH.slice(i + 1);
      expect([wrong, hasLongNumber(slashed(wrong))]).toEqual([wrong, false]);
    }
    // Right control digits, with day 00, 32, 72 and 81, 30 February, 31 April, and month 00, 13 and 99.
    for (const n of ["00019012441", "32019012432", "72019012426", "81019012468", "30029012454", "31049012473", "01009012490", "01139012409", "01999012414"]) expect([n, hasLongNumber(slashed(n))]).toEqual([n, false]);
    expect(hasLongNumber(`${BIRTH.slice(0, 2)}/${BIRTH.slice(2, 4)}/${BIRTH.slice(4, 6)} nr. ${BIRTH.slice(6)}`)).toBe(false);
  });
});

test("a long text of digits and signs is read fast", () => {
  const started = performance.now();
  expect(hasLongNumber("1/".repeat(100_000))).toBe(false);
  // About 0.2 s here, and a CI machine is slower.
  expect(performance.now() - started).toBeLessThan(3_000);
});
