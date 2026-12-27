/**
 * The review page's own click handlers (`wiki-gardener-browser.ts`) over the
 * served page, while the wiki's git waits for a person: a refused Approve, a
 * batch it ends, a written page whose commit was refused, and a held draft's note.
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
      return json(String(url).startsWith("/api/wiki/proposals") ? { proposals: ["a", "b", "c"].map(draft) } : {});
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
  await until(() => !!card("c"), "the cards");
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
