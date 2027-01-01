/**
 * The review page's own click handlers (`wiki-gardener-browser.ts`) over the
 * served page, while the wiki's git waits for a person: a refused Approve, a
 * batch it ends, a written page whose commit was refused, and a held draft's note.
 * Then how much of the settled history the list draws.
 *
 * Isolation (load-bearing, pinned by `src/test/mock-isolation.test.ts`): the
 * client reads `window` as it is imported, so this file installs happy-dom's
 * globals for the life of the process and runs in a `bun test` link of its own.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";

const g = globalThis as unknown as Record<string, unknown>;
const NAMES = ["window", "document", "fetch", "location", "localStorage", "HTMLElement", "EventSource"];
const saved = new Map(NAMES.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
const RealResponse = Response;

const HELD_AT = new Date(2026, 11, 24, 1, 10).getTime();
const REASON = "The wiki's git repository waits for a person: a git operation is in progress (MERGE_HEAD) — finish it with `git merge --continue` or drop it with `git merge --abort`";
const draft = (id: string) => ({
  id, topicKey: id, groupKey: null, title: id, kind: "source", mode: "create", targetPath: `sources/${id}.mdx`, status: "draft", createdAt: HELD_AT, resolvedAt: null,
  rationale: null, sourceDocs: [], previewHtml: "", diff: null, drifted: null, held: { reason: REASON, at: HELD_AT }, category: null,
});
let approveAnswer: { status: number; body: Record<string, unknown> };
let posts: string[] = [];
/** A group is no part of a batch, and its refused Accept makes the page read the list again. */
const waits = { ...draft("w"), groupKey: "g:w", kind: "lint" };
let listed: object[] = [waits, ...["a", "b", "c"].map(draft)];
const json = (body: unknown, status = 200) => new RealResponse(JSON.stringify(body), { status });

let win: GlobalWindow;
const doc = () => win.document as unknown as Document;
const card = (id: string) => doc().querySelector<HTMLElement>(`.gard-card[data-id="${id}"]`)!;
const outcome = (id: string) => card(id).querySelector(".gard-outcome")?.textContent ?? "";
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const click = (el: Element) => el.dispatchEvent(new (win.MouseEvent as unknown as typeof MouseEvent)("click", { bubbles: true }));

beforeAll(async () => {
  const { renderWikiGardenerPage } = await import("../wiki-gardener-page.ts");
  const html = (await renderWikiGardenerPage({ wikiBots: ["w"], selected: "w" })).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "");
  win = new GlobalWindow({ url: "http://localhost:3011/wiki/gardener?wiki=w" });
  win.document.write(html);
  const values: Record<string, unknown> = {
    window: win, document: win.document, location: win.location, localStorage: win.localStorage, HTMLElement: win.HTMLElement, EventSource: undefined,
    fetch: async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(String(url).split("?")[0]!);
        return json(approveAnswer.body, approveAnswer.status);
      }
      return json(String(url).startsWith("/api/wiki/proposals") ? { proposals: listed } : {});
    },
  };
  for (const k of NAMES) Object.defineProperty(globalThis, k, { value: values[k], configurable: true, writable: true });
  await import("../components/wiki-gardener-browser.ts");
}, 30_000);

afterAll(async () => {
  await win.happyDOM.abort();
  for (const [k, desc] of saved) desc ? Object.defineProperty(globalThis, k, desc) : delete g[k];
});

beforeEach(async () => {
  await until(() => !!doc().querySelector(".gard-card"), "the cards");
  chip(""); // every card, from the newest 50
  posts = [];
});

test("a held draft's card says git waited, and when, with no command to run now", () => {
  expect(card("a").querySelector("[data-held]")!.textContent).toBe("Not added on its own: git waited for a person (24 Dec 01:10): a git operation was in progress (MERGE_HEAD).");
});

test("Approve all stops at the first card git refuses, and the others keep their drafts", async () => {
  approveAnswer = { status: 409, body: { error: REASON, collision: true, git: true } };
  click(doc().querySelector('[data-batch-action="approve"]')!);
  await until(() => /Stopped|approved/.test(doc().querySelector(".gard-batch-note")?.textContent ?? "") && !doc().querySelector("[data-batch-stop]"), "the batch to end");
  expect(posts).toEqual(["/api/wiki/proposals/a/approve"]);
  expect(doc().querySelector(".gard-batch-note")!.textContent).toBe(`Stopped after an error (${REASON}): 0 of 3 approved · 1 failed (see the cards)`);
  expect([outcome("a"), outcome("b")]).toEqual([REASON, ""]);
});

