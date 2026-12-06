import { test, expect, describe } from "bun:test";
import { formatWebHtml } from "../web/web-format.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatEmailHtml } from "./email-format.ts";
import { RAW_EMPHASIS_SOURCES } from "./markdown-core.ts";
import { stripTokenSpans } from "../test/highlighted-code.ts";
import * as ast from "./markdown-ast.ts";

describe("link [label](https://example.com)", () => {
  const md = "[label](https://example.com)";
  test("email → a NON-http target degrades to its label, never a dead href", () =>
    expect(formatEmailHtml("[label](plans/x.md)")).not.toContain("<a "));
  test("slack → a NON-scheme target degrades to its label (mrkdwn has no relative link)", () =>
    expect(formatSlackMrkdwn("[label](plans/x.md)")).toBe("label"));
});

// The linkable gate is ONE regex (`LINKABLE_TARGET_RE` in markdown-core.ts), and
// this block is why it had to become one. Email spelled its own case-SENSITIVE
// `^https?://` with no trim, so all three of these linked on Slack and degraded to
// bare label text in the mail body — a silent per-platform divergence in a share
// feature whose whole job is producing the same post twice.
describe("the linkable-target gate is shared by slack + email", () => {
  test("mailto: is a real link on both", () => {
    expect(formatSlackMrkdwn("[mail](mailto:a@b.no)")).toBe("<mailto:a@b.no|mail>");
    expect(formatEmailHtml("[mail](mailto:a@b.no)")).toContain('<a href="mailto:a@b.no"');
  });

  test("…and a javascript: target is still no link at all, on either", () => {
    // The gate is an allow-list; widening it to mailto must not widen it further.
    expect(formatSlackMrkdwn("[x](javascript:alert)")).not.toContain("<javascript");
    expect(formatEmailHtml("[x](javascript:alert)")).not.toContain("<a ");
  });
});

// Adversarial review, EXECUTED repro: email emitted its `<a href="…">` BEFORE the
// emphasis passes, so markdown characters inside a URL were rewritten into the
// href — the exact bug the Slack column already pins. The absence of an email
// column here is why it shipped green. All three emphasis markers are covered.
describe("emphasis characters inside a link URL never reach the href", () => {
  const cases = [
    ["asterisks", "[the doc](https://example.com/a/*b*/c)", "https://example.com/a/*b*/c"],
    ["underscores", "[the doc](https://example.com/a/_b_/c)", "https://example.com/a/_b_/c"],
    ["double tilde", "[the doc](https://example.com/a~~b~~c)", "https://example.com/a~~b~~c"],
  ] as const;
  for (const [name, md, url] of cases) {
    test(`email → ${name} survive verbatim in the href`, () => {
      const out = formatEmailHtml(md);
      expect(out).toContain(`<a href="${url}"`);
      expect(out).toContain(">the doc</a>");
    });
    test(`slack → ${name} survive verbatim in the target`, () =>
      expect(formatSlackMrkdwn(md)).toBe(`<${url}|the doc>`));
  }

  test("email → emphasis in the link LABEL still renders (only the tags are parked)", () => {
    const out = formatEmailHtml("[**bold** and *i*](https://example.com/x)");
    expect(out).toContain('<a href="https://example.com/x"');
    expect(out).toContain("<strong>bold</strong> and <em>i</em>");
  });
});

