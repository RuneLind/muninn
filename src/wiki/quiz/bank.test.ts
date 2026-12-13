import { describe, expect, test } from "bun:test";
import { quizBankFile, quizBlock } from "../../test/quiz-fixture.ts";
import { parseBank, parseBankFile, quizHash } from "./bank.ts";

const one = (block: string) => parseBankFile("harbour.md", quizBankFile([block]));

describe("parseBankFile", () => {
  test("reads a full block: fields, key, sources, rests_on, line", () => {
    const { questions, problems } = one(quizBlock({ id: "ferry-fee", codeNote: "fees.kt line 12" }));
    expect(problems).toEqual([]);
    const q = questions[0]!;
    expect(q).toMatchObject({
      file: "harbour.md",
      line: 3,
      id: "ferry-fee",
      topic: "Harbour",
      audience: "fag",
      fagDecides: false,
      codeNote: "fees.kt line 12",
      confluence: { status: "utdatert", quote: "ferries pay the full fee" },
      restsOn: { page: "concepts/Harbour fees.md" },
    });
    expect(q.options.map((o) => o.right)).toEqual([false, true, false]);
    expect(q.options[1]!.note).toBe("Ferries under six hours.");
    expect(q.explanation).toContain("\n\nCargo ships");
    expect(q.sources[1]).toEqual({ kind: "confluence", title: "Port tariff", url: "https://example.org/tariff" });
    expect(q.hash).toMatch(/^[0-9a-f]{16}$/);
  });

  test("a hash of digits and one e stays a string: the YAML is read failsafe", () => {
    const { questions } = one(quizBlock({ id: "x", confirmedHash: "1234e56789012345" }));
    expect(questions[0]!.confirmed).toEqual({ hash: "1234e56789012345", group: "fag", date: "2026-12-13", verdicts: 2 });
  });

  test("a fag_decides question marks no option right", () => {
    const { questions, problems } = one(quizBlock({ id: "age-rule", fagDecides: true }));
    expect(problems).toEqual([]);
    expect(questions[0]!.fagDecides).toBe(true);
    expect(questions[0]!.options.some((o) => o.right)).toBe(false);
  });

  test("malformed blocks are problems with their line and id, never their text", () => {
    const noKey = quizBlock({ id: "no-key" }).replace("\n    right: true", "");
    const twoKeys = quizBlock({ id: "two-keys" }).replace("  - text: No fee", "  - text: No fee\n    right: true");
    const decidedWithKey = quizBlock({ id: "decided", extra: "fag_decides: true" });
    const badYaml = "```quiz\nid: [unclosed\n```";
    const file = quizBankFile([noKey, twoKeys, decidedWithKey, badYaml]);
    const { questions, problems } = parseBankFile("harbour.md", file);
    expect(questions).toEqual([]);
    expect(problems.map((p) => [p.id, p.message])).toEqual([
      ["no-key", "no option is marked right, and the question is not fag_decides"],
      ["two-keys", "more than one option is marked right"],
      ["decided", "a fag_decides question marks no option right"],
      [null, expect.stringContaining("not valid YAML")],
    ]);
    for (const p of problems) expect(p.message).not.toContain("ferry");
  });

  test("a YAML error names the bank file's line, not the block's", () => {
    // Hand-counted: the fence opens on file line 10, so the block's 3rd YAML line is file line 13.
    const file = [
      "# Harbour questions", // 1
      "", // 2
      "Line 3.", "Line 4.", "Line 5.", "Line 6.", "Line 7.", "Line 8.", "Line 9.",
      "```quiz", // 10
      "id: broken", // 11 (YAML line 1)
      "topic: Harbour", // 12 (YAML line 2)
      "audience: : fag", // 13 (YAML line 3): the error
      "```", // 14
    ].join("\n");
    expect(file.split("\n")[12]).toBe("audience: : fag");
    const { problems } = parseBankFile("harbour.md", file);
    expect(problems).toHaveLength(1);
    expect(problems[0]!.line).toBe(13);
    expect(problems[0]!.message).toContain("not valid YAML");
    expect(problems[0]!.message).toContain("line 13, column");
    expect(problems[0]!.message).not.toMatch(/\bline [1-9]\b/);
  });

  test("an unclosed fence is a problem", () => {
    const { problems } = parseBankFile("x.md", "```quiz\nid: a\n");
    expect(problems).toEqual([{ file: "x.md", line: 1, id: null, message: "the quiz block is never closed" }]);
  });

  test("a quiz block inside an outer fence is an example, not a question; a top-level block after it parses", () => {
    // Two examples: an inner ``` that wrongly closed the outer fence would make the second one live.
    const examples = `${quizBlock({ id: "example" })}\n\n${quizBlock({ id: "example-two" })}`;
    for (const outer of ["````markdown", "~~~"]) {
      const close = outer.startsWith("`") ? "````" : "~~~";
      // An inner ``` cannot close a 4-backtick fence, and ``` cannot close a ~~~ fence.
      const text = quizBankFile([`${outer}\n${examples}\n${close}`, quizBlock({ id: "live" })]);
      const { questions, problems } = parseBankFile("readme.md", text);
      expect(questions.map((q) => q.id)).toEqual(["live"]);
      expect(problems).toEqual([]);
    }
  });

  test("an outer fence never closed runs to the end, CommonMark's rule, and is a problem", () => {
    const { questions, problems } = parseBankFile("x.md", `\`\`\`\`md\n${quizBlock({ id: "example" })}\n`);
    expect(questions).toEqual([]);
    expect(problems).toEqual([{ file: "x.md", line: 1, id: null, message: "a fenced block is never closed, so nothing after it is read" }]);
  });

  test("utdatert needs a quote, a url must be http(s)", () => {
    expect(one(quizBlock({ id: "a" }).replace("  quote: ferries pay the full fee\n", "")).problems[0]!.message).toBe("confluence.status utdatert needs a quote");
    expect(one(quizBlock({ id: "b" }).replace("https://example.org/tariff", "javascript:alert(1)")).problems[0]!.message).toBe("source 2: url must be http(s)");
  });

  test("a quiz block inside an HTML comment is not a question; later blocks keep their lines", () => {
    const broken = "```quiz\nid: broken\naudience: : fag\n```";
    const text = quizBankFile([`<!-- parked\n${quizBlock({ id: "parked" })}\n-->`, quizBlock({ id: "live" }), broken]);
    const lines = text.split("\n");
    const liveLine = lines.indexOf("id: live"); // the fence is the line before: 1-based, that is this index
    const brokenLine = lines.indexOf("id: broken") + 2; // 1-based line of "audience: : fag"
    const { questions, problems } = parseBankFile("harbour.md", text);
    expect(questions.map((q) => [q.id, q.line])).toEqual([["live", liveLine]]);
    expect(problems.map((p) => p.line)).toEqual([brokenLine]);
    // A one-line comment and an indented opener close on the line holding `-->`.
    const inline = quizBankFile([`  <!-- a note -->`, quizBlock({ id: "after" })]);
    expect(parseBankFile("h.md", inline).questions.map((q) => q.id)).toEqual(["after"]);
  });

  test("`<!--` inside a live fence is content, not a comment start", () => {
    const withMarker = quizBlock({ id: "first", extra: "code_note: |\n  <!-- not a comment" });
    const { questions, problems } = parseBankFile("h.md", quizBankFile([withMarker, quizBlock({ id: "second" })]));
    expect(problems).toEqual([]);
    expect(questions.map((q) => q.id)).toEqual(["first", "second"]);
  });
});

