/**
 * The quiz view's markup (plan muninn-fag-quiz, P1): Øv and Kontroll draw from
 * the GET body, Kontroll only for a viewer in a group, the key only after an
 * answer, and every text escaped.
 */
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { questionKey, quizDisagreement, quizPaneHtml, quizRailLinkHtml, quizWords, type QuizBody, type QuizQuestionView, type QuizUi } from "./wiki-quiz.ts";
import { QUIZ_VERDICT_ERROR_CODES } from "../../../wiki/quiz/verdict-errors.ts";
import { WIKI_READONLY_BLOCKED_SELECTOR, WIKI_READONLY_EGRESS_SELECTOR } from "./wiki-readonly-client.ts";
import { WIKI_READ_SLICE_HIDDEN_SELECTOR } from "./wiki-read-slice.ts";
import { needsAttention, quizKpiMatches, quizOverviewHtml, type QuizOverviewPerson, type QuizOverviewQuestion, type QuizOverviewUi } from "./wiki-quiz-overview.ts";

const q = (id: string, over: Partial<QuizQuestionView> = {}): QuizQuestionView => ({
  file: "harbour.md",
  id,
  topic: "Harbour",
  audience: "fag",
  question: `Question ${id} <b>?`,
  options: [
    { text: "Full fee", right: false },
    { text: "Short-stay fee", right: true, note: "Under six hours." },
  ],
  fagDecides: false,
  explanation: "First.\n\nSecond.",
  confluence: { status: "utdatert", quote: "old text", note: "Older page." },
  sources: [{ kind: "confluence", title: "Tariff", url: "https://example.org/t" }, { kind: "x", title: "Bad", url: "javascript:alert(1)" }],
  codeNote: "fees.kt",
  restsOn: { page: "concepts/Harbour fees.md", quote: "A ferry pays." },
  hash: "abc",
  status: "confirmed",
  ov: true,
  kontroll: false,
  ...over,
});

const ui = (over: Partial<QuizUi> = {}): QuizUi => ({
  lang: "no",
  mode: "ov",
  at: 0,
  picked: {},
  verdicts: {},
  comments: {},
  savedComments: {},
  savedKeys: {},
  saves: {},
  pageHref: (rel) => `/wiki?relPath=${encodeURIComponent(rel)}`,
  ...over,
});

const body = (groups: string[], questions: QuizQuestionView[]): QuizBody => ({ state: "ok", wiki: "w", groups, questions, skipped: 0 });