// The italics divergence, in one place. Slack was fixed (a single `*` renders as
// BOLD there, so markdown italics arrived looking like a second bold word) and
// email — new code — was written with the same CommonMark-style flanking rule.
// Telegram and web are PINNED TO TODAY'S OUTPUT with their older, weaker
// `(?<!\w)\*([^*]+?)\*(?!\w)`: it has the `2 * 3` defect below, but unifying the
// rule would change long-standing output on two live platforms as a side effect
// of a share feature. The divergence is documented here rather than hidden.
describe("italics (*i*) — Slack + email use the flanking rule, telegram + web the weaker one", () => {

  describe("prose arithmetic (2 * 3 and 4 * 5) is NOT emphasis", () => {
    const md = "2 * 3 and 4 * 5";
    test("slack → unchanged (flanking rule)", () => expect(formatSlackMrkdwn(md)).toBe(md));
    test("email → unchanged (flanking rule)", () => expect(formatEmailHtml(md)).toContain(md));
  });

  // ONE home for the strict rule (`FLANKING_ITALIC_SOURCE` in markdown-core.ts),
  // compiled by both Slack and email — pinned here as behaviour, so a second
  // literal re-introduced in either file trips this block. Every input is an
  // EXECUTED adversarial-review repro of the earlier, looser rule, which paired
  // two unrelated asterisks across non-word characters.
  describe("the strict flanking rule is shared by slack + email", () => {
    // TABLE 1 — must STAY INERT. Every entry is an EXECUTED repro of a looser
    // rule that paired two unrelated asterisks across non-word characters. This
    // is the table any future widening of the rule has to survive; the safe
    // direction is always "leave unchanged".
    const inert = [
      "Files live in /usr/*/bin and /var/*/log",
      "SELECT *, count(*) FROM t",
      "regex ^.*$ and .*?",
      "cp *.md dir/*",
      "see https://ex.com/x/*b*/c",
      "<https://ex.com/x/*b*/c>",
      "2 * 3 and 4 * 5",
      "\\*escaped\\*",
      "src/**/*.ts",

      // ROUND 3, group A — a QUOTED literal asterisk. The opening `*` sits
      // immediately inside a quote, so it is the quoted character, not a
      // delimiter. Round 2 had `"` and `'` among the allowed preceders and paired
      // the two literals into one span on both platforms (measured:
      // `use "_" and "_" as wildcards`, `sep='_' and end='_'`). Removing the two
      // quote preceders is what makes all four inert.
      `use "*" and "*" as wildcards`,
      `SELECT "*" , count("*") FROM t`,
      "sep='*' and end='*'",
      "('*', '*')",

      // ROUND 3, group B — the entity-aware EMAIL edge. Round 2 admitted a bare
      // `&` as a content-opening edge (for `*&quot;quoted phrase&quot;*`), which
      // opened EVERY entity: email rendered `<em>&amp;</em>` here while Slack left
      // the line alone. Only the two quote entities are quote edges now.
      "escape *&* alone",

      // ROUND 3, group C — the `***triple***` rule now carries the SAME flanking
      // guards as the italics rule. Round 2 spelled it as a bare
      // `\*\*\*([^*\n]+)\*\*\*`, which re-opened this entire table three stars
      // wide (measured: `/usr/*_/bin and /var/_*/log`, `x*_mid_*y`, …). Whatever
      // the guarded rule rejects is then parked LITERAL before the unguardable
      // `\*\*(.+?)\*\*` bold pass, which otherwise mangles the rejects just as
      // badly — see the star-run block below.
      "Files live in /usr/***/bin and /var/***/log",
      "see https://ex.com/x/***b***/c",
      "2 *** 3 and 4 *** 5",
      "\\***escaped\\***",
      "cp ***.md dir/***",
      "x***mid***y",
      // The inner `*` of `**a *b***` must not open on a writer-escaped star:
      // without the `(?<!\\)` guard, `boldThenItalic` consumed the `\*` as its
      // italic opener and emitted a stray `\` plus emphasis the writer suppressed.
      "**a \\*b***",
      "**pass the flag as \\*x***",
    ];
    for (const md of inert) {
      test(`slack leaves it alone: ${md}`, () => expect(formatSlackMrkdwn(md)).toBe(md));
      test(`email leaves it alone: ${md}`, () => {
        // `<strong>` joined the assertion in round 3: the triple-star entries
        // above are only inert if the BOLD pass leaves them alone too, and an
        // `<em>`-only check cannot see a `<strong>` mangle.
        const out = formatEmailHtml(md);
        expect(out).not.toContain("<em>");
        expect(out).not.toContain("<strong>");
      });
    }

    // TABLE 2 — must EMPHASIZE. The round-2 widening: the first rule's content
    // edges (`\p{L}\p{N}` at both ends) and follower set were tight enough to
    // reject ordinary prose — a quoted phrase, a parenthetical, any span ending
    // in a comma or a full stop, a language name with a `#`. All measured against
    // TABLE 1 before landing.
    const emphasized: [string, string][] = [
      ['*"quoted phrase"* is what he said', '"quoted phrase"'],
      ["*(parenthetical aside)* follows", "(parenthetical aside)"],
      ["a *word,* then continuation", "word,"],
      ["it is *important.* Next sentence.", "important."],
      ["really *important!* yes", "important!"],
      ["*emphasis*-hyphenated", "emphasis"],
      ["«*økta*» norsk", "økta"],
      ["*C#* and *F#*", "C#"],
      ["see *§4* now", "§4"],
      ["*🚀 launch*", "🚀 launch"],
    ];
    for (const [md, inner] of emphasized) {
      test(`slack emphasizes it: ${md}`, () => expect(formatSlackMrkdwn(md)).toContain(`_${inner}_`));
      test(`email emphasizes it: ${md}`, () => {
        // The email column escapes BEFORE it emphasizes, so a quoted phrase
        // reaches the pattern as `&quot;…&quot;` — which is why the email variant
        // of the rule accepts the quote ENTITIES as content opening edges (round
        // 3; round 2 accepted a bare `&`, which opened every entity). Compare
        // against the escaped form.
        const escaped = inner.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
        expect(formatEmailHtml(md)).toContain(`<em>${escaped}</em>`);
      });
    }

    // The RESIDUAL of the entity-aware email edge, pinned rather than chased. `;`
    // is a content-CLOSING edge (it has to be — `*word;*` emphasizes on both), and
    // `;` also ends an entity, so a span whose content ends in an escaped `<`
    // closes on email and not on Slack. Same pre-existing raw-tag-handling class
    // as `<span>*i*</span>` above: email ESCAPES the tag, Slack STRIPS it. Removing
    // `;` from the closing edge would just move the divergence onto `*word;*`.
    test("raw-tag handling (escape vs strip) is the residual divergence, not italics", () => {
      // The opening `<` is rejected on both, so a whole tag never italicizes.
      expect(formatSlackMrkdwn("x *<b>* y")).toBe("x ** y"); // tag-strip leaves `**`
      expect(formatEmailHtml("x *<b>* y")).toContain("*&lt;b&gt;*"); // literal escaped text
      expect(formatEmailHtml("x *<b>* y")).not.toContain("<em>");
      expect(formatSlackMrkdwn("tag *<Callout>* here")).toBe("tag ** here");
      expect(formatEmailHtml("tag *<Callout>* here")).toContain("*&lt;Callout&gt;*");
      expect(formatEmailHtml("tag *<Callout>* here")).not.toContain("<em>");
      // …but a content edge that ends ON the escaped tag still closes on email.
      expect(formatSlackMrkdwn("*x<*")).toBe("*x<*");
      expect(formatEmailHtml("*x<*")).toContain("<em>x&lt;</em>");
      // The `;` that makes that possible is load-bearing for ordinary prose.
      expect(formatSlackMrkdwn("*word;*")).toBe("_word;_");
      expect(formatEmailHtml("*word;*")).toContain("<em>word;</em>");
    });

    test("the rule itself, compiled from the shared source", () => {
      const re = new RegExp(RAW_EMPHASIS_SOURCES.italic, "gu");
      expect("this is *italic* text".replace(re, "_$1_")).toBe("this is _italic_ text");
      for (const md of inert) expect(md.replace(re, "_$1_")).toBe(md);
      for (const [md, inner] of emphasized) expect(md.replace(re, "_$1_")).toContain(`_${inner}_`);
    });

    // The TRIPLE rule is built from the same pieces, so TABLE 1 has to survive it
    // in isolation too — that is the whole content of round 3's third fix.
    test("…and the triple rule, from the same pieces, leaves TABLE 1 alone", () => {
      const re = new RegExp(RAW_EMPHASIS_SOURCES.triple, "gu");
      expect("a ***triple*** span".replace(re, "*_$1_*")).toBe("a *_triple_* span");
      for (const md of inert) expect(md.replace(re, "*_$1_*")).toBe(md);
    });

    // Round 4: the two COMPOSITION rules come from the same pieces, so TABLE 1
    // has to survive each of them in isolation as well. They are the widest
    // patterns in the file — each spans a two-star AND a three-star run — so this
    // is the check that matters most for a future widening.
    test("…and both composition rules leave TABLE 1 alone", () => {
      const bti = new RegExp(RAW_EMPHASIS_SOURCES.boldThenItalic, "gu");
      const itb = new RegExp(RAW_EMPHASIS_SOURCES.italicThenBold, "gu");
      expect("a **bold *ital*** span".replace(bti, "*$1_$2_*")).toBe("a *bold _ital_* span");
      expect("a ***ital* bold** span".replace(itb, "*_$1_$2*")).toBe("a *_ital_ bold* span");
      for (const md of inert) {
        expect(md.replace(bti, "*$1_$2_*")).toBe(md);
        expect(md.replace(itb, "*_$1_$2*")).toBe(md);
      }
    });
  });

  // ── Round 3: a 3+ star run is claimed by the triple rule, or it is LITERAL ──
  // The guarded triple rule can only reject; the `\*\*(.+?)\*\*` bold pass that
  // runs after it has no flanking guards and cannot grow any (it must keep
  // matching `**bold**` anywhere). So every run the triple rule rejects is parked
  // literal in between. Without that park the guards bought nothing: measured on
  // round 3 without it, the triple-star path-glob pair lost two of its six stars
  // and `****four****` came out a six-star run.
  describe("stars are never silently dropped", () => {
    const stars = (s: string) => (s.match(/\*/g) ?? []).length;

    // Star-count arithmetic, stated per case: input stars − stars consumed by a
    // RENDERED emphasis span = stars left in the output.
    const runs: [string, number][] = [
      ["Files live in /usr/***/bin and /var/***/log", 6], // nothing rendered → all 6 survive
      ["see https://ex.com/x/***b***/c", 6],
      ["2 *** 3 and 4 *** 5", 6],
      ["\\***escaped\\***", 6],
      ["cp ***.md dir/***", 6],
      ["x***mid***y", 6],
      ["****four****", 8], // four-star runs: literal by construction
    ];
    for (const [md, expected] of runs) {
      test(`slack keeps every star: ${md}`, () => {
        expect(stars(formatSlackMrkdwn(md))).toBe(expected);
        expect(formatSlackMrkdwn(md)).toBe(md);
      });
      test(`email keeps every star: ${md}`, () => {
        const out = formatEmailHtml(md);
        expect(stars(out)).toBe(expected);
        expect(out).not.toContain("<strong>");
        expect(out).not.toContain("<em>");
      });
    }

    // KNOWN MISS, narrowed in round 4 to the shapes that genuinely do not compose:
    // the delimiters are ambiguous and CommonMark's answer needs a real inline
    // parser, which neither renderer has. Round 2 rendered a half-span and dropped
    // stars; today's output is fully literal — still not right, but nothing is
    // silently lost, which is the invariant this block defends. (`**x *y***` used
    // to live here and now RENDERS — see the composition block below.)
    for (const md of ["a ***b** c*", "***a* and *b***"]) {
      test(`mixed nesting stays literal (documented miss): ${md}`, () => {
        expect(formatSlackMrkdwn(md)).toBe(md);
        expect(formatEmailHtml(md)).toContain(md);
      });
    }
  });

  // ── Round 4: bold and italic that COMPOSE into one span ────────────────────
  // The defect this block closes, EXECUTED before the fix: `**bold *italic***`
  // ends on a three-star run that IS a delimiter, but the triple rule cannot claim
  // it (the run at the other end is two stars), so `parkLeftoverStarRuns` parked
  // it — and parking a delimiter ORPHANS the `**` that opened the span. The orphan
  // then paired with the next `**` on the line and inverted every bold after it:
  //
  //   `**bold with *italic*** then **second bold** and **third bold** end`
  //     → `<strong>bold with *italic*** then </strong>second bold<strong> and
  //        </strong>third bold** end`
  //
  // — three bolds wrong, a literal `**` leaked, and an adjoining link swallowed
  // into the inverted span. Round 2 and `origin/main` rendered all three bolds
  // correctly, so the park was a REGRESSION on multi-bold lines. The fix matches
  // the composition instead of parking it: two more rules from the same guard
  // pieces (`boldThenItalic`, `italicThenBold`), run BEFORE the triple rule and
  // the park, so only true leftovers ever reach the park.
  describe("bold composed with italic renders, and does not invert the rest of the line", () => {
    test("the cascade: all three bolds render, the inner italic renders, no star leaks", () => {
      const md = "**bold with *italic*** then **second bold** and **third bold** end";
      expect(formatSlackMrkdwn(md)).toBe(
        "*bold with _italic_* then *second bold* and *third bold* end",
      );
      const out = formatEmailHtml(md);
      expect(out).toContain(
        "<strong>bold with <em>italic</em></strong> then <strong>second bold</strong> " +
          "and <strong>third bold</strong> end",
      );
      expect(out).not.toContain("**");
    });

    test("an adjoining link stays intact and OUTSIDE every emphasis span", () => {
      const md = "**bold *ital*** and [link](https://ex.com) and **more**";
      expect(formatSlackMrkdwn(md)).toBe("*bold _ital_* and <https://ex.com|link> and *more*");
      const out = formatEmailHtml(md);
      expect(out).toContain("<strong>bold <em>ital</em></strong> and ");
      expect(out).toContain('<a href="https://ex.com"');
      expect(out).toContain(">link</a> and <strong>more</strong>");
    });
  });
});