test("a stem collision is one card's own: the batch goes on", async () => {
  approveAnswer = { status: 409, body: { error: "a.md owns the name", collision: true } };
  click(doc().querySelector('[data-batch-action="approve"]')!);
  await until(() => outcome("c") !== "", "the last card's answer");
  expect(posts.length).toBe(3);
});

test("an Approve that wrote the page while its commit was refused says what git waits for, never «by hand»", async () => {
  approveAnswer = { status: 200, body: { outcome: "applied", writtenPath: "sources/a.mdx", commitReason: "git-operation", commitDetail: "unmerged paths (index.md)", uncommitted: true } };
  click(card("a").querySelector('[data-action="approve"]')!);
  await until(() => /saved|Written/.test(outcome("a")), "the note");
  expect(outcome("a")).toBe("The change is saved but not committed. The wiki's git repository waits for a person: unmerged paths (index.md). Commit the change once that is done.");
});

// ── The history ───────────────────────────────────────────────────────────
const applied = (id: string, more: object = {}) => ({ ...draft(id), status: "applied", held: null, ...more });
/** The cards after the two every list has. */
const ids = () => [...doc().querySelectorAll<HTMLElement>("#gardList .gard-card")].map((c) => c.dataset.id ?? c.dataset.group!).filter((id) => id !== "g:w" && !/^last/.test(id));
const more = () => doc().querySelector<HTMLElement>("#gardList [data-more-history]");
const chip = (status: string) => click(doc().querySelector(`#gardFilters [data-status="${status}"]`)!);
/** Gives the page a new list, read as it does after a group's refused Accept. */
async function list(rows: object[]): Promise<void> {
  const last = `last${++lists}`;
  listed = [waits, draft(last), ...rows];
  approveAnswer = { status: 409, body: { outcome: "conflict", error: "another tab was first" } };
  click(doc().querySelector('.gard-card[data-group="g:w"] [data-group-action="approve"]')!);
  await until(() => !!card(last), "the new list");
}
let lists = 0;
const H = Array.from({ length: 120 }, (_, i) => `h${i}`);

test("the newest 50 settled cards are drawn, a button brings 50 more, and the last press takes it away", async () => {
  await list(H.map((h) => applied(h)));
  expect(ids()).toEqual([...H.slice(0, 50)]);
  expect(more()!.textContent).toBe("Show 50 more of 70 older");
  click(more()!);
  expect(ids()).toEqual([...H.slice(0, 100)]);
  expect((doc().activeElement as HTMLElement).dataset.id).toBe("h50");
  expect(more()!.textContent).toBe("Show 20 more");
  click(more()!);
  expect(ids()).toEqual([...H]);
  expect(more()).toBeNull();
});

test("a filter starts at the newest 50 again", async () => {
  await list(H.map((h) => applied(h)));
  click(more()!);
  chip("applied");
  expect(ids()).toEqual(H.slice(0, 50));
});

test("a group counts as one card, and one that still waits is drawn however old it is", async () => {
  const pair = (key: string, status: string) => ["x", "y"].map((n) => ({ ...applied(`${key}-${n}`, { groupKey: key }), status }));
  await list([...pair("g:done", "applied"), ...H.slice(0, 60).map((h) => applied(h)), ...pair("g:waits", "draft"), ...pair("g:half", "approved")]);
  expect(ids()).toEqual(["g:done", ...H.slice(0, 49), "g:waits", "g:half"]);
  expect(more()!.textContent).toBe("Show 11 more");
});

test("an old draft one has just approved stays on the page, though fifty are newer", async () => {
  await list([...H.slice(0, 60).map((h) => applied(h)), draft("old")]);
  approveAnswer = { status: 200, body: { outcome: "applied", writtenPath: "sources/old.mdx" } };
  click(card("old").querySelector('[data-action="approve"]')!);
  await until(() => ids().at(-1) === "old", "the card to settle");
  expect(ids()).toEqual([...H.slice(0, 50), "old"]);
  expect(outcome("old")).toBe("");
});

