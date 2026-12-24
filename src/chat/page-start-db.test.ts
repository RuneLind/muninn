/**
 * The served /chat page (`src/test/chat-page.ts`) when it cannot start, and when
 * the server no longer knows its conversation.
 *
 * Its own process: it mocks the embedding module.
 */
import { describe, expect, mock, test } from "bun:test";
import { LOGIN_URL_HINT } from "../auth/zones.ts";
import { chatState } from "./state.ts";
import { setPendingMessage } from "./pending-messages.ts";
import { RELOAD_STAMP_KEY } from "./views/components/authed-fetch.ts";
import { BOT, USER, modelTurns, openPage, openThread, plainThread, setupChatPage, sleep, startTurn, stored, until, wikiThread, type Call, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

const sends = (page: Page) => page.calls.filter((c) => c.method === "POST" && c.url.endsWith("/messages")).length;
const remakes = (page: Page) => page.calls.filter((c) => c.method === "POST" && c.url === "/chat/conversations").length;

describe("a server that restarted and no longer knows the conversation", () => {
  test("a turn the restart took leaves no Thinking", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    await startTurn("chat", t.id, "Are you there?");
    expect(page.thinking()).toBe(true);
    page.drop();
    chatState.clear();
    await page.reconnected(2);
    await until("the status is gone", () => !page.thinking());
    expect(page.bubbles()).toEqual(["Are you there?"]);
  });

  test("the page makes it again and sends the message once", async () => {
    const t = await plainThread();
    const page = await openThread(t.id);
    chatState.clear();
    page.drop();
    await page.reconnected(2);
    await until("the catch-up has made it again", () => chatState.getConversations().length === 1);
    chatState.clear(); // and the send meets the same 404
    page.send("Are you there?");
    await until("the turn", () => modelTurns.length === 1);
    modelTurns[0]!.say("Yes.");
    modelTurns[0]!.end();
    await until("the answer", () => page.bubbles().length === 2);
    expect(page.bubbles()).toEqual(["Are you there?", "Yes."]);
    expect(await stored(t.id, "user")).toBe(1);
    expect(page.box().value).toBe("");
  });

  test("when that fails too, each text is back in the box of its own thread, with the reason there", async () => {
    const [t, other] = [await plainThread("here"), await plainThread("other")];
    let down = false;
    let answered = () => {};
    const page = await openThread(t.id, { answer: (c) => {
      if (!down || c.method !== "POST" || c.url !== "/chat/conversations") return undefined;
      return new Promise((r) => { const was = answered; answered = () => { was(); r(new Response("no", { status: 500 })); }; });
    } });
    chatState.clear();
    down = true;
    page.send("Are you there?");
    page.send("Hello?");
    await until("both are made again", () => remakes(page) === 3);
    page.pickThread(other.id);
    page.box().value = "half a thought";
    answered();
    await sleep(30);
    expect(page.box().value).toBe("half a thought");
    page.box().value = "";
    page.pickThread(t.id);
    expect(page.box().value).toBe("Are you there?\nHello?");
    expect(page.$("#chatRefusal")!.textContent).toContain("The message was not sent: the server restarted");
  });

  test("in the thread it was sent from, the reason stands in the thread", async () => {
    const t = await plainThread();
    let down = false;
    const page = await openThread(t.id, { answer: (c) => (down && c.method === "POST" && c.url === "/chat/conversations" ? new Response("no", { status: 500 }) : undefined) });
    chatState.clear();
    down = true;
    page.send("Are you there?");
    await until("the text is back", () => page.box().value === "Are you there?");
    expect(page.$("#chatTransientError")!.textContent).toBe("The message was not sent: the server restarted, and the conversation could not be opened again.");
  });
});

