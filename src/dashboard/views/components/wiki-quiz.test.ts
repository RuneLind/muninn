/**
 * The quiz view's markup (plan muninn-fag-quiz, P1): Øv and Kontroll draw from
 * the GET body, Kontroll only for a viewer in a group, the key only after an
 * answer, and every text escaped.
 */
import { describe, expect, test } from "bun:test";
import { questionKey, quizPaneHtml, quizRailLinkHtml, quizWords, type QuizBody, type QuizQuestionView, type QuizUi } from "./wiki-quiz.ts";
import { QUIZ_VERDICT_ERROR_CODES } from "../../../wiki/quiz/verdict-errors.ts";
import { WIKI_READONLY_BLOCKED_SELECTOR, WIKI_READONLY_EGRESS_SELECTOR } from "./wiki-readonly-client.ts";
import { WIKI_READ_SLICE_HIDDEN_SELECTOR } from "./wiki-read-slice.ts";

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
    expect(html).toContain("Svaret ditt er fagets forslag til fasit.");
    expect(html).not.toContain("data-quiz-verdict");
    expect(html).toContain("data-quiz-comment");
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
    // A fag member (in utvikler too) keeps the deciding wording.
    const fag = quizPaneHtml({ kind: "body", body: body(["utvikler", "fag"], [d]) }, ui({ mode: "kontroll", picked }));
    expect(fag).toContain("svaret ditt er det som avgjør fasiten");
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
    // A fag member's summary keeps «avgjort:».
    expect(quizPaneHtml({ kind: "body", body: body(["fag"], [d]) }, ui({ mode: "kontroll", at: 1, picked }))).toContain("avgjort: Two");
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
      expect(html).not.toContain(lang === "no" ? "? Usikker" : "? Unsure");
    }
  });
});
