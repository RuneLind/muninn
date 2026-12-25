/**
 * The quiz controller (plan muninn-fag-quiz, P1, fix round 1) driven over a
 * happy-dom page: the `?quiz=1` href keeps the reader's facets, a repaint
 * keeps a keyboard user's place, and Øv's picks merge across tabs. P2: a
 * Kontroll verdict is POSTed as it is given, a comment the instance cannot
 * store is dropped and the verdict saved alone, and the GET's `mine` seeds the
 * saved verdict. Synthetic wiki and questions only.
 *
 * Own process: it installs happy-dom's globals, so it is alone in its
 * `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import type { QuizDeps } from "../components/wiki-quiz-controller.ts";
import type { QuizQuestionView } from "../components/wiki-quiz.ts";

type Ctl = typeof import("../components/wiki-quiz-controller.ts");
let ctl: Ctl;
let lensMod: typeof import("../components/wiki-rail-lens.ts");

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;
const bunSetTimeout = globalThis.setTimeout;

const WIKI = "demo-fag";
const SCORE_KEY = `muninn.wiki.quiz.${WIKI}`;

function question(id: string): QuizQuestionView {
  return {
    file: "bank/demo.md",
    id,
    topic: "Demo",
    audience: "fag",
    question: `Question ${id}?`,
    options: [
      { text: "Right", right: true },
      { text: "Wrong", right: false },
    ],
    fagDecides: false,
    explanation: "Because.",
    confluence: { status: "agrees" },
    sources: [],
    restsOn: { page: "concepts/One.md", quote: "one" },
    hash: `h-${id}`,
    status: "confirmed",
    ov: true,
    kontroll: true,
  };
}
const QS = [question("q1"), question("q2")];
const keyOf = (q: QuizQuestionView) => `${q.file}#${q.id}@${q.hash}`;
let groups: string[] = [];
/** The GET's questions, and the verdict POSTs with the reply each gets. */
let qs: QuizQuestionView[] = QS;
let posts: Record<string, unknown>[] = [];
type PostReply = { status: number; body: unknown };
/** A reply, or a promise of one: a held reply builds a save queued behind it. */
let postReply: (body: Record<string, unknown>) => PostReply | Promise<PostReply> = () => ({ status: 200, body: { id: "x", revision: 1 } });

/** P8: the overview GET's reply, and how many times it was fetched. */
let overviewGets = 0;
let overviewReply: () => PostReply | Promise<PostReply> = () => ({ status: 200, body: { state: "none" } });

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => bunSetTimeout(r, 0));
};

const filters = { project: "", jira: "" };
let pageHref: ((rel: string) => string | null) = () => null;
/** The reader's wiki: a test switches it. */
let wikiName = WIKI;
/** The GET's reply per wiki; a promise holds it. */
let getReply: (wiki: string) => unknown = (wiki) => ({ state: "ok", wiki, groups, questions: qs });
const deps = {
  WIKI: () => wikiName,
  withWiki: (u: string) => `${u}?wiki=${encodeURIComponent(wikiName)}`,
  pageHrefIfListed: (rel: string) => pageHref(rel),
  applyPendingPages: () => {},
  renderList: () => {},
  filters,
} as unknown as QuizDeps;

const wrap = () => document.getElementById("articleWrap")!;
const el = (sel: string) => wrap().querySelector<HTMLElement>(sel)!;
const click = (target: HTMLElement) => ctl.handleQuizClick(target, new MouseEvent("click", { button: 0 }) as never);
/** A keyboard user: focus the control, then activate it. */
const press = (sel: string) => {
  const b = el(sel);
  expect(b).not.toBeNull();
  b.focus();
  expect(document.activeElement === b).toBe(true);
  click(b);
};
/** The focused element, named by tag and its quiz attributes (an element dump is unreadable). */
const focused = () => {
  const a = document.activeElement as HTMLElement | null;
  if (!a) return "none";
  const attrs = Array.from(a.attributes, (x) => x.name).filter((n) => n.startsWith("data-quiz") || n === "role" || n === "class");
  return [a.tagName, ...attrs.map((n) => `${n}=${a.getAttribute(n)}`)].join(" ");
};
const stored = () => JSON.parse(localStorage.getItem(SCORE_KEY) ?? "{}") as Record<string, number>;

beforeAll(async () => {
  const win = new GlobalWindow({ url: `http://localhost:3011/wiki?wiki=${WIKI}` });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    const next = "value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/wiki/quiz/verdict" && init?.method === "POST") {
      const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push(sent);
      return Promise.resolve(postReply(sent)).then((reply) => new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } }));
    }
    if (String(input).startsWith("/api/wiki/quiz/overview")) {
      overviewGets++;
      return Promise.resolve(overviewReply()).then((reply) => new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } }));
    }
    if (!String(input).startsWith("/api/wiki/quiz")) return Promise.resolve(new Response("{}", { status: 404 }));
    const wiki = new URL(String(input), "http://localhost").searchParams.get("wiki") ?? "";
    return Promise.resolve(getReply(wiki)).then((body) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }));
  }) as typeof fetch;
  ctl = await import("../components/wiki-quiz-controller.ts");
  lensMod = await import("../components/wiki-rail-lens.ts");
});

afterAll(() => {
  globalThis.fetch = realFetch;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
});

/** The wiki's first page has the side panel, which links to «Oversikt» and can open the quiz before the page list. */
const withPanel = () => void (g.__WIKI_START_SIDE__ = { openNote: null, quiz: true });
beforeEach(() => {
  g.__WIKI_START_SIDE__ = null;
  lensMod.resetRailLensForTest();
  ctl.resetQuizForTest();
  ctl.initQuiz(deps);
  filters.project = "";
  filters.jira = "";
  groups = [];
  qs = QS;
  posts = [];
  postReply = () => ({ status: 200, body: { id: "x", revision: 1 } });
  overviewGets = 0;
  overviewReply = () => ({ status: 200, body: overviewBody() });
  wikiName = WIKI;
  getReply = (wiki) => ({ state: "ok", wiki, groups, questions: qs });
  pageHref = () => null;
  localStorage.clear();
  document.body.innerHTML = '<div id="wikiList"></div><div id="articleWrap"></div><div id="connBody"></div>';
  ctl.setQuizListing(true);
  // The address decides the tab: each test starts at the quiz's own.
  history.replaceState({}, "", ctl.quizHref());
});

/** Show q1 and answer it. P7: a q1 with a saved verdict opens the quiz at the next question,
 *  and its card already shows the key, its options locked: go back to it, pick only when open. */
function answerFirst(): void {
  if (wrap().querySelector("[data-quiz-key]")?.getAttribute("data-quiz-key") !== keyOf(qs[0]!)) press('[data-quiz-go="0"]');
  if (!(el('[data-quiz-pick="0"]') as HTMLButtonElement).disabled) press('[data-quiz-pick="0"]');
}

async function openQuiz(): Promise<void> {
  ctl.renderQuiz();
  await settle();
  expect(wrap().querySelector("[data-quiz-key]")).not.toBeNull();
}

test("the quiz href carries the reader's project and jira facets, as the area and effort links do", () => {
  expect(ctl.quizHref()).toBe(`/wiki?wiki=${WIKI}&quiz=1`);
  filters.project = "Demo Proj";
  filters.jira = "DEMO-1";
  const href = new URL(ctl.quizHref(), "http://localhost");
  expect(href.searchParams.get("quiz")).toBe("1");
  expect(href.searchParams.get("project")).toBe("Demo Proj");
  expect(href.searchParams.get("jira")).toBe("DEMO-1");
});

test("a picked option moves focus to the result, which is a status region; Neste keeps focus on Neste", async () => {
  await openQuiz();
  press('[data-quiz-pick="1"]');
  const result = el(".wiki-quiz-verdict");
  expect(result.getAttribute("role")).toBe("status");
  expect(focused()).toBe(`DIV class=wiki-quiz-verdict bad role=status`);
  press('[data-quiz-step="1"]');
  expect(el("[data-quiz-key]").getAttribute("data-quiz-key")).toBe(keyOf(QS[1]!));
  expect(focused()).toBe("BUTTON data-quiz-step=1");
  // The last Neste lands on the summary, which has no Neste: its heading, not the pane's.
  press('[data-quiz-step="1"]');
  expect(wrap().querySelector("[data-quiz-summary]")).not.toBeNull();
  expect(document.activeElement === el("[data-quiz-summary] h2")).toBe(true);
});

test("a Kontroll verdict keeps focus on the same verdict button after the repaint", async () => {
  groups = ["fag"];
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="bred"]');
  expect(focused()).toBe("BUTTON data-quiz-verdict=bred");
  expect(el('[data-quiz-verdict="bred"]').getAttribute("aria-pressed")).toBe("true");
});

test("Øv's pick merges with what another tab stored behind this tab's cache", async () => {
  await openQuiz();
  click(el('[data-quiz-pick="0"]'));
  expect(stored()).toEqual({ [keyOf(QS[0]!)]: 0 });
  // Another tab answers a question this tab has cached as unanswered.
  localStorage.setItem(SCORE_KEY, JSON.stringify({ ...stored(), "bank/other.md#x@h-x": 1 }));
  click(el('[data-quiz-step="1"]'));
  click(el('[data-quiz-pick="1"]'));
  expect(stored()).toEqual({ [keyOf(QS[0]!)]: 0, "bank/other.md#x@h-x": 1, [keyOf(QS[1]!)]: 1 });
});

test("a storage event from another tab refreshes the cache and the pane", async () => {
  await openQuiz();
  expect(el('[data-quiz-pick="0"]').hasAttribute("disabled")).toBe(false);
  const value = JSON.stringify({ [keyOf(QS[0]!)]: 1 });
  localStorage.setItem(SCORE_KEY, value);
  window.dispatchEvent(new StorageEvent("storage", { key: SCORE_KEY, newValue: value }));
  expect(el('[data-quiz-pick="0"]').hasAttribute("disabled")).toBe(true);
  // The other tab's «Start på nytt»: this tab's next pick does not bring it back.
  localStorage.removeItem(SCORE_KEY);
  window.dispatchEvent(new StorageEvent("storage", { key: SCORE_KEY, newValue: null }));
  expect(el('[data-quiz-pick="0"]').hasAttribute("disabled")).toBe(false);
  click(el('[data-quiz-step="1"]'));
  click(el('[data-quiz-pick="0"]'));
  expect(stored()).toEqual({ [keyOf(QS[1]!)]: 0 });
});

test("a repaint the user did not trigger keeps focus on a plain link in the pane, and takes none from outside it", async () => {
  pageHref = (rel) => `/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}`;
  await openQuiz();
  click(el('[data-quiz-pick="0"]'));
  const link = el("a[data-relpath]");
  const href = link.getAttribute("href");
  link.focus();
  expect(document.activeElement === link).toBe(true);
  // Another tab answers q2: the storage event repaints this pane.
  const value = JSON.stringify({ ...stored(), [keyOf(QS[1]!)]: 1 });
  localStorage.setItem(SCORE_KEY, value);
  window.dispatchEvent(new StorageEvent("storage", { key: SCORE_KEY, newValue: value }));
  expect(link.isConnected).toBe(false);
  const now = document.activeElement as HTMLElement;
  expect(now.tagName).toBe("A");
  expect(now.getAttribute("href")).toBe(href);
  // Focus outside the pane: a repaint leaves it where it is.
  const outside = document.createElement("input");
  document.body.appendChild(outside);
  outside.focus();
  window.dispatchEvent(new StorageEvent("storage", { key: SCORE_KEY, newValue: value }));
  expect(document.activeElement === outside).toBe(true);
});

test("P2: a Kontroll verdict is saved as it is given, with the comment typed so far", async () => {
  groups = ["fag"];
  await openQuiz();
  answerFirst();
  const box = el("[data-quiz-comment]") as HTMLTextAreaElement;
  box.value = "only for ferries";
  ctl.handleQuizInput(box);
  press('[data-quiz-verdict="bred"]');
  await settle();
  expect(posts).toEqual([{ wiki: WIKI, file: "bank/demo.md", id: "q1", hash: "h-q1", comment: "only for ferries", expectedRevision: 0, verdict: "bred" }]);
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("saved");
  expect(focused()).toBe("BUTTON data-quiz-verdict=bred");
  // A changed comment offers «Save the comment»; it sends the verdict again with it.
  const again = el("[data-quiz-comment]") as HTMLTextAreaElement;
  again.value = "only for ferries under six hours";
  ctl.handleQuizInput(again);
  click(el("[data-quiz-save]"));
  await settle();
  expect(posts.at(-1)).toMatchObject({ verdict: "bred", comment: "only for ferries under six hours" });
  expect(wrap().querySelector("[data-quiz-save]")).toBeNull();
});

test("P2: with no scanner the comment is refused, and the verdict is saved alone", async () => {
  groups = ["fag"];
  postReply = (b) => (b.comment ? { status: 503, body: { code: "comments_not_stored", error: "no scanner" } } : { status: 200, body: { id: "x", revision: 1 } });
  await openQuiz();
  answerFirst();
  const box = el("[data-quiz-comment]") as HTMLTextAreaElement;
  box.value = "a reason";
  ctl.handleQuizInput(box);
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect(posts.map((p) => p.comment)).toEqual(["a reason", ""]);
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("comment-refused");
  // Batch 3: the dropped comment settles like a save: no «Lagre kommentaren» left.
  expect(wrap().querySelector("[data-quiz-save]") === null).toBe(true);
});

