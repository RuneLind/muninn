/**
 * The side panel of a wiki's first page over a happy-dom page: where it stands,
 * what it asks for, and what it keeps when the page is drawn again.
 *
 * Own process: it installs happy-dom's globals, so it is alone in its `bun test` link.
 */
import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import type { WikiListing } from "../components/wiki-filter.ts";
import { SIDE_WAIT_MS, type WikiStartSide } from "../components/wiki-start-side-model.ts";

let mod: typeof import("../components/wiki-start-side.ts");
let pane: typeof import("../components/wiki-pane-view.ts");

const g = globalThis as unknown as Record<string, unknown>;
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;
const sleep = Bun.sleep;

const FAG: WikiStartSide = { openNote: "Not settled", quiz: true };
const EMPTY = '<div class="wiki-conn-empty">Select a page to see its connections.</div>';
let asked: string[] = [];
let answers: Record<string, () => unknown> = {};
let pages: WikiListing[] = [];
/** What the reader has picked in the page list. */
const filters = { project: "", jira: "" };
let narrow = false;
let onWidth: () => void = () => {};
const pagesOf = (n: number) => Array.from({ length: n }, (_, i) => ({ relPath: `p${i}.md`, title: `P${i}`, topics: ["Yeast"] }));
const deps = { withWiki: (u: string) => `${u}?wiki=library`, hrefOf: (rel: string) => `/wiki?relPath=${rel}`, pages: () => pages };

/** The first page as `renderStart` draws it. */
function draw(areas = true): boolean {
  pane.enterView("start");
  const back = mod.holdStartSide(deps);
  document.getElementById("articleWrap")!.innerHTML =
    `<div class="wiki-start"><div class="wiki-article-head"></div><section id="wikiStartBox"></section>${areas ? '<section id="wikiAreasOverview"></section>' : ""}<div class="wiki-tabs"></div></div>`;
  const placed = back();
  if (!placed) conn().innerHTML = EMPTY;
  return placed;
}
/** A page opened: both panes hold it. */
function openPage(): void {
  pane.enterView("page", "p.md");
  document.getElementById("articleWrap")!.innerHTML = '<div class="wiki-article"></div>';
  conn().innerHTML = '<div id="links">Linked from here</div>';
}
const conn = () => document.getElementById("connBody")!;
const panel = () => document.getElementById("wikiStartSide");
const waiting = () => panel()!.classList.contains("waiting");
const part = (name: string) => panel()!.querySelector<HTMLElement>(`[data-side="${name}"]`)!;