test("an old group that another tab settled first stays on the page with its note", async () => {
  const group = (status: string) => ({ ...draft("first-x"), groupKey: "g:old", kind: "lint", status });
  const rows = (status: string) => [...H.slice(0, 60).map((h) => applied(h)), group(status)];
  await list(rows("draft"));
  listed = [waits, ...rows("applied")];
  approveAnswer = { status: 409, body: { outcome: "conflict", error: "another tab was first" } };
  click(doc().querySelector('.gard-card[data-group="g:old"] [data-group-action="approve"]')!);
  await until(() => !doc().querySelector('.gard-card[data-group="g:old"] [data-group-action]'), "the group to settle");
  expect(ids()).toEqual([...H.slice(0, 50), "g:old"]);
  expect(doc().querySelector('.gard-card[data-group="g:old"] .gard-outcome')?.textContent ?? "").toContain("another tab was first");
});

const old60 = H.slice(0, 60).map((h) => applied(h));
const locked = { factcheck: { checkedAt: HELD_AT, bad: 1, warn: 0, needsRedraft: true, missingBlock: false } };
// Ids of their own: the page remembers what it settled, across these tests.
for (const [id, what, answer, note] of [
  ["redone", "replaced", { outcome: "drafted" }, ""],
  ["covered", "found covered", { outcome: "covered", reason: "a page has it" }, "Not redrafted (covered): a page has it"],
] as const) {
  test(`an old draft whose Redraft had it ${what} stays on the page`, async () => {
    await list([...old60, { ...draft(id), ...locked }]);
    listed = [waits, ...old60, { ...draft(id), status: "stale", held: null, replacedBy: what === "replaced" ? "new" : null }];
    approveAnswer = { status: 200, body: answer };
    click(card(id).querySelector('[data-action="redraft"]')!);
    await until(() => !card(id)?.querySelector(".gard-actions") && !card("last" + lists), "the reload");
    expect(ids()).toEqual([...H.slice(0, 50), id]);
    expect(outcome(id)).toBe(note);
    expect(!!card(id).querySelector("[data-replaced-by]")).toBe(what === "replaced");
  });
}

test("an old draft that another tab settled stays with the note its own answer left", async () => {
  await list([...old60, draft("noted")]);
  approveAnswer = { status: 409, body: { error: "a.md owns the name", collision: true } };
  click(card("noted").querySelector('[data-action="approve"]')!);
  await until(() => outcome("noted") !== "", "the answer");
  await list([...old60, { ...applied("noted") }]);
  expect(ids()).toEqual([...H.slice(0, 50), "noted"]);
});

test("an old group one has just accepted stays on the page", async () => {
  await list([...old60, { ...draft("pair-x"), groupKey: "g:pair", kind: "lint" }]);
  approveAnswer = { status: 200, body: { outcome: "applied" } };
  const group = () => doc().querySelector('.gard-card[data-group="g:pair"]');
  click(group()!.querySelector('[data-group-action="approve"]')!);
  await until(() => !group()?.querySelector("[data-group-action]"), "the group to settle");
  expect(ids()).toEqual([...H.slice(0, 50), "g:pair"]);
});

test("«Show more» leaves open what was open on each card, and closed what was closed", async () => {
  const text = { previewHtml: "<p>The text</p>", diff: [{ type: "add", text: "a line" }] };
  await list([...["p1", "p2", "p3"].map((id) => ({ ...draft(id), ...text })), ...old60]);
  const button = (id: string, part: string) => card(id).querySelector<HTMLElement>(`[data-toggle="${part}"]`)!;
  const state = () => ["p1", "p2", "p3"].flatMap((id) => ["diff", "preview"].map((part) => [card(id).querySelector(`[data-section="${part}"]`)!.classList.contains("open"), button(id, part).textContent]));
  for (const [id, part] of [["p1", "diff"], ["p1", "preview"], ["p3", "diff"]] as const) click(button(id, part));
  const before = state();
  expect(before.map(([open]) => open)).toEqual([true, true, false, false, true, false]);
  click(more()!);
  expect(state()).toEqual(before);
});