test("P2: a refused save says why, in the reader's language", async () => {
  groups = ["fag"];
  postReply = () => ({ status: 409, body: { code: "question_changed", error: "x" } });
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("error");
  expect(el("[data-quiz-save-state]").textContent).toMatch(/endret|changed/);
});

test("P2: the GET's `mine` seeds the saved verdict and its comment", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: { verdict: "stemmer", option: null, comment: "fine", savedAt: 1, revision: 1 } }, question("q2")];
  await openQuiz();
  answerFirst();
  expect(el('[data-quiz-verdict="stemmer"]').getAttribute("aria-pressed")).toBe("true");
  expect((el("[data-quiz-comment]") as HTMLTextAreaElement).value).toBe("fine");
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("saved");
  expect(posts).toEqual([]);
});

// Fix round 1 batch 2: the revision precondition, the scanner's refusal, and a
// «fag must decide» pick changed in Kontroll.
const decide = (): QuizQuestionView => ({
  ...question("d1"),
  fagDecides: true,
  options: [
    { text: "One", right: false },
    { text: "Two", right: false },
  ],
  status: "fag-decides",
  ov: false,
});

test("batch 2: each save names the revision this tab saw: 0 at first, the seeded one, then the one the last save returned", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: { verdict: "stemmer", option: null, comment: "", savedAt: 1, revision: 4 } }, question("q2")];
  let rev = 4;
  postReply = () => ({ status: 200, body: { id: "x", revision: ++rev } });
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  press('[data-quiz-verdict="bred"]');
  await settle();
  press('[data-quiz-step="1"]');
  press('[data-quiz-pick="0"]');
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(posts.map((p) => [p.id, p.expectedRevision])).toEqual([["q1", 4], ["q1", 5], ["q2", 0]]);
});

test("batch 2: a 409 stale adopts the stored verdict and comment and says another tab changed it", async () => {
  groups = ["fag"];
  postReply = () => ({ status: 409, body: { code: "stale", error: "x", current: { verdict: "feil", option: null, comment: "from tab B", revision: 3, savedAt: 1 } } });
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(el('[data-quiz-verdict="feil"]').getAttribute("aria-pressed")).toBe("true");
  expect(el('[data-quiz-verdict="stemmer"]').getAttribute("aria-pressed")).toBe("false");
  expect((el("[data-quiz-comment]") as HTMLTextAreaElement).value).toBe("from tab B");
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("stale");
  expect(el("[data-quiz-save-state]").textContent).toContain("changed in another tab");
  // The next save names the stored revision.
  postReply = () => ({ status: 200, body: { id: "x", revision: 4 } });
  press('[data-quiz-verdict="bred"]');
  await settle();
  expect(posts.at(-1)).toMatchObject({ verdict: "bred", expectedRevision: 3 });
});

test("batch 2: a comment the scanner refuses: the verdict is saved without it, the comment kept and marked not saved", async () => {
  groups = ["fag"];
  postReply = (b) => (b.comment ? { status: 422, body: { code: "scanner_refused", error: "scanner_refused" } } : { status: 200, body: { id: "x", revision: 1 } });
  await openQuiz();
  answerFirst();
  const box = el("[data-quiz-comment]") as HTMLTextAreaElement;
  box.value = "see 12345678901";
  ctl.handleQuizInput(box);
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect(posts.map((p) => [p.verdict, p.comment])).toEqual([["feil", "see 12345678901"], ["feil", ""]]);
  expect(el('[data-quiz-verdict="feil"]').getAttribute("aria-pressed")).toBe("true");
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("comment-scanner-refused");
  expect(el("[data-quiz-save-state]").textContent).toContain("The comment was refused by the content check; the verdict is saved without it.");
  expect((el("[data-quiz-comment]") as HTMLTextAreaElement).value).toBe("see 12345678901");
  expect(wrap().querySelector("[data-quiz-save]")).not.toBeNull();
});

test("batch 2: when the save without the comment fails too, the verdict is not shown as saved", async () => {
  groups = ["fag"];
  postReply = (b) => (b.comment ? { status: 422, body: { code: "scanner_refused", error: "scanner_refused" } } : { status: 500, body: { code: "store_failed", error: "verdict not saved" } });
  await openQuiz();
  answerFirst();
  const box = el("[data-quiz-comment]") as HTMLTextAreaElement;
  box.value = "see 12345678901";
  ctl.handleQuizInput(box);
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect(posts.length).toBe(2);
  expect(wrap().querySelector('[data-quiz-verdict][aria-pressed="true"]')).toBeNull();
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("error");
  expect(el("[data-quiz-save-state]").textContent).toContain("the verdict was not saved");
  // The summary does not count it either.
  press('[data-quiz-step="1"]');
  press('[data-quiz-step="1"]');
  expect(el(`[data-quiz-summary="kontroll"]`).textContent).not.toContain("The key is wrong");
});

test("batch 2: a «fag must decide» pick in Kontroll can be changed; the same pick again sends nothing", async () => {
  groups = ["fag"];
  qs = [decide()];
  await openQuiz();
  click(el('[data-quiz-pick="0"]'));
  await settle();
  expect(el('[data-quiz-pick="1"]').hasAttribute("disabled")).toBe(false);
  click(el('[data-quiz-pick="0"]'));
  await settle();
  expect(posts.length).toBe(1);
  click(el('[data-quiz-pick="1"]'));
  await settle();
  expect(posts.map((p) => p.option)).toEqual([0, 1]);
  expect(el('[data-quiz-pick="1"]').getAttribute("aria-pressed")).toBe("true");
  expect(el('[data-quiz-pick="0"]').getAttribute("aria-pressed")).toBe("false");
});

// Fix round 1 batch 3: an own objection in the tab, the pressed verdict, and
// «Lagre kommentaren» after a dropped comment.
const chip = () => el(".wiki-quiz-card [data-quiz-status]").getAttribute("data-quiz-status");
const ovCount = () => {
  click(el('[data-quiz-mode="ov"]'));
  const n = wrap().querySelectorAll("[data-quiz-go]").length;
  click(el('[data-quiz-mode="kontroll"]'));
  return n;
};

test("batch 3: a fag member's own feil marks the question objection and drops it from Øv; stemmer again undoes it", async () => {
  groups = ["fag"];
  await openQuiz();
  expect(ovCount()).toBe(2);
  press('[data-quiz-pick="0"]');
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect(chip()).toBe("objection");
  expect(ovCount()).toBe(1);
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(chip()).toBe("confirmed");
  expect(ovCount()).toBe(2);
});

test("batch 3: the GET's objection is the floor; another group's feil changes nothing", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), status: "objection", ov: false, mine: { verdict: "feil", option: null, comment: "", savedAt: 1, revision: 1 } }, question("q2")];
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(posts.length).toBe(1);
  expect(chip()).toBe("objection");
  ctl.resetQuizForTest();
  ctl.initQuiz(deps);
  ctl.setQuizListing(true);
  document.body.innerHTML = '<div id="wikiList"></div><div id="articleWrap"></div><div id="connBody"></div>';
  groups = ["utvikler"];
  qs = [{ ...question("q1"), audience: "utvikler" }, question("q2")];
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect(chip()).toBe("confirmed");
  expect(ovCount()).toBe(2);
});

test("batch 3: the verdict already pressed sends nothing; after a failed save it sends again", async () => {
  groups = ["fag"];
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="bred"]');
  await settle();
  press('[data-quiz-verdict="bred"]');
  await settle();
  expect(posts.length).toBe(1);
  postReply = () => ({ status: 429, body: { code: "rate_limited", error: "x" } });
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("error");
  postReply = () => ({ status: 200, body: { id: "x", revision: 2 } });
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect(posts.map((p) => p.verdict)).toEqual(["bred", "feil", "feil"]);
});

test("batch 3: a 409 stale that adopts another tab's feil marks the objection too", async () => {
  groups = ["fag"];
  postReply = () => ({ status: 409, body: { code: "stale", error: "x", current: { verdict: "feil", option: null, comment: "", revision: 3, savedAt: 1 } } });
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(chip()).toBe("objection");
});

// Fix round 1 batch 5: Norwegian error texts, the summary's saved comment, and
// focus after «Lagre kommentaren».
const saveLine = () => el("[data-quiz-save-state]").textContent ?? "";

test("batch 5: a Norwegian reader's refused save reads in Norwegian, never the server's English or a bare HTTP status", async () => {
  lensMod.adoptRailListing(undefined, "no", undefined);
  groups = ["fag"];
  postReply = () => ({ status: 403, body: { code: "not_in_group", error: "only a member of an answer group gives verdicts" } });
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(saveLine()).not.toContain("only a member of an answer group gives verdicts");
  expect(saveLine()).not.toMatch(/HTTP 403/);
  // A reply with no code (a proxy's 502) is not a bare status either.
  postReply = () => ({ status: 502, body: "<html>bad gateway</html>" });
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect(saveLine()).not.toMatch(/^HTTP 502$/);
  const { quizWords } = await import("../components/wiki-quiz.ts");
  expect(saveLine()).toContain(quizWords("no").saveFailed);
});

test("batch 5: every code in the route's list shows its own words, in Norwegian and in English", async () => {
  const { quizWords } = await import("../components/wiki-quiz.ts");
  const { QUIZ_VERDICT_ERROR_CODES } = await import("../../../wiki/quiz/verdict-errors.ts");
  for (const lang of ["no", "en"] as const) {
    lensMod.adoptRailListing(undefined, lang, undefined);
    // `stale` adopts the stored row and says so with its own save state.
    for (const code of QUIZ_VERDICT_ERROR_CODES.filter((c) => c !== "stale")) {
      // P7 keeps a Kontroll pick in localStorage: each code starts from a fresh browser.
      localStorage.clear();
      ctl.resetQuizForTest();
      ctl.initQuiz(deps);
      ctl.setQuizListing(true);
      document.body.innerHTML = '<div id="wikiList"></div><div id="articleWrap"></div><div id="connBody"></div>';
      groups = ["fag"];
      postReply = () => ({ status: 400, body: { code, error: `server says ${code}` } });
      await openQuiz();
      press('[data-quiz-pick="0"]');
      press('[data-quiz-verdict="stemmer"]');
      await settle();
      expect([lang, code, saveLine()]).toEqual([lang, code, quizWords(lang).saveErrors[code]]);
    }
  }
});

test("batch 5: the Kontroll summary lists the saved comment, not one only typed in the box", async () => {
  groups = ["fag"];
  await openQuiz();
  answerFirst();
  const box = el("[data-quiz-comment]") as HTMLTextAreaElement;
  box.value = "the saved one";
  ctl.handleQuizInput(box);
  press('[data-quiz-verdict="bred"]');
  await settle();
  const again = el("[data-quiz-comment]") as HTMLTextAreaElement;
  again.value = "typed, not saved";
  ctl.handleQuizInput(again);
  press('[data-quiz-step="1"]');
  press('[data-quiz-step="1"]');
  const summary = el('[data-quiz-summary="kontroll"]').textContent ?? "";
  expect(summary).not.toContain("typed, not saved");
  expect(summary).toContain("the saved one");
});

test("batch 5: «Lagre kommentaren» from the keyboard leaves focus in the comment box", async () => {
  groups = ["fag"];
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="bred"]');
  await settle();
  const box = el("[data-quiz-comment]") as HTMLTextAreaElement;
  box.value = "only for ferries";
  ctl.handleQuizInput(box);
  press("[data-quiz-save]");
  await settle();
  expect(posts.at(-1)).toMatchObject({ comment: "only for ferries" });
  expect(wrap().querySelector("[data-quiz-save]")).toBeNull();
  expect(focused()).toBe("TEXTAREA data-quiz-comment=");
});

// Fix round 2 batch 2: the 422 retry asks the server, a save queued behind a
// 409 sends the user's own choice or nothing, and a failed pick re-sends.
test("round 2 batch 2: «Lagre kommentaren» refused by the scanner still sends the revision-checked retry, and its 409 decides", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: { verdict: "stemmer", option: null, comment: "", savedAt: 1, revision: 4 } }, question("q2")];
  postReply = (b) =>
    b.comment
      ? { status: 422, body: { code: "scanner_refused", error: "scanner_refused" } }
      : { status: 409, body: { code: "stale", error: "x", current: { verdict: "feil", option: null, comment: "from tab B", revision: 6, savedAt: 2 } } };
  await openQuiz();
  answerFirst();
  const box = el("[data-quiz-comment]") as HTMLTextAreaElement;
  box.value = "see 12345678901";
  ctl.handleQuizInput(box);
  press("[data-quiz-save]");
  await settle();
  expect(posts.map((p) => [p.verdict, p.comment, p.expectedRevision])).toEqual([
    ["stemmer", "see 12345678901", 4],
    ["stemmer", "", 4],
  ]);
  expect(el('[data-quiz-verdict="feil"]').getAttribute("aria-pressed")).toBe("true");
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("stale");
});

/** A held reply: `release` answers the POST it was handed to. */
function deferred(): { reply: Promise<PostReply>; release: (r: PostReply) => void } {
  let release!: (r: PostReply) => void;
  const reply = new Promise<PostReply>((r) => (release = r));
  return { reply, release };
}