describe("parseBank", () => {
  test("an id used twice across files keeps the first and reports the second", () => {
    const { questions, problems } = parseBank([
      { file: "a.md", text: quizBankFile([quizBlock({ id: "dup" })]) },
      { file: "b.md", text: quizBankFile([quizBlock({ id: "dup" })]) },
    ]);
    expect(questions.map((q) => q.file)).toEqual(["a.md"]);
    expect(problems).toEqual([{ file: "b.md", line: 3, id: "dup", message: 'id "dup" is already used in a.md:3' }]);
  });
});

describe("quizHash (D8)", () => {
  const base = one(quizBlock({ id: "h" })).questions[0]!;
  test("ignores the code note, confirmed, objection and picks", () => {
    const other = one(quizBlock({ id: "h2", codeNote: "x", confirmedHash: "aa", objectionHash: "bb", extra: "picks: [{hash: aa, option: 1}]" })).questions[0]!;
    expect(other.hash).toBe(base.hash);
  });
  test("ignores white space, emphasis and the form of a wikilink (D5)", () => {
    const reflowed = one(quizBlock({ id: "h3", question: "Which  fee does a **ferry** pay for a four-hour stay?", quote: "A ferry that docks for less than six hours pays the short-stay fee, as set out in [[entities/Port office|the port office]] rules." })).questions[0]!;
    expect(reflowed.hash).toBe(base.hash);
  });
  test("moves with the audience (P2): a question moved from fag to utvikler keeps no fag confirmation", () => {
    const dev = one(quizBlock({ id: "h4", audience: "utvikler" })).questions[0]!;
    expect(dev.hash).not.toBe(base.hash);
  });
  test("D10: `ikke omtalt` is a Confluence status, and it moves the hash", () => {
    const text = quizBlock({ id: "h5" }).replace("status: utdatert", "status: ikke omtalt");
    const q = one(text).questions[0]!;
    expect(q.confluence.status).toBe("ikke omtalt");
    expect(q.hash).not.toBe(base.hash);
  });
  test("a stored hash is read lowercased, so the comparison is not case-sensitive", () => {
    const q = one(quizBlock({ id: "h6", confirmedHash: base.hash.toUpperCase(), objectionHash: "ABCDEF0123456789" })).questions[0]!;
    expect(q.confirmed?.hash).toBe(base.hash);
    expect(q.objection?.hash).toBe("abcdef0123456789");
  });
  test("moves with everything Øv shows: question, key, option note, explanation, Confluence, sources, quote", () => {
    const h = quizHash(base);
    const variants = [
      { ...base, question: base.question + "!" },
      { ...base, options: base.options.map((o, i) => ({ ...o, right: i === 0 })) },
      { ...base, options: base.options.map((o) => ({ ...o, note: "changed" })) },
      { ...base, explanation: "Other." },
      { ...base, confluence: { ...base.confluence, status: "stemmer" as const } },
      { ...base, confluence: { ...base.confluence, note: "Other." } },
      { ...base, sources: base.sources.slice(0, 1) },
      { ...base, restsOn: { ...base.restsOn, quote: "Cargo ships always pay the full fee." } },
    ];
    for (const v of variants) expect(quizHash(v)).not.toBe(h);
    // Not the page path: the quote is what Øv shows.
    expect(quizHash({ ...base, restsOn: { ...base.restsOn, page: "concepts/Other.md" } })).toBe(h);
  });
});
