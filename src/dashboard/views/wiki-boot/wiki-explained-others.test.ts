/**
 * The Explained tab's «On other pages» (architecture review 2026-12-07, F10):
 * its read is /chat's thread list for the discussion's user and bot, so a
 * «Runs as» pick made while the previous user's read is out must neither keep
 * that read from starting for the new user nor let the old answer paint. The
 * real Discuss and Explained modules over a happy-dom page; `fetch` is stubbed
 * and the first user's thread list is held until the test releases it.
 * Invented users and pages only.
 *
 * Own process: it installs happy-dom's globals and wires the modules' document
 * listeners once, so it is alone in its `bun test` link.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";
import { discussionHere, initDiscussTab, pickDiscussUser, setDiscussAgentEnabled } from "../components/wiki-discuss-tab.ts";
import { EXPLAINED_BODY_ID, EXPLAINED_TAB, initExplained } from "../components/wiki-explained.ts";

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;

const USERS = [{ id: "kari", name: "Kari" }, { id: "ola", name: "Ola" }];
/** Each user's thread lists asked for, in order. */
const listed: string[] = [];
let releaseKari: () => void = () => {};
const kariHeld = new Promise<void>((r) => (releaseKari = r));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 20));
};

beforeAll(() => {
  const win = new GlobalWindow({ url: "http://localhost:3011/wiki?wiki=w&relPath=plans/here.mdx" });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    const next = "value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/wiki/discuss/thread?")) {
      const userId = new URL(url, "http://x").searchParams.get("userId") ?? "kari";
      const name = USERS.find((u) => u.id === userId)?.name ?? null;
      return json({ userId, userName: name, userPostable: true, userChoosable: true, users: USERS, bot: "w-bot", thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [] });
    }
    const m = /^\/chat\/threads\/([^/]+)\/w-bot$/.exec(url);
    if (m) {
      const user = decodeURIComponent(m[1]!);
      listed.push(user);
      if (user === "kari") await kariHeld;
      return json({ threads: [{ kind: "wiki", wiki: "w", relPath: `plans/${user}-only.mdx`, closedAt: null }] });
    }
    return json({}, 404);
  }) as typeof fetch;
  document.body.innerHTML =
    '<div id="articleWrap"><div class="wiki-article"><p>Body.</p></div></div>' +
    `<button data-conntab="${EXPLAINED_TAB}" class="active"></button><div id="${EXPLAINED_BODY_ID}"></div>`;
  initDiscussTab({ wiki: () => "w", relPath: () => "plans/here.mdx" });
  initExplained({ wiki: () => "w", relPath: () => "plans/here.mdx", switchTab: () => {}, titleFor: (rel) => rel });
});

afterAll(() => {
  globalThis.fetch = realFetch;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
  saved.clear();
});

const body = () => document.getElementById(EXPLAINED_BODY_ID)!.innerHTML;

test("F10: a «Runs as» pick while the first user's «On other pages» read is out reads the new user's list, and the old answer never paints", async () => {
  setDiscussAgentEnabled(true);
  await settle();
  expect(discussionHere()?.userId).toBe("kari");
  expect(listed).toEqual(["kari"]);
  expect(pickDiscussUser("ola")).toEqual({ ok: true });
  await settle();
  expect(discussionHere()?.userId).toBe("ola");
  releaseKari();
  await settle();
  expect(listed).toEqual(["kari", "ola"]);
  expect(body()).toContain("ola-only");
  expect(body()).not.toContain("kari-only");
});