test("round 2 batch 2: a save queued behind a 409 stale is dropped, never re-sending the adopted verdict", async () => {
  groups = ["fag"];
  const held = deferred();
  postReply = () => held.reply;
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  press('[data-quiz-verdict="bred"]');
  await settle();
  held.release({ status: 409, body: { code: "stale", error: "x", current: { verdict: "feil", option: null, comment: "", revision: 3, savedAt: 1 } } });
  await settle();
  expect(posts.map((p) => p.verdict)).toEqual(["stemmer"]);
  expect(el('[data-quiz-verdict="feil"]').getAttribute("aria-pressed")).toBe("true");
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("stale");
});

test("round 2 batch 2: saves queued behind one in flight send the verdict each click chose, in order", async () => {
  groups = ["fag"];
  const held = deferred();
  let rev = 0;
  postReply = (b) => (b.verdict === "stemmer" ? held.reply : { status: 200, body: { id: "x", revision: ++rev } });
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  const type = (text: string) => {
    const box = el("[data-quiz-comment]") as HTMLTextAreaElement;
    box.value = text;
    ctl.handleQuizInput(box);
  };
  type("with bred");
  press('[data-quiz-verdict="bred"]');
  type("with feil");
  press('[data-quiz-verdict="feil"]');
  await settle();
  rev = 1;
  held.release({ status: 200, body: { id: "x", revision: 1 } });
  await settle();
  expect(posts.map((p) => [p.verdict, p.comment, p.expectedRevision])).toEqual([["stemmer", "", 0], ["bred", "with bred", 1], ["feil", "with feil", 2]]);
  expect(el('[data-quiz-verdict="feil"]').getAttribute("aria-pressed")).toBe("true");
});

test("round 2 batch 2: the same «fag must decide» pick sends again after its save failed", async () => {
  groups = ["fag"];
  qs = [decide()];
  postReply = () => ({ status: 429, body: { code: "rate_limited", error: "x" } });
  await openQuiz();
  click(el('[data-quiz-pick="0"]'));
  await settle();
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("error");
  postReply = () => ({ status: 200, body: { id: "x", revision: 1 } });
  click(el('[data-quiz-pick="0"]'));
  await settle();
  expect(posts.map((p) => p.option)).toEqual([0, 0]);
  expect(el("[data-quiz-save-state]").getAttribute("data-quiz-save-state")).toBe("saved");
  click(el('[data-quiz-pick="0"]'));
  await settle();
  expect(posts.length).toBe(2);
});

// Class check, save protocol: one test per cell group of the table in PR #986
// (K = an event in the tab, Q = a queued save reaching its turn, S = the reply,
// Z = the chain settling). Invariants I1–I5 are named where a test pins one.
const pressedVerdict = () => wrap().querySelector('[data-quiz-verdict][aria-pressed="true"]')?.getAttribute("data-quiz-verdict") ?? null;
const pressedPick = () => wrap().querySelector('[data-quiz-pick][aria-pressed="true"]')?.getAttribute("data-quiz-pick") ?? null;
const lineState = () => el("[data-quiz-save-state]").getAttribute("data-quiz-save-state");
const boxText = () => (el("[data-quiz-comment]") as HTMLTextAreaElement).value;
const typeText = (text: string) => {
  const box = el("[data-quiz-comment]") as HTMLTextAreaElement;
  box.value = text;
  ctl.handleQuizInput(box);
};
const mineRow = (verdict: string, comment: string, revision: number) => ({ verdict, option: null, comment, savedAt: 1, revision });
/** Replies in order; a held one is a promise. */
const replyQueue =
  (...replies: (PostReply | Promise<PostReply> | (() => Promise<PostReply>))[]) =>
  () => {
    const r = replies.shift() ?? { status: 599, body: { code: "test_ran_out" } };
    return typeof r === "function" ? r() : r;
  };
const OK = (revision: number): PostReply => ({ status: 200, body: { id: "x", revision } });

test("class check S6/Z1 (I1): a refused save settles on the stored verdict; the stored one then sends nothing", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("bred", "", 1) }, question("q2")];
  postReply = () => ({ status: 429, body: { code: "rate_limited", error: "x" } });
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([pressedVerdict(), lineState()]).toEqual(["bred", "error"]);
  press('[data-quiz-verdict="bred"]');
  await settle();
  expect(posts.map((p) => p.verdict)).toEqual(["feil"]);
});

test("class check S6/Z1 (I1): a refused «fag must decide» pick un-presses back to the stored none", async () => {
  groups = ["fag"];
  qs = [decide()];
  postReply = () => ({ status: 429, body: { code: "rate_limited", error: "x" } });
  await openQuiz();
  click(el('[data-quiz-pick="1"]'));
  await settle();
  expect([pressedPick(), lineState()]).toEqual([null, "error"]);
});

test("class check S7 (I1): a network failure settles on the stored verdict and says the browser's words", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  postReply = () => Promise.reject(new TypeError("Failed to fetch"));
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([pressedVerdict(), lineState(), saveLine()]).toEqual(["stemmer", "error", "Failed to fetch"]);
});

test("class check S3c (I1, I5): a 422 whose retry fails on the network settles on the stored verdict, the refused text kept", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  postReply = replyQueue({ status: 422, body: { code: "scanner_refused", error: "x" } }, () => Promise.reject(new TypeError("Failed to fetch")));
  await openQuiz();
  answerFirst();
  typeText("see 12345678901");
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["stemmer", "error", "see 12345678901"]);
});

test("class check Z1 (I1): a pending chain shows its latest click; [200, 429] settles on the first save's stored verdict", async () => {
  groups = ["fag"];
  const first = deferred();
  const second = deferred();
  postReply = replyQueue(first.reply, second.reply);
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  press('[data-quiz-verdict="bred"]');
  await settle();
  first.release(OK(1));
  await settle();
  // One save still in flight: the latest click stays pressed.
  expect([pressedVerdict(), lineState()]).toEqual(["bred", "saving"]);
  second.release({ status: 429, body: { code: "rate_limited", error: "x" } });
  await settle();
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "error"]);
  expect(posts.map((p) => [p.verdict, p.expectedRevision])).toEqual([["stemmer", 0], ["bred", 1]]);
});

test("class check S3 then S1 (defect A, I1): an earlier 422 whose retry fails does not hide the queued click that then saves", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "stored text", 1) }, question("q2")];
  const held = deferred();
  postReply = replyQueue(
    held.reply,
    { status: 500, body: { code: "store_failed", error: "x" } },
    { status: 422, body: { code: "scanner_refused", error: "x" } },
    OK(2),
  );
  await openQuiz();
  answerFirst();
  typeText("see 12345678901");
  press('[data-quiz-verdict="bred"]');
  press('[data-quiz-verdict="feil"]');
  await settle();
  held.release({ status: 422, body: { code: "scanner_refused", error: "x" } });
  await settle();
  // Each 422 is retried with the stored comment, never an empty one.
  expect(posts.map((p) => [p.verdict, p.comment, p.expectedRevision])).toEqual([
    ["bred", "see 12345678901", 1],
    ["bred", "stored text", 1],
    ["feil", "see 12345678901", 1],
    ["feil", "stored text", 1],
  ]);
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["feil", "comment-scanner-refused", "see 12345678901"]);
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(posts.at(-1)).toMatchObject({ verdict: "stemmer", expectedRevision: 2 });
});

test("class check K2: the verdict of a save still in flight, clicked again, sends nothing more", async () => {
  groups = ["fag"];
  const held = deferred();
  postReply = () => held.reply;
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  press('[data-quiz-verdict="stemmer"]');
  held.release(OK(1));
  await settle();
  expect(posts.length).toBe(1);
});

test("class check K5/Q1 (defect C, I4): a wiki switch drops the queued save and ignores the in-flight reply", async () => {
  groups = ["fag"];
  const held = deferred();
  postReply = replyQueue(held.reply, OK(1));
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  press('[data-quiz-verdict="bred"]');
  await settle();
  wikiName = "other-wiki";
  ctl.setQuizListing(true);
  await openQuiz();
  held.release(OK(7));
  await settle();
  expect(posts.map((p) => [p.wiki, p.verdict])).toEqual([[WIKI, "stemmer"]]);
  // The other wiki's question shares the key: nothing from the first wiki leaks into it.
  press('[data-quiz-pick="0"]');
  expect([pressedVerdict(), wrap().querySelector("[data-quiz-save-state]")?.getAttribute("data-quiz-save-state")]).toEqual([null, "none"]);
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect(posts.at(-1)).toMatchObject({ wiki: "other-wiki", verdict: "feil", expectedRevision: 0 });
});

test("class check K5/K6 (I4): a GET answered after a wiki switch seeds nothing", async () => {
  groups = ["fag"];
  let releaseGet!: () => void;
  const heldGet = new Promise<void>((r) => (releaseGet = r));
  getReply = (wiki) =>
    wiki === WIKI ? heldGet.then(() => ({ state: "ok", wiki, groups, questions: [{ ...question("q1"), mine: mineRow("stemmer", "from A", 3) }] })) : { state: "ok", wiki, groups, questions: [question("q1")] };
  ctl.renderQuiz();
  await settle();
  wikiName = "other-wiki";
  ctl.setQuizListing(true);
  await openQuiz();
  releaseGet();
  await settle();
  press('[data-quiz-pick="0"]');
  expect([pressedVerdict(), boxText()]).toEqual([null, ""]);
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(posts.map((p) => [p.wiki, p.verdict, p.expectedRevision])).toEqual([["other-wiki", "stemmer", 0]]);
});

test("class check S5 (defect D, I5): a configured scanner that fails is an error: no retry, nothing stored, the text kept", async () => {
  groups = ["fag"];
  postReply = () => ({ status: 503, body: { code: "scanner_unavailable", error: "the answer scanner failed" } });
  await openQuiz();
  answerFirst();
  typeText("a reason");
  press('[data-quiz-verdict="feil"]');
  await settle();
  const { quizWords } = await import("../components/wiki-quiz.ts");
  expect(posts.length).toBe(1);
  expect([pressedVerdict(), lineState(), saveLine(), boxText()]).toEqual([null, "error", quizWords("en").saveErrors.scanner_unavailable, "a reason"]);
});

test("class check S4a (defect E, I5): text typed while the never-stores refusal was in flight is kept", async () => {
  groups = ["fag"];
  const held = deferred();
  postReply = replyQueue(held.reply, OK(1));
  await openQuiz();
  answerFirst();
  typeText("a reason");
  press('[data-quiz-verdict="feil"]');
  typeText("a reason, and more");
  held.release({ status: 503, body: { code: "comments_not_stored", error: "x" } });
  await settle();
  expect(posts.map((p) => p.comment)).toEqual(["a reason", ""]);
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["feil", "comment-refused", "a reason, and more"]);
  expect(wrap().querySelector("[data-quiz-save]")).not.toBeNull();
});

test("class check S2 (I5): a 409 adopt keeps text this tab typed; «Lagre kommentaren» offers it again", async () => {
  groups = ["fag"];
  postReply = () => ({ status: 409, body: { code: "stale", error: "x", current: { verdict: "feil", option: null, comment: "from tab B", revision: 3, savedAt: 1 } } });
  await openQuiz();
  answerFirst();
  typeText("my reason");
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["feil", "stale", "my reason"]);
  expect(wrap().querySelector("[data-quiz-save]")).not.toBeNull();
});

test("class check K5 (I4): replies to a switched-away wiki change nothing: no 422 retry, no error line, no un-press", async () => {
  groups = ["fag"];
  const h1 = deferred();
  let failH2!: (e: Error) => void;
  const h2 = new Promise<PostReply>((_, reject) => (failH2 = reject));
  const h3 = deferred();
  postReply = replyQueue(h1.reply, h2, h3.reply);
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  press('[data-quiz-step="1"]');
  press('[data-quiz-pick="0"]');
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  wikiName = "other-wiki";
  ctl.setQuizListing(true);
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  h1.release({ status: 422, body: { code: "scanner_refused", error: "x" } });
  failH2(new TypeError("Failed to fetch"));
  await settle();
  expect(posts.map((p) => [p.wiki, p.id, p.verdict])).toEqual([[WIKI, "q1", "stemmer"], [WIKI, "q2", "stemmer"], ["other-wiki", "q1", "feil"]]);
  expect([pressedVerdict(), lineState()]).toEqual(["feil", "saving"]);
  h3.release(OK(1));
  await settle();
  expect([pressedVerdict(), lineState()]).toEqual(["feil", "saved"]);
  press('[data-quiz-step="1"]');
  press('[data-quiz-pick="0"]');
  expect(lineState()).toBe("none");
});

test("class check K5 (I4): a 422 retry answered after a wiki switch is not applied", async () => {
  groups = ["fag"];
  const retry = deferred();
  postReply = replyQueue({ status: 422, body: { code: "scanner_refused", error: "x" } }, retry.reply, OK(1));
  await openQuiz();
  answerFirst();
  typeText("see 12345678901");
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(posts.length).toBe(2);
  wikiName = "other-wiki";
  ctl.setQuizListing(true);
  await openQuiz();
  retry.release(OK(7));
  await settle();
  press('[data-quiz-pick="0"]');
  expect([pressedVerdict(), lineState(), boxText()]).toEqual([null, "none", ""]);
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect(posts.at(-1)).toMatchObject({ wiki: "other-wiki", verdict: "feil", comment: "", expectedRevision: 0 });
});