describe("quizPaneHtml", () => {
  test("Øv for a viewer in no group: no tabs, no status chip, the key hidden until an answer", () => {
    const html = quizPaneHtml({ kind: "body", body: body([], [q("a")]) }, ui());
    expect(html).not.toContain("data-quiz-mode=");
    expect(html).not.toContain("data-quiz-status");
    expect(html).toContain("Question a &lt;b&gt;?");
    expect(html).not.toContain("wiki-quiz-opt right");
    expect(html).not.toContain("Under six hours.");
  });

  test("an Øv answer shows right or wrong, the explanation, Confluence, sources and the page link; a non-http url is no link", () => {
    const first = q("a");
    const html = quizPaneHtml({ kind: "body", body: body([], [first]) }, ui({ picked: { [questionKey(first)]: 0 } }));
    expect(html).toContain("Ikke helt. Riktig svar er B.");
    expect(html).toContain("wiki-quiz-opt right");
    expect(html).toContain("wiki-quiz-opt wrong");
    expect(html).toContain("<p>First.</p><p>Second.</p>");
    expect(html).toContain("Confluence er utdatert.");
    expect(html).toContain('href="https://example.org/t"');
    expect(html).not.toContain("javascript:");
    expect(html).toContain('href="/wiki?relPath=concepts%2FHarbour%20fees.md"');
    expect(html).not.toContain("data-quiz-verdict");
  });

  test("Kontroll for a group member: tabs, status chips, and after an answer the verdict buttons", () => {
    const draft = q("d", { status: "draft", ov: false, kontroll: true });
    const b = body(["fag"], [q("a", { kontroll: true }), draft]);
    const before = quizPaneHtml({ kind: "body", body: b }, ui({ mode: "kontroll", at: 1 }));
    expect(before).toContain('data-quiz-mode="kontroll" aria-pressed="true"');
    expect(before).toContain('data-quiz-status="draft"');
    expect(before).not.toContain("data-quiz-verdict");
    const after = quizPaneHtml({ kind: "body", body: b }, ui({ mode: "kontroll", at: 1, picked: { [questionKey(draft)]: 1 } }));
    expect(after.match(/data-quiz-verdict=/g)?.length).toBe(4);
    expect(after).toContain("Vurderingen lagres når du velger den.");
  });

  test("a fag-decides question in Kontroll asks for a pick and a comment, no verdict", () => {
    const d = q("f", { fagDecides: true, options: [{ text: "One", right: false }, { text: "Two", right: false }], status: "fag-decides", ov: false, kontroll: true });
    const html = quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll", picked: { [questionKey(d)]: 1 } }));
    expect(html).toContain("Fag må avgjøre hva regelen er");
    // P7: one fag pick does not set the key; D9 needs two that agree and none that differs.
    // Fix round 1 batch 2: D9 also says what happens when fag differ: the question goes back to the quiz's owner.
    // Fix round 2: D9 counts when the answers are exported; a pick can change until then.
    expect(html).toContain("Takk. Valget ditt er lagret. Når svarene hentes ut, settes fasiten hvis to fra fag har valgt det samme og ingen fra fag har valgt noe annet. Har fag valgt ulikt da, går spørsmålet til den som eier quizen.");
    expect(html).not.toContain("fagets forslag til fasit");
    // P8b (D17): its one verdict is «usikker», not pressed while a pick is shown.
    expect([...html.matchAll(/data-quiz-verdict="(\w+)" aria-pressed="(\w+)"/g)].map((m) => [m[1], m[2]])).toEqual([["usikker", "false"]]);
    expect(html).toContain("data-quiz-comment");
  });

  test("P8b (D17): a «fag must decide» card in Kontroll shows the explanation, Confluence and sources before the pick", () => {
    const d = q("f", { fagDecides: true, options: [{ text: "One", right: false }, { text: "Two", right: false, note: "Option note." }], status: "fag-decides", ov: false, kontroll: true });
    const html = quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll" }));
    const card = html.slice(html.indexOf("wiki-quiz-card"));
    // The case, in reading order before the options: explanation, Confluence's quote and note, the sources.
    const at = (s: string) => card.indexOf(s);
    expect([at("First."), at("old text"), at("Older page."), at("https://example.org/t"), at("A ferry pays.")].every((n) => n > 0)).toBe(true);
    expect(at("A ferry pays.")).toBeLessThan(at('data-quiz-pick="0"'));
    expect(card).toContain("Option note.");
    // No option pressed, none locked; «usikker» and the comment box offered, nothing claimed saved.
    for (const m of card.matchAll(/<button[^>]*data-quiz-pick="\d"[^>]*>/g)) expect(m[0]).not.toMatch(/disabled|aria-pressed="true"/);
    expect(card).toMatch(/data-quiz-verdict="usikker" aria-pressed="false"/);
    expect(card).toContain("data-quiz-comment");
    expect(card).not.toContain("Takk.");
    expect(card).toContain("Les saken");
    // The lead that promises a key does not show on a question with none.
    expect(card).not.toContain("Fasiten kommer etterpå");
    // Øv is unchanged: the case waits for an answer there.
    const ov = quizPaneHtml({ kind: "body", body: body(["fag"], [{ ...d, ov: true }]) }, ui({ mode: "ov" }));
    expect(ov).not.toContain("First.");
  });

  test("P8b (D17): «usikker» with no pick: pressed, no option pressed, its own status line, the comment savable; a pick shown wins", () => {
    const d = q("f", { fagDecides: true, options: [{ text: "One", right: false }, { text: "Two", right: false }], status: "fag-decides", ov: false, kontroll: true });
    const k = questionKey(d);
    for (const lang of ["no", "en"] as const) {
      const html = quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ lang, mode: "kontroll", verdicts: { [k]: "usikker" }, comments: { [k]: "why" }, saves: { [k]: { state: "saved" } } }));
      expect(html).toMatch(/data-quiz-verdict="usikker" aria-pressed="true"/);
      expect(html).not.toContain('aria-pressed="true"><span class="k">');
      expect(html).toContain(lang === "no" ? "Et usikkert svar teller ikke når fasiten settes" : "An unsure answer does not count when the key is set");
      expect(html).not.toContain(lang === "no" ? "Valget ditt er lagret" : "Your pick is saved");
      expect(html).toContain("data-quiz-save>");
      // The list and the summary say «usikker», never a pick.
      expect(html).toContain(lang === "no" ? "? Usikker" : "? Unsure");
    }
    // Fix round 1 (finding 4): the lead that asks for the case is gone once «usikker» is given.
    for (const [lang, text] of [["no", "Les saken, og velg"], ["en", "Read the case, then pick"]] as const) {
      const lead = (verdicts: Record<string, "usikker">) =>
        quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ lang, mode: "kontroll", verdicts })).includes(text);
      expect([lang, lead({}), lead({ [k]: "usikker" })]).toEqual([lang, true, false]);
    }
    // Fix round 1 (finding 1): outside fag the line says the answer is advice (D12), never that a pick would count.
    for (const [lang, advice, fagOnly] of [
      ["no", "Svaret ditt er et råd til fag", "Et usikkert svar teller ikke når fasiten settes"],
      ["en", "Your answer is advice to fag", "An unsure answer does not count when the key is set"],
    ] as const) {
      const html = quizPaneHtml({ kind: "body", body: body(["utvikler"], [d]) }, ui({ lang, mode: "kontroll", verdicts: { [k]: "usikker" } }));
      const line = /data-quiz-unsure>([^<]*)</.exec(html)?.[1] ?? "";
      expect([line.includes(advice), html.includes(fagOnly)]).toEqual([true, false]);
    }
    const both = quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll", picked: { [k]: 0 }, verdicts: { [k]: "usikker" } }));
    expect(both).toMatch(/data-quiz-verdict="usikker" aria-pressed="false"/);
    expect(both).toContain("Valget ditt er lagret");
    // The summary row: usikker with no pick.
    const sum = quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll", at: 1, verdicts: { [k]: "usikker" } }));
    expect(sum).toMatch(/<td>\? Usikker<\/td>/);
  });

  test("P8b (D13): a saved «usikker» with no pick shows the others; one pressed but not saved does not", () => {
    const others = { counts: [{ verdict: "usikker", option: 1, fag: 1, other: 0 }], comments: [] };
    const d = q("f", { fagDecides: true, options: [{ text: "One", right: false }, { text: "Two", right: false }], status: "fag-decides", ov: false, kontroll: true, others });
    const k = questionKey(d);
    const pressed = ui({ mode: "kontroll", verdicts: { [k]: "usikker" } });
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, pressed)).not.toContain("data-quiz-others");
    const saved = quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, { ...pressed, savedKeys: { [k]: true }, savedAnswers: { [k]: { verdict: "usikker" } } });
    expect(saved).toContain("data-quiz-others");
    // «Usikker» sides with no one: no disagreement against the other's pick.
    expect(saved).not.toContain("data-quiz-dis");
  });

  test("D12: a member outside fag is told a fag-decides pick and a Kontroll verdict are advice, never that they decide the key", () => {
    const d = q("f", { fagDecides: true, options: [{ text: "One", right: false }, { text: "Two", right: false }], status: "fag-decides", ov: false, kontroll: true });
    const picked = { [questionKey(d)]: 1 };
    const cases = [
      ["no", ["utvikler"], "Fag må avgjøre hva regelen er, og svaret ditt er et råd til fag", "Takk. Svaret ditt er et råd til fag", "bare fags vurderinger bekrefter"],
      ["en", ["utvikler"], "Fag must decide the rule; your answer is advice to fag", "Thanks. Your answer is advice to fag", "only fag's verdicts confirm"],
    ] as const;
    for (const [lang, groups, ask, thanks, foot] of cases) {
      // The view escapes `'`; compare against the text as it is rendered.
      const html = quizPaneHtml({ kind: "body", body: body([...groups], [d]) }, ui({ lang, mode: "kontroll", picked })).replaceAll("&#39;", "'");
      expect(html).toContain(ask);
      expect(html).toContain(thanks);
      expect(html).toContain(foot);
      expect(html).not.toContain(lang === "no" ? "avgjør fasiten" : "decides the key");
      expect(html).not.toContain(lang === "no" ? "fagets forslag til fasit" : "fag's proposed key");
    }
    // A fag member (in utvikler too) gets D9's rule, not the advice wording.
    const fag = quizPaneHtml({ kind: "body", body: body(["utvikler", "fag"], [d]) }, ui({ mode: "kontroll", picked }));
    expect(fag).toContain("fasiten settes når to fra fag har valgt det samme");
    expect(fag).not.toContain("et råd til fag");
  });

  test("D12 fix round 2: neither the card nor the Kontroll summary tells a member outside fag that they decided", () => {
    const d = q("f", { fagDecides: true, options: [{ text: "One", right: false }, { text: "Two", right: false }], status: "fag-decides", ov: false, kontroll: true });
    const picked = { [questionKey(d)]: 1 };
    const deciding = [/avgjør fasiten/, /avgjort:/, /fagets forslag til fasit/, /decides the key/, /decided:/, /fag's proposed key/];
    for (const lang of ["no", "en"] as const) {
      for (const at of [0, 1]) {
        const html = quizPaneHtml({ kind: "body", body: body(["utvikler"], [d]) }, ui({ lang, mode: "kontroll", at, picked })).replaceAll("&#39;", "'");
        for (const re of deciding) expect(html).not.toMatch(re);
      }
      const summary = quizPaneHtml({ kind: "body", body: body(["utvikler"], [d]) }, ui({ lang, mode: "kontroll", at: 1, picked }));
      expect(summary).toContain(lang === "no" ? "ditt råd: Two" : "your advice: Two");
    }
    // A fag member's summary names the pick, not a decision (P7: D9 decides).
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll", at: 1, picked }))).toContain("ditt valg: Two");
  });

  test("a comment that starts with a newline is written so the parser, which drops one, keeps it", () => {
    for (const fag of [true, false]) {
      const d = q("f", { fagDecides: fag, kontroll: true });
      const html = quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll", picked: { [questionKey(d)]: 0 }, comments: { [questionKey(d)]: "\nwhy" } }));
      expect(html).toContain(">\n\nwhy</textarea>");
    }
  });

  test("the mode buttons' group and every comment box have an accessible name, in the view's language", () => {
    const a = q("a", { kontroll: true });
    const d = q("f", { fagDecides: true, options: [{ text: "One", right: false }, { text: "Two", right: false }], status: "fag-decides", ov: false, kontroll: true });
    const b = body(["fag"], [a, d]);
    const picked = { [questionKey(a)]: 1, [questionKey(d)]: 0 };
    for (const [lang, group, comment] of [["no", "Quiz-visning", "Kommentar til spørsmål"], ["en", "Quiz view", "Comment on question"]] as const) {
      for (const at of [0, 1]) {
        const html = quizPaneHtml({ kind: "body", body: b }, ui({ lang, mode: "kontroll", at, picked }));
        expect(html).toContain(`<div class="wiki-quiz-tabs" role="group" aria-label="${group}">`);
        const boxes = [...html.matchAll(/<textarea[^>]*>/g)].map((m) => m[0]);
        expect(boxes.length).toBe(1);
        expect(boxes[0]).toContain(`aria-label="${comment} ${at + 1}"`);
      }
    }
  });

  test("states: loading, the bank not there yet, no quiz, failed", () => {
    expect(quizPaneHtml({ kind: "loading" }, ui())).toContain('data-quiz-state="loading"');
    expect(quizPaneHtml({ kind: "body", body: { state: "loading" } }, ui())).toContain('data-quiz-state="bank-loading"');
    expect(quizPaneHtml({ kind: "body", body: { state: "none" } }, ui())).toContain('data-quiz-state="none"');
    expect(quizPaneHtml({ kind: "failed", detail: "x" }, ui())).toContain("data-quiz-retry");
  });

  test("the Øv summary scores and lists the pages to read", () => {
    const a = q("a");
    const html = quizPaneHtml({ kind: "body", body: body([], [a]) }, ui({ at: 1, picked: { [questionKey(a)]: 0 } }));
    expect(html).toContain("0 av 1 riktige");
    expect(html).toContain("Harbour fees");
  });

  test("the «Hviler på» link and the summary's page links carry data-relpath, so the reader navigates in-app", () => {
    const a = q("a");
    const answered = quizPaneHtml({ kind: "body", body: body([], [a]) }, ui({ picked: { [questionKey(a)]: 0 } }));
    expect(answered).toContain('href="/wiki?relPath=concepts%2FHarbour%20fees.md" data-relpath="concepts/Harbour fees.md"');
    const summary = quizPaneHtml({ kind: "body", body: body([], [a]) }, ui({ at: 1, picked: { [questionKey(a)]: 0 } }));
    expect(summary).toContain('href="/wiki?relPath=concepts%2FHarbour%20fees.md" data-relpath="concepts/Harbour fees.md"');
  });

  test("the rests_on quote shows as plain text: markdown and wikilinks flattened, a lone * kept, still escaped", () => {
    const a = q("a", { restsOn: { page: "concepts/Harbour fees.md", quote: "se [t](https://x), `code`, 5 * 2, **bold**, [[A|b]], [[dir/A]] <script>" } });
    const html = quizPaneHtml({ kind: "body", body: body([], [a]) }, ui({ picked: { [questionKey(a)]: 0 } }));
    const quote = html.match(/<blockquote>«([^»]*)»<\/blockquote><\/li>/)?.[1];
    expect(quote).toBe("se t, code, 5 * 2, bold, b, A &lt;script&gt;");
  });

  test("the rests_on quote drops emphasis markers, shows a wikilink as its text, still escaped", () => {
    const a = q("a", { restsOn: { page: "concepts/Harbour fees.md", quote: "den **endelige avgiften** for [[Trygdeavtaler|avtaleland]] <script>x</script>" } });
    const html = quizPaneHtml({ kind: "body", body: body([], [a]) }, ui({ picked: { [questionKey(a)]: 0 } }));
    const quote = html.match(/<blockquote>«([^»]*)»<\/blockquote><\/li>/)?.[1];
    expect(quote).toBe("den endelige avgiften for avtaleland &lt;script&gt;x&lt;/script&gt;");
    expect(html).not.toContain("<script>");
  });
});

