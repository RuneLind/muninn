import { describe, expect, test } from "bun:test";
import { pageGlossaries, renderWikiHtml } from "../wiki/render.ts";
import { checkPageText } from "../wiki/lint.ts";
import { locateExcerpt } from "../wiki/explain-context.ts";
import type { WikiPageMeta } from "../wiki/store.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatEmailHtml } from "./email-format.ts";
import { PEEK_GLOSSARY_CHROME } from "../dashboard/views/components/wiki-ref-links.ts";
import { GLOSSARY_CHROME_CLASSES, markGlossaryTerms, termPattern, termScanner } from "./glossary-view.ts";
import { READER_ONLY_ATTR } from "./reader-lens.ts";
import { glossaryKey, type GlossaryEntry } from "./glossary.ts";

// Invented pages only: a lending library.

const glossary = (...items: string[]) => ["", "<Glossary>", "", ...items, "", "</Glossary>", ""].join("\n");
const HOLD = glossary("- **Hold:** a book kept back for one reader");
const reader = (md: string, resolve: (t: string) => WikiPageMeta | undefined = () => undefined) =>
  renderWikiHtml(md, resolve, { views: true, language: "no" });
/** Each mark's [key, the text it wraps], in page order, outside the list. */
const marks = (html: string) =>
  [...html.matchAll(/<span class="gl-term" tabindex="0" aria-describedby="gl-tip-\d+" data-gl-key="([^"]*)">([^]*?)<\/span>/g)].map((m) => [m[1], m[2]]);
const marked = (md: string) => marks(reader(md));

describe("which words a term matches", () => {
  test.each([
    ["the term", "A Hold lasts a week.", [["hold", "Hold"]]],
    ["lower case", "A hold lasts a week.", [["hold", "hold"]]],
    ["upper case", "A HOLD lasts a week.", [["hold", "HOLD"]]],
    ["before punctuation", "Ask for a Hold.", [["hold", "Hold"]]],
    ["in parentheses", "One request (Hold) per reader.", [["hold", "Hold"]]],
    ["in bold", "A **Hold** lasts a week.", [["hold", "Hold"]]],
    ["in italics", "A *Hold* lasts a week.", [["hold", "Hold"]]],
    ["a plural", "Two Holds lapse.", []],
    ["a hyphenated word", "A Hold-out lapses.", []],
    ["inside a longer word", "Withhold it.", []],
    ["bold run on into a word", "The **Hold**s lapse.", []],
    ["a digit after", "Hold2 is a code.", []],
    ["after a Timeline item's date", "<Timeline>\n\n- **2026-09-01** — Hold opened\n\n</Timeline>", [["hold", "Hold"]]],
  ])("%s", (_name, prose, want) => {
    expect(marked(prose + "\n" + HOLD)).toEqual(want);
  });

  test("an entity in the text is read as its character", () => {
    const g = glossary("- **Hold & Renew:** both at once");
    expect(marked("Ask for Hold & Renew at the desk.\n" + g)).toEqual([["hold &amp; Renew", "Hold &amp; Renew"]]);
  });

  test("a numeric entity no code point can hold reads as U+FFFD, a non-word character", () => {
    const entries: GlossaryEntry[] = [{ term: "Hold", ...glossaryKey("Hold"), definition: "kept back", codeSpelled: false, at: 0 }];
    for (const ent of ["&#99999999;", "&#x110000;", "&#xD800;", "&#0;"]) {
      expect(marks(markGlossaryTerms(`<p>Ask ${ent}Hold${ent} now.</p>`, entries))).toEqual([["hold", "Hold"]]);
    }
  });

  // R2-16: the parse reads a term and its definition through `visibleText`, so an
  // entity no code point can hold reached `String.fromCodePoint` on render and lint.
  test.each(["&#99999999;", "&#x110000;"])("%s in a glossary renders and lints", (ent) => {
    for (const g of [
      glossary(`- **Hold${ent}:** kept back`),
      glossary(`- **Hold:** kept ${ent} back`),
      glossary(`**Hold${ent}** is kept back.`),
      glossary(`**Hold** is kept ${ent} back.`),
    ]) {
      const md = "A Hold lasts a week.\n" + g;
      expect(() => reader(md)).not.toThrow();
      expect(() => checkPageText({ relPath: "plans/g.mdx" }, md, [])).not.toThrow();
    }
  });

  test("an entity no code point can hold in a DecisionLog item lints", () => {
    const md = "<DecisionLog>\n\n- **D1** — Keep a Hold &#x110000; for a week. Then renew.\n\n</DecisionLog>\n";
    expect(() => checkPageText({ relPath: "plans/g.mdx" }, md, [])).not.toThrow();
  });
});

