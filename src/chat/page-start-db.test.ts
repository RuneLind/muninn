/**
 * The served /chat page (`src/test/chat-page.ts`) when it cannot start, and the
 * user it opens as.
 *
 * Its own process: it mocks the embedding module.
 */
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as preferencesDb from "../db/chat-preferences.ts";
import { switchThread } from "../db/threads.ts";
import { LOGIN_URL_HINT } from "../auth/zones.ts";
import { RELOAD_STAMP_KEY } from "./views/components/authed-fetch.ts";
import { BOT, BOT2, USER, openPage, plainThread, setupChatPage, until, type Call, type Page } from "../test/chat-page.ts";

mock.module("../ai/embeddings.ts", () => ({ generateEmbedding: async () => null, warmupEmbeddings: async () => {}, loadEmbeddingModel: async () => {} }));

setupChatPage();

const ME = "/chat/me";
const BOTS = "/chat/bots";
const USERS = `/api/users?bot=${BOT}`;
const DEFAULT = `/chat/bot-preferences/${BOT}/default-user`;
const STORED_USER = `muninn-chat-user-${BOT}`;

const down = () => Response.json({ error: "down" }, { status: 503 });
const hang = () => "hang" as const;
const count = (page: Page, url: string) => page.calls.filter((c) => c.url === url).length;
const pill = (page: Page, bot = BOT) => page.$(`.bot-pill[data-bot="${bot}"]`);
/** What the notice says, "" when it is not shown. */
const said = (page: Page) => {
  const n = page.$("#chatStartNotice");
  return !n || n.hidden ? "" : n.querySelector("span")!.textContent!;
};
const again = (page: Page) => page.$("#chatStartNotice button")!;
/** The users fetches, the writes and the sockets: a page that has not started has none. */
const started = (page: Page) => [
  ...page.calls.filter((c) => c.url.includes("/api/users") || c.url.endsWith("/default-user") || c.method !== "GET").map((c) => `${c.method} ${c.url}`),
  ...page.sockets.map(() => "socket"),
];

describe("the bot a page opens on", () => {
  const prev = process.env.SUMMARIZER_BOT;
  afterEach(() => {
    if (prev === undefined) delete process.env.SUMMARIZER_BOT;
    else process.env.SUMMARIZER_BOT = prev;
  });
  const opensOn = async (storage: Record<string, string>) => {
    const page = await openPage({ storage });
    await until("a bot is picked", () => !!page.$(".bot-pill.active"));
    await page.quiet();
    return page.$(".bot-pill.active")!.dataset.bot;
  };

  test("is the one the server names first, not the first in the list", async () => {
    process.env.SUMMARIZER_BOT = BOT2;
    expect(await opensOn({})).toBe(BOT2);
    expect(await opensOn({ "muninn-selected-bot": "gone" })).toBe(BOT2);
  });

  test("is the remembered one when there is one", async () => {
    process.env.SUMMARIZER_BOT = BOT2;
    expect(await opensOn({ "muninn-selected-bot": BOT })).toBe(BOT);
  });
});

