import { describe, expect, test } from "bun:test";
import { parseBlocks } from "./markdown-ast.ts";
import {
  closeNearMisses,
  closedQuestionIds,
  decisionLogEntries,
  itemQuestionState,
  itemReopened,
  parseQuestionPage,
  formatQuestionTarget,
  parseChoices,
  parseQuestions,
  parseQuestionsTo,
  parseToAttr,
  questionStates,
  type QuestionRenderOptions,
  type QuestionState,
  authorGroupsOf,
  isAskedAuthor,
  resolveQuestionTargets,
} from "./question.ts";
import { parseQuestionLanguage, QUESTION_LABELS } from "./question-labels.ts";
import { formatWebHtml } from "../web/web-format.ts";
import { formatTelegramHtml } from "../bot/telegram-format.ts";
import { formatSlackMrkdwn } from "../slack/slack-format.ts";
import { formatEmailHtml } from "./email-format.ts";

// Every fixture here is synthetic: invented ids, names and keys.

/** A page with one `<Question id="O3">` above a fold holding the log, as the
 *  plan pages write it, with `item` as the O3 item's text after its id. */
function page(item: string, extraItems: string[] = []): string {
  return [
    '<Question id="O3" choices="A|B">',
    "",
    "**Keep the export block in one language?**",
    "",
    "A: one language. B: the page's language.",
    "",
    "</Question>",
    "",
    '<Fold title="Decision log">',
    "",
    "<DecisionLog>",
    "",
    "- **D99** — The page's language.",
    ...extraItems,
    `- **O3** — ${item}`,
    "",
    "</DecisionLog>",
    "",
    "</Fold>",
  ].join("\n");
}

const stateOf = (md: string, id = "O3"): QuestionState | undefined => questionStates(parseBlocks(md)).get(id);
const open = { kind: "open" } as const;
const closed = { kind: "closed" } as const;
const decided = (decision: string) => ({ kind: "decided", decision }) as const;

describe("parseQuestions", () => {
  test("id, choices, to, body and the duplicate signal", () => {
    const md = [
      '<Question id="O3" choices="A| B |A|" to="Synne Testdal (X111111)|Ola Nordmann">',
      "",
      "**Keep it?**",
      "",
      "</Question>",
      "",
      '<Fold title="More">',
      "",
      '<Question id="O3">',
      "",
      "Same id again.",
      "",
      "</Question>",
      "",
      "</Fold>",
      "",
      "<Question>",
      "",
      "No id.",
      "",
      "</Question>",
    ].join("\n");
    const qs = parseQuestions(parseBlocks(md));
    expect(qs.map((q) => [q.id, q.duplicate])).toEqual([
      ["O3", true],
      ["O3", true],
      [null, false],
    ]);
    expect(qs[0]!.choices).toEqual(["A", "B"]);
    expect(qs[0]!.to).toEqual([
      { name: "Synne Testdal", ident: "X111111" },
      { name: "Ola Nordmann", ident: null },
    ]);
    expect(qs[1]!.to).toBeNull();
    expect(qs[0]!.body).toBe("**Keep it?**");
  });

  test("the body text is deterministic, ignores reflow and changes when the words do", () => {
    const body = (inner: string) =>
      parseQuestions(parseBlocks(`<Question id="O1">\n\n${inner}\n\n</Question>`))[0]!.body;
    const a = body("**Keep it?**\n\nA: yes.   B:  no.\n\n- one\n- two");
    expect(a).toBe("**Keep it?**\nA: yes. B: no.\n- one\n- two");
    expect(body("**Keep it?**\n\n\nA: yes. B: no.\n\n- one\n- two")).toBe(a);
    expect(body("**Keep it?**\n\nA: yes. B: maybe.\n\n- one\n- two")).not.toBe(a);
  });

  test("a <Question> inside a fence is not a block", () => {
    expect(parseQuestions(parseBlocks("```\n<Question id=\"O1\">\n\nQ\n\n</Question>\n```"))).toEqual([]);
  });
});