describe("where a term is never marked", () => {

  test("a component attribute is never read or written", () => {
    const html = reader('<Callout tone="info" title="Hold">\n\nNo term here.\n\n</Callout>\n' + HOLD);
    expect(html).toContain('<strong class="callout-title">Hold</strong>');
    expect(marks(html)).toEqual([]);
  });

  test("a `>` inside a quoted attribute value does not end the tag (F26)", () => {
    const entries: GlossaryEntry[] = [{ term: "Hold", ...glossaryKey("Hold"), definition: "kept back", codeSpelled: false, at: 0 }];
    for (const q of ['"', "'"]) {
      const html = `<p><span title=${q}a > Hold <b>${q} data-x="1">x</span> then Hold.</p>`;
      const out = markGlossaryTerms(html, entries);
      expect(out.startsWith(`<p><span title=${q}a > Hold <b>${q} data-x="1">x</span> then `)).toBe(true);
      expect(marks(out)).toEqual([["hold", "Hold"]]);
    }
  });

  test("a tag with an unbalanced quote stays whole: no mark inside it", () => {
    const entries: GlossaryEntry[] = [{ term: "Hold", ...glossaryKey("Hold"), definition: "kept back", codeSpelled: false, at: 0 }];
    const out = markGlossaryTerms('<p><span title=a"b Hold>x</span> Hold</p>', entries);
    expect(out.startsWith('<p><span title=a"b Hold>x</span> ')).toBe(true);
    expect(marks(out)).toEqual([["hold", "Hold"]]);
  });

  test("a tag ends where the browser ends it: a quote opens a value only right after `=`", () => {
    const entries: GlossaryEntry[] = [{ term: "Hold", ...glossaryKey("Hold"), definition: "kept back", codeSpelled: false, at: 0 }];
    // [html, the tag the browser reads, the marks after it]
    const cases: [string, string, number][] = [
      // An unquoted value holding a quote, then a quoted value holding `>`: an even quote count.
      ['<p><span title=a"b c="d>Hold e">x</span> Hold</p>', '<span title=a"b c="d>Hold e">', 1],
      // Mixed quotes: the `'` value holds a `"`.
      [`<p><span title=a"b c='d>Hold "e'>x</span> Hold</p>`, `<span title=a"b c='d>Hold "e'>`, 1],
      // A quote in an attribute's name opens nothing.
      ['<p><span a"b="c>Hold">x</span> Hold</p>', '<span a"b="c>Hold">', 1],
      // An `=` that starts a name opens no value: the quote after it is part of the name.
      ['<p><span ="a>Hold">x</span></p>', '<span ="a>', 1],
      // Whitespace around `=`; an unquoted value ends at its first `>`.
      ['<p><span title = "a>Hold" >x</span> Hold</p>', '<span title = "a>Hold" >', 1],
      ['<p><span title= a"b>Hold">x</span></p>', '<span title= a"b>', 1],
    ];
    for (const [html, tag, n] of cases) {
      const out = markGlossaryTerms(html, entries);
      expect(out.startsWith(`<p>${tag}`)).toBe(true);
      expect(marks(out)).toHaveLength(n);
    }
    // A quoted value left open runs to the end, as in the browser: no mark in it.
    expect(markGlossaryTerms('<p><span title="x>Hold</p>', entries)).toBe('<p><span title="x>Hold</p>');
  });

  // Each page's only use of the term is a label the renderer writes around a component's body.
  const caseFiles = new Map([
    ["c.yaml", { ok: true as const, text: "- {status: hold}\n- {id: LIB-1, status: hold}\n" }],
    ["big.yaml", { ok: true as const, text: Array.from({ length: 501 }, (_, k) => `- {id: LIB-${k}, status: ok}`).join("\n") }],
    ["big.csv", { ok: true as const, text: ["Run,a,b", ...Array.from({ length: 2001 }, (_, k) => `LIB-${k},1,2`)].join("\n") }],
  ]);
  const question = { questionsTo: [], language: "en" as const, answerable: true, owner: null };
});