// Regression (PR #307 review): a COMPLETE component tag inside an inline-code
// span must stay literal code on every platform — never get interpreted as a
// chip, and never leak a raw NUL sentinel into the served output. This is the
// two-reviewer BLOCKER + the all-platform code-literal finding.
describe("complete component tag inside backticks stays literal code", () => {
  const md = 'Use `<Verdict value="yes">x</Verdict>` in code.';
  test("web → <code> with the escaped tag, no NUL, no INLINECMP", () => {
    const out = formatWebHtml(md);
    expect(out).toBe(
      "Use <code>&lt;Verdict value=&quot;yes&quot;&gt;x&lt;/Verdict&gt;</code> in code.",
    );
    expect(out).not.toContain("\x00");
    expect(out).not.toContain("INLINECMP");
  });
  test("telegram → <code> with the escaped literal tag, no NUL", () => {
    const out = formatTelegramHtml(md);
    expect(out).toBe(
      "Use <code>&lt;Verdict value=&quot;yes&quot;&gt;x&lt;/Verdict&gt;</code> in code.",
    );
    expect(out).not.toContain("\x00");
    expect(out).not.toContain("✅");
  });
  test("slack → backticked literal tag, no NUL", () => {
    const out = formatSlackMrkdwn(md);
    expect(out).toBe('Use `<Verdict value="yes">x</Verdict>` in code.');
    expect(out).not.toContain("\x00");
    expect(out).not.toContain("✅");
  });
  test("email → <code> with the escaped tag, no NUL, no chip", () => {
    const out = formatEmailHtml(md);
    expect(out).toContain("&lt;Verdict value=&quot;yes&quot;&gt;x&lt;/Verdict&gt;</code>");
    expect(out).not.toContain("\x00");
    expect(out).not.toContain("✅");
  });
});