beforeAll(async () => {
  const win = new GlobalWindow({ url: "http://localhost:3011/wiki?wiki=library" });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (["constructor", "undefined", "NaN", "global", "globalThis", "console"].includes(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    Object.defineProperty(globalThis, key, { ...("value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc), configurable: true });
  }
  g.matchMedia = () => ({ get matches() { return narrow; }, addEventListener: (_: string, fn: () => void) => (onWidth = fn) });
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    const body = await answers[url.split("?")[0]!]!();
    return { ok: body !== 500, status: body === 500 ? 500 : 200, json: async () => body };
  }) as unknown as typeof fetch;
  mod = await import("../components/wiki-start-side.ts");
  pane = await import("../components/wiki-pane-view.ts");
  const quiz = await import("../components/wiki-quiz-controller.ts");
  quiz.initQuiz({ WIKI: () => "library", filters } as never);
});
afterAll(() => {
  globalThis.fetch = realFetch;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
});
beforeEach(() => {
  mod.__forgetStartSideForTest();
  asked = [];
  filters.project = "";
  narrow = false;
  answers = { "/api/wiki/open-notes": () => ({ notes: 7, pages: pagesOf(7) }), "/api/wiki/quiz/overview": () => ({ state: "ok", questions: [{ next: "waiting" }, { next: "no-pick" }, { next: "split" }] }) };
  pages = [{ title: "Rye", relPath: "Rye.md", created: "2026-01-02", updated: "2026-01-02", backlinkCount: 0 } as WikiListing];
  g.__WIKI_START_SIDE__ = FAG;
  g.__WIKI_LANGUAGE__ = "en";
  document.body.innerHTML = `<div id="articleWrap"></div><div id="connBody">${EMPTY}</div>`;
});

test("a wiki no bot names: no panel, no request, and the pane as before", async () => {
  g.__WIKI_START_SIDE__ = null;
  expect(draw()).toBe(false);
  await sleep(5);
  expect([conn().innerHTML, asked]).toEqual([EMPTY, []]);
});

test("somebody outside fag: what is new, and nothing is asked for", async () => {
  g.__WIKI_START_SIDE__ = { openNote: null, quiz: false } satisfies WikiStartSide;
  g.__WIKI_LANGUAGE__ = "no";
  expect(draw()).toBe(true);
  await sleep(5);
  expect(part("news").textContent).toContain("Rye");
  // The words follow what the server said, with no page list to tell the language.
  expect(part("news").textContent).toContain("Nytt i wikien");
  expect([part("notes").innerHTML, part("quiz").innerHTML, asked, waiting()]).toEqual(["", "", [], false]);
});

test("somebody in fag: the notes, what is new and the two numbers, in the pane alone", async () => {
  draw();
  expect(part("notes").textContent).toContain("Fetching the notes");
  await sleep(5);
  expect([...conn().children].map((c) => c.id)).toEqual(["wikiStartSide"]);
  expect(asked).toEqual(["/api/wiki/open-notes?wiki=library", "/api/wiki/quiz/overview?wiki=library"]);
  expect(part("notes").textContent).toContain("7 notes on 7 pages.");
  expect(part("quiz").textContent).toBe("Quiz1 answer waits for the experts to confirm it.1 question needs the experts to pick the answer.Open the overview");
  expect(part("quiz").querySelector("a")!.getAttribute("href")).toBe("/wiki?wiki=library&quiz=overview");
});

test("drawn again (a tab switch): not asked again, and opened lists and the focus stand", async () => {
  draw();
  await sleep(5);
  const focus = spyOn(HTMLElement.prototype, "focus");
  panel()!.querySelector<HTMLElement>("[data-note-rest]")!.click();
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  focus.mockRestore();
  expect(part("notes").querySelectorAll("a")).toHaveLength(7);
  expect(document.activeElement!.getAttribute("aria-expanded")).toBe("true");
  part("notes").querySelector("details")!.open = true;
  // Written again with fewer pages, and then with all: the opened one stays open.
  panel()!.querySelector<HTMLElement>("[data-note-rest]")!.click();
  expect(part("notes").querySelector("details")!.open).toBe(true);
  panel()!.querySelector<HTMLElement>("[data-note-rest]")!.click();
  draw();
  await sleep(5);
  expect(asked).toHaveLength(2);
  expect(part("notes").querySelectorAll("a")).toHaveLength(7);
  expect(part("notes").querySelector("details")!.open).toBe(true);
  expect(document.activeElement!.hasAttribute("data-note-rest")).toBe(true);
});

test("in the page itself a redraw takes the panel out: a link in it gets the focus back", async () => {
  narrow = true;
  draw();
  await sleep(5);
  const link = part("notes").querySelector("a")!;
  link.focus();
  // happy-dom leaves the focus on an element that went out of the document; a browser does not.
  const given: unknown[] = [];
  link.focus = (how) => void given.push(how);
  draw();
  expect(given).toEqual([{ preventScroll: true }]);
});

test("to a page and back: the page keeps its own links, and the notes are asked for again, the old ones standing", async () => {
  draw();
  await sleep(5);
  openPage();
  mod.refreshStartSide();
  expect(conn().innerHTML).toBe('<div id="links">Linked from here</div>');
  answers["/api/wiki/open-notes"] = () => ({ notes: 1, pages: pagesOf(1) });
  draw();
  expect(part("notes").textContent).toContain("7 notes on 7 pages.");
  expect(document.getElementById("links")).toBeNull();
  await sleep(5);
  expect(part("notes").textContent).toContain("1 note on 1 page.");
});

test("an answer that comes after a page was opened paints nothing there, and an old one never wins over a new", async () => {
  let first!: (v: unknown) => void;
  answers["/api/wiki/open-notes"] = () => new Promise((r) => (first = r));
  draw();
  await sleep(5);
  openPage();
  answers["/api/wiki/open-notes"] = () => ({ notes: 1, pages: pagesOf(1) });
  draw();
  await sleep(5);
  openPage();
  first({ notes: 9, pages: pagesOf(9) });
  await sleep(5);
  expect(conn().innerHTML).toBe('<div id="links">Linked from here</div>');
  answers["/api/wiki/open-notes"] = () => new Promise(() => {});
  draw();
  expect(part("notes").textContent).toContain("1 note on 1 page.");
});

/** An answer the test gives when it wants to. */
const heldBack = () => {
  let give!: (v: unknown) => void;
  const answer = new Promise((r) => (give = r));
  return { answer: () => answer, give };
};

test("the panel is held back until both answers have come, and then has them in full", async () => {
  const notes = heldBack();
  answers["/api/wiki/open-notes"] = notes.answer;
  draw();
  await sleep(5);
  expect(waiting()).toBe(true);
  notes.give({ notes: 7, pages: pagesOf(7) });
  await sleep(5);
  expect([waiting(), part("notes").querySelectorAll(":scope > ul a").length]).toEqual([false, 5]);
});

test("the wait ends without the answers: late ones are folded in the room that was kept for them, and stand in full on the next visit", async () => {
  const [notes, quiz] = [heldBack(), heldBack()];
  answers = { "/api/wiki/open-notes": notes.answer, "/api/wiki/quiz/overview": quiz.answer };
  draw();
  await sleep(SIDE_WAIT_MS + 30);
  expect([waiting(), part("notes").querySelector("p")!.hasAttribute("data-side-room")]).toEqual([false, true]);
  notes.give({ notes: 7, pages: pagesOf(7) });
  quiz.give({ state: "ok", questions: [] });
  await sleep(5);
  const fold = part("notes").querySelector<HTMLDetailsElement>(":scope > details[data-side-room]")!;
  expect([fold.open, fold.querySelector("summary")!.textContent]).toEqual([false, "7 notes on 7 pages."]);
  expect(part("quiz").textContent).toBe("QuizNo answers wait for the experts.Open the overview");
  // Opened by the reader it stays so when it is drawn again.
  fold.open = true;
  panel()!.querySelector<HTMLElement>("[data-note-rest]")!.click();
  expect(part("notes").querySelector("details")!.open).toBe(true);
  openPage();
  answers = { "/api/wiki/open-notes": () => ({ notes: 7, pages: pagesOf(7) }), "/api/wiki/quiz/overview": () => ({ state: "none" }) };
  draw();
  const unfolded = () => part("notes").querySelectorAll(":scope > ul a").length;
  // At once, so also on a visit whose own answers are late.
  expect(unfolded()).toBe(7);
  await sleep(5);
  expect([unfolded(), part("quiz").innerHTML]).toEqual([7, ""]);
});

test("each visit has its own wait, under half a second, also when the last one was left while it waited", async () => {
  expect(SIDE_WAIT_MS).toBeLessThan(500);
  answers["/api/wiki/open-notes"] = () => new Promise(() => {});
  draw();
  await sleep(SIDE_WAIT_MS * 0.6);
  openPage();
  draw();
  // The last visit's time is out now, and this one's is not.
  await sleep(SIDE_WAIT_MS * 0.6);
  expect(waiting()).toBe(true);
  await sleep(SIDE_WAIT_MS * 0.6);
  expect(waiting()).toBe(false);
});

test("a later visit whose answers are late: the old ones stand, and the new ones are there on the visit after; a failure changes nothing", async () => {
  draw();
  await sleep(5);
  const before = [part("notes").innerHTML, part("quiz").innerHTML];
  const now = () => [part("notes").innerHTML, part("quiz").innerHTML];
  const [notes, quiz] = [heldBack(), heldBack()];
  answers = { "/api/wiki/open-notes": notes.answer, "/api/wiki/quiz/overview": quiz.answer };
  openPage();
  draw();
  expect(waiting()).toBe(true);
  await sleep(SIDE_WAIT_MS + 30);
  expect([waiting(), now()]).toEqual([false, before]);
  notes.give({ notes: 1, pages: pagesOf(1) });
  quiz.give(500);
  await sleep(5);
  expect(now()).toEqual(before);
  answers = { "/api/wiki/open-notes": () => new Promise(() => {}), "/api/wiki/quiz/overview": () => new Promise(() => {}) };
  openPage();
  draw();
  expect(part("notes").textContent).toContain("1 note on 1 page.");
  expect(part("quiz").innerHTML).toBe(before[1]!);
});

test("a late answer changes the line that was kept for it, and the rest of its part is the same elements, with what the reader has picked meanwhile", async () => {
  const [notes, quiz] = [heldBack(), heldBack()];
  answers = { "/api/wiki/open-notes": notes.answer, "/api/wiki/quiz/overview": quiz.answer };
  draw();
  await sleep(SIDE_WAIT_MS + 30);
  const rest = () => ["notes", "quiz"].flatMap((name) => [...part(name).children].filter((el) => !el.hasAttribute("data-side-room")));
  const before = rest();
  expect(before.map((el) => el.textContent)).toEqual(["Not settled", "Quiz", "Open the overview"]);
  const link = part("quiz").querySelector("a")!;
  filters.project = "bread";
  notes.give({ notes: 7, pages: pagesOf(7) });
  quiz.give({ state: "ok", questions: [{ next: "waiting" }] });
  await sleep(5);
  expect([part("notes").textContent, part("quiz").textContent].join()).toMatch(/7 notes on 7 pages.*1 answer waits/);
  expect(rest().map((el, i) => el === before[i])).toEqual([true, true, true]);
  expect([part("quiz").querySelector("a") === link, link.getAttribute("href")]).toEqual([true, "/wiki?wiki=library&quiz=overview&project=bread"]);
});

test("a server that is still loading the quiz: the numbers could not be fetched, in time and late, and the next visit asks again", async () => {
  const failed = "QuizThe numbers could not be fetched right now.Open the overview";
  answers["/api/wiki/quiz/overview"] = () => ({ state: "loading" });
  draw();
  await sleep(5);
  expect(part("quiz").textContent).toBe(failed);
  openPage();
  const quiz = heldBack();
  answers["/api/wiki/quiz/overview"] = quiz.answer;
  draw();
  await sleep(SIDE_WAIT_MS + 30);
  expect(part("quiz").textContent).toContain("Fetching the numbers");
  quiz.give({ state: "loading" });
  await sleep(5);
  expect(part("quiz").textContent).toBe(failed);
});

/** A visit that ends before its answer about the notes comes; the test gives the answer later. */
const shortVisit = async () => {
  const held = heldBack();
  answers["/api/wiki/open-notes"] = held.answer;
  draw();
  await sleep(5);
  openPage();
  return (n: number) => (held.give({ notes: n, pages: pagesOf(n) }), sleep(5));
};
const noteLine = () => part("notes").querySelector(":scope > p")!.textContent;

test("short visits with a slow server: an answer that comes after its visit is there on the next one, and changes nothing by itself", async () => {
  draw();
  await sleep(5);
  openPage();
  const give = [await shortVisit(), await shortVisit(), await shortVisit(), await shortVisit()];
  await give[0]!(4);
  await give[1]!(3);
  const last = await shortVisit();
  // An earlier visit's answer comes while a later visit stands, first unseen and then shown.
  answers["/api/wiki/open-notes"] = () => new Promise(() => {});
  draw();
  expect(noteLine()).toBe("3 notes on 3 pages.");
  await give[2]!(2);
  expect([waiting(), noteLine()]).toEqual([true, "3 notes on 3 pages."]);
  await sleep(SIDE_WAIT_MS + 30);
  await last(1);
  expect([waiting(), noteLine()]).toEqual([false, "3 notes on 3 pages."]);
  openPage();
  draw();
  expect(noteLine()).toBe("1 note on 1 page.");
});

test("an answer from an earlier visit leaves the line that says the notes are on their way", async () => {
  const give = await shortVisit();
  await shortVisit();
  draw();
  await sleep(SIDE_WAIT_MS + 30);
  await give(2);
  expect(noteLine()).toBe("Fetching the notes …");
  openPage();
  draw();
  expect(noteLine()).toBe("2 notes on 2 pages.");
});

test("answers in the wrong order: the one that was asked for last wins, also over one that came late to its own visit", async () => {
  draw();
  await sleep(5);
  openPage();
  const [first, second, third] = [await shortVisit(), await shortVisit(), await shortVisit()];
  await second(2);
  await first(1);
  const own = heldBack();
  answers["/api/wiki/open-notes"] = own.answer;
  draw();
  expect(noteLine()).toBe("2 notes on 2 pages.");
  await sleep(SIDE_WAIT_MS + 30);
  own.give({ notes: 4, pages: pagesOf(4) });
  await sleep(5);
  await third(3);
  openPage();
  answers["/api/wiki/open-notes"] = () => new Promise(() => {});
  draw();
  expect(noteLine()).toBe("4 notes on 4 pages.");
});

test("the newest answer that has come is there on the next visit, also after a visit whose own request failed", async () => {
  const give = await shortVisit();
  const own = heldBack();
  answers["/api/wiki/open-notes"] = own.answer;
  draw();
  // The earlier visit's answer and this one's own, both in time.
  await give(2);
  own.give({ notes: 4, pages: pagesOf(4) });
  await sleep(5);
  const next = (answer: () => unknown) => {
    openPage();
    answers["/api/wiki/open-notes"] = answer;
    draw();
  };
  next(() => 500);
  expect(noteLine()).toBe("4 notes on 4 pages.");
  await sleep(5);
  expect(noteLine()).toContain("could not be fetched");
  next(() => new Promise(() => {}));
  expect(noteLine()).toBe("4 notes on 4 pages.");
});

test("a request that fails is said; a quiz with nothing for fag, or none, is not there", async () => {
  answers = { "/api/wiki/open-notes": () => 500, "/api/wiki/quiz/overview": () => 500 };
  draw();
  await sleep(5);
  expect(part("notes").textContent).toContain("could not be fetched");
  expect(part("quiz").textContent).toContain("could not be fetched");
  // The route answers 200 also when the quiz could not be read.
  answers = { "/api/wiki/open-notes": () => 500, "/api/wiki/quiz/overview": () => ({ state: "error" }) };
  openPage();
  mod.__forgetStartSideForTest();
  draw();
  await sleep(5);
  expect(part("quiz").textContent).toContain("could not be fetched");
  for (const body of [{ state: "ok", questions: [{ next: "ready" }] }, { state: "none" }]) {
    answers = { "/api/wiki/open-notes": () => 500, "/api/wiki/quiz/overview": () => body };
    openPage();
    draw();
    await sleep(5);
    expect(part("quiz").innerHTML).toBe("");
  }
});

test("a screen reader hears the panel by name, in the wiki's language", () => {
  for (const [language, name] of [["no", "Nytt og ventende"], ["en", "New and waiting"]] as const) {
    mod.__forgetStartSideForTest();
    g.__WIKI_LANGUAGE__ = language;
    draw();
    expect([panel()!.getAttribute("role"), panel()!.getAttribute("aria-label")]).toEqual(["region", name]);
  }
});

test("a new page list changes what is new", () => {
  draw();
  pages = [{ ...pages[0]!, title: "Oat" }];
  mod.refreshStartSide();
  expect(part("news").textContent).toContain("Oat");
});

const newsPage = (title: string, updated: string, created = "2025-01-01") => ({ title, relPath: `${title}.md`, created, updated, backlinkCount: 0 }) as WikiListing;
const relOf = (el: Element) => el.getAttribute("data-relpath");

test("a filter picked in the page list: the links are the same elements with the new address, an opened list and the focus stand", async () => {
  draw();
  await sleep(5);
  part("notes").querySelector("details")!.open = true;
  part("notes").querySelector("summary")!.focus();
  const links = [...panel()!.querySelectorAll("a")];
  const hrefOf = deps.hrefOf;
  deps.hrefOf = (rel) => `${hrefOf(rel)}&project=bread`;
  filters.project = "bread";
  try {
    mod.refreshStartSide();
  } finally {
    deps.hrefOf = hrefOf;
  }
  const now = [...panel()!.querySelectorAll("a")];
  expect(now.map((a, i) => a === links[i])).toEqual(links.map(() => true));
  expect(now.filter((a) => !a.getAttribute("href")!.includes("project=bread"))).toEqual([]);
  expect(part("notes").querySelector("details")!.open).toBe(true);
  expect(document.activeElement === part("notes").querySelector("summary")).toBe(true);
});

test("the list of what is new changes around a link in use: no link ever becomes one to another page, and the focus goes with the page", () => {
  const lists: Record<string, WikiListing[]> = {
    "one more day above": [newsPage("Oat", "2026-01-05"), newsPage("Rye", "2026-01-04"), newsPage("Bun", "2026-01-03")],
    "its day has a page above it": [newsPage("Ale", "2026-01-04"), newsPage("Rye", "2026-01-04"), newsPage("Bun", "2026-01-03")],
    "its day has a new page too": [newsPage("Oat", "2026-01-04", "2026-01-04"), newsPage("Rye", "2026-01-04"), newsPage("Bun", "2026-01-03")],
    "the day above is gone": [newsPage("Rye", "2026-01-04")],
    "it moved to another day": [newsPage("Bun", "2026-01-05"), newsPage("Rye", "2026-01-06")],
  };
  const first = [newsPage("Rye", "2026-01-04"), newsPage("Bun", "2026-01-03")];
  for (const [what, list] of Object.entries(lists)) {
    mod.__forgetStartSideForTest();
    document.body.innerHTML = `<div id="articleWrap"></div><div id="connBody">${EMPTY}</div>`;
    pages = what === "the day above is gone" ? [newsPage("Oat", "2026-01-05"), ...first] : first;
    draw();
    const links = [...part("news").querySelectorAll("a")];
    const were = links.map(relOf);
    const rye = links.find((a) => relOf(a) === "Rye.md")!;
    rye.focus();
    pages = list;
    mod.refreshStartSide();
    expect({ what, are: links.map(relOf) }).toEqual({ what, are: were });
    expect({ what, focus: relOf(document.activeElement!), shown: document.activeElement!.isConnected }).toEqual({ what, focus: "Rye.md", shown: true });
    // The very link, so also a press that has begun, unless its page changed day.
    expect({ what, same: document.activeElement === rye }).toEqual({ what, same: what !== "it moved to another day" });
  }
});

test("no room for the pane: under the areas, or the box without them, and it moves when the window does", () => {
  narrow = true;
  draw();
  expect(panel()!.previousElementSibling!.id).toBe("wikiAreasOverview");
  draw(false);
  expect(panel()!.previousElementSibling!.id).toBe("wikiStartBox");
  narrow = false;
  onWidth();
  expect(panel()!.parentElement!.id).toBe("connBody");
  // On a page the panel is not there to move.
  openPage();
  narrow = true;
  onWidth();
  expect([panel() === null, conn().textContent]).toEqual([true, "Linked from here"]);
});

/** Where something stands in the window, as a browser would lay it out. */
const standsAt = (el: Element, top: () => number) => void (el.getBoundingClientRect = () => ({ top: top() }) as DOMRect);

test("something comes above the panel in the page: the page scrolls along only for a reader who has scrolled down to it", () => {
  narrow = true;
  draw();
  const wrap = document.getElementById("articleWrap")!;
  Object.defineProperty(wrap, "clientHeight", { value: 400 });
  standsAt(wrap, () => 50);
  let top = 0;
  standsAt(panel()!, () => top);
  for (const [scrolled, at, after] of [[90, 100, 120], [0, 100, 0], [90, 300, 90]] as const) {
    wrap.scrollTop = scrolled;
    top = at;
    mod.keepingSidePlace(() => void (top += 30));
    expect({ scrolled, at, after: wrap.scrollTop }).toEqual({ scrolled, at, after });
  }
});

test("a paint that replaces the focused control: the same one of two alike gets the focus, with nothing scrolled, whatever its id and `aria-` are now", async () => {
  const { keepingFocus } = await import("../components/wiki-focus-key.ts");
  const box = document.getElementById("articleWrap")!;
  const two = (id: string, open: boolean) => `<button class="hop" id="${id}1" aria-expanded="${open}">A</button><button class="hop" id="${id}2" aria-expanded="${open}">B</button><button class="other">C</button>`;
  box.innerHTML = two("a", true);
  box.querySelectorAll("button")[1]!.focus();
  const given: unknown[] = [];
  keepingFocus(() => {
    box.innerHTML = two("b", false);
    for (const b of box.querySelectorAll("button")) b.focus = (how) => void given.push([b.textContent, how]);
  });
  expect(given).toEqual([["B", { preventScroll: true }]]);
});

const drawnFrom = (html: string) => {
  const t = document.createElement("template");
  t.innerHTML = html;
  return t.content;
};

test("markup drawn again over a part in use: what was added, moved and pressed there stays, and only the difference comes", async () => {
  const { holdDrawn } = await import("../components/wiki-redraw.ts");
  const root = document.getElementById("articleWrap")!;
  root.innerHTML = '<p class="row"><i class="badge">note</i><b>One</b><button id="more" aria-expanded="false">More</button></p><p class="end">End</p>';
  const again = holdDrawn(root);
  const button = document.getElementById("more")!;
  button.setAttribute("aria-expanded", "true");
  button.firstChild!.nodeValue = "Less";
  button.insertAdjacentHTML("afterend", '<u id="pill">3</u>');
  root.querySelector(".end")!.append(root.querySelector("b")!);
  again(drawnFrom('<p class="row" title="t"><b>Two</b><em>new</em><button id="more" aria-expanded="false">More</button><s>last</s></p><nav>card</nav><p class="end">End</p>'));
  expect(root.innerHTML).toBe('<p class="row" title="t"><em>new</em><button id="more" aria-expanded="true">Less</button><s>last</s><u id="pill">3</u></p><nav>card</nav><p class="end">End<b>Two</b></p>');
  expect(document.getElementById("more") === button).toBe(true);
});

test("markup drawn again over an untouched part is that markup, whatever the two are", async () => {
  const { holdDrawn } = await import("../components/wiki-redraw.ts");
  let seed = 7;
  const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const some = (deep: number): string =>
    Array.from({ length: pick(5) }, () => {
      const tag = ["b", "i", "p"][pick(3)]!;
      return `<${tag}${pick(2) ? ` class="c${pick(2)}"` : ""}${pick(3) ? "" : ` title="${pick(3)}"`}>${deep ? some(deep - 1) : ""}${pick(2) ? `t${pick(4)}` : ""}</${tag}>`;
    }).join("");
  const root = document.getElementById("articleWrap")!;
  for (let i = 0; i < 400; i++) {
    root.innerHTML = some(3);
    const again = holdDrawn(root);
    const now = drawnFrom(some(3));
    const holder = document.createElement("div");
    holder.append(now.cloneNode(true));
    again(now);
    expect(root.innerHTML.replace(/ (class|title)="[^"]*"/g, "")).toBe(holder.innerHTML.replace(/ (class|title)="[^"]*"/g, ""));
    expect([...root.querySelectorAll("*")].map((el) => [el.className, el.getAttribute("title")])).toEqual([...holder.querySelectorAll("*")].map((el) => [el.className, el.getAttribute("title")]));
  }
});