describe("a send refused for another reason is refused once, as before", () => {
  /** What the send answers on a plain and on a wiki thread, and what the page then shows. */
  const refusals: [name: string, kind: "chat" | "wiki", status: number, error: string, box: string, notice: string | undefined][] = [
    ["a thread that is not the user's, whose answer is the same as a forgotten conversation's", "chat", 404, "Conversation not found", "", undefined],
    ["an unknown bot", "chat", 404, 'Bot "gone" not found', "", undefined],
    ["an unknown wiki", "wiki", 404, "Unknown wiki", "Hello", "Unknown wiki"],
    ["a server error", "chat", 500, "down", "", undefined],
  ];
  for (const [name, kind, status, error, box, notice] of refusals) {
    test(name, async () => {
      const t = kind === "chat" ? await plainThread() : await wikiThread();
      const page = await openThread(t.id, { answer: (c) => {
        if (c.method === "POST" && c.url.endsWith("/messages")) return Response.json({ error }, { status });
        // Nor for any other 404, whatever the server says of the conversation.
        return c.method === "GET" && /conversations\/[^/]+$/.test(c.url) && error !== "Conversation not found" ? new Response("{}", { status: 404 }) : undefined;
      } });
      const before = remakes(page);
      page.send("Hello");
      await until("sent", () => sends(page) === 1);
      await sleep(30);
      expect([sends(page), remakes(page) - before]).toEqual([1, 0]);
      expect(page.box().value).toBe(box);
      expect(page.$("#chatTransientError")?.textContent).toBe(notice);
    });
  }
});

describe("a start that fails", () => {
  for (const path of ["/chat/me", "/chat/bots"]) {
    test(`${path}: a notice whose «Try again» starts the page, and no user before it`, async () => {
      const t = await plainThread();
      let down = true;
      const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${t.id}`, answer: (c) => (down && c.url === path ? Response.json({ error: "down" }, { status: 503 }) : undefined) });
      const notice = page.$("#chatStartNotice")!;
      await until("the notice", () => !notice.hidden);
      expect(page.calls.filter((c) => c.url.includes("/api/users") || c.method !== "GET")).toEqual([]);
      expect(page.box().disabled).toBe(true);
      if (path === "/chat/me") {
        (page.$(`.bot-pill[data-bot="${BOT}"]`) as unknown as HTMLElement).click();
        await sleep(20);
        expect(page.calls.filter((c) => c.url.includes("/api/users") || c.method !== "GET")).toEqual([]);
        expect(notice.hidden).toBe(false);
      }
      const again = notice.querySelector("button") as unknown as { onclick: () => void; disabled: boolean };
      again.onclick();
      await until("tried and failed again", () => !again.disabled);
      expect(notice.hidden).toBe(false);
      down = false;
      again.onclick();
      await until("the thread is open", () => !page.box().disabled);
      expect(notice.hidden).toBe(true);
      expect(page.sockets.length).toBe(1);
    });
  }
});

describe("a start that hangs or is refused", () => {
  const down = Response.json({ error: "down" }, { status: 503 }).clone.bind(Response.json({ error: "down" }, { status: 503 }));
  const USERS = `/api/users?bot=${BOT}`;
  const DEFAULT = `/chat/bot-preferences/${BOT}/default-user`;
  const cases: [what: string, url: string, answer: () => Response | "hang", text: string][] = [
    ["who the user is, no answer", "/chat/me", () => "hang", "the server did not say who you are."],
    ["the bots, no answer", "/chat/bots", () => "hang", "the list of bots could not be read."],
    ["the users, no answer", USERS, () => "hang", "the list of users could not be read."],
    ["the users, an error", USERS, down, "the list of users could not be read."],
    ["the users, no list", USERS, () => Response.json({}), "the list of users could not be read."],
    ["the default user, an error", DEFAULT, down, "the list of users could not be read."],
    ["the default user, no answer", DEFAULT, () => "hang", "the list of users could not be read."],
  ];
  for (const [what, url, answer, text] of cases) {
    test(`${what}: a notice, no user and no conversation; «Try again» opens the linked thread and sends its waiting message`, async () => {
      const t = await plainThread();
      await plainThread("newer");
      setPendingMessage(t.id, "Waiting.");
      let failing = true;
      const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${t.id}`, answer: (c: Call) => (failing && c.url === url ? answer() : undefined) });
      const notice = page.$("#chatStartNotice")!;
      await until("the notice", () => !notice.hidden);
      expect(notice.querySelector("span")!.textContent).toBe("The chat could not start: " + text);
      expect(page.calls.filter((c) => c.method !== "GET")).toEqual([]);
      expect(page.box().disabled).toBe(true);
      expect(page.storage.getItem(`muninn-chat-user-${BOT}`)).toBe(null);
      if (page.limits.length > 0) expect(page.limits).toEqual([10_000]);
      const again = notice.querySelector("button") as unknown as { onclick: () => void; disabled: boolean };
      again.onclick();
      expect(again.disabled).toBe(true);
      await until("tried and failed again", () => !again.disabled);
      expect(notice.hidden).toBe(false);
      failing = false;
      again.onclick();
      await until("the thread is open", () => !page.box().disabled);
      expect(notice.hidden).toBe(true);
      expect(page.$(".thread-item.active")!.dataset.id).toBe(t.id);
      await until("the waiting message", () => modelTurns.length === 1);
      expect(page.bubbles()).toEqual(["Waiting."]);
      expect(page.sockets.length).toBe(1);
    });
  }

  test("the default user is not needed when the stored one is in the list", async () => {
    await plainThread();
    const page = await openPage({ url: `http://localhost/chat?bot=${BOT}`, storage: { [`muninn-chat-user-${BOT}`]: USER }, answer: (c) => (c.url === DEFAULT ? down() : undefined) });
    await until("the thread is open", () => !page.box().disabled);
    expect(page.$("#chatStartNotice")!.hidden).toBe(true);
  });

  for (const loginUrl of [undefined, LOGIN_URL_HINT]) {
    test(`a 401 ${loginUrl ? "the page can sign in from: the expiry banner is the one instruction" : "without a sign-in address: the notice asks for a sign-in"}`, async () => {
      // It has just reloaded for this, so the banner is next.
      const page = await openPage({ session: { [RELOAD_STAMP_KEY]: String(Date.now()) }, answer: (c) => (c.url === "/chat/me" ? Response.json({ error: "unauthorized", ...(loginUrl ? { loginUrl, provider: "entra" } : {}) }, { status: 401 }) : undefined) });
      const said = () => [
        ...(page.$("#chatStartNotice")!.hidden ? [] : [page.$("#chatStartNotice span")!.textContent!]),
        ...page.all("#authExpiredBanner").map((b) => b.textContent!),
      ];
      await until("something is said", () => said().length > 0);
      await sleep(30);
      expect(said().length).toBe(1);
      expect(said()[0]).toMatch(/sign in/i);
      expect(said()[0]).not.toContain("did not say who you are");
    });
  }
});