describe("a page that cannot start", () => {
  const cases: [what: string, url: string, answer: () => Response | "hang", reads: number, text: string][] = [
    ["who the user is, an error", ME, down, 2, "The chat could not start: the server did not say who you are."],
    ["who the user is, no answer in time", ME, hang, 1, "The chat could not start: the server did not say who you are."],
    ["who the user is, an answer that does not say", ME, () => Response.json({}), 2, "The chat could not start: the server did not say who you are."],
    ["who the user is, an error with status 200", ME, () => Response.json({ error: "down" }), 2, "The chat could not start: the server did not say who you are."],
    ["the bots, an error", BOTS, () => Response.json({ bots: [] }, { status: 503 }), 1, "The chat could not start: the list of bots could not be read."],
    ["the bots, no answer in time", BOTS, hang, 1, "The chat could not start: the list of bots could not be read."],
    ["the bots, no list", BOTS, () => Response.json({}), 1, "The chat could not start: the list of bots could not be read."],
  ];
  for (const [what, url, answer, reads, text] of cases) {
    test(`${what}: it says so and stays closed, and «Try again» loads it again once both can be read`, async () => {
      const t = await plainThread();
      let failing = true;
      const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${t.id}`, answer: (c: Call) => (failing && c.url === url ? answer() : undefined) });
      await until("the notice", () => said(page) !== "");
      expect(said(page)).toBe(text);
      expect(count(page, url)).toBe(reads);
      expect(page.limits).toEqual(answer === hang ? [10_000] : []);
      expect(!!pill(page)).toBe(url === ME);
      pill(page)?.click();
      await page.quiet();
      expect(said(page)).toBe(text);
      expect(started(page)).toEqual([]);
      expect(page.box().disabled).toBe(true);
      expect(page.storage.length).toBe(0);

      again(page).click();
      expect(again(page).getAttribute("aria-disabled")).toBe("true");
      await until("it has asked again", () => count(page, url) === 2 * reads);
      await page.quiet();
      expect(again(page).hasAttribute("aria-disabled")).toBe(false);
      expect(page.reloads).toBe(0);
      expect(said(page)).toBe(text);

      failing = false;
      again(page).click();
      again(page).click();
      await until("it is loaded again", () => page.reloads > 0);
      again(page).click();
      await page.quiet();
      expect(page.reloads).toBe(1);
      expect(count(page, url)).toBe(2 * reads + 1);
      expect(started(page)).toEqual([]);
    });
  }

  test("after a «Try again» that reads who the user is but not the bots, a bot's button still starts nothing", async () => {
    let failing = ME;
    const page = await openPage({ answer: (c) => (c.url === failing ? down() : undefined) });
    await until("the notice", () => said(page) !== "");
    failing = BOTS;
    again(page).click();
    await until("the other reason", () => said(page).includes("bots"));
    expect(said(page)).toBe("The chat could not start: the list of bots could not be read.");
    pill(page)!.click();
    await page.quiet();
    expect(started(page)).toEqual([]);
  });

  test("both: it names both", async () => {
    const page = await openPage({ answer: down });
    await until("the notice", () => said(page) !== "");
    expect(said(page)).toBe("The chat could not start: the server did not say who you are, and the list of bots could not be read.");
  });

  test("the two are asked for together, and no bot can be picked before who the user is, is known", async () => {
    let answer!: (r: undefined) => void;
    const page = await openPage({ answer: (c) => (c.url === ME ? new Promise<undefined>((r) => (answer = r)) : undefined) });
    await page.quiet(1);
    expect(page.calls.map((c) => c.url).sort()).toEqual([BOTS, ME]);
    expect(!!pill(page)).toBe(false);
    answer(undefined);
    await until("the bots", () => !!pill(page));
    expect(said(page)).toBe("");
  });

  test("a server with no bots is not one that is down", async () => {
    const page = await openPage({ answer: (c) => (c.url === BOTS ? Response.json({ bots: [], connectors: [] }) : undefined) });
    await until("the socket", () => page.sockets.length === 1);
    expect(said(page)).toBe("");
  });

  test("a 401 to the bots alone: not signed in", async () => {
    const page = await openPage({ answer: (c) => (c.url === BOTS ? Response.json({ error: "unauthorized" }, { status: 401 }) : undefined) });
    await until("the notice", () => said(page) !== "");
    expect(said(page)).toBe("The chat could not start: you are not signed in.");
  });

  for (const hint of [false, true]) {
    test(`a 401 ${hint ? "that names the login page" : "of its own"}: not signed in, asked once`, async () => {
      // It has just reloaded for this, so the banner is next.
      const page = await openPage({ session: { [RELOAD_STAMP_KEY]: String(Date.now()) }, answer: () => Response.json({ error: "unauthorized", ...(hint ? { loginUrl: LOGIN_URL_HINT, provider: "entra" } : {}) }, { status: 401 }) });
      await until("the notice", () => said(page) !== "");
      expect(said(page)).toBe("The chat could not start: you are not signed in.");
      expect(count(page, ME)).toBe(1);
      await page.quiet();
      expect(!!page.$("#authExpiredBanner")).toBe(hint);
      expect(started(page)).toEqual([]);
    });
  }
});

describe("auth off: the list of users cannot be read", () => {
  for (const [what, answer] of [["an error", down], ["no answer in time", hang], ["no list", () => Response.json({})]] as const) {
    test(`${what}: it says so, with no user; the next pick of the bot opens it`, async () => {
      await plainThread();
      let failing = true;
      const page = await openPage({ answer: (c) => (failing && c.url === USERS ? answer() : undefined) });
      await until("the notice", () => said(page) !== "");
      expect(said(page)).toBe("The list of users could not be read. Click the bot to try again.");
      expect(again(page).hidden).toBe(true);
      expect(page.limits).toEqual(answer === hang ? [10_000] : []);
      await page.quiet();
      expect(page.calls.filter((c) => c.method !== "GET")).toEqual([]);
      expect(page.storage.getItem(STORED_USER)).toBe(null);
      failing = false;
      pill(page)!.click();
      expect(said(page)).toBe("");
      await until("the thread is open", () => !page.box().disabled);
    });
  }

  test("the page was opened by a link: the next pick of the bot opens the linked thread, not another", async () => {
    const linked = await plainThread("linked");
    await plainThread("main");
    let failing = true;
    const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${linked.id}`, answer: (c) => (failing && c.url === USERS ? down() : undefined) });
    await until("the notice", () => said(page) !== "");
    await page.quiet();
    failing = false;
    pill(page)!.click();
    await until("a thread is open", () => !page.box().disabled);
    await page.quiet();
    expect(page.$(".thread-item.active")!.dataset.id).toBe(linked.id);
    // Only that once: the bot clicked again, also after another one, opens as ever.
    for (const by of [[BOT], [BOT2, BOT]]) {
      for (const name of by) {
        pill(page, name)!.click();
        await page.quiet();
      }
      await until("a thread is open", () => !!page.$(".thread-item.active"));
      expect(page.$(".thread-item.active .thread-item-name")!.textContent).toBe("main");
    }
  });

  test("the page was opened by a link: another bot clicked twice opens that bot", async () => {
    const linked = await plainThread("linked");
    await switchThread(USER, BOT2, "main");
    const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${linked.id}`, answer: (c) => (c.url === USERS && count(page, USERS) === 1 ? down() : undefined) });
    await until("the notice", () => said(page) !== "");
    await page.quiet();
    pill(page, BOT2)!.click();
    pill(page, BOT2)!.click();
    await page.quiet();
    expect([page.$(".bot-pill.active")!.dataset.bot, page.$(".thread-item.active .thread-item-name")?.textContent]).toEqual([BOT2, "main"]);
  });

  test("the page was opened by a link: its own bot clicked twice still opens the linked thread", async () => {
    const linked = await plainThread("linked");
    await plainThread("main");
    const page = await openPage({ url: `http://localhost/chat?bot=${BOT}&thread=${linked.id}`, answer: (c) => (c.url === USERS && count(page, USERS) === 1 ? down() : undefined) });
    await until("the notice", () => said(page) !== "");
    await page.quiet();
    pill(page)!.click();
    pill(page)!.click();
    await page.quiet();
    expect(page.$(".thread-item.active")?.dataset.id).toBe(linked.id);
  });

  test("an empty list is no failure", async () => {
    const page = await openPage({ users: [] });
    await until("the users are read", () => page.$("#threadList")!.textContent!.includes("Select a bot") && count(page, USERS) === 1);
    await page.quiet();
    expect(said(page)).toBe("");
  });

  test("one that fails after another bot was picked says nothing there", async () => {
    let fail!: (r: Response) => void;
    const page = await openPage({ answer: (c) => (c.url === USERS ? new Promise<Response>((r) => (fail = r)) : undefined) });
    await until("the users are asked for", () => !!fail);
    pill(page, BOT2)!.click();
    fail(down());
    await page.quiet();
    expect(said(page)).toBe("");
    expect(page.storage.getItem(`muninn-chat-user-${BOT2}`)).toBe(USER);
  });
});