describe("a table in a card", () => {
  const CARD = (table: string) =>
    `<Question id="O1" choices="A|B">\n\n**Paint the shed?** Example: the one by the gate.\n\n${table}- **A — Keep it:** why\n- **B — Change it:** why\n\n**Recommendation: A.** why\n\n</Question>`;
  const TABLE = "| What | Before | A | B |\n|---|---|---|---|\n| Door | red | red | **blue** |\n| Roof | | `tar` | tiles |\n\n";
  const LINES = "| What | Before | A | B |\n| Door | red | red | **blue** |\n| Roof |  | `tar` | tiles |\n";
  const TAIL = "- **A — Keep it:** why\n- **B — Change it:** why\n**Recommendation: A.** why";

  // Computed on 69fb4d4d: every saved answer's question_hash is the sha256 of
  // this text, so a changed character marks old answers as given to another wording.
  test("the hashed text is the one stored answers were given to", () => {
    const [q] = parseQuestions(parseBlocks(CARD(TABLE)));
    expect(q!.body).toBe(`**Paint the shed?** Example: the one by the gate.\n${LINES}${TAIL}`);
    expect(q!.hashInput).toBe(`**Paint the shed?** Example: the one by the gate.\n${LINES}${TAIL}\n\nchoices: A|B`);
  });
  test("drawBody is the same text with the table as a renderer reads it, and the body when there is none", () => {
    const [q] = parseQuestions(parseBlocks(CARD(TABLE)));
    expect(q!.drawBody).toBe(`**Paint the shed?** Example: the one by the gate.\n\n${LINES.replace("\n", "\n|---|---|---|---|\n")}\n${TAIL}`);
    const [plain] = parseQuestions(parseBlocks(CARD("")));
    expect(plain!.drawBody).toBe(plain!.body);
  });
});

describe("fix round 1: to= and the hash input", () => {

  const parsed = (inner: string, attrs = 'id="O1"') => parseQuestions(parseBlocks(`<Question ${attrs}>\n\n${inner}\n\n</Question>`))[0]!;

  test("reflowing a paragraph leaves the hashed body unchanged", () => {
    expect(parsed("Keep the block in one\nlanguage on every page?").body).toBe(
      parsed("Keep the block in one language\non every page?").body,
    );
    expect(parsed("- one item that\n  wraps here").body).toBe(parsed("- one item that wraps\n  here").body);
  });

  test("code-block content and indentation are kept verbatim", () => {
    expect(parsed("```ts\n  a\n    b\n```").body).not.toBe(parsed("```ts\na\nb\n```").body);
  });

  test("a heading and a paragraph with the same words differ", () => {
    expect(parsed("# Keep it?").body).not.toBe(parsed("Keep it?").body);
  });

  test("two paragraphs and one paragraph with the same words differ", () => {
    expect(parsed("Keep it?\n\nYes.").body).not.toBe(parsed("Keep it? Yes.").body);
  });

  test("changing the choices changes the hash input", () => {
    expect(parsed("Keep it?", 'id="O1" choices="A|B"').hashInput).not.toBe(parsed("Keep it?", 'id="O1" choices="A|C"').hashInput);
    expect(parsed("Keep it?", 'id="O1" choices="A|B"').hashInput).toBe(parsed("Keep it?", 'id="O1" choices=" A | B "').hashInput);
    expect(parsed("Keep it?", 'id="O1" choices="A|B"').hashInput).toContain(parsed("Keep it?").body);
  });
});