// Save-protocol follow-ups (the fag-quiz-save-followups PR's table, superseding
// #986's): K2u and I6 (after a network error every answer sends again), K7 (a
// save posts only text in sight), the edit counter of S1/S2/S4a (I5), and the
// two mutants left unpinned (own objection from the stored verdict, the
// no-answer guard).
const FAIL = () => Promise.reject(new TypeError("Failed to fetch"));

test("follow-up K2u (I6): after a network error the stored verdict, pressed again, is sent at the last known revision; its 409 corrects the tab", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  postReply = replyQueue(
    FAIL,
    { status: 409, body: { code: "stale", error: "x", current: { verdict: "feil", option: null, comment: "", revision: 2, savedAt: 2 } } },
    OK(3),
  );
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "error"]);
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  // The server held this tab's lost feil: a real S2, and the tab now shows it.
  expect([pressedVerdict(), lineState()]).toEqual(["feil", "stale"]);
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(posts.map((p) => [p.verdict, p.expectedRevision])).toEqual([["feil", 1], ["stemmer", 1], ["stemmer", 2]]);
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "saved"]);
});

test("follow-up K2u (I6): a reply that carries a row clears the unknown state; a refused one keeps it", async () => {
  groups = ["fag"];
  qs = [{ ...decide(), mine: { verdict: "usikker", option: 0, comment: "", savedAt: 1, revision: 1 } }];
  postReply = replyQueue(FAIL, { status: 429, body: { code: "rate_limited", error: "x" } }, OK(1));
  await openQuiz();
  click(el('[data-quiz-pick="1"]'));
  await settle();
  expect(pressedPick()).toBe("0");
  // Refused (429): the server still may hold pick 1, so pick 0 sends again.
  click(el('[data-quiz-pick="0"]'));
  await settle();
  click(el('[data-quiz-pick="0"]'));
  await settle();
  expect(posts.map((p) => [p.option, p.expectedRevision])).toEqual([[1, 1], [0, 1], [0, 1]]);
  expect([pressedPick(), lineState()]).toEqual(["0", "saved"]);
  // The 200 carried the row: the pressed pick is stored again and sends nothing.
  click(el('[data-quiz-pick="0"]'));
  await settle();
  expect(posts.length).toBe(3);
});

test("follow-up K7: a refused first «fag must decide» pick keeps typed text in sight, without «Lagre kommentaren»; the next pick sends that text", async () => {
  groups = ["fag"];
  qs = [decide()];
  const held = deferred();
  postReply = replyQueue(held.reply, { status: 503, body: { code: "scanner_unavailable", error: "x" } }, OK(1));
  await openQuiz();
  click(el('[data-quiz-pick="0"]'));
  typeText("a reason");
  held.release({ status: 429, body: { code: "rate_limited", error: "x" } });
  await settle();
  expect([pressedPick(), lineState(), boxText()]).toEqual([null, "error", "a reason"]);
  expect(wrap().querySelector("[data-quiz-save]")).toBeNull();
  click(el('[data-quiz-pick="1"]'));
  await settle();
  // Scanner down: refused again, the text still in sight; the user empties the box and the pick saves.
  expect([pressedPick(), lineState(), boxText()]).toEqual([null, "error", "a reason"]);
  typeText("");
  // P8b (D17): the box stays on a «fag must decide» card in Kontroll, empty: what is in sight is what is sent.
  expect(boxText()).toBe("");
  click(el('[data-quiz-pick="1"]'));
  await settle();
  expect(posts.map((p) => [p.option, p.comment])).toEqual([[0, ""], [1, "a reason"], [1, ""]]);
  expect([pressedPick(), lineState()]).toEqual(["1", "saved"]);
});

test("follow-up S1 (I5): text edited back to the old stored comment while the save is in flight is kept", async () => {
  groups = ["fag"];
  const held = deferred();
  postReply = replyQueue(held.reply);
  await openQuiz();
  answerFirst();
  typeText("new text");
  press('[data-quiz-verdict="feil"]');
  typeText("");
  held.release(OK(1));
  await settle();
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["feil", "saved", ""]);
  // The box differs from the stored "new text": «Lagre kommentaren» offers the empty one.
  expect(wrap().querySelector("[data-quiz-save]")).not.toBeNull();
});

test("follow-up S2 (I5): a 409 adopt moves an untouched box, also one typed and deleted back to its text at the click (D1)", async () => {
  groups = ["fag"];
  const adopt = { status: 409, body: { code: "stale", error: "x", current: { verdict: "feil", option: null, comment: "from tab B", revision: 3, savedAt: 1 } } };
  const held = deferred();
  postReply = replyQueue(adopt, held.reply);
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect([pressedVerdict(), boxText()]).toEqual(["feil", "from tab B"]);
  press('[data-quiz-verdict="bred"]');
  typeText("x");
  typeText("from tab B");
  held.release({ ...adopt, body: { ...adopt.body, current: { ...adopt.body.current, comment: "from tab C", revision: 4 } } });
  await settle();
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["feil", "stale", "from tab C"]);
});

test("follow-up S4a (I5): text retyped to the sent value during the never-stores refusal is cleared like untouched text (D1)", async () => {
  groups = ["fag"];
  const held = deferred();
  postReply = replyQueue(held.reply, OK(1));
  await openQuiz();
  answerFirst();
  typeText("a reason");
  press('[data-quiz-verdict="feil"]');
  typeText("a reaso");
  typeText("a reason");
  held.release({ status: 503, body: { code: "comments_not_stored", error: "x" } });
  await settle();
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["feil", "comment-refused", ""]);
});

test("follow-up: the own objection follows the stored verdict, not the pressed one of a save in flight", async () => {
  groups = ["fag"];
  const held = deferred();
  postReply = replyQueue(held.reply);
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([pressedVerdict(), chip()]).toEqual(["feil", "confirmed"]);
  held.release(OK(1));
  await settle();
  expect(chip()).toBe("objection");
});

test("follow-up: «Lagre kommentaren» with no answer pressed sends nothing", async () => {
  groups = ["fag"];
  await openQuiz();
  answerFirst();
  typeText("a reason");
  expect(wrap().querySelector("[data-quiz-save]")).toBeNull();
  // A stray button (a repaint the click raced): the controller itself refuses.
  const stray = document.createElement("button");
  stray.setAttribute("data-quiz-save", "");
  el(".wiki-quiz-fb").appendChild(stray);
  click(stray);
  await settle();
  expect(posts).toEqual([]);
});

// Fix round 1 batch 1 (#988): D1 a box back to its text at the queue is
// untouched; D2/D3 a queued save equal to the known stored row is dropped (Q1a).
test("fix D1 (S2, I5): text typed and deleted during a save leaves the box untouched; a 409 moves it and the next click posts the adopted comment", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "c0", 1) }, question("q2")];
  const held = deferred();
  postReply = replyQueue(held.reply, OK(3));
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  typeText("c0x");
  typeText("c0");
  held.release({ status: 409, body: { code: "stale", error: "x", current: { verdict: "stemmer", option: null, comment: "c1", revision: 2, savedAt: 2 } } });
  await settle();
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["stemmer", "stale", "c1"]);
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect(posts.map((p) => [p.verdict, p.comment])).toEqual([["feil", "c0"], ["feil", "c1"]]);
});

test("fix D1 (S2, I5): text edited back to the old stored comment, away from its text at the queue, is kept", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "x", 1) }, question("q2")];
  const held = deferred();
  postReply = replyQueue(held.reply);
  await openQuiz();
  answerFirst();
  typeText("y");
  press('[data-quiz-verdict="feil"]');
  typeText("x");
  held.release({ status: 409, body: { code: "stale", error: "x", current: { verdict: "stemmer", option: null, comment: "z", revision: 2, savedAt: 2 } } });
  await settle();
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["stemmer", "stale", "x"]);
});

test("fix D2 (K2u, Q1a): the pressed verdict clicked 3 times after a network error posts once; the queued duplicates are dropped", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  const held = deferred();
  postReply = replyQueue(FAIL, held.reply);
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "error"]);
  press('[data-quiz-verdict="stemmer"]');
  press('[data-quiz-verdict="stemmer"]');
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  held.release(OK(1));
  await settle();
  expect(posts.map((p) => [p.verdict, p.expectedRevision])).toEqual([["feil", 1], ["stemmer", 1]]);
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "saved"]);
});

test("fix D2 (K2u, Q1a): the pressed «fag must decide» pick clicked 3 times after a network error posts once", async () => {
  groups = ["fag"];
  qs = [{ ...decide(), mine: { verdict: "usikker", option: 0, comment: "", savedAt: 1, revision: 1 } }];
  const held = deferred();
  postReply = replyQueue(FAIL, held.reply);
  await openQuiz();
  click(el('[data-quiz-pick="1"]'));
  await settle();
  expect(pressedPick()).toBe("0");
  click(el('[data-quiz-pick="0"]'));
  click(el('[data-quiz-pick="0"]'));
  click(el('[data-quiz-pick="0"]'));
  await settle();
  held.release(OK(1));
  await settle();
  expect(posts.map((p) => [p.option, p.expectedRevision])).toEqual([[1, 1], [0, 1]]);
  expect([pressedPick(), lineState()]).toEqual(["0", "saved"]);
});

test("fix D3 (Q1a): a duplicate queued behind a re-send that stores the row is not posted, so a 429 can never mark it an error", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  const held = deferred();
  postReply = replyQueue(FAIL, held.reply, { status: 429, body: { code: "rate_limited", error: "x" } });
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  press('[data-quiz-verdict="stemmer"]');
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  held.release(OK(1));
  await settle();
  expect(posts.length).toBe(2);
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "saved"]);
});

test("fix D2 (Q1a, Z1): a click back to the stored verdict behind a refused save posts nothing and shows saved", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  const held = deferred();
  postReply = replyQueue(held.reply);
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  press('[data-quiz-verdict="stemmer"]');
  held.release({ status: 429, body: { code: "rate_limited", error: "x" } });
  await settle();
  expect(posts.map((p) => p.verdict)).toEqual(["feil"]);
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "saved"]);
});

test("fix D1 (I5, pending > 0): a box an earlier reply moved, with no edit, is still untouched for the save queued behind it", async () => {
  groups = ["fag"];
  const held = deferred();
  const adopt = { status: 409, body: { code: "stale", error: "x", current: { verdict: "usikker", option: null, comment: "c1", revision: 2, savedAt: 2 } } };
  postReply = replyQueue(held.reply, OK(1), adopt);
  await openQuiz();
  answerFirst();
  typeText("a reason");
  press('[data-quiz-verdict="feil"]');
  press('[data-quiz-verdict="bred"]');
  held.release({ status: 503, body: { code: "comments_not_stored", error: "x" } });
  await settle();
  // S4a emptied the box (no input event); bred's own 409 then moves it to the adopted comment.
  expect(posts.map((p) => [p.verdict, p.comment])).toEqual([["feil", "a reason"], ["feil", ""], ["bred", "a reason"]]);
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["usikker", "stale", "c1"]);
});

// Fix round 1 batch 2: the reply to a K2u re-send clears the S7 unknown state
// directly, so K2 (the pressed, stored answer sends nothing) applies again.
test("fix round 1 batch 2 (S7, K2u, K2): a 409 to the re-send adopts another row; that adopted verdict, pressed, posts nothing", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  postReply = replyQueue(FAIL, { status: 409, body: { code: "stale", error: "x", current: { verdict: "bred", option: null, comment: "", revision: 2, savedAt: 2 } } });
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "error"]);
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect([pressedVerdict(), lineState()]).toEqual(["bred", "stale"]);
  press('[data-quiz-verdict="bred"]');
  await settle();
  expect(posts.map((p) => [p.verdict, p.expectedRevision])).toEqual([["feil", 1], ["stemmer", 1]]);
  expect(pressedVerdict()).toBe("bred");
});

test("fix round 1 batch 2 (S7, K2u, K2): a 200 to the re-send stores the row; the same verdict, pressed again, posts nothing", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  postReply = replyQueue(FAIL, OK(2));
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "error"]);
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "saved"]);
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(posts.map((p) => [p.verdict, p.expectedRevision])).toEqual([["feil", 1], ["stemmer", 1]]);
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "saved"]);
});

// Fix round 2: Q1a also drops a duplicate whose click comment a reply already
// answered for the stored answer (`rowSave`), so a refused comment's K2u
// duplicates post once; the gen/epoch check (Q1) runs before it; it compares
// the click's comment, never the live box.
const SCANNER_REFUSED: PostReply = { status: 422, body: { code: "scanner_refused", error: "x" } };
const NEVER_STORES: PostReply = { status: 503, body: { code: "comments_not_stored", error: "x" } };

