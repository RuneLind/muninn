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
    ["a paragraph after an open backtick", "Write `$3 \\times 4$\n\n$3 \\times 4$", "Write `3 × 4\n\n3 × 4"],
    ["a quoted paragraph after an open backtick", "> Write `a\n>\n> $3 \\times 4$", "> Write `a\n>\n> 3 × 4"],
    ["the next bullet after an open backtick", "- Write `a\n- $3 \\times 4$", "- Write `a\n- 3 × 4"],
    ["the next numbered item after an open backtick", "1. Write `a\n2. $3 \\times 4$", "1. Write `a\n2. 3 × 4"],
    ["a heading after an open backtick", "Write `a\n## $3 \\times 4$", "Write `a\n## 3 × 4"],
    ["the next table row after an open backtick", "| Write `a |\n| $3 \\times 4$ |", "| Write `a |\n| 3 × 4 |"],
    ["an escaped backtick", "A \\` and $3 \\times 4$", "A \\` and 3 × 4"],
    ["a line that only looks like a fence", "```x``` is code.\n\n$3 \\times 4$", "```x``` is code.\n\n3 × 4"],
    ["a table row after one that opens a formula", "| $$3 \\times |\n| $$3 \\times 4$$ |", "| $$3 \\times |\n| 3 × 4 |"],
    ["signs of bold, quotation and brackets right outside", "**Sum: $3 \\times 4$.** (\"$3 \\times 4$\", _$3 \\times 4$_) «$3 \\times 4$» ($3 \\times 4$)", "**Sum: 3 × 4.** (\"3 × 4\", _3 × 4_) «3 × 4» (3 × 4)"],
    ["a comma and a question mark after it", "Is it $3 \\times 4$, or $5 \\times 4$?", "Is it 3 × 4, or 5 × 4?"],
    ["a fraction before a word", "Use $\\frac{1}{2}$ cups", "Use 1 / 2 cups"],
    ["a digit on the line above a fraction", "Step 1:\n$$\\frac{1}{2} \\times 4$$\n2 of them", "Step 1:\n1 / 2 × 4\n2 of them"],
    ["a colon before a formula that starts with a number", "Sum: $3 \\times \\frac{1}{2}$", "Sum: 3 × 1 / 2"],
    ["a digit after a formula that only starts with a fraction", "Use $\\frac{1}{2} \\times 4$ 3 times", "Use 1 / 2 × 4 3 times"],
    ["a unit after a fraction with no \\text", "$\\frac{10}{2}\\,kr = \\frac{8}{2}\\,\\% = \\frac{6}{2}\\,€ = \\frac{4}{2}\\,£$", "10 / 2\u202fkr = 8 / 2\u202f% = 6 / 2\u202f€ = 4 / 2\u202f£"],
    ["one number or word under the line", "$\\frac{1}{1{,}200} + \\frac{1}{2.5} + \\frac{1}{1\\,200} + \\frac{1}{5\\,\\%} + \\frac{1}{\\text{days}}$", "1 / 1,200 + 1 / 2.5 + 1 / 1\u202f200 + 1 / 5\u202f% + 1 / days"],
    ["one bold number under the line", "$\\frac{12}{\\mathbf{3}} = 4$", "12 / **3** = 4"],
    ["a product with no sign under the line", "$\\frac{12}{2(3)} + \\frac{12}{(2)(3)}$", "12 / (2(3)) + 12 / ((2)(3))"],
    ["a number and a letter under the line", "$\\frac{1}{2 x} \\times 3 + \\frac{1}{2x}$", "1 / (2 x) × 3 + 1 / (2x)"],
    ["a number and a unit under the line", "$\\frac{100}{2\\,\\text{kr}}$", "100 / (2\u202fkr)"],
    ["two bold numbers under the line", "$\\frac{12}{\\mathbf{2}\\,\\mathbf{3}}$", "12 / (**2**\u202f**3**)"],
    ["a formula after code that opened on a bullet's line", "1. ```bash\n   bun test\n   ```\n2. The price is $3 \\times 4$.\n\nIn all: $$300 \\times 2 = \\mathbf{600}$$", "1. ```bash\n   bun test\n   ```\n2. The price is 3 × 4.\n\nIn all: 300 × 2 = **600**"],
    ["a formula after code that opened after text", "Run this: ```bash\nbun test\n```\n\nThe price is $3 \\times 4$.", "Run this: ```bash\nbun test\n```\n\nThe price is 3 × 4."],
    ["a formula after code that opened four spaces in", "    ```\n    x\n   ```\n\n$3 \\times 4$", "    ```\n    x\n   ```\n\n3 × 4"],
    ["a formula under a bullet whose code never closes", "1. ```\n   x\n\n   $3 \\times 4$", "1. ```\n   x\n\n   3 × 4"],
    ["a formula under a fence that never closes", "Code:\n```latex\n$$3 \\times 4$$\n\nand $3 \\times 4$", "Code:\n```latex\n3 × 4\n\nand 3 × 4"],
    ["a formula after a backtick alone on its line", "Write `a $3 \\times 4$", "Write `a 3 × 4"],
    ["the line after one", "Write `a\n$3 \\times 4$", "Write `a\n3 × 4"],
    ["a formula after two backticks on two lines", "Use `a\nb` and $3 \\times 4$ here", "Use `a\nb` and 3 × 4 here"],
    ["the line after a heading with a backtick", "## The `foo\nIt is $3 \\times 4$.", "## The `foo\nIt is 3 × 4."],
    ["a quote after a backtick", "Stray `\n> It is $3 \\times 4$", "Stray `\n> It is 3 × 4"],
    ["a line across after a backtick", "Stray `\n---\nIt is $3 \\times 4$", "Stray `\n---\nIt is 3 × 4"],
    ["a row without outer lines after a backtick", "a ` | b\n---|---\nc | $3 \\times 4$", "a ` | b\n---|---\nc | 3 × 4"],
    ["a cell between two backticks that stand alone in theirs", "| a ` b | $3 \\times 4$ | c ` d |\n|---|---|---|\n| a ` b | $3 \\times 4$ | c ` d |", "| a ` b | 3 × 4 | c ` d |\n|---|---|---|\n| a ` b | 3 × 4 | c ` d |"],
    ["a formula after a `$$` that a list item ends", "- $$3 \\times\n- $$3 \\times 4$$", "- $$3 \\times\n- 3 × 4"],
    ["a formula over several lines inside a list item", "- $$\n  3 \\times 4\n  $$", "- 3 × 4"],
    ["a plus at the start of a line in a formula on its own lines", "  $$\n3 \\times 4\n+ 2\n- 1\n$$  ", "  3 × 4 + 2 − 1  "],
    ["two fractions side by side", String.raw`$\frac{1}{2}\frac{3}{4} \times 2$`, "(1 / 2)(3 / 4) × 2"],
    ["two fractions with a letter and a thin space between", String.raw`$\frac{1}{x}\,\frac{a}{4}$`, `(1 / x)${NARROW}(a / 4)`],
    ["a letter after a fraction with a space in it", String.raw`$\frac{1}{2\,}x$`, "(1 / 2)x"],
    ["a letter after a fraction", String.raw`$\frac{1}{2}x \times 3$`, "(1 / 2)x × 3"],
    ["a word after a fraction", String.raw`$\frac{1}{2}\text{x} \times 3$`, "(1 / 2)x × 3"],
    ["a space and a letter after a fraction", String.raw`$\frac{1}{2} x \times 3$`, "(1 / 2) x × 3"],
    ["a number after a fraction and a thin space", String.raw`$\frac{1}{2}\,3$`, `(1 / 2)${NARROW}3`],
    ["a decimal before a fraction", String.raw`$0,\frac{1}{2} \times 3$`, "0,(1 / 2) × 3"],
    ["a decimal after a fraction", String.raw`$\frac{1}{2}{,}5$`, "(1 / 2),5"],
    ["a fraction as a power", String.raw`$2^\frac{1}{2} \times 3$`, "2^(1 / 2) × 3"],
    ["minus a fraction as a power", String.raw`$2^-\frac{1}{2} \times 3$`, "2^-(1 / 2) × 3"],
    ["a power of a fraction", String.raw`$\frac{1}{2}^2 \times 3$`, "(1 / 2)^2 × 3"],
    ["a formula right before a sign", "$3 \\times 4$-day", "3 × 4-day"],
    ["a formula right after a sign", "a -$3 \\times 4$", "a -3 × 4"],
    ["a formula right after a comma", "a,$3 \\times 4$", "a,3 × 4"],
    ["a formula right after a closing bracket", "(2)$3 \\times 4$", "(2)3 × 4"],
    ["a formula right before an opening bracket", "$3 \\times 4$(2)", "3 × 4(2)"],
    ["a division before a fraction", "12 / $\\frac{6}{3}$ = 6", "12 / (6 / 3) = 6"],
    ["a division before a bold fraction", "12 / **$\\frac{6}{3}$**", "12 / **(6 / 3)**"],
    ["a division on the line before", "12 /\n$\\frac{6}{3}$", "12 /\n(6 / 3)"],
    ["a division and a minus before a fraction", "12 ÷ - $\\frac{6}{3}$", "12 ÷ - (6 / 3)"],
    ["a division before a product", "12 / $2 \\times 3$", "12 / 2 × 3"],
    ["a division after a sum", "$2 + 4 \\%$ / 3", "2 + 4 % / 3"],
    ["a times sign before a sum", "3 × $2 + 4 \\%$", "3 × 2 + 4 %"],
    ["a times sign after a sum", "$2 + 4 \\%$ · 3", "2 + 4 % · 3"],
    ["a power after a product", "$2 \\times 3$ ^2", "2 × 3 ^2"],
    ["a colon before a fraction", "12 : $\\frac{6}{3}$", "12 : (6 / 3)"],
    ["a colon after a fraction", "$\\frac{6}{3}$ : 2", "6 / 3 : 2"],
    ["a digit and a space after a fraction", "$\\frac{1}{2}$ 3", "(1 / 2) 3"],
    ["a fraction beside another formula", "$2$ $\\frac{1}{2}$ and $\\frac{1}{2}$ $x$", "$2$ $\\frac{1}{2}$ and (1 / 2) $x$"],
    ["a letter after a fraction and a thin space", "$\\frac{1}{2}\\,x \\times 3$", "(1 / 2)\u202fx × 3"],
    ["a word after a fraction and a thin space, with no \\text", "$\\frac{1}{2}\\,krx$", "(1 / 2)\u202fkrx"],
    ["a letter in \\mathrm after a fraction", "$\\frac{1}{2}\\,\\mathrm{x}$", "(1 / 2)\u202fx"],
    ["a letter before a fraction and a thin space", "$12 / x\\,\\frac{6}{3}$", "12 / x\u202f(6 / 3)"],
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
    ["code over the edge of a cell in a row with no table", "| `a | $3 \\times 4$ b` |\n| b | c |\n| d | e |"],
    ["the same in a row the reader takes for a table's only with one more under it", "| `a | $3 \\times 4$ b` |\n|---|---|"],
    ["code with a `|` in it after a table", "| a |\n|---|\n| b |\nWrite `a | $3 \\times 4$ b`"],
    ["code with a `|` in it after a row of lines", "|---|\n| a |\nWrite `a | $3 \\times 4$ b`"],
    ["a formula right after a digit", "Use 2$\\frac{1}{2}$ cups"],
    ["a whole number right after a digit", "2$3 \\times 4$"],
    ["a digit, a bold sign and a formula", "2**$3 \\times 4$**"],
    ["a formula right before a letter", "$\\frac{1}{2}$x"],
    ["a formula, a bold sign and a letter", "**$3 \\times 4$**x"],
    ["a formula before a decimal", "$3 \\times 4$.5"],
    ["a power right outside", "2^$\\frac{1}{2}$"],
    ["a formula as an index", "x_$3 \\times 4$"],
    ["a fraction as an index", "x _$\\frac{1}{2}$"],
    ["a fraction and an index", "$\\frac{1}{2}$_ 2"],
    ["a digit and a space before a fraction", "Use 2 $\\frac{1}{2} \\times 4$"],
    ["a digit and a space before a bold fraction", "Use 2 $\\mathbf{\\frac{1}{2}}$"],
    ["a formula over two list items", "- $$3 \\times\n- 4$$"],
    ["a formula into a list", "$$3 \\times\n- 4$$"],
    ["a formula over a list item, on its own first line", "$$\n3 \\times\n- 4$$"],
    ["a formula over a list item, on its own last line", "$$3 \\times\n- 4\n$$"],
    ["a formula into a numbered list", "$$\n3 \\times\n1. 4\n$$"],
    ["a formula over a heading", "$$\n3 \\times\n# H\n4\n$$"],
    ["a formula over a quote", "$$\n3 \\times\n> 4\n$$"],
    ["a formula over a line across", "$$\n3 \\times\n---\n4\n$$"],
  ])("leaves %s", (_what, md) => {
    expect(plainSums(md)).toBe(md);
  });

  test.each([
    ["code in a cell after one with a backtick alone", "| a ` b | `is $3 \\times 4$ now` |\n|---|---|\n| c ` d | `is $3 \\times 4$ now` |"],
    ["code in a table after a row alone and a fence", "| a |\n```\nx\n```\n| a ` b | `is $3 \\times 4$ now` |\n|---|---|\n| c | d |"],
    ["code in the header of a table under text", "Text\n| a ` b | `is $3 \\times 4$ now` |\n|---|---|\n| c | d |"],
  ])("leaves %s, also while it is written", (_what, md) => {
    expect(plainSums(md)).toBe(md);
    expect(plainSums(md, { writing: true })).toBe(md);
  });

  test.each([
    ["a fence", "Code:\n```latex\n$$3 \\times 4$$\n\nand $3 \\times 4$"],
    ["an indented fence, with CRLF", "Code:\r\n  ```latex\r\n\r\n$3 \\times 4$\r\n"],
    ["a longer fence with one inside", "````\n$3 \\times 4$\n```\n$3 \\times 4$"],
    ["a backtick", "Write `$3 \\times 4$"],
    ["two backticks, after code", "`a` and ``b $3 \\times 4$"],
    ["a backtick inside a formula", "Write $3 \\times ` 4$"],
    ["a backtick before a `|` in a sentence", "Write `a | $3 \\times 4$"],
    ["a backtick in the row being written", "| a ` b | `is $3 \\times 4$ now"],
  ])("while an answer is written, leaves a formula after %s that is not closed yet", (_what, md) => {
    expect(plainSums(md, { writing: true })).toBe(md);
  });

  test.each([
    ["the line after a backtick", "Write `a\n$3 \\times 4$", "Write `a\n3 × 4"],
    ["an escaped backtick", "A \\` and $3 \\times 4$", "A \\` and 3 × 4"],
    ["the cell after a backtick", "| a ` b | $3 \\times 4$ | c", "| a ` b | 3 × 4 | c"],
  ])("while an answer is written, reads %s", (_what, md, out) => {
    expect(plainSums(md, { writing: true })).toBe(out);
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
    ["a long run of empty lines in one", `$$\n3 \\times${"\n".repeat(100_000)}$$`],
    ["many formulas over lines", "> $$\n> 3 \\times 4\n> $$\n\n".repeat(4_000)],
    ["a long run of spaces around each formula", `$3 \\times 4$${" ".repeat(20_000)}`.repeat(50)],
  ])("%s takes no time", (_what, md) => {
    const start = performance.now();
    plainSums(md);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  const SUM = String.raw`$3 \times 4$`;
  const BLOCK = String.raw`$$1{,}2 \times \mathbf{3}$$`;
  // Every second part is a formula outside code: its source, then its plain text.
  test.each<[string, (string | [string, string])[]]>([
    ["code of every kind", [
      "It is ", [SUM, "3 × 4"], `. Write \`${SUM}\`, or \`\`a \` ${SUM}\`\`, for `, [SUM, "3 × 4"],
      `.\n\n\`\`\`latex\n${BLOCK}\n\n${SUM}\n\`\`\`\n\n`, [BLOCK, "1,2 × **3**"],
      `\n\n- One \`${SUM}\` and `, [SUM, "3 × 4"], `\n- Two\n\n\`\`\`\`\n\`\`\`\n${SUM}\n\`\`\`\n${BLOCK}\n\`\`\`\`\n`, [SUM, "3 × 4"], "\n",
    ]],
    ["backticks that stand alone, a table and a fence in a longer one", [
      "Use `a\nb` and\n", [SUM, "3 × 4"], ` here.\n\n| a \` b | \`is ${SUM} now\` |\n|---|---|\n| c \` d | \`is ${SUM} now\` |\n| `, [SUM, "3 × 4"], " | e ` f |\n\n````\n",
      `${SUM}\n\`\`\`\n${SUM}\n\`\`\`\`\n`, [SUM, "3 × 4"], "\n",
    ]],
  ])("an answer cut at any character never has its code changed: %s", (_what, parts) => {
    const whole = parts.map((p) => (typeof p === "string" ? p : p[0])).join("");
    let shown = "";
    for (let cut = 0; cut <= whole.length; cut++) {
      let left = cut;
      shown = parts.map((p) => {
        const source = typeof p === "string" ? p : p[0];
        const part = source.slice(0, Math.max(0, left));
        left -= source.length;
        return typeof p !== "string" && part === source ? p[1] : part;
      }).join("");
      expect(plainSums(whole.slice(0, cut), { writing: true })).toBe(shown);
    }
    expect(plainSums(whole)).toBe(shown);
  });

  // A fraction gets parentheses unless both its neighbours are known to be harmless.
  const NO = "6 / 3";
  const YES = "(6 / 3)";
  const RAW = String.raw`$\frac{6}{3}$`;
  /** How far a neighbour can stand from the dollar signs, and what then closes after them. */
  const FAR: Record<string, [string, string]> = {
    "one space": [" ", ""], "several spaces": ["    ", ""], "300 spaces": [" ".repeat(300), ""], "a thin space": [NARROW, ""],
    "bold signs": [" **", "**"], "italic signs": [" *", "*"], "italic lines": [" _", "_"], "lines through": [" ~~", "~~"],
  };
  const beside = (make: (gap: string, close: string) => string, want: (kind: string) => string) => {
    const got: Record<string, string> = {};
    const wanted: Record<string, string> = {};
    for (const [kind, [gap, close]] of Object.entries({ "right against": ["", ""] as [string, string], ...FAR, "a line break": ["\n", ""] as [string, string], "an empty line": ["\n\n", ""] as [string, string] })) {
      const md = make(gap, close);
      got[kind] = plainSums(md);
      wanted[kind] = md.replace(RAW, () => want(kind));
    }
    expect(got).toEqual(wanted);
  };
  const nextLine = (kind: string) => kind === "a line break" || kind === "an empty line";

  test.each<[string, string, { against?: string; line?: string }?]>([
    ["", NO], ["Take half:", NO, {}], ["the", NO, { against: RAW }], ["the price is kr", NO, { against: RAW }], ["the,", NO], ["the;", NO], ["Yes.", NO], ["**Total:**", NO], ["Total :", NO],
    ...["=", "≈", "≠", "<", "x >", "≤", "≥", "→", "(", "[", "{", "3 ×", "3 ·", "3 *", "3 ⋅", "12 / (", "3 +", "x -", "5 % −", "(2) ±", "[2] +", "{2} +", "-", "= -", "3 × -", "$x$ -"].map((b): [string, string] => [b, NO]),
    ...["12 /", "12 ÷", "12 ∕", "12 ⁄", "12 :", "(2) :", "12 : -", "12 / −", "12 ÷ +", "12 / ±", "12 / − -", "12 kr :"].map((b): [string, string, { line: string }] => [b, YES, { line: YES }]),
    ["12:", YES], ["x", YES, { against: RAW }], ["(3 + 4)", YES], ["[a]", YES], ["$x$", YES, { against: RAW }], ["`2`", YES], ["🙂", YES], ["5 %", YES], ["x:", YES], ["12 / x:", YES], ["–", YES], ["…", YES], ["a |", YES], ["3 kr", YES, { against: RAW }], ["12 / 3 km", YES, { against: RAW }], ["(3) kr", YES, { against: RAW }], ["x kr", YES, { against: RAW }], ["3 kr,", YES], ["3 kr;", YES], ["3 kr.", YES], ["2,", YES],
    ["2", RAW], ["1,200", RAW], ["$2$", RAW],
  ])("outside the dollar signs, a fraction after %p", (b, want, { against = want, line = NO } = {}) => {
    beside(
      (gap, close) => `Text.\n\n${b}${gap}${RAW}${close}`,
      (kind) => (kind === "right against" ? against : kind === "a line break" ? line : kind === "an empty line" ? NO : want),
    );
  });

  test.each<[string, string, { against?: string }?]>([
    ["", NO], ["cups", NO, { against: RAW }], ["of the", NO, { against: RAW }], ["kgs", NO, { against: RAW }],
    ...["%", "€", "£", "kr"].map((a): [string, string, { against?: string }] => [a, NO, a === "kr" ? { against: RAW } : {}]),
    ...[".", ", b", "; b", ": b", "! B", "?", ".)", ")", "]", "}"].map((a): [string, string] => [a, NO]),
    ...["= 2", "≈ 2", "≠ 2", "< 2", "> 2", "≤ 2", "≥ 2", "→ 2", "+ 2", "- 2", "− 2", "± 2", "× 2", "· 2", "* 2", "⋅ 2", "/ 2", "÷ 2", "∕ 2", "⁄ 2", ": 2"].map((a): [string, string] => [a, NO]),
    ["2", YES, { against: RAW }], ["x + 3", YES, { against: RAW }], ["^2", YES, { against: RAW }],
    ...["(3 + 4)", "[3]", "{3}", ".5", ",5", ".x", "`2`", "🙂", "— b", "…", "| b", "% (3 + 4)", "€ 3", "²"].map((a): [string, string] => [a, YES]),
    ["kr (3 + 4)", YES, { against: RAW }], ["km 3", YES, { against: RAW }],
  ])("outside the dollar signs, a fraction before %p", (a, want, { against = want } = {}) => {
    beside(
      (gap, close) => `Half ${close}${RAW}${[...gap].reverse().join("")}${a}`,
      (kind) => (kind === "right against" ? against : nextLine(kind) ? NO : want),
    );
  });

  test.each([
    ["another fraction after it", `${RAW} ${RAW}`, `${YES} ${YES}`],
    ["a formula after it", `${RAW} $3 \\times 4$`, `${YES} 3 × 4`],
    ["a fraction in the formula before it", `$2 \\times \\frac{1}{2}$ ${RAW}`, `2 × (1 / 2) ${YES}`],
    ["a bold digit in the formula before it", `$2 \\times \\mathbf{4}$ ${RAW}`, `2 × **4** ${RAW}`],
    ...[..."\"'“”„‘’‚«»"].map((q) => [`${q} right against it`, `x ${q}${RAW}${q} b, ${q}${RAW}.${q}`, `x ${q}${NO}${q} b, ${q}${NO}.${q}`]),
    ["the end of a sentence in brackets", `(${RAW}.) [${RAW}.] {${RAW}.} ${RAW}.(b)`, `(${NO}.) [${NO}.] {${NO}.} ${YES}.(b)`],
    ["a closing quotation mark and a space before it", `"b" ${RAW}`, `"b" ${YES}`],
    ["an opening quotation mark after a space", `${RAW} "b"`, `${YES} "b"`],
    ["a minus inside the dollar signs after a colon", "12 : $-\\frac{6}{3}$", "12 : -(6 / 3)"],
    ["a minus inside the dollar signs after a word", "Total: $-\\frac{6}{3}$", "Total: -6 / 3"],
    ["a list item", `- ${RAW}`, `- ${NO}`],
    ["a numbered list item", `2. ${RAW}`, `2. ${NO}`],
    ["a task", `- [ ] ${RAW} cups\n- [x] ${RAW}\n- [X] ${RAW}`, `- [ ] ${NO} cups\n- [x] ${NO}\n- [X] ${NO}`],
    ["a quote", `> ${RAW}`, `> ${NO}`],
    ["a quote in a list item", `- > ${RAW}`, `- > ${NO}`],
    ["a heading", `## ${RAW}`, `## ${NO}`],
    ["a table cell", `| 2 | ${RAW} | 2 |\n|---|---|---|\n|${RAW}|${RAW}|2|`, `| 2 | ${NO} | 2 |\n|---|---|---|\n|${NO}|${NO}|2|`],
    ["`<br>` on both sides", `| 2<br>${RAW}<br/>2 |`, `| 2<br>${NO}<br/>2 |`],
    ["a division before `<br>`", `12 /<br>${RAW}\n| 12 /<br>${RAW} |`, `12 /<br>${YES}\n| 12 /<br>${YES} |`],
    ["a division on the line before a bold fraction", `12 /\n**${RAW}**`, `12 /\n**${YES}**`],
    ["a formula that stays before it", `a$3 \\times 4$ ${RAW}`, `a$3 \\times 4$ ${RAW}`],
    ["a times sign right against it, and bold text", `**Sum:** 3*${RAW}`, `**Sum:** 3*${NO}`],
    ["a division over a line of a quote", `> 12 /\n> ${RAW}`, `> 12 /\n> ${YES}`],
    ["a division right before a bold fraction", `12/**${RAW}**`, `12/**${YES}**`],
    ["a digit and lines through", `2~~${RAW}~~`, `2~~${RAW}~~`],
    ["times signs outside", `3 * ${RAW} * 2 = 3*4`, `3 * ${NO} * 2 = 3*4`],
    ["italic signs that look like times signs", `*3* ${RAW} and 3*${RAW}*2`, `*3* ${RAW} and 3*${RAW}*2`],
    ["a word in italic lines", `_about ${RAW}_ and _${RAW} cups_`, `_about ${NO}_ and _${NO} cups_`],
    ["an index with a line further on", `x_${RAW} and y_`, `x_${RAW} and y_`],
  ])("outside the dollar signs, %s", (_what, md, out) => {
    expect(plainSums(md)).toBe(out);
  });

  const F = "\\frac{6}{3}";
  test.each<[string, string, string?]>([
    ["\\text{half is}", NO], ["\\text{half is: }", NO], ["\\mathrm{sum}", NO],
    ...["=", "\\approx", "\\ne", "<", "x >", "\\le", "\\ge", "\\to", "(", "[", "3 \\times", "3 \\cdot", "3 *", "3*", "3 +", "x -", "5\\,\\% −", "(2) \\pm", "-", "= -", "2 \\times -"].map((b): [string, string] => [b, NO]),
    ...["12 /", "12/", "12 \\div", "12 :", "12 / -", "12 : -", "\\frac{1}{2} :", "2^", "2^-", "x_", "x", "ab", "xkr", "x\\text{kr}", "\\mathbf{x}\\mathbf{y}", "\\text{x}", "(3 + 4)", "\\frac{1}{2}", "5\\,\\%", "3\\,\\text{kr}", "12 / 3\\,\\text{km}", "\\text{kr} \\times 2)", "x,"].map((b): [string, string] => [b, YES]),
    ["2", RAW], ["1{,}200", RAW], ["\\mathbf{2}", RAW], ["\\text{in 2}", RAW],
  ])("inside the dollar signs, a fraction after %p", (b, want) => {
    for (const [gap, close] of [["", ""], [" ", ""], ["   ", ""], ["\\,", ""], ["\\ ", ""], ["\\mathbf{", "}"], ["\n", ""]] as const) {
      const md = `$$${b}${gap}${F}${close}$$`;
      const got = plainSums(md);
      if (want === RAW) expect(got).toBe(md);
      else expect([md, got.endsWith(YES + (close && "**")) ? YES : got.endsWith(NO + (close && "**")) ? NO : got]).toEqual([md, want]);
    }
  });

  test.each<[string, string]>([
    ...["\\text{cups}", "\\mathrm{kg}", "kr", "\\%", "€", "£", ". ", ", b", "; b", ": b", ")", "]", "= 2", "\\approx 2", "\\ne 2", "< 2", "> 2", "\\le 2", "\\ge 2", "\\to 2", "+ 2", "- 2", "\\pm 2", "\\times 2", "\\cdot 2", "* 2", "*2", "/ 2", "\\div 2", ": 2"].map((a): [string, string] => [a, NO]),
    ...["2", "x", "xy", "km", "\\text{x}", "(3 + 4)", "[3]", "\\frac{1}{2}", "^2", "_1", ".5", ",5", "{,}5", "\\%(2)", "\\,\\text{kr}\\,(3 + 4)", "\\text{kr}\\,3", "\\text{kr}x", "\\mathbf{x}"].map((a): [string, string] => [a, YES]),
  ])("inside the dollar signs, a fraction before %p", (a, want) => {
    for (const [open, gap] of [["", ""], ["", " "], ["", "   "], ["", "\\,"], ["", "\\ "], ["\\mathbf{", "}"], ["", "\n"]] as const) {
      if (gap === "\n" && /^[->*] /.test(a)) continue;
      const md = `$$${open}${F}${gap}${a}$$`;
      const got = plainSums(md);
      const bold = open && "**";
      expect([md, got.startsWith(bold + YES) ? YES : got.startsWith(bold + NO) ? NO : got]).toEqual([md, want]);
    }
  });

  test.each([
    ["`<br>`", "| $3 \\times 4$<br>$5 \\times 6$ |", "| 3 × 4<br>5 × 6 |"],
    ["a colon, dots, dashes and quotes", "«$3 \\times 4$»: $3 \\times 4$… b—$3 \\times 4$—b", "«3 × 4»: 3 × 4… b—3 × 4—b"],
    ["lines through", "~~$3 \\times 4$~~", "~~3 × 4~~"],
    ["bars and signs right against it", "|$3 \\times 4$|=$3 \\times 4$≈$3 \\times 4$|", "|3 × 4|=3 × 4≈3 × 4|"],
    ["a slash and a dot in the next paragraph", "$3 \\times 4$\n\n/etc/hosts\n\nThe sign is /\n\n$$3 \\times 4$$\n\n· dot", "3 × 4\n\n/etc/hosts\n\nThe sign is /\n\n3 × 4\n\n· dot"],
    ["a unit in \\mathrm", "$\\frac{10}{2}\\,\\mathrm{kg}$ and $3\\,\\mathrm{km/h}$", `10 / 2${NARROW}kg and 3${NARROW}km/h`],
    ["the start of a cell, where no quote opens", "| $> 5 \\%$ | b<br>$> 5 \\%$ |", "| > 5 % | b<br>> 5 % |"],
    ["the line of a fraction that starts with a minus", "$\\frac{\\frac{-1}{2}}{3} \\times 2$", "-1 / 2 / 3 × 2"],
    ["letters side by side under the line", "$\\frac{1}{xy} + \\frac{1}{x}$", "1 / (xy) + 1 / x"],
  ])("changes a formula beside %s", (_what, md, out) => {
    expect(plainSums(md)).toBe(out);
  });

  test.each([
    ["a power", "$x \\times 2$^2"],
    ["a digit", "$$3 \\times 4$$5"],
    ["a letter after an italic sign", "_$3 \\times 4$_b"],
    ["a decimal before a number", "1.$5 \\times 3$"],
    ["a sign of its own marks", "$3 \\times 4$ \x01"],
  ])("leaves a formula beside %s", (_what, md) => {
    expect(plainSums(md)).toBe(md);
  });

  // Two `$$` on different lines are a pair when the chat's parser has all of it in one paragraph, item or quote.
  test.each([
    ["one paragraph", "Sum: $$3 \\times\n4$$ b", "Sum: 3 × 4 b"],
    ["one item", "- a $$3 \\times\n  4$$", "- a 3 × 4"],
    ["one item, with a plus", "- $$\n  3 \\times 4\n  + 2\n  $$", "- 3 × 4 + 2"],
    ["a paragraph of an item", "1. a\n\n   $$3 \\times\n   4$$", "1. a\n\n   3 × 4"],
    ["a formula under a numbered step", "1. a\n   $$\n   3 \\times 4\n   - 2\n   + 1\n   $$\n2. b", "1. a\n   3 × 4 − 2 + 1\n2. b"],
    ["the same after an empty line", "1. a\n\n   $$\n   3 \\times 4\n   - 2\n   $$", "1. a\n\n   3 × 4 − 2"],
    ["one quote", "> $$3 \\times\n> 4$$", "> 3 × 4"],
    ["one quote, on lines of its own", "> $$\n> 3 \\times 4\n> - 2\n> $$\n> b", "> 3 × 4 − 2\n> b"],
    ["a quote on the item's own line", "- > $$3 \\times\n  > 4$$", "- > 3 × 4"],
    ["a quote in an item", "- a\n  > $$3 \\times\n  > 4$$", "- a\n  > 3 × 4"],
    ["the body of a component", "<Callout>\n$$\n3 \\times 4\n- 2\n$$\n</Callout>", "<Callout>\n3 × 4 − 2\n</Callout>"],
    ["a line that is no item to the parser", "$$3 \\times\n+ 4$$", "3 × + 4"],
    ["a tag that is no component", "$$3 \\times\n<b> 4$$", "3 × <b> 4"],
  ])("a pair over lines in %s", (_what, md, out) => {
    expect(plainSums(md)).toBe(out);
  });

  test.each([
    ["an empty line", ""], ["a line of spaces", "   "], ["a line across", "---"], ["a line across of stars", "***"], ["a line across of underscores", "___"], ["a line across with spaces", "* * *"],
    ["a line across with spaces and underscores", " _ _ _"], ["a line across with spaces and dashes", "- - -"],
    ["a star item", "* a"], ["a numbered item", "1. a"], ["a later number", "7. a"], ["a heading", "### a"], ["a quote", "> a"], ["an empty quote line", ">"],
    ["a table row", "| a |"], ["a table row with no outer bars", "a | b"], ["a table", "| a |\n|---|\n| b |"], ["a fence", "```\nx\n```"], ["a fence with a language", "```js\nx\n```"],
    ["a component", "<Callout>\na\n</Callout>"], ["a component on one line", "<Callout>a</Callout>"],
  ])("no pair over %s", (_what, line) => {
    for (const md of [`$$\n3 \\times\n${line}\n4\n$$`, `b $$3 \\times\n${line}\n4$$`, `b $$3 \\times\n${line}\n$$3 \\times 4$$`]) {
      expect(plainSums(md)).toBe(md.replace(/\$\$3 \\times 4\$\$$/, "3 × 4"));
    }
  });

  test.each([
    ["a dash item, not on lines of its own", "$$3 \\times\n- 4$$"],
    ["the same when only the second is on a line of its own", "b $$\n3 \\times 4\n- 2\n$$"],
    ["a line of stars in a quote", "> $$3 \\times\n> ***\n> 4$$"],
    ["two headings", "# $$3 \\times\n# 4$$"],
    ["the next item", "- $$3 \\times\n- 4$$"],
    ["an item under it", "- $$3 \\times\n  - 4$$"],
    ["text after a list", "- $$3 \\times\n4$$"],
    ["text after a quote", "> $$3 \\times\n4$$"],
    ["a quote after the item's own text", "- $$3 \\times\n  > 4$$"],
    ["two paragraphs of a quote", "> $$3 \\times\n>\n> 4$$"],
    ["the end of a component", "<Callout>\n$$3 \\times\n</Callout>\n4$$"],
  ])("no pair over %s", (_what, md) => {
    expect(plainSums(md)).toBe(md);
  });

  test.each([
    ["a table under a line with bars", "| T |\n| a ` b | `is $3 \\times 4$ now` |\n|---|---|\n| c | d |"],
    ["a table under two separators", "|---|---|\n| a ` b | `is $3 \\times 4$ now` |\n|---|---|\n| c | d |"],
    ["an indented table", "  | a ` b | `is $3 \\times 4$ now` |\n  |---|---|\n  | c | d |"],
    ["a row alone, in code that goes over a bar", "| `c \\| $3 \\times 4$` | d |"],
    ["the same, with text under it", "| `c | $3 \\times 4$` | d |\ntext"],
  ])("leaves the code of %s, finished and at each character", (_what, md) => {
    expect(plainSums(md)).toBe(md);
    for (let cut = md.indexOf("now") < 0 ? md.lastIndexOf("`") + 1 : 0; cut <= md.length; cut++) {
      expect(plainSums(md.slice(0, cut), { writing: true })).toBe(md.slice(0, cut));
    }
  });

  // Each row holds a part of the reader that no other test here reaches.
  test.each([
    ["two digits in both parts of a fraction", "$\\frac{120}{12}$", "120 / 12"],
    ["spaces inside both parts", "$\\frac{ 40 }{ 3 } \\times 2$", "40 / 3 × 2"],
    ["every plus and minus in the top", "$\\frac{8 + 2}{3} + \\frac{8 - 2}{3} + \\frac{8 \\pm 2}{3}$", "(8 + 2) / 3 + (8 − 2) / 3 + (8 ± 2) / 3"],
    ["a hyphen in a word", "$\\text{lunch- and tea} = 3 \\times 4$", "lunch- and tea = 3 × 4"],
    ["bold with only a space in it", "$\\mathbf{ }3 \\times 4$", "3 × 4"],
    ["bold after bold text on the line", "**a** and $2 \\times \\mathbf{3}$", "**a** and 2 × **3**"],
    ["bold after bold text with a formula that stays", "**Sum $\\alpha$** is $2 \\times \\mathbf{3}$", "**Sum $\\alpha$** is 2 × **3**"],
    ["a decimal further on in the line", "$3 \\times 4$ and 1.5 kr", "3 × 4 and 1.5 kr"],
    ["a price right before it", "$5–$3 \\times 4$", "$5–3 × 4"],
    ["`$$` lines with spaces after them, and a minus", "$$  \n3 \\times 4\n- 2\n$$  ", "3 × 4 − 2  "],
    ["dashes after the second `$$`", "$$3 \\times\n4$$ ---", "3 × 4 ---"],
    ["a quote on the line of a star item", "* > $$3 \\times\n  > 4$$", "* > 3 × 4"],
    ["a quote on the line of a numbered item", "1. > $$3 \\times\n   > 4$$\n12. > $$3 \\times\n    > 4$$", "1. > 3 × 4\n12. > 3 × 4"],
    ["a quote two spaces after its bullet", "-  > $$3 \\times\n   > 4$$", "-  > 3 × 4"],
    ["the same backticks in a row that is no table", "| a ` b | `$3 \\times 4$` |", "| a ` b | `3 × 4` |"],
    ["two formulas in italic lines", `_$3 \\times 4$ or ${RAW}_`, `_3 × 4 or ${NO}_`],
    ["a word in italic lines that end far away", `_${RAW} ${"cups ".repeat(30)}_ _${"cups ".repeat(30)}${RAW}_`, `_${NO} ${"cups ".repeat(30)}_ _${"cups ".repeat(30)}${NO}_`],
    ["two lines on each side", `__${RAW}__`, `__${NO}__`],
    ["every way to write `<br>` after a division, in a table and outside it", `12 /<br />${RAW}\n12 /<BR>${RAW}\n\n| 12 /<br />${RAW} | 12 /<BR>${RAW} |`, `12 /<br />${YES}\n12 /<BR>${YES}\n\n| 12 /<br />${YES} | 12 /<BR>${YES} |`],
    ["a cell that starts with bold text", `| **Sum** ${RAW} | 2 |`, `| **Sum** ${NO} | 2 |`],
    ["a cell in a table under text", `Text\n\n| 2 | ${RAW} | 2 |`, `Text\n\n| 2 | ${NO} | 2 |`],
    ["a cell in an indented row and in a quoted one", `  | 2 | ${RAW} | 2 |\n\n> | 2 | ${RAW} | 2 |`, `  | 2 | ${NO} | 2 |\n\n> | 2 | ${NO} | 2 |`],
    ["the last cell of a row with no bar after it", `| 2 | ${RAW}\n2 b`, `| 2 | ${NO}\n2 b`],
    ["a bar in a line under a table", `| a |\n\n2|${RAW}`, `| a |\n\n2|${YES}`],
    ["other list markers before a fraction", `1) ${RAW}\n12. ${RAW}`, `1) ${NO}\n12. ${NO}`],
    ["two signs that end a sentence", `${RAW}?!`, `${NO}?!`],
    ["a label with a space and a colon on the line above, and a minus before the fraction", `Step 1 :\n− ${RAW}`, `Step 1 :\n− ${NO}`],
    ["a division on the line above, before lines through and italic lines", `12 /\n~~${RAW}~~\n\n12 /\n_${RAW}_`, `12 /\n~~${YES}~~\n\n12 /\n_${YES}_`],
    ...["**", "_", "~~"].map((m) => [`${m} and many spaces before a bracket`, `${m}${RAW}${m}${" ".repeat(300)}(3)`, `${m}${YES}${m}${" ".repeat(300)}(3)`]),
    ...["kr", "km", "cm", "mm", "kg", "mg", "dl", "cl", "ml"].map((u) => [`the unit ${u}`, `3 ${u} ${RAW}, ${RAW} ${u} (3)`, `3 ${u} ${YES}, ${YES} ${u} (3)`]),
    ...["[a]", "{a}", "5 %", "$x$", "12 /", "12 ÷", "12 ∕", "12 ⁄"].map((b) => [`a unit after ${b}`, `${b} kr ${RAW}`, `${b} kr ${YES}`]),
    ["a unit between two fractions", `${RAW} kr ${RAW}`, `${YES} kr ${YES}`],
  ])("changes a formula with %s", (_what, md, out) => {
    expect(plainSums(md!)).toBe(out!);
  });

  test.each([
    ["a fraction with no braces", "$\\frac12 \\times 3$"],
    ["a fraction with one pair of braces", "$\\frac{1}2 \\times 3$"],
    ["a sign it does not know with two braces, as a fraction has", "$\\binom{6}{3} \\times 2$"],
    ["a brace alone", "$3 { 4 \\times 5$"],
    ["one that would become an item with a star", "$$* 5 \\times 3$$"],
    ["one that would become a numbered item with a bracket", "$$2) 5 \\times 3$$"],
    ["one that would become an item with two digits", "$$12. 5 \\times 3$$"],
    ["one that would become a smaller heading", "$$## 5 \\times 3$$"],
    ["one that would become a quote in an item with a star", "* $> 5 \\%$"],
    ["one before a decimal comma", "$3 \\times 4$,5"],
    ["one after a number and a comma", "1,$3 \\times 4$"],
    ["a letter and italic signs right against it", "x*$3 \\times 4$*"],
    ["a times sign right between two formulas in brackets", "$(a)$\\times$(b)$"],
    ["an item between `$$` with text after the second", "$$\n3 \\times\n- 4\n$$ b"],
    // The second `$$` is the first thing on a line of another block.
    ["a `$$` under the list that opens it", "- $$3 \\times 4\n$$"],
    ["a `$$` under the quote that opens it", "> $$3 \\times 4\n$$"],
  ])("leaves %s", (_what, md) => {
    expect(plainSums(md)).toBe(md);
  });

  test.each([
    ["three backticks after text", "Run this: ```bash\n$3 \\times 4$", "Run this: ```bash\n3 × 4"],
    ["three backticks with one more on the line", "```a`b\n$3 \\times 4$", "```a`b\n3 × 4"],
  ])("while an answer is written, %s open no fence", (_what, md, out) => {
    expect(plainSums(md, { writing: true })).toBe(out);
  });

  test("a formula between two backticks in different cells of a table under a line with bars is changed", () => {
    const md = "|---|---|\n| a \\| ` b | $3 \\times 4$ | c ` d |\n|---|---|\n|---|---|";
    expect(plainSums(md)).toBe(md.replace("$3 \\times 4$", "3 × 4"));
  });
});
