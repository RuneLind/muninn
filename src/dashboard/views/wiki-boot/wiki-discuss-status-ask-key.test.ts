/**
 * A Status row's «Ask» (status loop PR 5, fix round 1 batch 4): the asked page
 * is a wiki AND a relPath. The address names `plans/ferry.mdx` on wiki `a`
 * with `ask=status`; a page with the same relPath on wiki `b` opens no Ask
 * card and its whole-page turns carry no `statusRow`, while the asked page's
 * do. The module reads the address when it loads, so it is imported after the
 * window is installed.
 *
 * Own process: it installs happy-dom's globals and reads `location` at import,
 * so it is alone in its `bun test` link.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalWindow } from "happy-dom";

const g = globalThis as unknown as Record<string, unknown>;
const IGNORE = new Set(["constructor", "undefined", "NaN", "global", "globalThis", "console"]);
const saved = new Map<string, PropertyDescriptor | undefined>();
const realFetch = globalThis.fetch;
const REL = "plans/ferry.mdx";

let tab: typeof import("../components/wiki-discuss-tab.ts");

beforeAll(async () => {
  const win = new GlobalWindow({ url: `http://localhost:3011/wiki?wiki=a&relPath=${encodeURIComponent(REL)}&ask=status` });
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(win))) {
    if (IGNORE.has(key)) continue;
    const cur = Object.getOwnPropertyDescriptor(globalThis, key);
    if (cur && "value" in desc && cur.value === desc.value) continue;
    saved.set(key, cur);
    const next = "value" in desc && desc.value === win ? { ...desc, value: globalThis } : desc;
    Object.defineProperty(globalThis, key, { ...next, configurable: true });
  }
  tab = await import("../components/wiki-discuss-tab.ts");
});

afterAll(() => {
  globalThis.fetch = realFetch;
  for (const [key, desc] of saved) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete g[key];
  }
  saved.clear();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 20));
};

test("Ask is keyed by wiki and relPath: the same relPath on another wiki opens no Ask card and sends no statusRow", async () => {
  const enc = new TextEncoder();
  const posts: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/wiki/discuss/thread?")) return json({ userId: "kari", userName: "Kari", userChoosable: false, users: [], thread: null, messages: [], closed: [], closedTotal: 0, oneShot: [], bot: "ivar" });
    if (url === "/api/wiki/discuss") {
      posts.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      const turnId = crypto.randomUUID();
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(`event: turn\ndata: ${JSON.stringify({ turnId, seq: posts.length, discussionId: crypto.randomUUID(), userId: "kari" })}\n\n`));
          c.enqueue(enc.encode(`event: done\ndata: ${JSON.stringify({ answer: "Yes.", proposedEdit: null })}\n\n`));
          c.enqueue(enc.encode(`event: end\ndata: {}\n\n`));
          c.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }
    return json({}, 404);
  }) as typeof fetch;

  let wiki = "b";
  tab.initDiscussTab({ wiki: () => wiki, relPath: () => REL });
  tab.setDiscussAgentEnabled(true);

  // Wiki b, the same relPath: not the asked page.
  expect(tab.takeStatusAskOpen(REL)).toBe(false);
  expect(new URL(location.href).searchParams.get("ask")).toBe("status");
  tab.startInlineTurn("On b?", null, "explore");
  await settle();
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ wiki: "b", relPath: REL });
  expect(posts[0]).not.toHaveProperty("statusRow");

  // Wiki a: the asked page opens once, and its whole-page turn carries the flag.
  wiki = "a";
  tab.setDiscussAgentEnabled(true);
  expect(tab.takeStatusAskOpen(REL)).toBe(true);
  expect(new URL(location.href).searchParams.get("ask")).toBeNull();
  tab.startInlineTurn("On a?", null, "explore");
  await settle();
  expect(posts).toHaveLength(2);
  expect(posts[1]).toMatchObject({ wiki: "a", relPath: REL, statusRow: true });

  // Back on wiki b after Ask was taken: still no flag there.
  wiki = "b";
  tab.setDiscussAgentEnabled(true);
  tab.startInlineTurn("On b again?", null, "explore");
  await settle();
  expect(posts).toHaveLength(3);
  expect(posts[2]).toMatchObject({ wiki: "b", relPath: REL });
  expect(posts[2]).not.toHaveProperty("statusRow");
});