test("fix round 2 F1 (K2u, Q1a, S3a): after a network error, 3 clicks on the pressed verdict with a refused comment post the first send and its retry, no more", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  let first = true;
  postReply = (b) => {
    if (first) return (first = false), FAIL();
    return b.comment === "bad" ? SCANNER_REFUSED : OK(1);
  };
  await openQuiz();
  answerFirst();
  typeText("bad");
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "error"]);
  press('[data-quiz-verdict="stemmer"]');
  press('[data-quiz-verdict="stemmer"]');
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(posts.map((p) => [p.verdict, p.comment, p.expectedRevision])).toEqual([
    ["feil", "bad", 1],
    ["stemmer", "bad", 1],
    ["stemmer", "", 1],
  ]);
  // The dropped duplicates say what their post would: the comment is still refused.
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["stemmer", "comment-scanner-refused", "bad"]);
});

test("fix round 2 F1 (K2u, Q1a, S4a): on an instance that never stores comments, 3 clicks after a network error post the first send and its retry, no more", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  let first = true;
  postReply = (b) => {
    if (first) return (first = false), FAIL();
    return b.comment ? NEVER_STORES : OK(1);
  };
  await openQuiz();
  answerFirst();
  typeText("bad");
  press('[data-quiz-verdict="feil"]');
  await settle();
  press('[data-quiz-verdict="stemmer"]');
  press('[data-quiz-verdict="stemmer"]');
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(posts.map((p) => [p.verdict, p.comment, p.expectedRevision])).toEqual([
    ["feil", "bad", 1],
    ["stemmer", "bad", 1],
    ["stemmer", "", 1],
  ]);
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["stemmer", "comment-refused", ""]);
});

test("fix round 2 F2 (Q1 before Q1a): a save queued before a 409 that adopts its own verdict is dropped by Q1, so the line stays stale", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  const held = deferred();
  postReply = replyQueue(held.reply);
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  press('[data-quiz-verdict="bred"]');
  held.release({ status: 409, body: { code: "stale", error: "x", current: { verdict: "bred", option: null, comment: "", revision: 2, savedAt: 2 } } });
  await settle();
  expect(posts.map((p) => p.verdict)).toEqual(["feil"]);
  expect([pressedVerdict(), lineState()]).toEqual(["bred", "stale"]);
});

test("fix round 2 F3 (Q1a, click text): a save queued with «y» posts «y» though the box is back at the stored «x» before its turn", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "x", 1) }, question("q2")];
  const held = deferred();
  postReply = replyQueue(held.reply, OK(2));
  await openQuiz();
  answerFirst();
  expect(boxText()).toBe("x");
  press('[data-quiz-verdict="feil"]');
  typeText("y");
  press('[data-quiz-verdict="stemmer"]');
  typeText("x");
  held.release({ status: 429, body: { code: "rate_limited", error: "x" } });
  await settle();
  expect(posts.map((p) => [p.verdict, p.comment, p.expectedRevision])).toEqual([
    ["feil", "x", 1],
    ["stemmer", "y", 1],
  ]);
  expect([pressedVerdict(), lineState()]).toEqual(["stemmer", "saved"]);
});

test("fix round 2 F1 (Q1a × S2): a 409 adopt clears the refused-comment record, so «Lagre kommentaren» with that text posts again", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  const adopt = { status: 409, body: { code: "stale", error: "x", current: { verdict: "feil", option: null, comment: "", revision: 3, savedAt: 3 } } };
  postReply = replyQueue(SCANNER_REFUSED, OK(2), adopt, SCANNER_REFUSED, OK(3));
  await openQuiz();
  answerFirst();
  typeText("bad");
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["feil", "comment-scanner-refused", "bad"]);
  press('[data-quiz-verdict="bred"]');
  await settle();
  expect([pressedVerdict(), lineState(), boxText()]).toEqual(["feil", "stale", "bad"]);
  click(el("[data-quiz-save]"));
  await settle();
  expect(posts.map((p) => [p.verdict, p.comment, p.expectedRevision])).toEqual([
    ["feil", "bad", 1],
    ["feil", "", 1],
    ["bred", "bad", 2],
    ["feil", "bad", 3],
    ["feil", "", 3],
  ]);
  expect([pressedVerdict(), lineState()]).toEqual(["feil", "comment-scanner-refused"]);
});

test("fix round 2 F1 (Q1a × K5/K6): a refused-comment record from one wiki never drops a save in another wiki with the same question key", async () => {
  groups = ["fag"];
  getReply = (wiki) => ({ state: "ok", wiki, groups, questions: [{ ...question("q1"), mine: mineRow("stemmer", "", wiki === WIKI ? 1 : 5) }] });
  postReply = (b) => (b.comment === "bad" ? SCANNER_REFUSED : OK(b.wiki === WIKI ? 1 : 5));
  await openQuiz();
  answerFirst();
  typeText("bad");
  click(el("[data-quiz-save]"));
  await settle();
  expect(lineState()).toBe("comment-scanner-refused");
  wikiName = "other-wiki";
  ctl.setQuizListing(true);
  await openQuiz();
  answerFirst();
  typeText("bad");
  click(el("[data-quiz-save]"));
  await settle();
  expect(posts.map((p) => [p.wiki, p.comment, p.expectedRevision])).toEqual([
    [WIKI, "bad", 1],
    [WIKI, "", 1],
    ["other-wiki", "bad", 5],
    ["other-wiki", "", 5],
  ]);
  expect(lineState()).toBe("comment-scanner-refused");
});

// D13 fix round 2: the others' block waits for a row the server confirmed
// stored, never for a pressed verdict whose save failed.
const othersOf = () => ({ counts: [{ verdict: "feil", option: null, fag: 1, other: 0 }], comments: [] });
const hasOthers = () => wrap().querySelector("[data-quiz-others]") !== null;

test("D13 round 2: a refused save or a 409 with no stored row shows no others' block; a 200 then shows it", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), others: othersOf() }, question("q2")];
  postReply = replyQueue(
    { status: 429, body: { code: "rate_limited", error: "x" } },
    { status: 409, body: { code: "stale", error: "x", current: null } },
    OK(1),
  );
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([lineState(), hasOthers()]).toEqual(["error", false]);
  press('[data-quiz-verdict="bred"]');
  await settle();
  expect(hasOthers()).toBe(false);
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(hasOthers()).toBe(true);
});

test("D13 round 2: the GET's `mine` shows the others' block once the question is answered", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), others: othersOf(), mine: mineRow("stemmer", "", 1) }, question("q2")];
  await openQuiz();
  answerFirst();
  expect(hasOthers()).toBe(true);
});

test("D13 round 2: a verdict pressed while its save is still in flight shows no others' block", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), others: othersOf() }, question("q2")];
  const held = deferred();
  postReply = () => held.reply;
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="feil"]');
  await settle();
  expect([pressedVerdict(), hasOthers()]).toEqual(["feil", false]);
  held.release(OK(1));
  await settle();
  expect(hasOthers()).toBe(true);
});