describe("auth off: the user the page opens as", () => {
  const users = [{ userId: "anna", username: "Anna" }, { userId: USER, username: "Kari" }, { userId: "olav", username: "Olav" }];
  const openAs = async (stored: string | null, linked: string | null, dbDefault: string | null) => {
    await plainThread();
    const page = await openPage({
      users,
      url: `http://localhost/chat?${linked ? `bot=${BOT}&user=${linked}` : ""}`,
      storage: stored ? { [`muninn-chat-user-${BOT}`]: stored } : {},
      answer: (c) => (c.url.endsWith("/default-user") ? Response.json({ userId: dbDefault }) : undefined),
    });
    await until("a user", () => page.calls.some((c) => c.url.includes("/chat/threads/")));
    return [(page.$("#userSelector") as unknown as HTMLSelectElement).value, page.storage.getItem(`muninn-chat-user-${BOT}`)];
  };
  test("a stored or linked id that is not in the list gives the default user", async () => {
    expect(await openAs("gone", null, USER)).toEqual([USER, USER]);
    expect(await openAs(null, "gone", USER)).toEqual([USER, USER]);
  });
  test("a stored id in the list wins, and with no default in the list it is the first", async () => {
    expect((await openAs("olav", null, USER))[0]).toBe("olav");
    expect((await openAs("gone", null, "gone-too"))[0]).toBe("anna");
  });
});
