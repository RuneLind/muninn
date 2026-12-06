import { test, expect, describe } from "bun:test";
import { formatSlackMrkdwn } from "./slack-format.ts";

describe("formatSlackMrkdwn", () => {

  test("does not convert formatting inside code blocks", () => {
    const input = "```\n**not bold**\n```";
    const result = formatSlackMrkdwn(input);
    expect(result).toContain("**not bold**");
  });

  test("strips remaining HTML tags", () => {
    expect(formatSlackMrkdwn("<div>content</div>")).toBe("content");
    expect(formatSlackMrkdwn("<br>line")).toBe("line");
  });

  // --- Italics (`*x*` → `_x_`) ---
  // Slack renders a single `*` as BOLD, so markdown italics arrived looking like a
  // second bold word. This pass changes live Slack output for every bot.

  describe("italics conversion", () => {

    test("bold and italics in one line keep their own emphasis", () => {
      // Measured: the guarded pattern placed AFTER the bold rewrite re-reads the
      // just-produced `*b*` and yields `_b_ and _i_`. Before it, both are right.
      expect(formatSlackMrkdwn("**b** and *i*")).toBe("*b* and _i_");
    });

    // The flanking rule: no whitespace immediately inside the delimiters. Without
    // it, prose arithmetic reads as one emphasis span.
    for (const input of [
      "2 * 3 and 4 * 5",
      "a * b",
      "select * from t",
      "src/**/*.ts",
      "a*b*c",
      "5 * 5 = 25",
    ]) {
      test(`leaves non-emphasis asterisks alone: ${input}`, () => {
        expect(formatSlackMrkdwn(input)).toBe(input);
      });
    }

    // Adversarial review, EXECUTED repros: the first flanking rule only rejected
    // whitespace immediately inside the delimiters, so any two asterisks on a line
    // separated by non-word characters paired up. Every input below came back
    // mangled (`/usr/_/bin`, `SELECT _, count(_)`, `\_not italic\_`). The rule is
    // now strict word-flanking; the safe direction is "leave unchanged".
    for (const input of [
      "Files live in /usr/*/bin and /var/*/log",
      "SELECT *, count(*) FROM t",
      "regex ^.*$ and .*?",
      "see https://ex.com/x/*b*/c",
      "<https://ex.com/x/*b*/c>",
      "\\*not italic\\*",
      "glob **/*.test.ts here",

      // Round 3: a QUOTED literal asterisk. `"` and `'` left the allowed
      // preceders — an opening `*` immediately inside a quote is the quoted
      // character, not a delimiter. Round 2 paired the two literals into one span
      // (measured: `use "_" and "_" as wildcards`, `sep='_' and end='_'`).
      `use "*" and "*" as wildcards`,
      `SELECT "*" , count("*") FROM t`,
      "sep='*' and end='*'",
      "('*', '*')",
      // Same removal, seen from the other side: quotes-inside-quotes is now a
      // documented miss — and it is a SYMMETRIC one, which round 2's wasn't
      // (Slack italicized it, email didn't). Full argument: markdown-all-platforms.
      `he said "*hi*" loudly`,

      // Round 3: the `***triple***` rule carries the same flanking guards, and
      // whatever it rejects is parked LITERAL before the unguardable
      // `\*\*(.+?)\*\*` bold pass. Round 2's bare triple mangled all of these.
      "Files live in /usr/***/bin and /var/***/log",
      "see https://ex.com/x/***b***/c",
      "2 *** 3 and 4 *** 5",
      "\\***escaped\\***",
      "cp ***.md dir/***",
      "x***mid***y",
      "****four****",
    ]) {
      test(`strict flanking leaves it alone: ${input}`, () => {
        expect(formatSlackMrkdwn(input)).toBe(input);
      });
    }

    // The guards reject; they do not disable. Both emphasis rules still fire.
    test("a real ***span*** still becomes mrkdwn bold-italic", () => {
      expect(formatSlackMrkdwn("***word***")).toBe("*_word_*");
      expect(formatSlackMrkdwn("a ***triple*** span")).toBe("a *_triple_* span");
    });

    test("italics inside inline code stay literal", () => {
      expect(formatSlackMrkdwn("use `a *b* c` here")).toBe("use `a *b* c` here");
    });

    test("italics inside a fenced block stay literal", () => {
      expect(formatSlackMrkdwn("```\na *b* c\n```")).toBe("```\na *b* c\n```");
    });
  });

  // --- Link/emphasis ordering ---
  // The link rewrite runs BEFORE the emphasis passes; only the generated `<url|`
  // and `>` are parked, so the label still gets bold/italics while the URL can't.

  describe("link + emphasis ordering", () => {
    test("an asterisk pair inside a URL is never read as emphasis", () => {
      expect(formatSlackMrkdwn("[docs](https://ex.com/a*b*c)")).toBe("<https://ex.com/a*b*c|docs>");
      expect(formatSlackMrkdwn("[docs](https://ex.com/x/*b*/c)")).toBe("<https://ex.com/x/*b*/c|docs>");
    });

    test("a `>` inside a URL survives the trailing tag-strip", () => {
      expect(formatSlackMrkdwn("[q](https://x.com/?a=1>2)")).toBe("<https://x.com/?a=1>2|q>");
    });

    // Adversarial review, EXECUTED repro: the tag-strip ran THROUGH the parked
    // `>` sentinel, so a `<` in a link label ate everything up to the next `>`
    // anywhere later in the message. Text loss on live output.
    describe("a `<` in a link label never eats the text after the link", () => {
      test("bare `<` in the label", () => {
        const out = formatSlackMrkdwn("[a<b](https://x.com) then more > text");
        expect(out).toContain("then more > text");
        expect(out).toContain("https://x.com");
      });

      test("a tag-shaped label loses only the tag, never what follows the link", () => {
        const out = formatSlackMrkdwn("[Foo <Bar>](https://x.com) and after");
        expect(out).toContain("and after");
        expect(out).toContain("Foo");
      });

      test("spaced comparison operators around a link", () => {
        const out = formatSlackMrkdwn("[a < b](https://x.com) and c > d");
        expect(out).toContain("and c > d");
        expect(out).toContain("a < b");
      });
    });
  });

  describe("inline components (Verdict/Pill mid-text)", () => {

    test("inline component inner-text tag is stripped (no live markup)", () => {
      const out = formatSlackMrkdwn("tag <Pill><img src=x onerror=alert(1)></Pill> here");
      expect(out).not.toContain("<img");
    });
  });
});

describe("Embed fallback line", () => {
  test("echoes only a src that passes the shared gate — an invalid one says so", () => {
    expect(formatSlackMrkdwn('<Embed src="./arch.html" />')).toContain("Embedded page: ./arch.html");
    const bad = formatSlackMrkdwn('<Embed src="javascript:alert(1)" />');
    expect(bad).toContain("Embedded page: invalid embed");
    expect(bad).not.toContain("javascript:");
  });
});