describe("fix round 2: pins", () => {

  const parsed = (inner: string, attrs = 'id="O1"') => parseQuestions(parseBlocks(`<Question ${attrs}>\n\n${inner}\n\n</Question>`))[0]!;

  test("the hash input keeps the body and the choices apart", () => {
    expect(parsed("Keep it?A").hashInput).not.toBe(parsed("Keep it?", 'id="O1" choices="A"').hashInput);
    expect(parsed("Keep it?", 'id="O1" choices="A"').hashInput).toBe("Keep it?\n\nchoices: A");
  });

  // src/web/CLAUDE.md: the hashed body keeps these, so each one changes the hash.
  const kept: [string, string, string][] = [
    ["a blockquote's >", "> Quoted\n> line.", "> Quoted line."],
    ["a thematic break", "A.\n\n---\n\nB.", "A.\n---\nB."],
    ["an ordered list's numbering", "3. a\n4. b", "3. a\n4. b"],
    ["a table's pipes", "| a | b |\n|---|---|\n| c | d |", "| a | b |\n| c | d |"],
    ["a nested paragraph's indent", "- a\n\n  Nested para.", "- a\n  Nested para."],
  ];
  for (const [label, inner, body] of kept) {
    test(`the hashed body keeps ${label}`, () => {
      expect(parsed(inner).body).toBe(body);
    });
  }
});

describe("who a question is for, and whether an author was asked", () => {
  const yv = { name: "Synne Testdal", ident: "X111111" };
  test("to= wins, then questions_to:, then the owner, then nobody", () => {
    expect(resolveQuestionTargets([yv], [{ name: "Ola", ident: null }], "Owner")).toEqual({ to: [yv], source: "block" });
    expect(resolveQuestionTargets(null, [yv], "Owner")).toEqual({ to: [yv], source: "page" });
    expect(resolveQuestionTargets(null, [], "Owner")).toEqual({ to: [{ name: "Owner", ident: null }], source: "owner" });
    expect(resolveQuestionTargets(null, [], null)).toEqual({ to: [], source: "none" });
  });

  test("the ident decides when both sides carry one, else the folded name; nobody named is null", () => {
    expect(isAskedAuthor({ name: "Someone Else", navIdent: "x111111" }, [yv])).toBe(true);
    expect(isAskedAuthor({ name: "Synne Testdal", navIdent: "Z999999" }, [yv])).toBe(false);
    expect(isAskedAuthor({ name: " synne   TESTDAL ", navIdent: null }, [yv])).toBe(true);
    expect(isAskedAuthor({ name: "Ola", navIdent: "Y222222" }, [{ name: "ola", ident: null }])).toBe(true);
    expect(isAskedAuthor({ name: "Ola", navIdent: null }, [])).toBeNull();
  });
});

describe("answer cards fix round 1", () => {
  test("a pasted name with zero-width or soft-hyphen characters still matches", () => {
    const target = [{ name: "Synne Testdal", ident: null }];
    expect(isAskedAuthor({ name: "Synne\u200B Testdal", navIdent: null }, target)).toBe(true);
    expect(isAskedAuthor({ name: "Syn\u00ADne Testdal", navIdent: null }, target)).toBe(true);
    expect(isAskedAuthor({ name: "\uFEFFSynne Testdal\u2060", navIdent: null }, target)).toBe(true);
    // Decomposed and composed spellings of one name are one name.
    expect(isAskedAuthor({ name: "Ola Nordma\u0308nn", navIdent: null }, [{ name: "Ola Nordm\u00E4nn", ident: null }])).toBe(true);
    expect(isAskedAuthor({ name: "Synne Testdahl", navIdent: null }, target)).toBe(false);
  });

  test("the owner is read in the target format: a name and an ident", () => {
    expect(resolveQuestionTargets(null, [], "Rune Lind (X111111)")).toEqual({
      to: [{ name: "Rune Lind", ident: "X111111" }],
      source: "owner",
    });
    expect(resolveQuestionTargets(null, [], "  ")).toEqual({ to: [], source: "none" });
    const md = '<Question id="O1">\n\nQ?\n\n</Question>';
    const html = formatWebHtml(md, { question: { questionsTo: [], language: "en", answerable: true, owner: "Rune Lind (X111111)" } });
    expect(html).toContain('<span class="q-for-label">For</span> Rune Lind</div>');
  });

  test("the card's data-question-to carries names, never an ident", () => {
    const md = '<Question id="O1" to="Kari Nordmann (Y222222)|Ola">\n\nQ?\n\n</Question>';
    const html = formatWebHtml(md, { question: { questionsTo: [], language: "en", answerable: true } });
    expect(html).toContain('data-question-to="Kari Nordmann|Ola"');
    expect(html).not.toContain("Y222222");
  });
});