test("quizRailLinkHtml marks the open quiz", () => {
  expect(quizRailLinkHtml("/wiki?wiki=w&quiz=1", true, "en")).toContain('aria-current="page"');
  expect(quizRailLinkHtml("/wiki?wiki=w&quiz=1", false, "no")).toContain("Quiz");
});

describe("P2: saved verdicts in Kontroll", () => {
  const member = (over: Partial<QuizQuestionView> = {}) => q("a", { kontroll: true, ov: false, status: "draft", ...over });
  const kontroll = (question: QuizQuestionView, over: Partial<QuizUi> = {}) =>
    quizPaneHtml({ kind: "body", body: body(["fag"], [question]) }, ui({ mode: "kontroll", picked: { [questionKey(question)]: 1 }, ...over }));

  test("the save line: not saved yet, saving (buttons stay enabled), saved, the comment refused, an error", () => {
    const m = member();
    const k = questionKey(m);
    expect(kontroll(m)).toContain('data-quiz-save-state="none"');
    expect(kontroll(m)).toContain("Vurderingen lagres når du velger den.");
    const saving = kontroll(m, { verdicts: { [k]: "feil" }, saves: { [k]: { state: "saving" } } });
    expect(saving).toContain("Lagrer …");
    expect(saving).toMatch(/data-quiz-verdict="feil" aria-pressed="true">/);
    expect(kontroll(m, { verdicts: { [k]: "feil" }, saves: { [k]: { state: "saved" } } })).toContain('class="hint ok" role="status" data-quiz-save-state="saved">Lagret.');
    expect(kontroll(m, { verdicts: { [k]: "feil" }, saves: { [k]: { state: "comment-refused" } } })).toContain("ikke kommentaren");
    expect(kontroll(m, { verdicts: { [k]: "feil" }, saves: { [k]: { state: "error", message: "<boom>" } } })).toContain("&lt;boom&gt;");
  });

  test("«Save the comment» shows once a verdict is given and the comment differs from the saved one", () => {
    const m = member();
    const k = questionKey(m);
    expect(kontroll(m, { comments: { [k]: "x" } })).not.toContain("data-quiz-save>");
    expect(kontroll(m, { verdicts: { [k]: "bred" }, comments: { [k]: "x" }, savedComments: { [k]: "x" }, saves: { [k]: { state: "saved" } } })).not.toContain("data-quiz-save>");
    expect(kontroll(m, { verdicts: { [k]: "bred" }, comments: { [k]: "y" }, savedComments: { [k]: "x" }, saves: { [k]: { state: "saved" } } })).toContain("data-quiz-save>");
    // A «fag must decide» question: the pick is what makes the comment savable.
    const d = member({ fagDecides: true, options: [{ text: "A", right: false }, { text: "B", right: false }] });
    expect(kontroll(d, { comments: { [questionKey(d)]: "why" } })).toContain("data-quiz-save>");
  });

  test("batch 2: a «fag must decide» question's options stay enabled after a pick in Kontroll, the pick pressed; Øv still locks an answer", () => {
    const d = member({ fagDecides: true, options: [{ text: "A", right: false }, { text: "B", right: false }] });
    const opts = [...kontroll(d).matchAll(/<button[^>]*data-quiz-pick="(\d)"[^>]*>/g)].map((m) => m[0]);
    expect(opts.length).toBe(2);
    for (const o of opts) expect(o).not.toContain("disabled");
    expect(opts[1]).toContain('aria-pressed="true"');
    expect(opts[0]).toContain('aria-pressed="false"');
    const ov = quizPaneHtml({ kind: "body", body: body([], [q("o")]) }, ui({ picked: { [questionKey(q("o"))]: 1 } }));
    for (const m of ov.matchAll(/<button[^>]*data-quiz-pick="\d"[^>]*>/g)) expect(m[0]).toContain("disabled");
  });

  test("K7 is Kontroll's only: in Øv (Kontroll offered or not) a «fag must decide» card shows no comment box or save line for unsaved Kontroll text, and locks a pick", () => {
    const d = q("d", { fagDecides: true, ov: true, kontroll: true, options: [{ text: "A", right: false }, { text: "B", right: false }] });
    const k = questionKey(d);
    // A refused first pick in Kontroll left text in the box and a save line; the viewer switched to Øv.
    const left = { comments: { [k]: "unsaved kontroll text" }, savedComments: {}, saves: { [k]: { state: "comment-refused" as const } } };
    // The same state in Kontroll shows the box: the Øv assertions below are not vacuous.
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll", ...left }))).toContain("unsaved kontroll text");
    for (const groups of [["fag"], []]) {
      const html = quizPaneHtml({ kind: "body", body: body(groups, [d]) }, ui({ mode: "ov", ...left }));
      expect([groups, html.includes("data-quiz-comment"), html.includes("unsaved kontroll text"), html.includes("data-quiz-save-state")]).toEqual([groups, false, false, false]);
      const picked = quizPaneHtml({ kind: "body", body: body(groups, [d]) }, ui({ mode: "ov", ...left, picked: { [k]: 1 } }));
      expect([groups, picked.includes("data-quiz-comment"), picked.includes("aria-pressed=\"true\"><span class=\"k\">")]).toEqual([groups, false, false]);
      for (const m of picked.matchAll(/<button[^>]*data-quiz-pick="\d"[^>]*>/g)) expect(m[0]).toContain("disabled");
    }
  });

  test("batch 2: the save line for a comment the scanner refused, and for another tab's newer save", () => {
    const m = member();
    const k = questionKey(m);
    expect(kontroll(m, { verdicts: { [k]: "feil" }, saves: { [k]: { state: "comment-scanner-refused" } } })).toContain(
      "Kommentaren ble avvist av innholdssjekken; vurderingen er lagret uten den.",
    );
    expect(kontroll(m, { lang: "en", verdicts: { [k]: "feil" }, saves: { [k]: { state: "stale" } } })).toContain("changed in another tab");
    expect(kontroll(m, { verdicts: { [k]: "feil" }, saves: { [k]: { state: "stale" } } })).toContain("endret i en annen fane");
  });

  test("a verdict on an earlier version only says so", () => {
    expect(kontroll(member({ mineEarlier: true }))).toContain("tidligere versjon");
    expect(kontroll(member({ mineEarlier: true, mine: { verdict: "stemmer", option: null, comment: "", savedAt: 0, revision: 1 } }))).not.toContain("tidligere versjon");
  });

  test("D10: «ikke omtalt» reads as Confluence saying nothing, in both languages", () => {
    const m = member({ confluence: { status: "ikke omtalt" } });
    expect(kontroll(m)).toContain("Confluence sier ikke noe om dette.");
    expect(kontroll(m, { lang: "en" })).toContain("Confluence says nothing about this.");
  });

  test("the verdict controls are in no read-only or read-slice list: the pod's fag wiki is a read-only root under the read slice, which hides those lists", () => {
    for (const list of [WIKI_READONLY_BLOCKED_SELECTOR, WIKI_READONLY_EGRESS_SELECTOR, WIKI_READ_SLICE_HIDDEN_SELECTOR]) {
      const hits = list.split(",").map((x) => x.trim()).filter((x) => /quiz|wikiQuizPage/i.test(x));
      expect(hits).toEqual([]);
    }
  });
});

describe("fix round 1 batch 5", () => {
  test("every error code the verdict POST answers has a Norwegian and an English text", () => {
    expect(QUIZ_VERDICT_ERROR_CODES.length).toBeGreaterThan(0);
    for (const code of QUIZ_VERDICT_ERROR_CODES) {
      const no = quizWords("no").saveErrors[code];
      const en = quizWords("en").saveErrors[code];
      expect([code, typeof no, typeof en]).toEqual([code, "string", "string"]);
      expect([code, no.trim() !== "", en.trim() !== "", no !== en]).toEqual([code, true, true, true]);
    }
  });

  test("the Kontroll summary lists the saved comment, not the draft in the box", () => {
    const m = q("a", { kontroll: true, ov: false, status: "draft" });
    const k = questionKey(m);
    const html = quizPaneHtml(
      { kind: "body", body: body(["fag"], [m]) },
      ui({ mode: "kontroll", at: 1, picked: { [k]: 1 }, verdicts: { [k]: "bred" }, comments: { [k]: "typed, not saved" }, savedComments: { [k]: "the saved one" } }),
    );
    expect(html).toContain('data-quiz-summary="kontroll"');
    expect(html).not.toContain("typed, not saved");
    expect(html).toContain("the saved one");
  });
});