// D14: Kontroll grouped with a dropdown, drafts in Øv, the quiz full page.
const GROUP_BY_KEY = "muninn.wiki.quizGroupBy.v1";
const DRAFTS_KEY = "muninn.wiki.quizDrafts.v1";
const DRAFT_SCORE_KEY = `muninn.wiki.quizDraftScore.${WIKI}`;
/** Bank order a, d1, b, c. Tema: d1 | Ferries a, c | Cargo b. Hva som trengs: d1 | utdatert b, c | stemmer a. */
const mixed = (): QuizQuestionView[] => [
  { ...question("a"), topic: "Ferries", confluence: { status: "stemmer" } },
  { ...decide(), topic: "Ferries" },
  { ...question("b"), topic: "Cargo", confluence: { status: "utdatert" }, status: "draft", ov: false },
  { ...question("c"), topic: "Ferries", confluence: { status: "utdatert" }, status: "stale", ov: false },
];
const cardId = () => el("[data-quiz-key]")?.getAttribute("data-quiz-key")?.replace(/^bank\/demo\.md#([^@]+)@.*$/, "$1") ?? "summary";
const listIds = () => Array.from(wrap().querySelectorAll("[data-quiz-go] .t"), (t) => t.textContent!.replace(/^Question (.+)\?$/, "$1"));
/** Walk Neste to the summary: the ids the cards show. */
const walk = () => {
  const seen = [cardId()];
  while (wrap().querySelector("[data-quiz-key]")) {
    click(el('[data-quiz-step="1"]'));
    seen.push(cardId());
  }
  return seen;
};
const reopen = async () => {
  ctl.resetQuizForTest();
  ctl.initQuiz(deps);
  document.body.innerHTML = '<div id="wikiList"></div><div id="articleWrap"></div><div id="connBody"></div>';
  ctl.setQuizListing(true);
  await openQuiz();
};
const choose = (sel: string, apply: (el: HTMLInputElement & HTMLSelectElement) => void) => {
  const box = el(sel) as HTMLInputElement & HTMLSelectElement;
  box.focus();
  apply(box);
  expect(ctl.handleQuizInput(box)).toBe(true);
};

test("D14: the «Grupper etter» select keeps the current question, keeps focus, and persists; a malformed value is Tema", async () => {
  groups = ["fag"];
  qs = mixed();
  await openQuiz();
  expect(listIds()).toEqual(["d1", "a", "c", "b"]);
  click(el('[data-quiz-go="1"]'));
  expect(cardId()).toBe("a");
  choose("[data-quiz-group-by]", (s) => (s.value = "behov"));
  expect(listIds()).toEqual(["d1", "b", "c", "a"]);
  expect(cardId()).toBe("a");
  expect(el('[data-quiz-go][aria-current="true"]').getAttribute("data-quiz-go")).toBe("3");
  expect(el(".wiki-quiz-card .pos").textContent).toBe("4 of 4");
  expect(focused()).toBe("SELECT data-quiz-group-by=");
  expect(localStorage.getItem(GROUP_BY_KEY)).toBe("behov");
  await reopen();
  expect((el("[data-quiz-group-by]") as HTMLSelectElement).value).toBe("behov");
  expect(listIds()).toEqual(["d1", "b", "c", "a"]);
  localStorage.setItem(GROUP_BY_KEY, "{bogus");
  await reopen();
  expect((el("[data-quiz-group-by]") as HTMLSelectElement).value).toBe("tema");
  expect(listIds()).toEqual(["d1", "a", "c", "b"]);
});

test("D14: Neste walks the grouped order, in both groupings", async () => {
  groups = ["fag"];
  qs = mixed();
  await openQuiz();
  expect(walk()).toEqual(["d1", "a", "c", "b", "summary"]);
  click(el('[data-quiz-step="-1"]'));
  choose("[data-quiz-group-by]", (s) => (s.value = "behov"));
  click(el('[data-quiz-go="0"]'));
  expect(walk()).toEqual(["d1", "b", "c", "a", "summary"]);
});

test("D14: a group opened or closed by hand stays so over a repaint, with focus on its summary", async () => {
  groups = ["fag"];
  qs = mixed();
  await openQuiz();
  const isOpen = (key: string) => el(`[data-quiz-group="${key}"]`).parentElement!.hasAttribute("open");
  expect([isOpen("fag"), isOpen("topic:Ferries"), isOpen("topic:Cargo")]).toEqual([true, false, false]);
  press('[data-quiz-group="topic:Cargo"]');
  press('[data-quiz-group="fag"]');
  expect(focused()).toBe("SUMMARY data-quiz-group=fag");
  expect([isOpen("fag"), isOpen("topic:Ferries"), isOpen("topic:Cargo")]).toEqual([false, false, true]);
  // A repaint (an answer) keeps them; Neste into a closed group opens it.
  click(el('[data-quiz-pick="0"]'));
  await settle();
  expect([isOpen("fag"), isOpen("topic:Cargo")]).toEqual([false, true]);
  // Ferries opened and closed again by hand: Neste into it opens it all the same.
  press('[data-quiz-group="topic:Ferries"]');
  press('[data-quiz-group="topic:Ferries"]');
  expect(isOpen("topic:Ferries")).toBe(false);
  click(el('[data-quiz-step="1"]'));
  expect([cardId(), isOpen("topic:Ferries")]).toEqual(["a", true]);
});

test("D14: Øv takes in a member's drafts; the toggle turns them off, keeps focus, and persists", async () => {
  groups = ["fag"];
  qs = mixed();
  await openQuiz();
  click(el('[data-quiz-mode="ov"]'));
  expect(listIds()).toEqual(["a", "b", "c"]);
  expect(wrap().querySelector("[data-quiz-drafts-marker]")).not.toBeNull();
  choose("[data-quiz-drafts]", (b) => (b.checked = false));
  expect(listIds()).toEqual(["a"]);
  expect(wrap().querySelector("[data-quiz-drafts-marker]")).toBeNull();
  expect(focused()).toBe("INPUT data-quiz-drafts=");
  expect(localStorage.getItem(DRAFTS_KEY)).toBe("off");
  await reopen();
  click(el('[data-quiz-mode="ov"]'));
  expect(listIds()).toEqual(["a"]);
  expect((el("[data-quiz-drafts]") as HTMLInputElement).checked).toBe(false);
  choose("[data-quiz-drafts]", (b) => (b.checked = true));
  expect(listIds()).toEqual(["a", "b", "c"]);
  expect(localStorage.getItem(DRAFTS_KEY)).toBeNull();
});

test("D14: a draft's Øv pick is kept apart from the confirmed score; the confirmed round does not see it", async () => {
  groups = ["fag"];
  qs = mixed();
  await openQuiz();
  click(el('[data-quiz-mode="ov"]'));
  click(el('[data-quiz-pick="0"]'));
  click(el('[data-quiz-step="1"]'));
  expect(cardId()).toBe("b");
  click(el('[data-quiz-pick="1"]'));
  const keyA = keyOf(qs[0]!);
  const keyB = keyOf(qs[2]!);
  expect(stored()).toEqual({ [keyA]: 0 });
  expect(JSON.parse(localStorage.getItem(DRAFT_SCORE_KEY) ?? "{}")).toEqual({ [keyB]: 1 });
  // The draft round's summary counts both; the confirmed round only its own.
  click(el('[data-quiz-go="2"]'));
  click(el('[data-quiz-step="1"]'));
  expect(el('[data-quiz-summary="ov"] h2').textContent).toBe("1 of 3 right");
  choose("[data-quiz-drafts]", (b) => (b.checked = false));
  click(el('[data-quiz-go="0"]'));
  click(el('[data-quiz-step="1"]'));
  expect(el('[data-quiz-summary="ov"] h2').textContent).toBe("1 of 1 right");
  expect(wrap().querySelector("[data-quiz-summary-drafts]")).toBeNull();
});

test("D14: a viewer in no group gets no toggle and writes no draft score, whatever the stored preference (D6)", async () => {
  localStorage.setItem(DRAFTS_KEY, "off");
  qs = mixed().filter((q) => q.ov);
  await openQuiz();
  expect(wrap().querySelector("[data-quiz-drafts]")).toBeNull();
  expect(wrap().querySelector("[data-quiz-group-by]")).toBeNull();
  expect(listIds()).toEqual(["a"]);
  click(el('[data-quiz-pick="1"]'));
  expect(stored()).toEqual({ [keyOf(qs[0]!)]: 1 });
  expect(localStorage.getItem(DRAFT_SCORE_KEY)).toBeNull();
});

test("D14: opening the quiz enters the reader's focus mode; Esc leaves it, and no repaint or re-render of the same visit forces it back", async () => {
  const panes = await import("../components/wiki-pane-toggle.ts");
  const view = await import("../components/wiki-pane-view.ts");
  document.body.innerHTML = '<div class="wiki-layout"><div id="wikiList"></div><div id="articleWrap"></div><div id="connBody"></div></div>';
  panes.initPaneToggles();
  const layout = document.querySelector(".wiki-layout")!;
  groups = ["fag"];
  await openQuiz();
  expect(layout.classList.contains("focus-mode")).toBe(true);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(layout.classList.contains("focus-mode")).toBe(false);
  click(el('[data-quiz-pick="0"]'));
  await settle();
  ctl.renderQuiz();
  await settle();
  expect(layout.classList.contains("focus-mode")).toBe(false);
  // Another view, then the quiz again: a new visit opens full page again.
  view.enterView("page", "concepts/One.md");
  ctl.renderQuiz();
  expect(layout.classList.contains("focus-mode")).toBe(true);
});

test("the first page ends the quiz's full page: the Focus button is up again, and the width is told of once", async () => {
  const panes = await import("../components/wiki-pane-toggle.ts");
  document.body.innerHTML = '<div class="wiki-layout"><button data-pane-toggle="focus" aria-pressed="false"></button><div id="wikiList"></div><div id="articleWrap"></div><div id="connBody"></div></div>';
  panes.initPaneToggles();
  const now = () => [document.querySelector(".wiki-layout")!.classList.contains("focus-mode"), document.querySelector("button")!.getAttribute("aria-pressed")];
  groups = ["fag"];
  await openQuiz();
  expect(now()).toEqual([true, "true"]);
  let resized = 0;
  const count = () => void resized++;
  window.addEventListener("resize", count);
  panes.endViewFocusMode();
  // Nothing left to end.
  panes.endViewFocusMode();
  window.removeEventListener("resize", count);
  expect([...now(), resized]).toEqual([false, "false", 1]);
});

// Fix round 1 (#992 review).
test("D14 fix 1: Neste in Øv onto a draft of a group opened by hand in Kontroll leaves that group open", async () => {
  groups = ["fag"];
  qs = mixed();
  await openQuiz();
  const isOpen = (key: string) => el(`[data-quiz-group="${key}"]`).parentElement!.hasAttribute("open");
  expect(isOpen("topic:Cargo")).toBe(false);
  click(el('[data-quiz-group="topic:Cargo"]'));
  expect(isOpen("topic:Cargo")).toBe(true);
  click(el('[data-quiz-mode="ov"]'));
  click(el('[data-quiz-step="1"]'));
  expect(cardId()).toBe("b");
  click(el('[data-quiz-mode="kontroll"]'));
  expect(cardId()).toBe("d1");
  expect(isOpen("topic:Cargo")).toBe(true);
});

test("D14 fix 2: «Start på nytt» after a round with drafts clears the draft score too", async () => {
  groups = ["fag"];
  qs = mixed();
  await openQuiz();
  click(el('[data-quiz-mode="ov"]'));
  click(el('[data-quiz-pick="0"]'));
  click(el('[data-quiz-step="1"]'));
  click(el('[data-quiz-pick="1"]'));
  expect(JSON.parse(localStorage.getItem(DRAFT_SCORE_KEY) ?? "{}")).toEqual({ [keyOf(qs[2]!)]: 1 });
  click(el('[data-quiz-go="2"]'));
  click(el('[data-quiz-step="1"]'));
  click(el("[data-quiz-restart]"));
  expect(localStorage.getItem(DRAFT_SCORE_KEY)).toBeNull();
  expect(localStorage.getItem(SCORE_KEY)).toBeNull();
  // And the draft shows unanswered again.
  click(el('[data-quiz-go="1"]'));
  expect(wrap().querySelector(".wiki-quiz-verdict")).toBeNull();
});

test("D14 fix 3: another tab's draft pick (a storage event on the draft-score key) reaches this tab", async () => {
  groups = ["fag"];
  qs = mixed();
  await openQuiz();
  click(el('[data-quiz-mode="ov"]'));
  click(el('[data-quiz-go="1"]'));
  expect(cardId()).toBe("b");
  expect(wrap().querySelector(".wiki-quiz-verdict")).toBeNull();
  // Another tab answers b: this tab's held draft picks are stale until the event.
  localStorage.setItem(DRAFT_SCORE_KEY, JSON.stringify({ [keyOf(qs[2]!)]: 0 }));
  window.dispatchEvent(new StorageEvent("storage", { key: DRAFT_SCORE_KEY }));
  expect(cardId()).toBe("b");
  expect(wrap().querySelector(".wiki-quiz-verdict")).not.toBeNull();
});

// P7: coming back to Kontroll.
const shownKey = () => wrap().querySelector("[data-quiz-key]")?.getAttribute("data-quiz-key");
const PICKS_KEY = `muninn.wiki.quizKontrollPicks.${WIKI}`;
const SEEN_KEY = `muninn.wiki.quizSeen.${WIKI}`;

/** A reload: the tab's state goes, this browser's localStorage stays. */
async function reload(): Promise<void> {
  ctl.resetQuizForTest();
  ctl.initQuiz(deps);
  ctl.setQuizListing(true);
  document.body.innerHTML = '<div id="wikiList"></div><div id="articleWrap"></div><div id="connBody"></div>';
  await openQuiz();
}

test("P7: a first load opens Kontroll at the first question the viewer has not judged; none judged stays at the first", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  await openQuiz();
  expect(shownKey()).toBe(keyOf(qs[1]!));
  qs = QS;
  await reload();
  expect(shownKey()).toBe(keyOf(QS[0]!));
});

test("P7: the pick before the key is kept in this browser only: a reload shows it as «ditt svar», the POST never carries it", async () => {
  groups = ["fag"];
  await openQuiz();
  press('[data-quiz-pick="1"]');
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(JSON.parse(localStorage.getItem(PICKS_KEY) ?? "{}")).toEqual({ [keyOf(QS[0]!)]: 1 });
  expect(posts.map((p) => "option" in p)).toEqual([false]);
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  await reload();
  press('[data-quiz-go="0"]');
  expect(el('[data-quiz-pick="1"]').querySelector(".yours")).not.toBeNull();
  expect(el('[data-quiz-pick="1"]').classList.contains("wrong")).toBe(true);
  expect(el('[data-quiz-verdict="stemmer"]').getAttribute("aria-pressed")).toBe("true");
  // Picked wrong, then said the key holds: the mirror note.
  expect(wrap().querySelector("[data-quiz-mirror]")).not.toBeNull();
});

test("P7: a kept pick for an edited question (new hash) is dropped on the next write and never shown", async () => {
  groups = ["fag"];
  localStorage.setItem(PICKS_KEY, JSON.stringify({ "bank/demo.md#q1@old-hash": 1 }));
  await openQuiz();
  expect(wrap().querySelector("[data-quiz-verdict]")).toBeNull();
  press('[data-quiz-pick="0"]');
  expect(JSON.parse(localStorage.getItem(PICKS_KEY) ?? "{}")).toEqual({ [keyOf(QS[0]!)]: 0 });
});

test("P7: «Neste ikke-vurderte» skips judged questions and wraps to the first unjudged", async () => {
  groups = ["fag"];
  qs = [question("q1"), { ...question("q2"), mine: mineRow("stemmer", "", 1) }, question("q3")];
  await openQuiz();
  expect(shownKey()).toBe(keyOf(qs[0]!));
  press("[data-quiz-next-todo]");
  expect(shownKey()).toBe(keyOf(qs[2]!));
  press("[data-quiz-next-todo]");
  expect(shownKey()).toBe(keyOf(qs[0]!));
});

test("P7: a filter narrows the list and keeps the question on screen; a wiki switch resets it", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, question("q2")];
  await openQuiz();
  press('[data-quiz-filter="todo"]');
  expect(el('[data-quiz-filter="todo"]').getAttribute("aria-pressed")).toBe("true");
  expect(wrap().querySelector('[data-quiz-go="0"]')).toBeNull();
  expect(shownKey()).toBe(keyOf(qs[1]!));
  wikiName = "other";
  ctl.setQuizListing(true);
  wikiName = WIKI;
  ctl.setQuizListing(true);
  await openQuiz();
  expect(el('[data-quiz-filter="alle"]').getAttribute("aria-pressed")).toBe("true");
});

test("P7: a comment saved after this browser's previous visit is new; the visit is then recorded", async () => {
  groups = ["fag"];
  localStorage.setItem(SEEN_KEY, "200");
  const others = { counts: [{ verdict: "feil", option: null, fag: 1, other: 0 }], comments: [{ name: "Kari", groups: ["fag"], verdict: "feil", option: null, comment: "after", savedAt: 300 }] };
  qs = [{ ...question("q1"), others, mine: mineRow("stemmer", "", 1) }, question("q2")];
  await openQuiz();
  expect(wrap().querySelector('[data-quiz-tag="new"]')?.textContent).toMatch(/^1 (ny kommentar|new comment)$/);
  expect(Number(localStorage.getItem(SEEN_KEY))).toBeGreaterThan(300);
  await reload();
  expect(wrap().querySelector('[data-quiz-tag="new"]')).toBeNull();
});

test("fix round 1: a filter pressed in the filter bar keeps focus there, though the welcome line links to the same filter", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, { ...question("q2"), mineEarlier: true }];
  await openQuiz();
  expect(wrap().querySelector('.wiki-quiz-welcome button')).not.toBeNull();
  press('.wiki-quiz-filters [data-quiz-filter="chg"]');
  expect(document.activeElement?.closest(".wiki-quiz-filters")).not.toBeNull();
  expect(el('.wiki-quiz-filters [data-quiz-filter="chg"]').getAttribute("aria-pressed")).toBe("true");
});

test("fix round 1 batch 2: switching to another wiki and back in the same tab keeps «Nytt siden sist»: one visit per wiki per page load", async () => {
  groups = ["fag"];
  localStorage.setItem(SEEN_KEY, "200");
  const others = { counts: [{ verdict: "feil", option: null, fag: 1, other: 0 }], comments: [{ name: "Kari", groups: ["fag"], verdict: "feil", option: null, comment: "after", savedAt: 300 }] };
  getReply = (wiki) => ({ state: "ok", wiki, groups, questions: wiki === WIKI ? [{ ...question("q1"), others, mine: mineRow("stemmer", "", 1) }, question("q2")] : [question("q1")] });
  await openQuiz();
  expect(wrap().querySelector('[data-quiz-tag="new"]')).not.toBeNull();
  wikiName = "other";
  ctl.setQuizListing(true);
  await openQuiz();
  wikiName = WIKI;
  ctl.setQuizListing(true);
  await openQuiz();
  expect(wrap().querySelector('[data-quiz-tag="new"]')).not.toBeNull();
});

test("fix round 1 batch 2: a welcome link sets the filter, the bar shows it pressed, and focus stays on the link", async () => {
  groups = ["fag"];
  qs = [{ ...question("q1"), mine: mineRow("stemmer", "", 1) }, { ...question("q2"), mineEarlier: true }];
  await openQuiz();
  press('.wiki-quiz-welcome [data-quiz-welcome-filter="chg"]');
  expect(el('.wiki-quiz-filters [data-quiz-filter="chg"]').getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement?.getAttribute("data-quiz-welcome-filter")).toBe("chg");
});