describe("the mark", () => {
  const html = reader("A Hold and a Renewal.\n" + glossary("- **Hold:** kept back", "- **Renewal:** a new & \"quick\" loan"));

  test("the definition is escaped text", () => {
    expect(html).toContain('<b class="gl-tip-term">Renewal</b> a new &amp; &quot;quick&quot; loan</span>');
  });

  test("unwrapping the marks gives back the source's bytes", () => {
    const prose = "A &amp; B: Hold, <em>hold</em> — a Hold.";
    const entries: GlossaryEntry[] = [{ term: "Hold", ...glossaryKey("Hold"), definition: "kept back", codeSpelled: false, at: 0 }];
    const out = markGlossaryTerms(`<p>${prose}</p>`, entries);
    const unwrapped = out.replace(/<\/span><span class="gl-tip"[^>]*>[^]*?<\/span><\/span>/g, "").replace(/<span class="gl-mark"><span class="gl-term"[^>]*>/g, "");
    expect(unwrapped).toBe(`<p>${prose}</p>`);
  });
});

describe("text that holds a character outside the BMP", () => {
  const g = glossary("- **Hold queue:** the readers waiting", "- **Data:** the catalogue's records");
  test.each([
    ["an emoji-led list item", "- 📄 Data"],
    ["an emoji-led table cell", "| Kind |\n| --- |\n| 📄 Raw Data |"],
  ])("a term after %s is marked", (_name, md) => {
    expect(marked(md + "\n" + g)).toEqual([["data", "Data"]]);
  });

  test("the scanner finds every place a term's own pattern matches, in random text with astral characters", () => {
    let seed = 0x5eed;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 8) % n;
    const pick = <T,>(xs: readonly T[]) => xs[rand(xs.length)]!;
    const alphabet = ["a", "d", "t", "h", "o", "l", "D", "H", " ", " ", "\u00a0", "é", "📄", "📚", "𝔸", "-", "."];
    const words = ["data", "hold", "hold queue", "dat", "a data", "Ho", "LIB-101", "📄 data", "olé"];
    let checked = 0;
    for (let round = 0; round < 400; round++) {
      const terms = [...new Set(Array.from({ length: 1 + rand(4) }, () => pick(words)))]
        .sort((a, b) => [...b].length - [...a].length)
        .map((term) => termPattern({ term, ...glossaryKey(term), definition: "", codeSpelled: false, at: 0 }));
      const scan = termScanner(terms);
      for (let n = 0; n < 5; n++) {
        const text = Array.from({ length: 3 + rand(20) }, () => (rand(3) === 0 ? pick(words) : pick(alphabet))).join("");
        const subject = scan.subject(text);
        const found = new Set<number>();
        for (let at = scan.next(subject, 0); at >= 0; at = scan.next(subject, at + 1)) found.add(at);
        for (let at = 0; at < text.length; at++) {
          const first = terms.findIndex((re) => ((re.lastIndex = at), re.test(text)));
          if (first < 0) continue;
          checked++;
          expect({ text, at, found: found.has(at) }).toEqual({ text, at, found: true });
          const which = scan.which(subject, at);
          expect({ text, at, ok: which >= 0 && which <= first }).toEqual({ text, at, ok: true });
        }
      }
    }
    expect(checked).toBeGreaterThan(500);
  });

  test("a multi-word term after an emoji is marked too", () => {
    expect(marked("- 📄 Ask for the hold queue\n" + g)).toEqual([["hold queue", "hold queue"]]);
  });
});
