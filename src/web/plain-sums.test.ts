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
    ["the longer names of the signs", String.raw`$a \leq b \geq c \to d \div e$`, "a ≤ b ≥ c → d ÷ e"],
    ["spaces inside two dollars", String.raw`$$ 3 \times 4 $$`, "3 × 4"],
    ["a decimal comma as the only sign", "$1{,}200$", "1,200"],
    ["no space and a plain space", String.raw`$3\!\times\ 4$`, "3× 4"],
    ["empty bold", String.raw`$\mathbf{}3 \times 4$`, "3 × 4"],
    ["bold after a line that left its bold open", "**open\n" + String.raw`$2 \times \mathbf{3}$`, "**open\n2 × **3**"],
    ["a fraction and its unit", String.raw`$$\frac{10}{2}\,\text{kr} = 5\,\text{kr}$$`, `10 / 2${NARROW}kr = 5${NARROW}kr`],
    ["a unit whose text starts with a space", String.raw`$\frac{10}{2}\text{ kr}$`, "10 / 2 kr"],
    ["a word before a fraction", String.raw`$\text{half is }\frac{1}{2}$.`, "half is 1 / 2."],
    ["a fraction between signs", String.raw`$2 \times \frac{1}{2} \times (\frac{4}{2} - 1) = \frac{1}{2}, b$`, "2 × 1 / 2 × (4 / 2 − 1) = 1 / 2, b"],
    ["a number divided by a fraction", String.raw`$$12 / \frac{6}{3} \approx 6$$`, "12 / (6 / 3) ≈ 6"],
    ["a number divided by minus a fraction", String.raw`$12 \div -\frac{6}{3}$`, "12 ÷ -(6 / 3)"],
    ["a fraction in a fraction", String.raw`$\frac{\frac{8}{2}}{\frac{4}{2}} \times 3$`, "8 / 2 / (4 / 2) × 3"],
    ["a number divided by a fraction in a fraction", String.raw`$12 / \frac{\frac{8}{2}}{2}$`, "12 / (8 / 2 / 2)"],
    ["a division under the line", String.raw`$\frac{12}{6 \div 2}$`, "12 / (6 ÷ 2)"],
    ["other signs above and under the line", "$\\frac{8 − 2}{2*3} \\times \\frac{12}{6 : 2}$", "(8 − 2) / (2*3) × 12 / (6 : 2)"],
    ["a more-than sign inside a sentence", String.raw`It is $> 5 \%$ now.`, "It is > 5 % now."],
    ["a formula after one that is left as it is", String.raw`$x$ is $3 \times 4$`, "$x$ is 3 × 4"],
    ["a formula after a fence that follows an open one", "$$3 \\times\n```\nx\n```\n$$3 \\times 4$$", "$$3 \\times\n```\nx\n```\n3 × 4"],
    ["a paragraph after an open backtick", "Write `$3 \\times 4$\n\n$3 \\times 4$", "Write `$3 \\times 4$\n\n3 × 4"],
    ["a quoted paragraph after an open backtick", "> Write `a\n>\n> $3 \\times 4$", "> Write `a\n>\n> 3 × 4"],
    ["the next bullet after an open backtick", "- Write `a\n- $3 \\times 4$", "- Write `a\n- 3 × 4"],
    ["the next numbered item after an open backtick", "1. Write `a\n2. $3 \\times 4$", "1. Write `a\n2. 3 × 4"],
    ["a heading after an open backtick", "Write `a\n## $3 \\times 4$", "Write `a\n## 3 × 4"],
    ["the next table row after an open backtick", "| Write `a |\n| $3 \\times 4$ |", "| Write `a |\n| 3 × 4 |"],
    ["an escaped backtick", "A \\` and $3 \\times 4$", "A \\` and 3 × 4"],
    ["a line that only looks like a fence", "```x``` is code.\n\n$3 \\times 4$", "```x``` is code.\n\n3 × 4"],
    ["a table row after one that opens a formula", "| $$3 \\times |\n| $$3 \\times 4$$ |", "| $$3 \\times |\n| 3 × 4 |"],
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
    ["an escaped dollar", String.raw`\$3 \times 4\$ and \$3 \times 4$`],
    ["a sign it does not know, without a brace", String.raw`$\alpha \times 3$`],
    ["a brace left over", String.raw`$3 \times 4}$`],
    ["a hard space", String.raw`$300~\text{kr}$`],
    ["a number before a fraction", String.raw`$$2\frac{1}{2} \times 4 = 10$$`],
    ["a number and a space before a fraction", String.raw`$1 \frac{3}{4} \cdot 2$`],
    ["a number and a thin space before a fraction", String.raw`$1\,\frac{3}{4} \cdot 2$`],
    ["a number before a bold fraction", String.raw`$1\mathbf{\frac{3}{4}} \cdot 2$`],
    ["two fractions side by side", String.raw`$\frac{1}{2}\frac{3}{4} \times 2$`],
    ["two fractions with a letter and a thin space between", String.raw`$\frac{1}{x}\,\frac{a}{4}$`],
    ["a letter after a fraction with a space in it", String.raw`$\frac{1}{2\,}x$`],
    ["a letter after a fraction", String.raw`$\frac{1}{2}x \times 3$`],
    ["a word after a fraction", String.raw`$\frac{1}{2}\text{x} \times 3$`],
    ["a space and a letter after a fraction", String.raw`$\frac{1}{2} x \times 3$`],
    ["a number after a fraction and a thin space", String.raw`$\frac{1}{2}\,3$`],
    ["a decimal before a fraction", String.raw`$0,\frac{1}{2} \times 3$`],
    ["a decimal after a fraction", String.raw`$\frac{1}{2}{,}5$`],
    ["a fraction as a power", String.raw`$2^\frac{1}{2} \times 3$`],
    ["minus a fraction as a power", String.raw`$2^-\frac{1}{2} \times 3$`],
    ["a power of a fraction", String.raw`$\frac{1}{2}^2 \times 3$`],
    ["prices with a space", String.raw`It is $ 5 \times 3 = $ 15 in all`],
    ["prices with a space and words", String.raw`It costs $ 5 \approx 50 kr, or $ 6.`],
    ["a sign between two formulas with words", String.raw`$x$ kr \approx $y$ kr`],
    ["a sign between two formulas", String.raw`$a$ \times $b$`],
    ["a sign right between two formulas", String.raw`$a$\times$b$`],
    ["a sign right after a pair with code in it", "$`a`$" + String.raw`\times$b$`],
    ["a space after the first dollar", String.raw`$ 3 \times 4$ x`],
    ["a space before the second dollar", String.raw`$3 \times 4 $ x`],
    ["a digit after the second dollar", String.raw`$3 \times 4$5`],
    ["three dollars", String.raw`$$$3 \times 4$$$`],
    ["one dollar and two", String.raw`$3 \times 4$$ x`],
    ["one dollar over two lines", "$3 \\times\n4$"],
    ["a formula from one table row to the next", "| a | b |\n|---|---|\n| $$3 \\times | x |\n| 4$$ | y |"],
    ["the same in a table without outer lines", "a | b\n---|---\nx | $$3 \\times\n4$$ | y"],
    ["a formula from one cell to the next", String.raw`| $3 \times | 4$ |`],
    ["one that would become a quote", String.raw`$$> 5 \%$$`],
    ["one that would become a quote on a later line", "Text\n\n" + String.raw`$$> 5 \%$$`],
    ["one that would become a quote in a list", "1. a\n   - " + String.raw`$> 5 \%$`],
    ["one that would become a list", String.raw`$$+ 5 \times 3$$`],
    ["one that would become a numbered list", String.raw`$$2. 5 \times 3$$`],
    ["one that would become a heading", String.raw`$$# 5 \times 3$$`],
    ["one that would become a table row", String.raw`$$| 5 \times 3 |$$`],
    ["a fence that is not closed yet", "Code:\n```latex\n$$3 \\times 4$$\n\nand $3 \\times 4$"],
    ["an indented fence that is not closed yet, with CRLF", "Code:\r\n  ```latex\r\n\r\n$3 \\times 4$\r\n"],
    ["a backtick that is not closed yet", "Write `$3 \\times 4$"],
    ["the next line after one", "Write `a\n$3 \\times 4$"],
    ["two backticks that are not closed yet, after code", "`a` and ``b $3 \\times 4$"],
    ["a formula around a backtick that is not closed yet", "Write $3 \\times ` 4$"],
  ])("leaves %s", (_what, md) => {
    expect(plainSums(md)).toBe(md);
  });

  test("a long text of dollar signs takes no time", () => {
    const start = performance.now();
    plainSums("$a \\times ".repeat(20_000));
    plainSums("$$a ".repeat(20_000));
    plainSums(`$$${"\\frac{".repeat(20_000)}$$`);
    plainSums(`$$${"\\frac{1}{2} + ".repeat(20_000)}$$`);
    plainSums("$> 5 \\%$ ".repeat(20_000));
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  test.each([
    ["a formula with a long run of spaces", `$$3 \\times${" ".repeat(100_000)}4$$`],
    ["many formulas after a long start of the line", " ".repeat(100_000) + "$> 5 \\%$ ".repeat(20_000)],
  ])("%s takes no time", (_what, md) => {
    const start = performance.now();
    plainSums(md);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  test("an answer cut at any character never has its code changed", () => {
    const sum = String.raw`$3 \times 4$`;
    const block = String.raw`$$1{,}2 \times \mathbf{3}$$`;
    // Every second part is a formula outside code: its source, then its plain text.
    const parts: (string | [string, string])[] = [
      "It is ", [sum, "3 × 4"], `. Write \`${sum}\`, or \`\`a \` ${sum}\`\`, for `, [sum, "3 × 4"],
      `.\n\n\`\`\`latex\n${block}\n\n${sum}\n\`\`\`\n\n`, [block, "1,2 × **3**"],
      `\n\n- One \`${sum}\` and `, [sum, "3 × 4"], `\n- Two\n\n\`\`\`\`\n\`\`\`\n${sum}\n\`\`\`\n${block}\n\`\`\`\`\n`, [sum, "3 × 4"], "\n",
    ];
    const whole = parts.map((p) => (typeof p === "string" ? p : p[0])).join("");
    for (let cut = 0; cut <= whole.length; cut++) {
      let left = cut;
      const shown = parts.map((p) => {
        const source = typeof p === "string" ? p : p[0];
        const part = source.slice(0, Math.max(0, left));
        left -= source.length;
        return typeof p !== "string" && part === source ? p[1] : part;
      });
      expect(plainSums(whole.slice(0, cut))).toBe(shown.join(""));
    }
  });
});