describe("answer cards fix round 2", () => {
  test("a format character between a letter and its combining mark still matches the composed name", () => {
    // NFC cannot compose e + U+0301 across the zero-width space, so the format
    // characters must be gone before normalizing.
    const target = [{ name: "René Ås", ident: null }];
    expect(isAskedAuthor({ name: "Rene​́ Ås", navIdent: null }, target)).toBe(true);
    expect(isAskedAuthor({ name: "Rene­́ A​̊s", navIdent: null }, target)).toBe(true);
  });
});

describe("answer groups (WIKI_ANSWER_GROUPS)", () => {
  // Synthetic idents: Z99xxxx.
  const groups = new Map([
    ["fag", new Set(["Z990001", "Z990002"])],
    ["utvikler", new Set(["Z990002", "Z990003"])],
  ]);
  const fag = { name: "fag", ident: null };
  const kari = { name: "Nordmann, Kari", navIdent: "Z990001" };

  const cases: [string, { name: string; navIdent: string | null }, { name: string; ident: string | null }[], ReadonlyMap<string, ReadonlySet<string>> | undefined, boolean | null][] = [
    ["a member's ident matches the group", kari, [fag], groups, true],
    ["the ident is compared upper-cased", { name: "x", navIdent: " z990001 " }, [fag], groups, true],
    ["the group name is case-folded", kari, [{ name: " FAG ", ident: null }], groups, true],
    ["a non-member is not asked", { name: "Utvikler, Ola", navIdent: "Z990003" }, [fag], groups, false],
    ["no ident ⇒ no group match", { name: "Kari", navIdent: null }, [fag], groups, false],
    ["an author NAMED like the group is not a member", { name: "fag", navIdent: null }, [fag], groups, false],
    ["an author named like the group with a non-member ident is not asked", { name: "fag", navIdent: "Z990009" }, [fag], groups, false],
    ["no groups configured: fag is a person's name again", { name: "FAG", navIdent: "Z990009" }, [fag], undefined, true],
    ["no groups configured: a member ident does not make the name match", kari, [fag], undefined, false],
    ["a name target beside a group still matches by name", { name: "Ola Nordmann", navIdent: null }, [fag, { name: "ola nordmann", ident: null }], groups, true],
    ["an ident target unchanged by groups", { name: "x", navIdent: "Z990005" }, [{ name: "fag", ident: "Z990005" }], groups, true],
    ["an ident target named like a group is a person, not the group", kari, [{ name: "fag", ident: "Z990005" }], groups, false],
    ["nobody named is still null", kari, [], groups, null],
  ];
  for (const [label, author, targets, g, want] of cases) {
    test(label, () => {
      expect(isAskedAuthor(author, targets, g)).toBe(want);
    });
  }

  test("an author's groups: sorted, from the ident only, never the ident", () => {
    expect(authorGroupsOf("Z990002", groups)).toEqual(["fag", "utvikler"]);
    expect(authorGroupsOf("Z990002", new Map([...groups].reverse()))).toEqual(["fag", "utvikler"]);
    expect(authorGroupsOf(" z990003", groups)).toEqual(["utvikler"]);
    expect(authorGroupsOf("Z990009", groups)).toEqual([]);
    expect(authorGroupsOf(null, groups)).toEqual([]);
    expect(authorGroupsOf("Z990001", new Map())).toEqual([]);
  });

  test("resolveQuestionTargets knows nothing about groups: the source is unchanged", () => {
    expect(resolveQuestionTargets(parseToAttr("fag"), [], "Owner")).toEqual({ to: [fag], source: "block" });
    expect(resolveQuestionTargets(null, [fag], "Owner")).toEqual({ to: [fag], source: "page" });
  });
});