// Regression (PR #307 review): the REVERSE nesting — a mid-text component whose
// label itself contains an inline-code span. The fixed-point restore must resolve
// the component→code sentinel nesting; the pinned rendering is the label backticks
// as code, and crucially never a raw NUL byte.
describe("component label containing inline code renders without a sentinel leak", () => {
  const md = "mid <Pill>label with `code` inside</Pill> end";
  test("web → pill span with a nested <code>, no NUL", () => {
    const out = formatWebHtml(md);
    expect(out).toBe('mid <span class="pill">label with <code>code</code> inside</span> end');
    expect(out).not.toContain("\x00");
  });
  test("telegram → [label…] fallback, no NUL", () => {
    const out = formatTelegramHtml(md);
    expect(out).not.toContain("\x00");
    expect(out).toContain("label with");
  });
  test("slack → [label…] fallback, no NUL", () => {
    const out = formatSlackMrkdwn(md);
    expect(out).not.toContain("\x00");
    expect(out).toContain("label with");
  });
});

// Coverage review fold-in: an unquoted (malformed) attr is not a valid component
// tag — it must render as an escaped literal, not a chip.
describe("malformed unquoted attr renders as escaped literal, not a chip", () => {
  const md = "<Verdict value=yes>x</Verdict>";
  test("web → escaped literal, no verdict span", () => {
    const out = formatWebHtml(md);
    expect(out).toContain("&lt;Verdict value=yes&gt;");
    expect(out).not.toContain('<span class="verdict');
  });
});

describe("Fact with an absent/garbage verdict degrades to `unknown`, never to ok", () => {
  for (const [label, md] of [
    ["absent v", '<Fact n="4">passage</Fact>'],
    ["garbage v", '<Fact n="4" v="totally-fine">passage</Fact>'],
  ] as const) {
    test(`web (${label}) → unknown chip, no ok styling`, () => {
      const out = formatWebHtml(md);
      expect(out).toContain("fc-mark-unknown");
      expect(out).toContain('class="fc-chip fc-chip-unknown"');
      expect(out).toContain("unverified");
      expect(out).not.toContain("fc-mark-ok");
      expect(out).not.toContain("fc-chip-ok");
    });
    test(`telegram (${label}) → the ? glyph, never ✓`, () => {
      const out = formatTelegramHtml(md);
      expect(out).toBe("passage ?");
    });
  }
});

describe("Fold — a details on the web, an open run-in section everywhere else", () => {
  const md = '<Fold title="What was measured">\n\n## What was measured\n\nThe probe returned 149 lines.\n\n</Fold>';

  /**
   * The same fold with a body heading that DIFFERS from the title — which is what
   * the three run-in surfaces have to be asserted against. On `md` the title and
   * the body's first heading are the same words (the retrofit convention), and
   * every surface renders a bare `##` as bold too, so "the title is rendered as a
   * bold run-in" passed off the BODY: deleting a platform's whole `case "Fold"`
   * left all three cases green. Here the title appears nowhere in the body, so
   * both must be present and in that order.
   */
  const twoHeadings =
    '<Fold title="What was measured">\n\n## Method and probe\n\nThe probe returned 149 lines.\n\n</Fold>';

  test("every platform keeps the body of a title-less fold", () => {
    const plain = "<Fold>\n\nThe probe returned 149 lines.\n\n</Fold>";
    for (const out of [formatWebHtml(plain), formatTelegramHtml(plain), formatSlackMrkdwn(plain), formatEmailHtml(plain)]) {
      expect(out).toContain("The probe returned 149 lines.");
    }
    // Only the web surface has somewhere to put a label for a title-less fold.
    expect(formatWebHtml(plain)).toContain('<summary><span class="fold-label-default">Details</span></summary>');
  });

  test("a title carrying markup is handled on every surface", () => {
    const hostile = '<Fold title="a <b>x">\n\nbody\n\n</Fold>';
    // The three HTML surfaces ESCAPE it.
    for (const out of [formatWebHtml(hostile), formatTelegramHtml(hostile), formatEmailHtml(hostile)]) {
      expect(out).toContain("a &lt;b&gt;x");
      expect(out).not.toContain("<b>x");
    }
    // Slack is mrkdwn, not HTML, so it runs the title through `renderInline` like
    // any other inline text: the tag is CONVERTED AWAY rather than escaped. House
    // style — asserted as it is, not changed. What matters is the same guarantee:
    // no live tag survives into the message.
    const slack = formatSlackMrkdwn(hostile);
    expect(slack.startsWith("*a x*")).toBe(true);
    expect(slack).not.toContain("<b>");
  });
});