test("fix round 2: a wiki named like an Object.prototype member («constructor») still reads its previous visit", async () => {
  groups = ["fag"];
  wikiName = "constructor";
  ctl.setQuizListing(true);
  localStorage.setItem("muninn.wiki.quizSeen.constructor", "200");
  const others = { counts: [{ verdict: "feil", option: null, fag: 1, other: 0 }], comments: [{ name: "Kari", groups: ["fag"], verdict: "feil", option: null, comment: "after", savedAt: 300 }] };
  getReply = (wiki) => ({ state: "ok", wiki, groups, questions: [{ ...question("q1"), others, mine: mineRow("stemmer", "", 1) }, question("q2")] });
  await openQuiz();
  expect(wrap().querySelector('[data-quiz-tag="new"]')).not.toBeNull();
});

// P8: the «Oversikt» tab.
function overviewBody() {
  const row = (person: number, verdict: string, comment = "") => ({ person, verdict, option: null, comment, savedAt: 1, current: true, groups: ["fag"] });
  const base = { file: "bank/demo.md", topic: "Demo", audience: "fag", fagDecides: false, options: [], status: "draft", pageChanged: false, stemmer: 0, objections: 0, storedObjections: 0, bankObjection: false, picks: [] };
  return {
    state: "ok",
    wiki: WIKI,
    total: 2,
    questions: [
      { ...base, id: "q1", hash: "h-q1", question: "Question q1?", next: "ready", stemmer: 1, disagreement: null, rows: [row(0, "stemmer")] },
      { ...base, id: "q2", hash: "h-q2", question: "Question q2?", next: "objection", objections: 1, disagreement: "fag", rows: [row(0, "stemmer"), row(1, "feil", "Not so")] },
    ],
    people: [
      { name: "Ada Demo", groups: ["fag"], you: true, judged: 2, lastActive: 1, verdicts: { stemmer: 2, feil: 0, bred: 0, usikker: 0 }, picks: 0 },
      { name: "Bo Demo", groups: ["fag"], you: false, judged: 1, lastActive: 1, verdicts: { stemmer: 0, feil: 1, bred: 0, usikker: 0 }, picks: 0 },
    ],
  };
}

test("P8: a group member's third tab fetches the overview once per entry, not per repaint, and leaves the save state alone", async () => {
  groups = ["fag"];
  await openQuiz();
  press('[data-quiz-mode="oversikt"]');
  expect(el('[data-quiz-mode="oversikt"]').getAttribute("aria-pressed")).toBe("true");
  expect(wrap().querySelector('[data-quiz-ov-state="loading"]')).not.toBeNull();
  await settle();
  expect(wrap().querySelector('[data-quiz-ov-state="ok"]')).not.toBeNull();
  expect(el('[data-quiz-mode="kontroll"]').getAttribute("aria-pressed")).toBe("false");
  expect(focused()).toBe("BUTTON data-quiz-mode=oversikt");
  expect(overviewGets).toBe(1);
  // A KPI and a row toggle repaint without a fetch.
  press('[data-quiz-kpi="objection"]');
  press('[data-quiz-ov-toggle="bank/demo.md#q2"]');
  expect(overviewGets).toBe(1);
  // Back to Kontroll and in again: fetched afresh, so saves made since show.
  press('[data-quiz-mode="kontroll"]');
  expect(wrap().querySelector("[data-quiz-ov-state]")).toBeNull();
  press('[data-quiz-mode="oversikt"]');
  await settle();
  expect(overviewGets).toBe(2);
  expect(posts).toEqual([]);
});

test("the first page's link opens the overview, a reload does too, and another tab takes it out of the address", async () => {
  withPanel();
  groups = ["fag"];
  const link = document.createElement("a");
  link.setAttribute("data-quiz-open", "overview");
  document.body.append(link);
  click(link);
  await settle();
  expect(new URLSearchParams(location.search).get("quiz")).toBe("overview");
  expect(location.search).toBe(ctl.quizOverviewHref().slice(ctl.quizOverviewHref().indexOf("?")));
  expect(ctl.quizFromUrl(new URLSearchParams(location.search))).toBe(true);
  expect(wrap().querySelector('[data-quiz-ov-state="ok"]')).not.toBeNull();
  expect(overviewGets).toBe(1);
  press('[data-quiz-mode="kontroll"]');
  expect(new URLSearchParams(location.search).get("quiz")).toBe("1");
  expect(wrap().querySelector("[data-quiz-ov-state]")).toBeNull();
  // Drawn again, as when the page list arrives: Kontroll stays.
  ctl.renderQuiz();
  expect(wrap().querySelector("[data-quiz-ov-state]")).toBeNull();
  // The quiz on screen, and the overview's address: what a reload or Back gives.
  history.pushState({}, "", ctl.quizOverviewHref());
  ctl.renderQuiz();
  await settle();
  expect(wrap().querySelector('[data-quiz-ov-state="ok"]')).not.toBeNull();
  expect(overviewGets).toBe(2);
  link.remove();
  history.pushState({}, "", ctl.quizHref());
});

const quizParam = () => new URLSearchParams(location.search).get("quiz");
/** Compared as a word: a failed assertion on an element prints the whole DOM. */
const overviewShown = () => wrap().querySelector("[data-quiz-ov-state]")?.getAttribute("data-quiz-ov-state") ?? "no";

test("the tab «Oversikt» puts itself in the address, with no new step for Back", async () => {
  withPanel();
  groups = ["fag"];
  history.pushState({ at: 7 }, "", ctl.quizHref());
  await openQuiz();
  const steps = history.length;
  press('[data-quiz-mode="oversikt"]');
  expect([quizParam(), history.length, history.state]).toEqual(["overview", steps, { at: 7 }]);
  press('[data-quiz-mode="ov"]');
  expect([quizParam(), history.length, history.state]).toEqual(["1", steps, { at: 7 }]);
});

test("the tab leaves an address that is not the quiz's alone: Back is on its way to a page", async () => {
  withPanel();
  groups = ["fag"];
  await openQuiz();
  history.pushState({}, "", `/wiki?wiki=${WIKI}&relPath=concepts%2FOne.md`);
  press('[data-quiz-mode="oversikt"]');
  expect(new URLSearchParams(location.search).get("relPath")).toBe("concepts/One.md");
  expect(quizParam()).toBeNull();
});

test("`?quiz=1` after the overview has been open shows another tab, on the quiz and from another view", async () => {
  withPanel();
  groups = ["fag"];
  const view = await import("../components/wiki-pane-view.ts");
  history.pushState({}, "", ctl.quizOverviewHref());
  ctl.renderQuiz();
  await settle();
  expect(overviewShown()).toBe("ok");
  // Back to the quiz's own address, the quiz on screen.
  history.pushState({}, "", ctl.quizHref());
  ctl.renderQuiz();
  expect(overviewShown()).toBe("no");
  // The overview, the first page, and then the «Quiz» link in the page list.
  history.pushState({}, "", ctl.quizOverviewHref());
  ctl.renderQuiz();
  await settle();
  view.enterView("start");
  history.pushState({}, "", ctl.quizHref());
  ctl.renderQuiz();
  expect(overviewShown()).toBe("no");
  expect(el('[data-quiz-mode="kontroll"]').getAttribute("aria-pressed")).toBe("true");
  expect(overviewGets).toBe(2);
});

test("somebody in no group at the overview's address: the address says the tab they see", async () => {
  withPanel();
  history.pushState({}, "", ctl.quizOverviewHref());
  await openQuiz();
  expect(overviewShown()).toBe("no");
  expect(quizParam()).toBe("1");
});

test("a wiki with no panel: no tab is in the address, «Oversikt» stands when the reader comes back, and the first list starts the quiz anew", async () => {
  groups = ["fag"];
  history.pushState({}, "", ctl.quizHref().replace("quiz=1", "quiz=overview"));
  await openQuiz();
  expect(overviewShown()).toBe("no");
  press('[data-quiz-mode="oversikt"]');
  await settle();
  expect([quizParam(), overviewShown()]).toEqual(["overview", "ok"]);
  press('[data-quiz-mode="kontroll"]');
  history.pushState({}, "", ctl.quizHref());
  press('[data-quiz-mode="oversikt"]');
  (await import("../components/wiki-pane-view.ts")).enterView("start");
  ctl.renderQuiz();
  await settle();
  expect([quizParam(), overviewShown()]).toEqual(["1", "ok"]);
  ctl.resetQuizForTest();
  await openQuiz();
  const at = () => el("[data-quiz-key]").getAttribute("data-quiz-key");
  press('[data-quiz-step="1"]');
  expect(at()).toBe(keyOf(QS[1]!));
  ctl.setQuizListing(true);
  ctl.renderQuiz();
  await settle();
  expect(at()).toBe(keyOf(QS[0]!));
});

test("the first list comes under the open quiz: only the names of listed pages change, into the links the quiz draws", async () => {
  await openQuiz();
  // Each place that names a page: a question's sources, and Øv's pages to read.
  const links = () => wrap().querySelectorAll("a[data-relpath]").length;
  const check = () => {
    const page = wrap().firstElementChild as HTMLElement;
    const text = page.textContent;
    pageHref = () => null;
    expect([ctl.keepQuiz(), links()]).toEqual([true, 0]);
    pageHref = (rel) => `/wiki?wiki=${WIKI}&relPath=${encodeURIComponent(rel)}`;
    expect(ctl.keepQuiz()).toBe(true);
    expect([links() > 0, wrap().firstElementChild === page, page.textContent === text]).toEqual([true, true, true]);
    const kept = wrap().innerHTML;
    ctl.renderQuiz();
    expect(wrap().innerHTML === kept).toBe(true);
    pageHref = () => null;
    ctl.renderQuiz();
  };
  for (let i = 0; i < QS.length; i++) {
    const wrong = QS[i]!.options.findIndex((o) => !o.right);
    click(el(`[data-quiz-pick="${wrong}"]`));
    if (i === 0) check();
    click(el('[data-quiz-step="1"]'));
  }
  expect(el("[data-quiz-summary]").getAttribute("data-quiz-summary")).toBe("ov");
  check();
  (await import("../components/wiki-pane-view.ts")).enterView("start");
  expect(ctl.keepQuiz()).toBe(false);
});

test("the quiz opened before the first page list: the list that comes keeps what was answered and is being saved", async () => {
  withPanel();
  groups = ["fag"];
  ctl.resetQuizForTest();
  let release!: () => void;
  postReply = () => new Promise((r) => (release = () => r({ status: 200, body: { id: "x", revision: 1 } })));
  await openQuiz();
  press('[data-quiz-pick="0"]');
  press('[data-quiz-verdict="stemmer"]');
  await settle();
  expect(posts).toHaveLength(1);
  ctl.setQuizListing(true);
  ctl.renderQuiz();
  release();
  await settle();
  expect(el("[data-quiz-key]").getAttribute("data-quiz-key")).toBe(keyOf(QS[0]!));
  expect(wrap().querySelector('[data-quiz-verdict="stemmer"]')?.getAttribute("aria-pressed")).toBe("true");
});

test("P8: a KPI filters the table and keeps focus; pressed again it clears", async () => {
  groups = ["fag"];
  await openQuiz();
  click(el('[data-quiz-mode="oversikt"]'));
  await settle();
  const rows = () => Array.from(wrap().querySelectorAll("[data-quiz-ov-row]"), (e) => e.getAttribute("data-quiz-ov-row"));
  expect(rows()).toEqual(["bank/demo.md#q1", "bank/demo.md#q2"]);
  press('.wiki-quiz-kpis [data-quiz-kpi="objection"]');
  expect(rows()).toEqual(["bank/demo.md#q2"]);
  expect(focused()).toContain("data-quiz-kpi=objection");
  press('.wiki-quiz-kpis [data-quiz-kpi="objection"]');
  expect(rows()).toEqual(["bank/demo.md#q1", "bank/demo.md#q2"]);
});

test("P8: a row opens its comments; «Åpne spørsmålet» goes to that question, the list unfiltered", async () => {
  withPanel();
  groups = ["fag"];
  await openQuiz();
  click(el('.wiki-quiz-filters [data-quiz-filter="todo"]'));
  click(el('[data-quiz-mode="oversikt"]'));
  await settle();
  press('[data-quiz-ov-toggle="bank/demo.md#q2"]');
  expect(el('[data-quiz-ov-detail="bank/demo.md#q2"]').textContent).toContain("«Not so»");
  expect(focused()).toBe("BUTTON class=t data-quiz-ov-toggle=bank/demo.md#q2");
  expect(quizParam()).toBe("overview");
  click(el('[data-quiz-ov-detail="bank/demo.md#q2"] [data-quiz-open-q]'));
  expect([quizParam(), overviewShown()]).toEqual(["1", "no"]);
  expect(el('[data-quiz-mode="kontroll"]').getAttribute("aria-pressed")).toBe("true");
  expect(el("[data-quiz-key]").getAttribute("data-quiz-key")).toBe(keyOf(QS[1]!));
  expect(el('[data-quiz-filter="alle"]').getAttribute("aria-pressed")).toBe("true");
});