describe("D13: what the others said", () => {
  const others: NonNullable<QuizQuestionView["others"]> = {
    counts: [
      { verdict: "stemmer", option: null, fag: 2, other: 1 },
      { verdict: "feil", option: null, fag: 0, other: 1 },
    ],
    comments: [
      { name: "Kari <script>alert(1)</script> & Co", groups: ["fag"], verdict: "stemmer", option: null, comment: "Holds <script>x()</script> & then some", savedAt: 2 },
      { name: "Ola Test", groups: [], verdict: "feil", option: null, comment: "Left the team", savedAt: 1 },
    ],
  };
  const m = q("a", { kontroll: true, ov: false, status: "draft", others });
  const k = questionKey(m);

  test("after the viewer has answered: counts split fag and other, comments with name, group and verdict, in both languages", () => {
    const cases = [
      ["no", "Det de andre sa", "✓ Fasiten stemmer: 2 fag · 1 andre", "✗ Fasiten er feil: 1 andre", "Bare fags vurderinger bekrefter eller stopper spørsmålet", "ingen gruppe"],
      ["en", "What the others said", "✓ The key holds: 2 fag · 1 other", "✗ The key is wrong: 1 other", "Only fag's verdicts confirm or block the question", "no group"],
    ] as const;
    for (const [lang, head, stemmer, feil, note, noGroup] of cases) {
      const html = quizPaneHtml({ kind: "body", body: body(["fag"], [m]) }, ui({ lang, mode: "kontroll", picked: { [k]: 1 }, savedKeys: { [k]: true } })).replaceAll("&#39;", "'");
      expect(html).toContain(head);
      expect(html).toContain(stemmer);
      expect(html).toContain(feil);
      expect(html).toContain(note);
      expect(html).toContain(noGroup);
      expect(html).toContain("Ola Test");
      expect(html).toContain("Left the team");
      // After the verdict buttons: the block does not lead the answer.
      expect(html.indexOf("data-quiz-others")).toBeGreaterThan(html.indexOf("data-quiz-verdict="));
    }
  });

  test("fix round 1: an answer or a pressed verdict without a saved verdict shows no block; a saved one does", () => {
    const pressed = ui({ mode: "kontroll", picked: { [k]: 1 }, verdicts: { [k]: "stemmer" } });
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [m]) }, pressed)).not.toContain("data-quiz-others");
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [m]) }, { ...pressed, savedKeys: { [k]: true } })).toContain("data-quiz-others");
    // A «fag must decide» pick not yet saved: the others' picks stay hidden while it can still change.
    const d = q("f", { fagDecides: true, options: [{ text: "One", right: false }, { text: "Two", right: false }], status: "fag-decides", ov: false, kontroll: true, others });
    const dk = questionKey(d);
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll", picked: { [dk]: 1 } }))).not.toContain("data-quiz-others");
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll", picked: { [dk]: 1 }, savedKeys: { [dk]: true } }))).toContain("data-quiz-others");
  });

  test("names and comments are escaped", () => {
    const html = quizPaneHtml({ kind: "body", body: body(["fag"], [m]) }, ui({ mode: "kontroll", picked: { [k]: 1 }, savedKeys: { [k]: true } }));
    expect(html).not.toContain("<script>");
    expect(html).toContain("Kari &lt;script&gt;alert(1)&lt;/script&gt; &amp; Co");
    expect(html).toContain("Holds &lt;script&gt;x()&lt;/script&gt; &amp; then some");
    expect(html).toContain("(fag)");
  });

  test("not before the viewer answers, never in Øv, nothing when absent", () => {
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [m]) }, ui({ mode: "kontroll" }))).not.toContain("data-quiz-others");
    const ovQ = q("o", { kontroll: true, ov: true, others });
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [ovQ]) }, ui({ mode: "ov", picked: { [questionKey(ovQ)]: 1 }, savedKeys: { [questionKey(ovQ)]: true } }))).not.toContain("data-quiz-others");
    const bare = q("b", { kontroll: true, ov: false, status: "draft" });
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [bare]) }, ui({ mode: "kontroll", picked: { [questionKey(bare)]: 1 }, savedKeys: { [questionKey(bare)]: true } }))).not.toContain("data-quiz-others");
  });

  test("a row with an empty comment is counted but gets no comment line and no empty quote", () => {
    const silent = q("s", {
      kontroll: true, ov: false, status: "draft",
      others: { counts: [{ verdict: "bred", option: null, fag: 1, other: 0 }],
        comments: [{ name: "Kari Test", groups: ["fag"], verdict: "bred", option: null, comment: " ", savedAt: 1 }] },
    });
    const html = quizPaneHtml({ kind: "body", body: body(["fag"], [silent]) }, ui({ mode: "kontroll", picked: { [questionKey(silent)]: 1 }, savedKeys: { [questionKey(silent)]: true } }));
    expect(html).toContain("≈ Stemmer bare for noen saker: 1 fag");
    expect(html).not.toContain("wiki-quiz-others-c");
    expect(html).not.toContain("«»");
  });

  test("a «fag must decide» question counts and lists by picked option", () => {
    const d = q("f", {
      fagDecides: true, options: [{ text: "One", right: false }, { text: "Two", right: false }], status: "fag-decides", ov: false, kontroll: true,
      others: {
        counts: [{ verdict: "usikker", option: 0, fag: 1, other: 0 }, { verdict: "usikker", option: 1, fag: 0, other: 2 }],
        comments: [{ name: "Kari Test", groups: ["fag", "utvikler"], verdict: "usikker", option: 0, comment: "Per the circular", savedAt: 1 }],
      },
    });
    for (const [lang, other] of [["no", "2 andre"], ["en", "2 others"]] as const) {
      const html = quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ lang, mode: "kontroll", picked: { [questionKey(d)]: 1 }, savedKeys: { [questionKey(d)]: true } }));
      expect(html).toContain("A. One: 1 fag");
      expect(html).toContain(`B. Two: ${other}`);
      expect(html).toContain("(fag, utvikler)");
      // A pick is never labelled «usikker» in the others' block (P8b: the card's own button is).
      expect(html.slice(html.indexOf("data-quiz-others"))).not.toContain(lang === "no" ? "? Usikker" : "? Unsure");
    }
  });
});