describe("Fold summary= — a teaser beside the title on every surface", () => {
  const md =
    '<Fold title="Runder" summary="4 runder · vårt svar: utkast">\n\n## Runder\n\nBody line.\n\n</Fold>';

  test("web → the teaser is escaped as text", () => {
    const out = formatWebHtml('<Fold title="T" summary="a <b>x</b> &amp;">\n\nbody\n\n</Fold>');
    expect(out).toContain('<span class="fold-summary">a &lt;b&gt;x&lt;/b&gt; &amp;amp;</span>');
  });
});

describe("Callout resolved= — a closed issue collapses to one ✓ row", () => {
  const md =
    '<Callout tone="warn" title="Gate-kjøringer mangler feltene" resolved="2026-09-28">\n\nOld warning body.\n\n</Callout>';

  for (const bad of ["2026-9-28", "2026-02-30", "28.09.2026", "2026-13-01", "yes", "", "2026-09-28x"]) {
    test(`web → resolved="${bad}" is ignored and the callout renders open, in its own tone`, () => {
      const out = formatWebHtml(`<Callout tone="warn" title="T" resolved="${bad}">\n\nb\n\n</Callout>`);
      expect(out).toContain('<div class="callout callout-warn">');
      expect(out).not.toContain("callout-resolved");
    });
  }

  test("web → the title is escaped", () =>
    expect(formatWebHtml('<Callout title="a <i>" resolved="2026-09-28">\n\nb\n\n</Callout>')).toContain(
      '<span class="callout-resolved-title">a &lt;i&gt;</span>',
    ));
});

describe("Historic — dimmed and stamped on the web, a lead line elsewhere", () => {
  const md =
    '<Historic since="melosys-console#270" note="§2 erstattet">\n\n## 2. Foreslått løsning\n\nOld design.\n\n</Historic>';

  test("web → since and note are escaped; both optional", () => {
    const out = formatWebHtml('<Historic since="<x>" note="a&b">\n\nbody\n\n</Historic>');
    expect(out).toContain('<span class="historic-since">&lt;x&gt;</span>');
    expect(out).toContain('<span class="historic-note">a&amp;b</span>');
    expect(formatWebHtml("<Historic>\n\nbody\n\n</Historic>")).toContain(
      '<div class="historic-stamp"><span class="historic-mark">↻</span></div>',
    );
  });
});