test("P8: a refused overview says so with no retry; a failed one retries", async () => {
  groups = ["fag"];
  overviewReply = () => ({ status: 403, body: { code: "not_in_group" } });
  await openQuiz();
  click(el('[data-quiz-mode="oversikt"]'));
  await settle();
  expect(wrap().querySelector('[data-quiz-ov-state="forbidden"]')).not.toBeNull();
  expect(wrap().querySelector("[data-quiz-ov-retry]")).toBeNull();
  overviewReply = () => ({ status: 500, body: { state: "error" } });
  click(el('[data-quiz-mode="kontroll"]'));
  click(el('[data-quiz-mode="oversikt"]'));
  await settle();
  expect(wrap().querySelector('[data-quiz-ov-state="failed"]')).not.toBeNull();
  overviewReply = () => ({ status: 200, body: overviewBody() });
  click(el("[data-quiz-ov-retry]"));
  await settle();
  expect(wrap().querySelector('[data-quiz-ov-state="ok"]')).not.toBeNull();
});

test("P8: a viewer in no answer group gets no overview tab", async () => {
  await openQuiz();
  expect(wrap().querySelector('[data-quiz-mode="oversikt"]')).toBeNull();
  expect(overviewGets).toBe(0);
});

test("P8: a reply for the wiki left behind never lands in the new one", async () => {
  groups = ["fag"];
  let release!: () => void;
  overviewReply = () => new Promise((r) => (release = () => r({ status: 200, body: overviewBody() })));
  await openQuiz();
  click(el('[data-quiz-mode="oversikt"]'));
  wikiName = "other";
  ctl.setQuizListing(true);
  history.replaceState({}, "", ctl.quizHref());
  overviewReply = () => ({ status: 200, body: { ...overviewBody(), questions: [] } });
  await openQuiz();
  release();
  await settle();
  expect(el('[data-quiz-mode="kontroll"]').getAttribute("aria-pressed")).toBe("true");
  expect(wrap().querySelector("[data-quiz-ov-state]")).toBeNull();
});

test("P8 (P7's follow-up): a «fag must decide» pick pressed while its save runs leaves the disagreement mark on the stored pick", async () => {
  groups = ["fag"];
  const others = { counts: [{ verdict: "usikker", option: 1, fag: 1, other: 0 }], comments: [] };
  qs = [{ ...decide(), others, mine: { verdict: "usikker", option: 1, comment: "", savedAt: 1, revision: 1 } }];
  let release!: () => void;
  postReply = () => new Promise((r) => (release = () => r({ status: 200, body: { id: "x", revision: 2, verdict: "usikker", option: 0, comment: "" } })));
  await openQuiz();
  expect(wrap().querySelector("[data-quiz-dis]")).toBeNull();
  click(el('[data-quiz-pick="0"]'));
  await settle();
  expect(posts.map((p) => p.option)).toEqual([0]);
  // Pressed A, stored still B (agrees with fag): no mark yet.
  expect(el('[data-quiz-pick="0"]').getAttribute("aria-pressed")).toBe("true");
  expect(wrap().querySelector("[data-quiz-dis]")).toBeNull();
  release();
  await settle();
  // Stored A now, against fag's B.
  expect(el("[data-quiz-dis]").getAttribute("data-quiz-dis")).toBe("fag");
});

test("P8 fix round 1 batch 2, finding 5: an older overview reply for the same wiki never overwrites a newer one", async () => {
  groups = ["fag"];
  const first = overviewBody();
  const second = { ...overviewBody(), questions: overviewBody().questions.slice(0, 1) };
  let release!: () => void;
  overviewReply = () => new Promise((r) => (release = () => r({ status: 200, body: first })));
  await openQuiz();
  click(el('[data-quiz-mode="oversikt"]'));
  await settle();
  const releaseFirst = release;
  // Leave and come back: a second fetch, answered at once.
  click(el('[data-quiz-mode="kontroll"]'));
  overviewReply = () => ({ status: 200, body: second });
  click(el('[data-quiz-mode="oversikt"]'));
  await settle();
  expect(wrap().querySelectorAll("[data-quiz-ov-row]").length).toBe(1);
  releaseFirst();
  await settle();
  expect(wrap().querySelectorAll("[data-quiz-ov-row]").length).toBe(1);
});

test("P8 fix round 1 batch 2, finding 6: an «open» for a question not in Kontroll's list leaves the overview as it is", async () => {
  groups = ["fag"];
  await openQuiz();
  click(el('[data-quiz-mode="oversikt"]'));
  await settle();
  const b = document.createElement("button");
  b.setAttribute("data-quiz-open-q", "bank/demo.md#gone");
  el('[data-quiz-ov-state="ok"]').appendChild(b);
  click(b);
  expect(el('[data-quiz-mode="oversikt"]').getAttribute("aria-pressed")).toBe("true");
});

test("P8 fix round 1 batch 3, finding 7: coming back to the quiz on Oversikt fetches the overview afresh", async () => {
  groups = ["fag"];
  await openQuiz();
  click(el('[data-quiz-mode="oversikt"]'));
  await settle();
  expect(overviewGets).toBe(1);
  // Another view takes the pane (a page), then Back: the address still says the overview.
  (await import("../components/wiki-pane-view.ts")).enterView("page");
  ctl.renderQuiz();
  await settle();
  expect(el('[data-quiz-mode="oversikt"]').getAttribute("aria-pressed")).toBe("true");
  expect(overviewGets).toBe(2);
});

test("P8 fix round 2 batch 2, (h): a repaint of the quiz on screen (a listing reload) fetches no overview", async () => {
  groups = ["fag"];
  await openQuiz();
  click(el('[data-quiz-mode="oversikt"]'));
  await settle();
  ctl.renderQuiz();
  await settle();
  expect(overviewGets).toBe(1);
  expect(wrap().querySelector('[data-quiz-ov-state="ok"]')).not.toBeNull();
});

// P8b (D17): «usikker» with no pick on a «fag must decide» question. The save
// protocol's table gains one answer kind on such a question, {verdict: usikker}
// beside {option}; the two never show together, and every cell above runs on it
// unchanged: the same chain, revision, Q1a short-cut, 409 adopt and S7 re-send.
const unsureRow = (revision: number, comment = "") => ({ verdict: "usikker", option: null, comment, savedAt: 1, revision });

test("P8b: «usikker» on a «fag must decide» question posts no option; a pick replaces it, and «usikker» lets the pick go, each at the last revision", async () => {
  groups = ["fag"];
  qs = [decide()];
  postReply = replyQueue(OK(1), OK(2), OK(3));
  await openQuiz();
  // The case is there before the pick (D17), and nothing is pressed.
  expect(el(".wiki-quiz-explain").textContent).toContain("Because.");
  expect([pressedPick(), pressedVerdict()]).toEqual([null, null]);
  typeText("depends on the posting");
  press('[data-quiz-verdict="usikker"]');
  await settle();
  expect(focused()).toBe("BUTTON data-quiz-verdict=usikker");
  expect([pressedPick(), pressedVerdict(), lineState()]).toEqual([null, "usikker", "saved"]);
  click(el('[data-quiz-pick="1"]'));
  await settle();
  expect([pressedPick(), pressedVerdict(), lineState()]).toEqual(["1", null, "saved"]);
  press('[data-quiz-verdict="usikker"]');
  await settle();
  expect([pressedPick(), pressedVerdict()]).toEqual([null, "usikker"]);
  expect(posts).toEqual([
    { wiki: WIKI, file: "bank/demo.md", id: "d1", hash: "h-d1", expectedRevision: 0, verdict: "usikker", comment: "depends on the posting" },
    { wiki: WIKI, file: "bank/demo.md", id: "d1", hash: "h-d1", expectedRevision: 1, option: 1, comment: "depends on the posting" },
    { wiki: WIKI, file: "bank/demo.md", id: "d1", hash: "h-d1", expectedRevision: 2, verdict: "usikker", comment: "depends on the posting" },
  ]);
  // Stored and pressed again: nothing sent (Q1a).
  press('[data-quiz-verdict="usikker"]');
  await settle();
  expect(posts.length).toBe(3);
});

test("P8b: the GET's no-pick `mine` seeds «usikker», no pick; the quiz opens past it; «Lagre kommentaren» sends usikker with the text", async () => {
  groups = ["fag"];
  qs = [{ ...decide(), mine: unsureRow(2, "first") }, question("q2")];
  await openQuiz();
  // Judged: the first load opens at the next question not judged.
  expect(el("[data-quiz-key]").getAttribute("data-quiz-key")).toBe(keyOf(qs[1]!));
  press('[data-quiz-go="0"]');
  expect([pressedPick(), pressedVerdict(), lineState(), boxText()]).toEqual([null, "usikker", "saved", "first"]);
  typeText("second");
  click(el("[data-quiz-save]"));
  await settle();
  expect(posts).toEqual([{ wiki: WIKI, file: "bank/demo.md", id: "d1", hash: "h-d1", expectedRevision: 2, verdict: "usikker", comment: "second" }]);
  expect(wrap().querySelector("[data-quiz-save]")).toBeNull();
});

test("P8b: a pick met by a 409 stale holding a no-pick «usikker» adopts it: the pick unpressed, «usikker» pressed, the next save at its revision", async () => {
  groups = ["fag"];
  qs = [decide()];
  postReply = replyQueue({ status: 409, body: { code: "stale", error: "x", current: unsureRow(4, "from tab B") } }, OK(5));
  await openQuiz();
  click(el('[data-quiz-pick="0"]'));
  await settle();
  expect([pressedPick(), pressedVerdict(), lineState(), boxText()]).toEqual([null, "usikker", "stale", "from tab B"]);
  click(el('[data-quiz-pick="0"]'));
  await settle();
  expect(posts.map((p) => [p.option ?? p.verdict, p.expectedRevision])).toEqual([[0, 0], [0, 4]]);
  expect([pressedPick(), pressedVerdict()]).toEqual(["0", null]);
});

test("P8b (S7, I6): «usikker» lost to a network error settles on the stored pick and, pressed again, sends again", async () => {
  groups = ["fag"];
  qs = [{ ...decide(), mine: { verdict: "usikker", option: 1, comment: "", savedAt: 1, revision: 1 } }];
  postReply = replyQueue(FAIL, OK(2));
  await openQuiz();
  expect([pressedPick(), pressedVerdict()]).toEqual(["1", null]);
  press('[data-quiz-verdict="usikker"]');
  await settle();
  // Z1: the chain settles on what is known stored, the pick.
  expect([pressedPick(), pressedVerdict(), lineState()]).toEqual(["1", null, "error"]);
  press('[data-quiz-verdict="usikker"]');
  await settle();
  expect(posts.map((p) => [p.option ?? p.verdict, p.expectedRevision])).toEqual([["usikker", 1], ["usikker", 1]]);
  expect([pressedPick(), pressedVerdict(), lineState()]).toEqual([null, "usikker", "saved"]);
  // The pick stored before is pressed again: it is no longer the stored answer, so it sends.
  click(el('[data-quiz-pick="1"]'));
  await settle();
  expect(posts.length).toBe(3);
});

test("P8b: an ordinary question's verdicts are unchanged: «usikker» there is a verdict with no option, as before", async () => {
  groups = ["fag"];
  await openQuiz();
  answerFirst();
  press('[data-quiz-verdict="usikker"]');
  await settle();
  expect(posts).toEqual([{ wiki: WIKI, file: "bank/demo.md", id: "q1", hash: "h-q1", expectedRevision: 0, verdict: "usikker", comment: "" }]);
  expect(wrap().querySelectorAll("[data-quiz-verdict]").length).toBe(4);
});

// Fix round 1 (finding 3): a pick and «usikker» clear each other on every path that shows an
// answer, or the next press of the other is taken for the one already shown and dropped.
test("P8b fix round 1: «usikker», a pick still saving, then «usikker» again: the third press is sent", async () => {
  groups = ["fag"];
  qs = [decide()];
  const held = deferred();
  postReply = replyQueue(OK(1), () => held.reply, OK(3));
  await openQuiz();
  press('[data-quiz-verdict="usikker"]');
  await settle();
  click(el('[data-quiz-pick="0"]'));
  await settle();
  press('[data-quiz-verdict="usikker"]');
  held.release(OK(2));
  await settle();
  expect(posts.map((p) => [p.option ?? p.verdict, p.expectedRevision])).toEqual([["usikker", 0], [0, 1], ["usikker", 2]]);
  expect([pressedPick(), pressedVerdict(), lineState()]).toEqual([null, "usikker", "saved"]);
});

test("P8b fix round 1: «usikker» met by a 409 holding another tab's pick adopts the pick; «usikker» pressed again is sent", async () => {
  groups = ["fag"];
  qs = [{ ...decide(), mine: { verdict: "usikker", option: 0, comment: "", savedAt: 1, revision: 1 } }];
  postReply = replyQueue({ status: 409, body: { code: "stale", error: "x", current: { verdict: "usikker", option: 1, comment: "", revision: 2, savedAt: 2 } } }, OK(3));
  await openQuiz();
  press('[data-quiz-verdict="usikker"]');
  await settle();
  // The adopt goes through setAnswer with «usikker» still shown from the click: the pick replaces it.
  expect([pressedPick(), pressedVerdict(), lineState()]).toEqual(["1", null, "stale"]);
  press('[data-quiz-verdict="usikker"]');
  await settle();
  expect(posts.map((p) => [p.option ?? p.verdict, p.expectedRevision])).toEqual([["usikker", 1], ["usikker", 2]]);
  expect([pressedPick(), pressedVerdict(), lineState()]).toEqual([null, "usikker", "saved"]);
});