describe("D14: Kontroll grouped, drafts in Øv", () => {
  // Kontroll for a member: every question, in groups. Topics and statuses are synthetic.
  const k = (id: string, over: Partial<QuizQuestionView> = {}) => q(id, { kontroll: true, ov: false, status: "draft", question: `Q ${id}`, ...over });
  const decide = (id: string, over: Partial<QuizQuestionView> = {}) => k(id, { fagDecides: true, status: "fag-decides", ...over });
  const bank = () => [
    k("a", { topic: "Ferries", confluence: { status: "stemmer" } }),
    decide("d", { topic: "Ferries" }),
    k("b", { topic: "Cargo", confluence: { status: "ikke omtalt" } }),
    k("c", { topic: "Ferries", confluence: { status: "utdatert" } }),
    k("e", { topic: "Cargo", confluence: { status: "uenig med koden" } }),
  ];
  const render = (over: Partial<QuizUi> = {}, questions = bank(), groups = ["fag"]) => quizPaneHtml({ kind: "body", body: body(groups, questions) }, ui({ mode: "kontroll", ...over }));
  /** The groups in order: key, count, open. */
  const groupsOf = (html: string) =>
    [...html.matchAll(/<details class="wiki-quiz-group"([^>]*)><summary data-quiz-group="([^"]*)"[^>]*>[\s\S]*?<span class="gcount">([^<]*)<\/span>/g)].map((m) => [m[2], m[3], m[1]!.includes(" open")]);
  /** The list's questions in order, with their go index. */
  const itemsOf = (html: string) => [...html.matchAll(/data-quiz-go="(\d+)"[^>]*><span class="t">([^<]*)<\/span>/g)].map((m) => `${m[1]}:${m[2]}`);
  const cardTitle = (html: string) => html.match(/<div class="wiki-quiz-card"[\s\S]*?<h2>([^<]*)<\/h2>/)?.[1];

  test("Tema (default): «Fag må avgjøre» first, then one group per topic in bank order, fagDecides out of the topic groups", () => {
    const html = render();
    expect(groupsOf(html)).toEqual([
      ["fag", "0/1", true],
      ["topic:Ferries", "0/2", false],
      ["topic:Cargo", "0/2", false],
    ]);
    expect(itemsOf(html)).toEqual(["0:Q d", "1:Q a", "2:Q c", "3:Q b", "4:Q e"]);
    expect(html).toContain("Fag må avgjøre");
    expect(html).toContain('<select data-quiz-group-by aria-label="Grupper etter">');
    expect(html).toMatch(/<option value="tema" selected>Tema<\/option><option value="behov">Hva som trengs<\/option>/);
  });

  test("the count is the «vurdert av deg» definition, per group; the current question's group is the only one open", () => {
    const qs = bank();
    const html = render({ at: 3, verdicts: { [questionKey(qs[0]!)]: "stemmer" }, picked: { [questionKey(qs[1]!)]: 0 } });
    expect(groupsOf(html)).toEqual([
      ["fag", "1/1", false],
      ["topic:Ferries", "1/2", false],
      ["topic:Cargo", "0/2", true],
    ]);
    expect(html).toContain("2 av 5 vurdert av deg");
    expect(html).toContain('style="width:50%"');
    // «k av N» follows the grouped order: index 3 is b.
    expect(cardTitle(html)).toBe("Q b");
    expect(html).toContain('<span class="pos">4 av 5</span>');
  });

  test("a group the viewer opened or closed stays so; the summary opens none by default", () => {
    expect(groupsOf(render({ groupOpen: { "topic:Cargo": true, fag: false } })).map((g) => g[2])).toEqual([false, false, true]);
    expect(groupsOf(render({ at: 5 })).map((g) => g[2])).toEqual([false, false, false]);
  });

  test("Hva som trengs: «Fag må avgjøre», then utdatert, uenig med koden, ikke omtalt, stemmer, each with its why; items show their topic", () => {
    const html = render({ groupBy: "behov" });
    expect(groupsOf(html).map((g) => g[0])).toEqual(["fag", "need:utdatert", "need:uenig med koden", "need:ikke omtalt", "need:stemmer"]);
    expect(itemsOf(html)).toEqual(["0:Q d", "1:Q c", "2:Q e", "3:Q b", "4:Q a"]);
    expect(html).toMatch(/<option value="tema">Tema<\/option><option value="behov" selected>Hva som trengs<\/option>/);
    expect(html).toContain("Wikien sier noe annet enn Confluence. Stemmer wikien?");
    expect(html).toContain("Bare wikien har dette. Ingen annen kilde å støtte seg på.");
    expect(html).toContain("Wikien og Confluence er enige. Raskest å sjekke.");
    expect(html).toContain('<span class="topic">Cargo</span>');
    expect(render()).not.toContain('<span class="topic">');
  });

  test("empty groups are not shown: no «Fag må avgjøre» without such a question, and only the statuses present", () => {
    const qs = [k("a", { confluence: { status: "stemmer" } }), k("c", { confluence: { status: "utdatert" } })];
    expect(groupsOf(render({ groupBy: "behov" }, qs)).map((g) => g[0])).toEqual(["need:utdatert", "need:stemmer"]);
    expect(groupsOf(render({}, qs)).map((g) => g[0])).toEqual(["topic:Harbour"]);
  });

  test("a confluence status the view does not know gets a group of its own, last, so no question drops out", () => {
    const qs = [k("x", { confluence: { status: "agrees" } }), k("a", { confluence: { status: "stemmer" } })];
    expect(groupsOf(render({ groupBy: "behov" }, qs)).map((g) => g[0])).toEqual(["need:stemmer", "need:agrees"]);
  });

  test("English: the select, the group names and whys", () => {
    const html = render({ lang: "en", groupBy: "behov" });
    expect(html).toContain('aria-label="Group by"');
    expect(html).toContain(">What it needs</option>");
    expect(html).toContain("Fag must decide");
    expect(html).toContain("Confluence is outdated");
  });

  test("the fag group's why is advice for a member outside fag (D12)", () => {
    expect(render()).toContain("Ingen fasit ennå. Valget ditt teller når fag avgjør regelen.");
    const advice = render({}, bank(), ["utvikler"]);
    expect(advice).toContain("Ingen fasit ennå. Svaret ditt er et råd til fag.");
    expect(advice).not.toContain("Valget ditt teller når fag avgjør regelen.");
  });

  // Øv: a member also gets the drafts with a key.
  const ovBank = () => [
    q("conf", { kontroll: true, question: "Q conf" }),
    k("draft"),
    k("stale", { status: "stale" }),
    decide("dec"),
    k("obj", { status: "objection" }),
    k("moved", { status: "page-changed" }),
  ];
  const ov = (over: Partial<QuizUi> = {}, questions = ovBank(), groups = ["fag"]) => quizPaneHtml({ kind: "body", body: body(groups, questions) }, ui({ mode: "ov", ...over }));

  test("Øv for a member: confirmed plus draft and stale, never fag-decides, objection or page-changed; the toggle is on", () => {
    const html = ov();
    expect(itemsOf(html)).toEqual(["0:Q conf", "1:Q draft", "2:Q stale"]);
    expect(html).toMatch(/<input type="checkbox" data-quiz-drafts checked> Ta med utkast \(2\)/);
    expect(html).toContain('data-quiz-mode="ov" aria-pressed="true">Øv <span class="wiki-quiz-chip info" data-quiz-drafts-marker>utkast</span>');
    // Not grouped: Øv keeps its flat list.
    expect(html).not.toContain("data-quiz-group-by");
  });

  test("a draft card in Øv says so; a confirmed card does not", () => {
    expect(ov({ at: 0 })).not.toContain("data-quiz-draft-note");
    for (const at of [1, 2]) expect(ov({ at })).toContain('data-quiz-draft-note>Utkast. Fag har ikke sjekket fasiten ennå, så den kan endre seg.');
    expect(ov({ lang: "en", at: 1 })).toContain("Draft. Fag has not checked the key yet, so it may change.");
  });

  test("the toggle off: Øv is the confirmed set, no marker, the toggle unchecked; with nothing confirmed, today's empty text", () => {
    const off = ov({ drafts: false });
    expect(itemsOf(off)).toEqual(["0:Q conf"]);
    expect(off).not.toContain("data-quiz-drafts-marker");
    expect(off).toMatch(/<input type="checkbox" data-quiz-drafts> Ta med utkast \(2\)/);
    const none = ov({ drafts: false }, ovBank().slice(1));
    expect(none).toContain('data-quiz-state="empty">Fag har ikke bekreftet noen spørsmål ennå.');
    // The toggle stays, so the drafts can be turned back on.
    expect(none).toContain("data-quiz-drafts");
  });

  test("the Øv summary says when drafts were in the round", () => {
    const qs = ovBank();
    const withDrafts = ov({ at: 3, picked: { [questionKey(qs[1]!)]: 1 } });
    expect(withDrafts).toContain("data-quiz-summary-drafts");
    expect(withDrafts).toContain("2 av spørsmålene i runden var utkast");
    expect(ov({ at: 1, drafts: false })).not.toContain("data-quiz-summary-drafts");
  });

  test("D6: a viewer in no group sees Øv exactly as before: the confirmed set, no toggle, no marker, no draft note", () => {
    const html = ov({}, ovBank(), []);
    expect(itemsOf(html)).toEqual(["0:Q conf"]);
    expect(html).not.toContain("data-quiz-drafts");
    expect(html).not.toContain("data-quiz-draft-note");
    expect(html).not.toContain("utkast");
    // Byte-identical whatever the toggle says: the preference does not reach this viewer.
    expect(ov({ drafts: false }, ovBank(), [])).toBe(html);
    expect(ov({}, [], [])).toContain('data-quiz-state="empty">Fag har ikke bekreftet noen spørsmål ennå.');
    expect(ov({}, [], [])).not.toContain("data-quiz-drafts");
  });
});