const three = [{ userId: "anna", username: "Anna" }, { userId: USER, username: "Kari" }, { userId: "olav", username: "Olav" }];
const shownUser = (page: Page) => (page.$("#userSelector") as unknown as HTMLSelectElement).value;
const userIsSet = (page: Page) => until("a user", () => page.calls.some((c) => c.url.startsWith("/chat/threads/")));

describe("auth off: the user the page opens as", () => {
  const cases: [what: string, stored: string | null, dbDefault: string | null, opens: string][] = [
    ["the stored one is in the list", "olav", USER, "olav"],
    ["the stored one is gone: the default", "gone", USER, USER],
    ["none is stored: the default", null, USER, USER],
    ["the stored one and the default are gone: the first", "gone", "gone-too", "anna"],
    ["neither is set: the first", null, null, "anna"],
  ];
  for (const [what, stored, dbDefault, opens] of cases) {
    test(what, async () => {
      const page = await openPage({ users: three, storage: stored ? { [STORED_USER]: stored } : {}, answer: (c) => (c.url === DEFAULT ? Response.json({ userId: dbDefault }) : undefined) });
      await userIsSet(page);
      expect([shownUser(page), page.storage.getItem(STORED_USER), said(page)]).toEqual([opens, opens, ""]);
      expect(page.calls.find((c) => c.url.startsWith("/chat/threads/"))!.url).toBe(`/chat/threads/${opens}/${BOT}`);
    });
  }

  test("a linked user who is not in the list gives the default", async () => {
    const page = await openPage({ users: three, url: `http://localhost/chat?bot=${BOT}&user=gone`, answer: (c) => (c.url === DEFAULT ? Response.json({ userId: USER }) : undefined) });
    await userIsSet(page);
    expect(shownUser(page)).toBe(USER);
  });

  for (const what of ["a database error", "no answer in time"] as const) {
    test(`the default cannot be read, ${what}: the page opens as the first and says so, and nothing is stored`, async () => {
      const read = what === "a database error" ? spyOn(preferencesDb, "getBotDefaultUser").mockRejectedValue(new Error("connection lost")) : undefined;
      const page = await openPage({ users: three, answer: (c) => (c.url === DEFAULT && c.method === "GET" && what === "no answer in time" ? "hang" : undefined) });
      await userIsSet(page);
      await page.quiet();
      read?.mockRestore();
      expect(said(page)).toBe("The default user could not be read, so the chat opened as Anna.");
      expect(again(page).hidden).toBe(true);
      expect(page.limits).toEqual(read ? [] : [10_000]);
      expect(shownUser(page)).toBe("anna");
      expect(page.storage.getItem(STORED_USER)).toBe(null);
      page.choose("#userSelector", "olav");
      expect(said(page)).toBe("");
      expect(page.storage.getItem(STORED_USER)).toBe("olav");
    });
  }

  test("the default cannot be read but the stored user is in the list: nothing to say", async () => {
    const page = await openPage({ users: three, storage: { [STORED_USER]: "olav" }, answer: (c) => (c.url === DEFAULT ? down() : undefined) });
    await userIsSet(page);
    expect([shownUser(page), said(page)]).toEqual(["olav", ""]);
  });
});
