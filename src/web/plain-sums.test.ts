import { describe, expect, test } from "bun:test";
import { plainSums } from "./plain-sums.ts";

const NARROW = "\u202f";

describe("plainSums", () => {
  test.each([
    ["a sum with every part", String.raw`$$0.25 \times 1{,}200 = \mathbf{300\,\text{kr}}$$`, `0.25 × 1,200 = **300${NARROW}kr**`],
    ["inside a sentence", String.raw`It costs $3 \times 4$ in all.`, "It costs 3 × 4 in all."],
    ["the other signs", String.raw`$a \cdot b \approx c \le d \ge e \ne f \pm g \rightarrow h$`, "a · b ≈ c ≤ d ≥ e ≠ f ± g → h"],
    ["percent and thin spaces", String.raw`$$7,4\,\% - 5,1\;\% = 2,3\:\%$$`, `7,4${NARROW}% − 5,1${NARROW}% = 2,3${NARROW}%`],
    ["\\mathrm and \\textbf", String.raw`$\mathrm{fee} = \textbf{12}$`, "fee = **12**"],
    ["a fraction", String.raw`$\frac{90}{3} = 30 \pm 1$`, "90 / 3 = 30 ± 1"],
    ["a fraction whose parts are sums", String.raw`$\frac{40 + 20}{2 \times 3}$`, "(40 + 20) / (2 × 3)"],
    ["a formula over several lines is one line", "$$\n3 \\times 4\n- 2 = 10\n$$", "3 × 4 − 2 = 10"],
    ["one that starts with a minus is no bullet", String.raw`$$- 5 \times 3$$`, "− 5 × 3"],
    ["bold inside bold text", String.raw`**In all $2 \times \mathbf{3}$**`, "**In all 2 × 3**"],
    ["a price before a sum", String.raw`From $5, that is $0.25 \times 20$ now.`, "From $5, that is 0.25 × 20 now."],
    ["CRLF", "$$\r\n3 \\times 4\r\n$$\r\nNext", "3 × 4\r\nNext"],
  ])("%s", (_what, md, out) => {
    expect(plainSums(md)).toBe(out);
  });

  test.each([
    ["a price list", "$5 and $10"],
    ["prices with a minus between", "$5 - $3 off"],
    ["price classes", "Bakeries: $$ - $$$"],
    ["a price after an equals sign", String.raw`$5 \times 3 = $15`],
    ["a sign it does not know", String.raw`$$\sqrt{16} \times 2 = \mathbf{8}$$`],
    ["a brace it cannot read", String.raw`$10^{2} \times 3$`],
    ["a brace that is not closed", String.raw`$\mathbf{3 \times 4$`],
    ["a formula cut off while it is written", String.raw`$$0.25 \times 1{,}2`],
    ["inline code", "Write `$3 \\times 4$` here"],
    ["code between two dollars", String.raw`$3 \times ` + "`x`" + " 4$"],
    ["a fence", "```latex\n$$3 \\times 4$$\n```"],
    ["dollars on each side of a fence", "a $3 \\times\n```\nx\n```\n4$"],
    ["two paragraphs", "$$3 \\times 4\n\n5$$"],
    ["an escaped dollar", String.raw`\$3 \times 4\$`],
  ])("leaves %s", (_what, md) => {
    expect(plainSums(md)).toBe(md);
  });

  test("a long text of dollar signs takes no time", () => {
    const start = performance.now();
    plainSums("$a \\times ".repeat(20_000));
    plainSums("$$a ".repeat(20_000));
    plainSums(`$$${"\\frac{".repeat(20_000)}$$`);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});