describe("P7: coming back to Kontroll", () => {
  const k = (x: QuizQuestionView) => questionKey(x);
  const kq = (id: string, over: Partial<QuizQuestionView> = {}) => q(id, { kontroll: true, ov: false, status: "draft", ...over });
  const render = (qs: QuizQuestionView[], over: Partial<QuizUi> = {}, groups = ["fag"]) =>
    quizPaneHtml({ kind: "body", body: body(groups, qs) }, ui({ mode: "kontroll", ...over }));
  const card = (html: string) => html.slice(html.indexOf('<main>'));

  test("a stored verdict opens the key without a pick in this browser: options locked, the key marked, no right/wrong line", () => {
    const a = kq("a");
    const html = card(render([a], { verdicts: { [k(a)]: "stemmer" }, savedKeys: { [k(a)]: true } }));
    expect(html).toContain("data-quiz-judged");
    expect(html).toContain("Du har vurdert dette spørsmålet.");
    expect(html).toContain("lagres bare i nettleseren du brukte da");
    expect(html).toContain('class="wiki-quiz-opt right" data-quiz-pick="1" disabled');
    expect(html).not.toContain("wiki-quiz-opt wrong");
    expect(html).not.toContain("Ikke helt");
    expect(html).toContain('data-quiz-verdict="stemmer" aria-pressed="true"');
    // Not stored yet: the card still asks for an answer first.
    expect(card(render([a], { verdicts: { [k(a)]: "stemmer" } }))).not.toContain("data-quiz-verdict=");
  });

  test("the browser's pick is marked «ditt svar»; a wrong pick then «stemmer» gets the mirror note, nothing else does", () => {
    const a = kq("a");
    const wrong = card(render([a], { picked: { [k(a)]: 0 }, verdicts: { [k(a)]: "stemmer" }, savedKeys: { [k(a)]: true } }));
    expect(wrong).toMatch(/data-quiz-pick="0"[^>]*>.*?ditt svar/);
    expect(wrong).toContain("data-quiz-mirror");
    expect(wrong).toContain("Du valgte A før du så fasiten (B)");
    expect(card(render([a], { picked: { [k(a)]: 1 }, verdicts: { [k(a)]: "stemmer" }, savedKeys: { [k(a)]: true } }))).not.toContain("data-quiz-mirror");
    expect(card(render([a], { picked: { [k(a)]: 0 }, verdicts: { [k(a)]: "feil" }, savedKeys: { [k(a)]: true } }))).not.toContain("data-quiz-mirror");
    expect(card(render([a], { picked: { [k(a)]: 0 }, verdicts: { [k(a)]: "stemmer" } }))).not.toContain("data-quiz-mirror");
    // Øv never says «ditt svar».
    expect(quizPaneHtml({ kind: "body", body: body([], [q("o")]) }, ui({ picked: { [k(q("o"))]: 0 } }))).not.toContain("ditt svar");
  });

  test("quizDisagreement: fag against fag, the viewer counted in; advice when only others differ; «usikker» sides with no one", () => {
    const c = (verdict: string, fag: number, other: number, option: number | null = null) => ({ verdict, option, fag, other });
    const withCounts = (...counts: ReturnType<typeof c>[]) => kq("a", { others: { counts, comments: [] } });
    expect(quizDisagreement(withCounts(c("stemmer", 1, 0)), { verdict: "feil" }, true)).toBe("fag");
    expect(quizDisagreement(withCounts(c("stemmer", 1, 0)), { verdict: "bred" }, false)).toBe("advice");
    expect(quizDisagreement(withCounts(c("feil", 0, 2)), { verdict: "stemmer" }, true)).toBe("advice");
    expect(quizDisagreement(withCounts(c("stemmer", 1, 0), c("feil", 1, 0)), null, false)).toBe("fag");
    expect(quizDisagreement(withCounts(c("usikker", 2, 0)), { verdict: "stemmer" }, true)).toBeNull();
    expect(quizDisagreement(withCounts(c("stemmer", 2, 1)), { verdict: "stemmer" }, true)).toBeNull();
    const d = kq("d", { fagDecides: true, others: { counts: [c("usikker", 1, 0, 0)], comments: [] } });
    expect(quizDisagreement(d, { option: 1 }, true)).toBe("fag");
    expect(quizDisagreement(d, { option: 0 }, true)).toBeNull();
    expect(quizDisagreement(d, { option: 1 }, false)).toBe("advice");
  });

  test("list tags: «N har vurdert» before the viewer's own verdict (D16), never what they said; after it, disagreement and new comments", () => {
    const others = {
      counts: [{ verdict: "feil", option: null, fag: 1, other: 1 }],
      comments: [
        { name: "Kari", groups: ["fag"], verdict: "feil", option: null, comment: "old", savedAt: 100 },
        { name: "Ola", groups: [], verdict: "feil", option: null, comment: "new", savedAt: 300 },
      ],
    };
    const a = kq("a", { others });
    const before = render([a], { since: 200 });
    expect(before).toContain('data-quiz-tag="count">2 har vurdert');
    expect(before).not.toContain('data-quiz-tag="dis"');
    expect(before).not.toContain('data-quiz-tag="new"');
    const after = render([a], { since: 200, verdicts: { [k(a)]: "stemmer" }, savedKeys: { [k(a)]: true } });
    expect(after).toContain('data-quiz-tag="dis">uenighet i fag');
    expect(after).toContain('data-quiz-tag="new">1 ny kommentar');
    expect(after).not.toContain('data-quiz-tag="count"');
    // A first visit (no `since`) has nothing new.
    expect(render([a], { since: null, verdicts: { [k(a)]: "stemmer" }, savedKeys: { [k(a)]: true } })).not.toContain('data-quiz-tag="new"');
    // The callout under the question says who counts.
    expect(card(after)).toContain('data-quiz-dis="fag"');
  });

  test("filters narrow the list, not the walk: «Ikke vurdert» hides a judged row, an empty filter says so, counts on every button", () => {
    const a = kq("a");
    const b = kq("b", { mineEarlier: true });
    const saved = { verdicts: { [k(a)]: "stemmer" as const }, savedKeys: { [k(a)]: true } };
    const todo = render([a, b], { ...saved, filter: "todo" });
    expect(todo).not.toContain('data-quiz-go="0"');
    expect(todo).toContain('data-quiz-go="1"');
    expect(todo).toContain('data-quiz-filter="todo" aria-pressed="true">Ikke vurdert <span class="n">1</span>');
    expect(todo).toContain('data-quiz-filter="chg" aria-pressed="false">Endret <span class="n">1</span>');
    expect(todo).toContain('data-quiz-tag="chg">endret siden du vurderte');
    expect(render([a, b], { ...saved, filter: "dis" })).toContain("data-quiz-filter-empty");
    // The card on screen stays, and «Neste» still walks to question 2.
    expect(render([a, b], { ...saved, filter: "dis" })).toContain('data-quiz-step="1">Neste');
  });

  test("fix round 1: under a filter every group with a match opens, not only the one holding the question on screen", () => {
    const a = kq("a", { topic: "Alpha" });
    const b = kq("b", { topic: "Beta", mineEarlier: true });
    const html = render([a, b], { filter: "chg" });
    expect(html).toContain('<details class="wiki-quiz-group" open><summary data-quiz-group="topic:Beta">');
    // Without a filter the rule is D14's: only the current question's group.
    expect(render([a, b])).toContain('<details class="wiki-quiz-group"><summary data-quiz-group="topic:Beta">');
  });

  test("fix round 1 batch 2: fag picking differently is not a wait for agreement: the callout says the question goes back to the quiz's owner (D9)", () => {
    const d = kq("d", { fagDecides: true, options: [{ text: "One", right: false }, { text: "Two", right: false }], status: "fag-decides", others: { counts: [{ verdict: "usikker", option: 0, fag: 1, other: 0 }], comments: [] } });
    const html = render([d], { picked: { [k(d)]: 1 }, savedKeys: { [k(d)]: true } });
    expect(html).toContain('data-quiz-dis="fag"');
    expect(html).toContain("Fag har valgt ulikt. Står det slik når svarene hentes ut, går spørsmålet til den som eier quizen. Overbeviser en begrunnelse deg, kan du endre valget ditt.");
    expect(html).not.toContain("Fasiten skrives først");
    expect(html).not.toContain("settes ingen fasit");
    // English, pinned too (fix round 2).
    const en = render([d], { lang: "en", picked: { [k(d)]: 1 }, savedKeys: { [k(d)]: true } }).replaceAll("&#39;", "'");
    expect(en).toContain("Fag picked differently. If it stays so when the answers are exported, the question goes to the quiz's owner. If a reason convinces you, you can change your pick.");
    expect(en).toContain("Thanks. Your pick is saved. When the answers are exported, the key is set if two from fag picked the same and no one from fag picked otherwise. If fag picked differently then, the question goes to the quiz's owner.");
  });

  test("fix round 1: the English welcome line says «1 question has new comments», not «1 questions have»", () => {
    const others = { counts: [{ verdict: "stemmer", option: null, fag: 1, other: 0 }], comments: [{ name: "Kari", groups: ["fag"], verdict: "stemmer", option: null, comment: "x", savedAt: 300 }] };
    const a = kq("a", { others, mine: { verdict: "stemmer", option: null, comment: "", savedAt: 1, revision: 1 } });
    const html = render([a, kq("b")], { lang: "en", since: 200, verdicts: { [k(a)]: "stemmer" }, savedKeys: { [k(a)]: true } });
    expect(html).toContain("1 question has new comments since last time");
  });

  test("D13 for filters and the welcome line: before the viewer's own verdict, «Uenighet» and «Nytt siden sist» count nothing", () => {
    const others = { counts: [{ verdict: "feil", option: null, fag: 1, other: 0 }, { verdict: "stemmer", option: null, fag: 1, other: 0 }], comments: [{ name: "Kari", groups: ["fag"], verdict: "feil", option: null, comment: "new", savedAt: 300 }] };
    const a = kq("a", { others });
    const html = render([a, kq("b", { mine: { verdict: "stemmer", option: null, comment: "", savedAt: 1, revision: 1 } })], { since: 200 });
    expect(html).toContain('data-quiz-filter="dis" aria-pressed="false">Uenighet <span class="n">0</span>');
    expect(html).toContain('data-quiz-filter="new" aria-pressed="false">Nytt siden sist <span class="n">0</span>');
    expect(html).not.toContain("har uenighet");
    expect(html).not.toContain("nye kommentarer siden sist");
  });

  test("the welcome line: only for a viewer back with rows from an earlier visit; links to changed questions and a jump to the next unjudged", () => {
    const a = kq("a", { mine: { verdict: "stemmer", option: null, comment: "", savedAt: 1, revision: 1 } });
    const b = kq("b", { mineEarlier: true });
    const html = render([a, b], { verdicts: { [k(a)]: "stemmer" }, savedKeys: { [k(a)]: true } });
    expect(html).toContain("Velkommen tilbake. Du har vurdert 1 av 2.");
    expect(html).toContain('data-quiz-welcome-filter="chg">1 spørsmål er endret siden du vurderte det');
    expect(html).toContain("data-quiz-next-todo");
    // A first visit with a verdict just saved in this tab: no welcome.
    const fresh = kq("a");
    expect(render([fresh], { verdicts: { [k(fresh)]: "stemmer" }, savedKeys: { [k(fresh)]: true } })).not.toContain("data-quiz-welcome");
    // Never in Øv.
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [{ ...a, ov: true }]) }, ui({ mode: "ov" }))).not.toContain("data-quiz-welcome");
  });
});