describe("NextMoves — a lane grid on the web, a label line per lane elsewhere", () => {
  const md = [
    "<NextMoves>",
    "",
    '<Lane kind="you" who="Du">',
    "",
    "1. **Send it.** Blocks Å3.",
    "   - nested",
    "2. Create task",
    "",
    "</Lane>",
    "",
    '<Lane kind="waiting" who="Venter <på> fag" since="2026-09-30">',
    "",
    "- Å1",
    "",
    "</Lane>",
    "",
    '<Lane kind="someday">',
    "",
    "- q",
    "",
    "</Lane>",
    "",
    "</NextMoves>",
  ].join("\n");

  const oddSince = '<NextMoves>\n\n<Lane kind="waiting" who="Du" since="<b>x & y">\n\n- a\n\n</Lane>\n\n</NextMoves>';

  test("telegram → a free-text since is escaped", () => {
    expect(formatTelegramHtml(oddSince)).toContain("<b>Du</b> — since &lt;b&gt;x &amp; y\n");
  });

  test("web → a stray Lane's free-text since is escaped", () => {
    expect(formatWebHtml('<Lane kind="you" since="<b>x & y">\n\n- a\n\n</Lane>')).toContain(
      "<p><strong>You — since &lt;b&gt;x &amp; y</strong></p>",
    );
  });

  test("slack → a free-text since is literal", () => {
    expect(formatSlackMrkdwn(oddSince).split("\n")[0]).toBe("*Du* — since &lt;b&gt;x &amp; y");
  });

  test("slack → the lane label is literal text: no mention, no broken bold", () => {
    const out = formatSlackMrkdwn('<NextMoves>\n\n<Lane kind="you" who="<!channel> Rune & <Co> *and* _x_ ~y~ `z`">\n\n- a\n\n</Lane>\n\n</NextMoves>');
    const head = out.split("\n")[0]!;
    expect(head).toBe("*&lt;!channel&gt; Rune &amp; &lt;Co&gt; \u2217and\u2217 \uFF3Fx\uFF3F \u223Cy\u223C \u02CBz\u02CB*");
    expect(head).not.toMatch(/[~`]/);
    // Exactly the two bold delimiters the label line adds.
    expect(head.match(/\*/g)?.length).toBe(2);
  });
});

describe("the unknown= count is the only trace a deadline-truncated run leaves", () => {
  // ❓ claims get NO `<Fact>` mark and NO appendix section, so without this count a
  // half-finished check renders as a clean ✓/⚠/✗ page. It reads "not checked", not
  // "unverified" — the latter sounds like a judgement the checker made.
  const md = '<FactCheck date="2026-07-29" ok="5" unknown="3">\n### ✅ Claim 1/8 — x\n\nEvidence.\n</FactCheck>';
  test("an absent unknown= is still silence, not `0 not checked`", () => {
    const out = formatWebHtml('<FactCheck date="2026-07-29" ok="5">\nbody\n</FactCheck>');
    expect(out).not.toContain("not checked");
  });
});

describe("FactCheck counts that are absent or garbage are OMITTED, never rendered as 0", () => {
  // The appendix must not claim "0 corrected" on a page whose writer simply
  // didn't say — an omitted count is silence, a rendered 0 is a claim.
  const cases = [
    ['<FactCheck date="2026-07-29">\nbody\n</FactCheck>', "all absent"],
    ['<FactCheck date="2026-07-29" ok="abc" warn="x" bad="-1">\nbody\n</FactCheck>', "garbage/negative"],
    ['<FactCheck date="2026-07-29" ok="" warn=" " bad="">\nbody\n</FactCheck>', "empty-string"],
  ] as const;
  for (const [md, label] of cases) {
    test(`web (${label}) → lead only, no count spans`, () => {
      const out = formatWebHtml(md);
      expect(out).toContain('<span class="fc-strip-lead">Fact-checked <b>2026-07-29</b></span>');
      expect(out).not.toContain("fc-count");
      expect(out).not.toContain("0 confirmed");
      expect(out).not.toContain("0 corrected");
    });
    test(`telegram (${label}) → bare "Fact-checked <date>" line, no counts`, () => {
      const out = formatTelegramHtml(md);
      expect(out.split("\n")[0]).toBe("Fact-checked 2026-07-29");
      expect(out).not.toContain("0 confirmed");
    });
    test(`slack (${label}) → bare "Fact-checked <date>" line, no counts`, () => {
      const out = formatSlackMrkdwn(md);
      expect(out.split("\n")[0]).toBe("Fact-checked 2026-07-29");
      expect(out).not.toContain("0 corrected");
    });
  }

  // `Number()` accepts JS numeric literals, so these read as 16 and 100000 — a
  // count nobody wrote, rendered as if the writer had.
  for (const [attrs, label] of [
    ['ok="0x10"', "hex"],
    ['ok="1e5"', "exponent"],
    ['ok=" 3 "', "padded (still a real count)"],
  ] as const) {
    const md = `<FactCheck date="2026-07-29" ${attrs}>\nbody\n</FactCheck>`;
    const real = label.startsWith("padded");
    test(`counts are digits-only — ${label}`, () => {
      const web = formatWebHtml(md);
      const tg = formatTelegramHtml(md);
      if (real) {
        expect(web).toContain("3 confirmed");
        expect(tg).toContain("3 confirmed");
      } else {
        expect(web).not.toContain("fc-count");
        expect(web).not.toContain("16");
        expect(web).not.toContain("100000");
        expect(tg.split("\n")[0]).toBe("Fact-checked 2026-07-29");
        expect(formatSlackMrkdwn(md).split("\n")[0]).toBe("Fact-checked 2026-07-29");
      }
    });
  }
});

describe("FactCheck date is escaped on every platform", () => {
  // An unescaped date emits an unbalanced tag, and Telegram 400s the whole
  // message rather than dropping the tag.
  const md = '<FactCheck date="2026 <b>x" ok="1">\nbody\n</FactCheck>';
  test("telegram → no raw tag in the summary line", () => {
    const first = formatTelegramHtml(md).split("\n")[0]!;
    expect(first).toContain("&lt;b&gt;");
    expect(first).not.toContain("<b>x");
  });
  test("slack → same escaping (the twins must not drift)", () => {
    const first = formatSlackMrkdwn(md).split("\n")[0]!;
    expect(first).toContain("&lt;b&gt;");
    expect(first).not.toContain("<b>x");
  });
  test("web → escaped inside the lead's own <b>", () => {
    const out = formatWebHtml(md);
    expect(out).toContain("Fact-checked <b>2026 &lt;b&gt;x</b>");
  });
});

describe("Fact claim numbers are digits-only, and claim ids are unique", () => {
  for (const [n, label] of [
    ["0x10", "hex"],
    ["1e2", "exponent"],
    ["  ", "blank"],
  ] as const) {
    test(`n="${n}" (${label}) → no data-fact, a chip with no claim link`, () => {
      const out = formatWebHtml(`It weighed <Fact n="${n}" v="ok">1.32 kg</Fact> at launch.`);
      expect(out).not.toContain("data-fact");
      expect(out).toContain('class="fc-chip fc-chip-ok"');
      expect(out).toContain("Fact check: confirmed");
    });
  }
});

const NUL = String.fromCharCode(0);

// An indented fence — the "code block inside a numbered list" shape — used to
// leave an anchored placeholder on a line that also held the indent, so all FOUR
// formatters dropped the block and served a raw U+0000. The fix is in the shared
// AST, so all four move together; this is the column that proves it.
describe("indented fenced code block (inside a list)", () => {
  const md = "1. Step\n\n   ```ts\n   const x = 1;\n   ```";
  test("no platform serves a U+0000", () => {
    for (const out of [
      formatWebHtml(md),
      formatTelegramHtml(md),
      formatSlackMrkdwn(md),
      formatEmailHtml(md),
    ]) {
      expect(out.includes(NUL)).toBe(false);
    }
  });
});

// `telegram-format.ts` interpolates `block.lang` into `class="language-${lang}"`
// with NO escaping — the one place a fence's info string reaches an HTML
// attribute raw, and the reason `FENCE_LANG_RE` is a narrow charset rather than
// "the info string's first word". COMPUTED here from hostile info strings, not
// asserted in a comment. This one is a mutation-checked guard, not a red→green
// test: before the line walker such an info string opened no fence at all, so
// there was no attribute to break.
describe("a fence's info string can never break an HTML attribute", () => {
  const hostile = [
    '```ts" onload="alert(1)',
    "```ts' onload='alert(1)",
    "```ts><script>alert(1)</script>",
    "```ts&amp;",
    "```ts x=1",
  ];
  test.each(hostile)("%j yields a well-formed telegram class", (opener) => {
    const out = formatTelegramHtml(`${opener}\nbody\n\`\`\``);
    // The hostile text may legitimately appear as escaped TEXT; what it may
    // never do is appear inside a tag, so the property is read off the tags.
    for (const tag of out.match(/<[^>]*>/g) ?? []) {
      expect(tag).not.toContain("onload");
      const cls = tag.match(/^<code class="([^"]*)">$/);
      if (cls) expect(cls[1]!).toMatch(/^language-[A-Za-z0-9_+#.-]*$/);
    }
    expect(out).not.toContain("<script");
  });
});

// ── Nested lists ─────────────────────────────────────────────────────────────
// An item line indented to its parent item's child column is a CHILD list:
// nested <ul>/<ol> inside the parent <li> on web and email, two spaces per level
// with a `◦` bullet (numbers kept) on Telegram and Slack. Before this, the
// indented lines leaked as literal "  - b" text and split the parent list in two.

/** Email HTML with every inline style removed, so a test can compare structure.
 *  (`<p>` goes too: email wraps a paragraph where the web leaves bare text.) */
const unstyled = (html: string) => html.replace(/ style="[^"]*"/g, "").replace(/<\/?p>/g, "");

/** One shape through all four formatters. `text` is Telegram and Slack (the
 *  inputs carry no inline markup, so the two agree); `email` defaults to the web
 *  structure. */
interface ListCase {
  name: string;
  md: string;
  web: string;
  text: string;
  email?: string;
}

function listCases(title: string, cases: ListCase[]) {
  describe(title, () => {
    for (const c of cases) {
      describe(c.name, () => {
        test("web", () => expect(formatWebHtml(c.md)).toBe(c.web));
        test("telegram", () => expect(formatTelegramHtml(c.md)).toBe(c.text));
        test("slack", () => expect(formatSlackMrkdwn(c.md)).toBe(c.text));
        test("email: the web structure, every list and item carrying an inline style", () => {
          const out = formatEmailHtml(c.md);
          expect(unstyled(out)).toBe(c.email ?? c.web);
          for (const tag of out.match(/<(?:ul|ol|li)\b[^>]*>/g) ?? []) expect(tag).toContain(' style="');
        });
      });
    }
  });
}

listCases("nested lists", [
  {
    name: "ul in ul, with a sibling after the child list",
    md: "- a\n  - b\n  - c\n- d",
    web: "<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>",
    text: "- a\n  ◦ b\n  ◦ c\n- d",
  },
  {
    name: "ol in ul",
    md: "- a\n  1. x\n  2. y\n- b",
    web: "<ul><li>a<ol><li>x</li><li>y</li></ol></li><li>b</li></ul>",
    text: "- a\n  1. x\n  2. y\n- b",
  },
  {
    name: "ul in ol, at the ordered item's content column",
    md: "1. one\n   - sub\n2. two",
    web: "<ol><li>one<ul><li>sub</li></ul></li><li>two</li></ol>",
    text: "1. one\n  ◦ sub\n2. two",
  },
  {
    name: "three levels",
    md: "- a\n  - b\n    - c\n- d",
    web: "<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>",
    text: "- a\n  ◦ b\n    ◦ c\n- d",
  },
  {
    name: "a sibling after a deeper child returns to its own level",
    md: "- a\n  - b\n    - c\n  - d\n- e",
    web: "<ul><li>a<ul><li>b<ul><li>c</li></ul></li><li>d</li></ul></li><li>e</li></ul>",
    text: "- a\n  ◦ b\n    ◦ c\n  ◦ d\n- e",
  },
  {
    name: "depth cap: a fifth level joins the fourth list",
    md: "- 1\n  - 2\n    - 3\n      - 4\n        - 5",
    web: "<ul><li>1<ul><li>2<ul><li>3<ul><li>4</li><li>5</li></ul></li></ul></li></ul></li></ul>",
    text: "- 1\n  ◦ 2\n    ◦ 3\n      ◦ 4\n      ◦ 5",
  },
]);

// Review round 1 (R1): a blank line inside a list no longer ends it when the
// next line continues it, and an indented line that does not nest keeps its
// source indentation as text on Telegram/Slack.
listCases("loose lists and indentation that does not nest", [
  {
    name: "blank lines between an item and its children, and between items: one list",
    md: "1. Step one\n\n   - a\n   - b\n\n2. Step two\n\n   - c",
    web: "<ol><li>Step one<ul><li>a</li><li>b</li></ul></li><li>Step two<ul><li>c</li></ul></li></ol>",
    text: "1. Step one\n  ◦ a\n  ◦ b\n\n2. Step two\n  ◦ c",
  },
  {
    name: "a blank line between two items keeps one list, and a blank line on the text platforms",
    md: "- a\n\n- b",
    web: "<ul><li>a</li><li>b</li></ul>",
    text: "- a\n\n- b",
  },
  {
    name: "a 2-space bullet under `1.` does not nest and keeps its indent as text",
    md: "1. a\n  - b\n2. c",
    web: '<ol><li>a</li></ol>\n  - b\n<ol start="2"><li>c</li></ol>',
    text: "1. a\n  - b\n2. c",
  },
  {
    name: "a 3-space bullet under `10.` does not nest and keeps its indent as text",
    md: "10. a\n   - b\n11. c",
    web: '<ol start="10"><li>a</li></ol>\n   - b\n<ol start="11"><li>c</li></ol>',
    text: "10. a\n   - b\n11. c",
  },
]);

// R2: continuation lines, the paragraph-interruption rule, `+`, and an
// indented list under a line of text.
listCases("continuation lines and what may open a list", [
  {
    name: "an indented line under an item continues it, and a child after it nests",
    md: "- item\n  more\n  - child\n- next",
    web: "<ul><li>item\nmore<ul><li>child</li></ul></li><li>next</li></ul>",
    text: "- item\n  more\n  ◦ child\n- next",
    email: "<ul><li>item<br>more<ul><li>child</li></ul></li><li>next</li></ul>",
  },
  {
    name: "a wrapped `2024.` line under an item is its text, not a list starting at 2024",
    md: "- Set A overlapper\n  2024. Superset.\n- Set B",
    web: "<ul><li>Set A overlapper\n2024. Superset.</li><li>Set B</li></ul>",
    text: "- Set A overlapper\n  2024. Superset.\n- Set B",
    email: "<ul><li>Set A overlapper<br>2024. Superset.</li><li>Set B</li></ul>",
  },
  {
    name: "a wrapped `+` line under an item is its text; a `*` after it still nests",
    md: "* a\n  + b\n  * c",
    web: "<ul><li>a\n+ b<ul><li>c</li></ul></li></ul>",
    text: "- a\n  + b\n  ◦ c",
    email: "<ul><li>a<br>+ b<ul><li>c</li></ul></li></ul>",
  },
  {
    name: "`+` opens a child list after a blank line, and its siblings join it",
    md: "- a\n\n  + b\n  + c",
    web: "<ul><li>a<ul><li>b</li><li>c</li></ul></li></ul>",
    text: "- a\n  ◦ b\n  ◦ c",
  },
  {
    name: "a nested ordered list opens under item text only at 1; after a blank line it keeps its start",
    md: "3. three\n   5. five\n\n   5. five\n   6. six\n4. four",
    web: '<ol start="3"><li>three\n5. five<ol start="5"><li>five</li><li>six</li></ol></li><li>four</li></ol>',
    text: "3. three\n   5. five\n  5. five\n  6. six\n\n4. four",
    email: '<ol start="3"><li>three<br>5. five<ol start="5"><li>five</li><li>six</li></ol></li><li>four</li></ol>',
  },
]);

// R4: the other marker kind at the same child depth is a second sublist.
listCases("mixed marker kinds under one item", [
  {
    name: "bullets then numbers",
    md: "- a\n  - b\n  1. c\n  2. d",
    web: "<ul><li>a<ul><li>b</li></ul><ol><li>c</li><li>d</li></ol></li></ul>",
    text: "- a\n  ◦ b\n  1. c\n  2. d",
  },
  {
    name: "numbers then a bullet",
    md: "1. a\n   1. b\n   - c",
    web: "<ol><li>a<ol><li>b</li></ol><ul><li>c</li></ul></li></ol>",
    text: "1. a\n  1. b\n  ◦ c",
  },
]);

// R5: tabs, wide marker gaps, `0.` and over-long numbers.
listCases("marker and indent parity with CommonMark", [
  {
    name: "a tab-indented item nests",
    md: "- a\n\t- b",
    web: "<ul><li>a<ul><li>b</li></ul></li></ul>",
    text: "- a\n  ◦ b",
  },
  {
    name: "a tab after `1.` puts the content column at 4, so a 3-space bullet does not nest",
    md: "1.\tx\n   - y",
    web: "<ol><li>x</li></ol>\n   - y",
    text: "1. x\n   - y",
  },
  {
    name: "5+ spaces after the marker: the content column is one past it",
    md: "1.      a\n   - b",
    web: "<ol><li>a<ul><li>b</li></ul></li></ol>",
    text: "1. a\n  ◦ b",
  },
  {
    name: "a list starting at 0 keeps its 0",
    md: "0. zero\n1. one",
    web: '<ol start="0"><li>zero</li><li>one</li></ol>',
    text: "0. zero\n1. one",
  },
]);

// Items keep their source number where the list used to split and restart.
listCases("ordered items that do not directly follow their previous item", [
  {
    name: "after a continuation line an item keeps its source number",
    md: "1. a\n   more\n3. c\n4. d",
    web: '<ol><li>a\nmore</li><li value="3">c</li><li>d</li></ol>',
    text: "1. a\n   more\n3. c\n4. d",
    email: '<ol><li>a<br>more</li><li value="3">c</li><li>d</li></ol>',
  },
  {
    name: "directly consecutive items still count on",
    md: "1. a\n1. b",
    web: "<ol><li>a</li><li>b</li></ol>",
    text: "1. a\n2. b",
  },
]);

// Fix round 2 (D1a): after a blank line or a fence in an item, a non-item line
// indented to the item's content column is a further paragraph of THAT item,
// and the list goes on after it. Before, it ended the list and the next item
// (`3. third`) followed a line of prose, where it stayed literal text.
listCases("item paragraphs", [
  {
    name: "a paragraph after a blank line stays in its item; the next items and their children follow",
    md: "1. first\n2. second\n\n   more about second.\n3. third\n   - nested\n4. fourth",
    web: "<ol><li>first</li><li>second<p>more about second.</p></li><li>third<ul><li>nested</li></ul></li><li>fourth</li></ol>",
    text: "1. first\n\n2. second\n\n   more about second.\n\n3. third\n  ◦ nested\n\n4. fourth",
    email: "<ol><li>first</li><li>secondmore about second.</li><li>third<ul><li>nested</li></ul></li><li>fourth</li></ol>",
  },
  {
    name: "a paragraph after a nested list belongs to the parent item it is indented into",
    md: "- a\n  - b\n\n  more about a\n- c",
    web: "<ul><li>a<ul><li>b</li></ul><p>more about a</p></li><li>c</li></ul>",
    text: "- a\n  ◦ b\n\n  more about a\n\n- c",
    email: "<ul><li>a<ul><li>b</li></ul>more about a</li><li>c</li></ul>",
  },
  {
    name: "a line directly under an item paragraph continues the paragraph",
    md: "- a\n\n  p1\n  p2\n- b",
    web: "<ul><li>a<p>p1\np2</p></li><li>b</li></ul>",
    text: "- a\n\n  p1\n  p2\n\n- b",
    email: "<ul><li>ap1<br>p2</li><li>b</li></ul>",
  },
]);