describe("P7 class check: what a viewer is told their answer does, per group and language", () => {
  // Every text that tells the viewer what their answer does, for a fag member and for a member
  // outside fag (whose answers are advice, D12). A fag viewer may be told to change their answer
  // when fag disagree; a viewer outside fag never is, and is told their answer is advice.
  const counts = (fd: boolean) =>
    fd
      ? [{ verdict: "usikker", option: 0, fag: 1, other: 0 }, { verdict: "usikker", option: 1, fag: 1, other: 0 }]
      : [{ verdict: "stemmer", option: null, fag: 1, other: 0 }, { verdict: "feil", option: null, fag: 1, other: 0 }];
  const card = (fd: boolean, groups: string[], lang: "no" | "en") => {
    const x = q("x", { kontroll: true, ov: false, status: fd ? "fag-decides" : "draft", fagDecides: fd, others: { counts: counts(fd), comments: [] } });
    const kk = questionKey(x);
    const html = quizPaneHtml(
      { kind: "body", body: body(groups, [x]) },
      ui({ lang, mode: "kontroll", picked: { [kk]: 0 }, verdicts: fd ? {} : { [kk]: "stemmer" }, savedKeys: { [kk]: true } }),
    ).replaceAll("&#39;", "'");
    return html.slice(html.indexOf("data-quiz-dis="));
  };
  const change = { no: /endre (valget|vurderingen) ditt|endre vurderingen din/, en: /change your (pick|verdict)/ };
  const advice = { no: "et råd til fag", en: "advice to fag" };
  for (const lang of ["no", "en"] as const) {
    for (const fd of [false, true]) {
      test(`${lang}, ${fd ? "«fag must decide»" : "ordinary"}: fag may change; outside fag is advice and is never told to change`, () => {
        // A member of fag and another group is fag, whichever comes first.
        for (const groups of [["fag"], ["utvikler", "fag"]]) {
          const fag = card(fd, groups, lang);
          expect(fag).toContain('data-quiz-dis="fag"');
          expect(fag).toMatch(change[lang]);
          expect(fag).not.toContain(advice[lang]);
        }
        for (const groups of [["utvikler"], ["utvikler", "andre"]]) {
          const other = card(fd, groups, lang);
          expect(other).toContain('data-quiz-dis="fag"');
          expect(other).not.toMatch(change[lang]);
          expect(other).toContain(advice[lang]);
        }
      });
    }
    test(`${lang}: disagreement only from outside fag is advice for every viewer, and tells no one to change`, () => {
      const x = q("y", { kontroll: true, ov: false, status: "draft", others: { counts: [{ verdict: "feil", option: null, fag: 0, other: 1 }], comments: [] } });
      const kk = questionKey(x);
      for (const groups of [["fag"], ["utvikler"]]) {
        const html = quizPaneHtml(
          { kind: "body", body: body(groups, [x]) },
          ui({ lang, mode: "kontroll", picked: { [kk]: 1 }, verdicts: { [kk]: "stemmer" }, savedKeys: { [kk]: true } }),
        ).replaceAll("&#39;", "'");
        const tail = html.slice(html.indexOf("data-quiz-dis="));
        expect(tail).toStartWith('data-quiz-dis="advice"');
        expect(tail).not.toMatch(change[lang]);
      }
    });
  }
});

describe("P8: the overview tab", () => {
  const person = (name: string, groups: string[], over: Partial<QuizOverviewPerson> = {}): QuizOverviewPerson => ({
    name,
    groups,
    you: false,
    judged: 0,
    lastActive: Date.UTC(2026, 11, 10, 9),
    verdicts: { stemmer: 0, feil: 0, bred: 0, usikker: 0 },
    picks: 0,
    ...over,
  });
  const PEOPLE = [person("Ada Berg", ["fag"], { you: true, judged: 2, verdicts: { stemmer: 1, feil: 0, bred: 1, usikker: 0 } }), person("Ola <i>Nord", ["fag"]), person("Ola Sør", ["utvikler"], { judged: 1, picks: 1 })];
  const oq = (id: string, over: Partial<QuizOverviewQuestion> = {}): QuizOverviewQuestion => ({
    file: "harbour.md",
    id,
    hash: "abc",
    topic: "Harbour",
    question: `Question ${id} <b>?`,
    audience: "fag",
    fagDecides: false,
    options: [],
    status: "draft",
    next: "waiting",
    pageChanged: false,
    stemmer: 0,
    objections: 0,
    storedObjections: 0,
    bankObjection: false,
    picks: [],
    disagreement: null,
    rows: [],
    ...over,
  });
  const QS = [
    oq("ok", { next: "ready", stemmer: 1, rows: [{ person: 0, verdict: "stemmer", option: null, comment: "", savedAt: 1, current: true, groups: ["fag"] }] }),
    oq("obj", {
      next: "objection",
      disagreement: "fag",
      rows: [
        { person: 0, verdict: "bred", option: null, comment: "Only <b>some</b>", savedAt: 3, current: true, groups: ["fag"] },
        { person: 1, verdict: "stemmer", option: null, comment: "", savedAt: 2, current: true, groups: ["fag"] },
        { person: 2, verdict: "feil", option: null, comment: "old words", savedAt: 1, current: false, groups: ["utvikler"] },
      ],
    }),
    oq("adv", { next: "waiting", disagreement: "advice", rows: [{ person: 2, verdict: "feil", option: null, comment: "", savedAt: 1, current: true, groups: ["utvikler"] }] }),
    oq("pick", { topic: "Other", fagDecides: true, options: ["One", "Two"], next: "one-pick", picks: [{ option: 1, authors: 1 }], rows: [{ person: 2, verdict: "usikker", option: 1, comment: "", savedAt: 1, current: true, groups: ["utvikler"] }] }),
    oq("done", { next: "confirmed", status: "confirmed" }),
  ];
  const ovUi = (over: Partial<QuizOverviewUi> = {}): QuizOverviewUi => ({
    lang: "no",
    state: { kind: "body", body: { state: "ok", wiki: "w", total: 5, questions: QS, people: PEOPLE } },
    kpi: null,
    open: {},
    now: Date.UTC(2026, 11, 17, 12),
    ...over,
  });
  // A local happy-dom document: no globals installed, so this file stays DOM-free otherwise.
  const dom = (html: string) => {
    const d = new Window().document;
    d.body.innerHTML = `<div>${html}</div>`;
    return d.body.firstElementChild! as unknown as Element;
  };

  test("the tab is offered beside Kontroll and Øv to a group member only, pressed when on", () => {
    const b = body(["fag"], [q("a", { kontroll: true })]);
    const on = quizPaneHtml({ kind: "body", body: b }, ui({ mode: "kontroll", overview: ovUi() }));
    expect(on).toContain('data-quiz-mode="oversikt" aria-pressed="true"');
    expect(on).toContain('data-quiz-mode="kontroll" aria-pressed="false"');
    expect(on).toContain('data-quiz-ov-state="ok"');
    expect(quizPaneHtml({ kind: "body", body: b }, ui({ mode: "kontroll" }))).toContain('data-quiz-mode="oversikt" aria-pressed="false"');
    // No group: no tabs at all, and an overview state left on draws Øv, not the overview.
    const outside = quizPaneHtml({ kind: "body", body: body([], [q("a")]) }, ui({ overview: ovUi() }));
    expect(outside).not.toContain("oversikt");
    expect(outside).not.toContain("data-quiz-ov-state");
  });

  test("the counts: each KPI's count, and a pressed one filters the table", () => {
    expect(QS.filter((x) => quizKpiMatches(x, "ready")).map((x) => x.id)).toEqual(["ok"]);
    expect(QS.filter((x) => quizKpiMatches(x, "objection")).map((x) => x.id)).toEqual(["obj"]);
    expect(QS.filter((x) => quizKpiMatches(x, "dis")).map((x) => x.id)).toEqual(["obj", "adv"]);
    expect(QS.filter((x) => quizKpiMatches(x, "waiting")).map((x) => x.id)).toEqual(["adv", "pick"]);
    expect(QS.filter((x) => quizKpiMatches(x, "confirmed")).map((x) => x.id)).toEqual(["done"]);
    const all = dom(quizOverviewHtml(ovUi()));
    expect(Array.from(all.querySelectorAll("[data-quiz-kpi] .v"), (e) => e.textContent)).toEqual(["1", "1", "2", "2", "1"]);
    expect(all.querySelectorAll("[data-quiz-ov-row]").length).toBe(5);
    const f = dom(quizOverviewHtml(ovUi({ kpi: "dis" })));
    expect(Array.from(f.querySelectorAll("[data-quiz-ov-row]"), (e) => e.getAttribute("data-quiz-ov-row"))).toEqual(["harbour.md#obj", "harbour.md#adv"]);
    expect(f.querySelector('.wiki-quiz-kpis [data-quiz-kpi="dis"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(f.querySelector(".wiki-quiz-ov-filtered")?.textContent).toContain("med uenighet");
  });

  test("«Trenger oppmerksomhet»: objections and any disagreement, naming everyone on the current version", () => {
    expect(QS.filter(needsAttention).map((x) => x.id)).toEqual(["obj", "adv"]);
    const att = dom(quizOverviewHtml(ovUi())).querySelector('[data-quiz-att="harbour.md#obj"]')!;
    // Each reason it is listed has its own chip: the objection and the fag disagreement.
    expect(Array.from(att.querySelectorAll(".tags .wiki-quiz-chip"), (e) => e.textContent)).toEqual(["Innsigelse fra fag", "uenighet i fag"]);
    expect(Array.from(dom(quizOverviewHtml(ovUi())).querySelectorAll('[data-quiz-att="harbour.md#adv"] .tags .wiki-quiz-chip'), (e) => e.textContent)).toEqual(["uenighet (råd)"]);
    const why = att.querySelector(".why")!.textContent!;
    expect(why).toBe("Du (fag): bare noen saker · Ola <i>Nord (fag): stemmer");
    expect(why).not.toContain("Ola Sør");
    expect(att.querySelector("[data-quiz-open-q]")!.getAttribute("data-quiz-open-q")).toBe("harbour.md#obj");
  });

  test("the table: fag-decides first, columns by first name (whole name when shared), an older row marked, a pick by letter", () => {
    const t = dom(quizOverviewHtml(ovUi()));
    expect(Array.from(t.querySelectorAll(".wiki-quiz-mx th.p"), (e) => e.firstChild!.textContent)).toEqual(["Du", "Ola <i>Nord", "Ola Sør"]);
    expect(Array.from(t.querySelectorAll("tr.topic td"), (e) => e.textContent)).toEqual(["Fag må avgjøre", "Harbour"]);
    const obj = t.querySelector('[data-quiz-ov-row="harbour.md#obj"]')!;
    const cells = Array.from(obj.querySelectorAll(".cell"), (e) => e.className);
    expect(cells).toEqual(["cell bred c", "cell stemmer", "cell feil old c"]);
    expect(t.querySelector('[data-quiz-ov-row="harbour.md#pick"] .cell.pick')!.textContent).toBe("B");
    expect(obj.querySelector("[data-quiz-next]")!.textContent).toBe("Innsigelse fra fag");
    // No script got through any text.
    expect(t.querySelector("b, i")).toBeNull();
  });

  test("a row opened shows every comment with name, group and version, then «Åpne spørsmålet»", () => {
    const t = dom(quizOverviewHtml(ovUi({ open: { "harbour.md#obj": true } })));
    const d = t.querySelector('[data-quiz-ov-detail="harbour.md#obj"]')!;
    expect(Array.from(d.querySelectorAll(".cm li .who"), (e) => e.textContent)).toEqual(["Du", "Ola Sør"]);
    expect(d.textContent).toContain("tidligere versjon");
    expect(d.textContent).toContain("«Only <b>some</b>»");
    expect(d.querySelector("[data-quiz-open-q]")).not.toBeNull();
    expect(dom(quizOverviewHtml(ovUi({ open: { "harbour.md#ok": true } }))).querySelector('[data-quiz-ov-detail="harbour.md#ok"]')!.textContent).toContain("Ingen kommentarer.");
  });

  test("progress per person: judged n of N, last active, verdict counts and picks; no score", () => {
    const t = dom(quizOverviewHtml(ovUi()));
    const cards = Array.from(t.querySelectorAll(".wiki-quiz-person"), (e) => Array.from(e.querySelectorAll(".sub"), (s) => s.textContent));
    expect(cards[0]![0]).toMatch(/^2 av 5 vurdert · sist /);
    expect(cards[0]![1]).toBe("✓ 1 · ≈ 1");
    expect(cards[2]![1]).toBe("1 valg");
    expect(t.querySelector(".wiki-quiz-person .n")!.textContent).toBe("Ada Berg (du)");
    expect(t.textContent).not.toMatch(/poeng:|score:|\d+ ?%/i);
  });

  test("loading, failed with retry, refused, no bank; English", () => {
    expect(quizOverviewHtml(ovUi({ state: { kind: "loading" } }))).toContain('data-quiz-ov-state="loading"');
    expect(quizOverviewHtml(ovUi({ state: { kind: "failed", detail: "HTTP 500" } }))).toContain("data-quiz-ov-retry");
    const refused = quizOverviewHtml(ovUi({ state: { kind: "failed", detail: "HTTP 403" } }));
    expect(refused).toContain('data-quiz-ov-state="forbidden"');
    expect(refused).not.toContain("data-quiz-ov-retry");
    expect(quizOverviewHtml(ovUi({ state: { kind: "body", body: { state: "none" } } }))).toContain('data-quiz-ov-state="none"');
    expect(quizOverviewHtml(ovUi({ state: { kind: "body", body: { state: "error" } } }))).toContain("data-quiz-ov-retry");
    expect(quizOverviewHtml(ovUi({ lang: "en" }))).toContain("Needs attention");
  });
});

describe("P8: P7's follow-up, the disagreement mark reads the stored answer", () => {
  test("a «fag must decide» pick pressed while its save runs does not move the mark; the stored one does", () => {
    const d = q("d", { fagDecides: true, kontroll: true, ov: false, status: "fag-decides", others: { counts: [{ verdict: "usikker", option: 1, fag: 1, other: 0 }], comments: [] } });
    const key = questionKey(d);
    const html = (pressed: number, storedPick: number) =>
      quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll", picked: { [key]: pressed }, savedKeys: { [key]: true }, savedAnswers: { [key]: { option: storedPick } } }));
    // Stored B agrees with the other fag pick: no mark, whatever is pressed now.
    expect(html(0, 1)).not.toContain("data-quiz-dis=");
    // Stored A against fag's B: the mark, though B is pressed.
    expect(html(1, 0)).toContain('data-quiz-dis="fag"');
  });
});

describe("P8 fix round 1 batch 2", () => {
  test("finding 6: «Åpne spørsmålet» only for a question Kontroll's list holds", () => {
    const b = body(["fag"], [q("a", { kontroll: true })]);
    const ovq = (id: string) => ({ file: "harbour.md", id, hash: "abc", topic: "Harbour", question: `Q ${id}`, audience: "fag", fagDecides: false, options: [], status: "draft", next: "objection" as const, pageChanged: false, stemmer: 0, objections: 1, storedObjections: 0, bankObjection: false, picks: [], disagreement: null, rows: [] });
    const html = quizPaneHtml(
      { kind: "body", body: b },
      ui({ mode: "kontroll", overview: { lang: "no", state: { kind: "body", body: { state: "ok", wiki: "w", total: 2, questions: [ovq("a"), ovq("new")], people: [] } }, kpi: null, open: { "harbour.md#a": true, "harbour.md#new": true }, now: 0 } }),
    );
    expect(html).toContain('data-quiz-open-q="harbour.md#a"');
    expect(html).not.toContain('data-quiz-open-q="harbour.md#new"');
  });
});

describe("P8 fix round 1 batch 3", () => {
  test("finding 8: the route's «loading» (no bank directory yet) shows as loading with a retry, not as a failure", () => {
    for (const lang of ["no", "en"] as const) {
      const out = quizOverviewHtml({ lang, state: { kind: "body", body: { state: "loading" } }, kpi: null, open: {}, now: 0 });
      expect(out).toContain('data-quiz-ov-state="bank-loading"');
      expect(out).toContain("data-quiz-ov-retry");
      expect(out).not.toMatch(/Kunne ikke|Could not/);
    }
  });
});

describe("P8 fix round 2 batch 2", () => {
  test("(g) where «Åpne spørsmålet» is hidden, a note says why and what to do", () => {
    const ovq = (id: string) => ({ file: "harbour.md", id, hash: "abc", topic: "Harbour", question: `Q ${id}`, audience: "fag", fagDecides: false, options: [], status: "draft", next: "objection" as const, pageChanged: false, stemmer: 0, objections: 1, storedObjections: 0, bankObjection: false, picks: [], disagreement: null, rows: [] });
    for (const lang of ["no", "en"] as const) {
      const html = quizOverviewHtml({ lang, state: { kind: "body", body: { state: "ok", wiki: "w", total: 1, questions: [ovq("new")], people: [] } }, kpi: null, open: {}, now: 0, kontrollKeys: new Set() });
      expect(html).toContain("data-quiz-not-in-kontroll");
      expect(html).toMatch(lang === "no" ? /last siden på nytt/ : /reload the page/);
      // A question Kontroll holds gets the link and no note.
      const held = quizOverviewHtml({ lang, state: { kind: "body", body: { state: "ok", wiki: "w", total: 1, questions: [ovq("a")], people: [] } }, kpi: null, open: {}, now: 0, kontrollKeys: new Set(["harbour.md#a"]) });
      expect(held).toContain('data-quiz-open-q="harbour.md#a"');
      expect(held).not.toContain("data-quiz-not-in-kontroll");
    }
  });
});
