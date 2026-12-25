/**
 * What the tests of the served /chat page's model selector share: three models,
 * a page on a thread, and `ends`, which every test that leaves a model on the
 * page ends with.
 */
import { afterEach, expect, spyOn } from "bun:test";
import { getDb } from "../db/client.ts";
import * as preferencesDb from "../db/chat-preferences.ts";
import { createConnector } from "../db/connectors.ts";
import * as threadsDb from "../db/threads.ts";
import { BOT, USER, autoAnswer, bot, modelTurns, openPage, openThread, plainThread, until, type Call, type Page, type PageOptions } from "./chat-page.ts";

export const NAMES = ["Alpha", "Beta", "Gamma"] as const;
export type Name = (typeof NAMES)[number];
/** The bot's own model in the inspector (`setupChatPage`). */
export const DEFAULT = "m";

export const REFUSED = "The model was not changed: the server did not accept the choice.";
export const REFUSED_SENT = `${REFUSED} The message you sent meanwhile was answered with the bot’s default.`;
export const UNKNOWN = "The model may not have been changed: the server gave no clear answer. Reload the page to see which one it is.";
export const OVERTAKEN = "This thread did not keep the model you chose: another one reached the server after it. Choose again to change it.";
export const STAMP_REFUSED = "The server did not accept the remembered model, so this thread answers with the bot’s default.";
export const STAMP_UNKNOWN = "The server gave no clear answer about the remembered model, so this thread may answer with the bot’s default. The next message tries it again.";

const spies: { mockRestore: () => void }[] = [];
export const spied = <T extends { mockRestore: () => void }>(spy: T): T => { spies.push(spy); return spy; };
/** Registers the hook of a file that uses the selector's tests. */
export const setupChatModels = () => afterEach(() => { for (const s of spies.splice(0)) s.mockRestore(); });

/** The next write of a thread's model fails in the database. */
export const threadWriteFails = () => void spied(spyOn(threadsDb, "updateThreadConnector")).mockRejectedValueOnce(new Error("connection lost"));
export const isPatch = (c: Call) => c.method === "PATCH" && c.url.endsWith("/connector");
export const isPut = (c: Call) => c.method === "PUT" && c.url.startsWith("/chat/preferences/");
/** The page's read of one thread's row. */
export const isRowRead = (c: Call) => c.method === "GET" && /^\/chat\/threads\/[^/]+$/.test(c.url);
export const isPreferenceRead = (c: Call) => c.method === "GET" && c.url === `/chat/preferences/${USER}/${BOT}`;
export const isListRead = (c: Call) => c.method === "GET" && c.url === `/chat/threads/${USER}/${BOT}`;
export const patches = (page: Page) => page.calls.filter(isPatch);
export const sends = (page: Page) => page.calls.filter((c) => c.method === "POST" && c.url.endsWith("/messages")).length;
export const dropdown = (page: Page) => page.$("#connectorDropdown") as unknown as HTMLSelectElement;
export const notice = (page: Page) => page.$("#chatModelNotice:not([hidden])")?.textContent ?? "";
/** The four places when the thread runs on this model. */
export const runsOn = (n: Name, text = "") => ({ dropdown: n, chip: n, inspector: n.toLowerCase(), notice: text });
/** «+ New Thread» with this name and the bot's default. */
export function newThread(page: Page, name: string) {
  page.$("#newThreadBtn")!.click();
  (page.$("#threadModalName") as unknown as HTMLInputElement).value = name;
  (page.$("#threadModalConnector") as unknown as HTMLSelectElement).value = "";
  page.$("#threadModalSave")!.click();
}

export async function makeModels() {
  await getDb()`DELETE FROM connectors`;
  const id = {} as Record<Name, string>;
  for (const n of NAMES) id[n] = (await createConnector({ name: n, connectorType: "openai-compat", model: n.toLowerCase(), baseUrl: bot.baseUrl })).id;
  return id;
}

export interface Ends {
  /** The model in the thread's row, "" for none. */
  row: Name | "";
  /** What the page shows when that is another one: the next message sends it. */
  shows?: Name | "";
  notice?: string;
  /** In this browser, and on the server. */
  remembered: [Name | "", Name | ""];
}

/** What a test asks of a page whose models are `id`. */
export function pageModels(page: Page, id: Record<Name, string>) {
  const nameOf = (connectorId: unknown) => NAMES.find((n) => id[n] === connectorId) ?? "";
  const m = {
    nameOf,
    shown: () => ({
      dropdown: nameOf(dropdown(page).value),
      chip: page.$(".thread-item.active .thread-chip:not(.count)")?.textContent ?? "",
      inspector: page.$("#inspectorContent .ins-info-value-mono")!.textContent,
      notice: notice(page),
    }),
    threadHas: async (threadId = page.$(".thread-item.active")!.dataset.id!) => nameOf((await threadsDb.getThreadById(threadId))!.connectorId),
    remembered: async (botName = BOT, userId = USER) => [
      nameOf(page.storage.getItem(`muninn-connector-${botName}`)),
      nameOf((await preferencesDb.getChatPreferences(userId, botName)).preferredConnectorId),
    ] as [Name | "", Name | ""],
    /** Sends a message in the open thread, and the model its turn asked. */
    async turn(text = "And the next one"): Promise<string> {
      const n = sends(page);
      await until("the turns so far have asked their model", () => modelTurns.length === n);
      page.send(text);
      await until("the turn asks its model", () => modelTurns.length === n + 1);
      return modelTurns[n]!.model;
    },
    /** The open thread, once nothing is out: the page, the row, what is
     *  remembered and the model of the next turn are the same thing. */
    async ends(want: Ends) {
      await page.quiet();
      const shows = want.shows ?? want.row;
      const model = shows ? shows.toLowerCase() : DEFAULT;
      expect({ page: m.shown(), busy: dropdown(page).disabled, row: await m.threadHas(), remembered: await m.remembered() })
        .toEqual({ page: { dropdown: shows, chip: want.row, inspector: model, notice: want.notice ?? "" }, busy: false, row: want.row, remembered: want.remembered });
      expect({ turn: await m.turn() }).toEqual({ turn: model });
      await page.quiet();
      expect([m.shown().dropdown, m.shown().chip, await m.threadHas()]).toEqual([shows, shows, shows]);
    },
  };
  return m;
}

/**
 * A page on a thread. `own` is the thread's model, `remembered` the user's for
 * the bot. A request for the model of a thread that names one in `hold` reaches
 * the server when the test calls `release`; `answer` stands in for the server.
 */
export async function setUp(opts: { own?: Name; remembered?: Name; hold?: (Name | "")[]; answer?: PageOptions["answer"]; page?: PageOptions; search?: string } = {}) {
  autoAnswer.on = true;
  const id = await makeModels();
  const nameOf = (connectorId: unknown) => NAMES.find((n) => id[n] === connectorId) ?? "";
  const remember = (botName: string, n: Name, userId = USER) => getDb()`INSERT INTO chat_preferences (user_id, bot_name, preferred_connector_id) VALUES (${userId}, ${botName}, ${id[n]})`;
  const other = await threadsDb.switchThread(USER, BOT, "other");
  const thread = await plainThread();
  if (opts.own) await getDb()`UPDATE threads SET connector_id = ${id[opts.own]} WHERE id = ${thread.id}`;
  if (opts.remembered) await remember(BOT, opts.remembered);
  const held: { name: string; go: () => void }[] = [];
  const pageOpts: PageOptions = { ...opts.page, answer: (c) => {
    if (!isPatch(c) || !opts.hold?.includes(nameOf(c.body!.connectorId))) return opts.answer?.(c);
    return new Promise<Response | undefined>((r) => held.push({ name: nameOf(c.body!.connectorId), go: () => r(opts.answer?.(c) as Response | undefined) }));
  } };
  // Not by a link: opening a linked thread sends the remembered model at once.
  const page = await (opts.search ? openThread(thread.id, pageOpts, opts.search) : openPage(pageOpts));
  await until("a thread is open", () => !!page.$(".thread-item.active"));
  if (!opts.search) page.pickThread(thread.id);
  await page.quiet();
  const models = pageModels(page, id);
  const m = {
    ...models,
    /** From here on nothing more is held back. */
    async ends(want: Ends) {
      opts.hold = [];
      await models.ends(want);
    },
    page, thread, other, id, remember, held,
    pick: (n: Name | "") => page.choose("#connectorDropdown", n ? id[n] : ""),
    /** The model is deleted from the database while the page still offers it. */
    remove: (n: Name) => getDb()`DELETE FROM connectors WHERE id = ${id[n]}`,
    /** Another tab sets the thread's model. */
    setRow: (n: Name | "", threadId = thread.id) => getDb()`UPDATE threads SET connector_id = ${n ? id[n] : null} WHERE id = ${threadId}`,
    async out(n: Name | "", times = 1) { await until(`${n} is out`, () => held.filter((h) => h.name === n).length === times); },
    /** Lets the oldest held request for the model through. */
    async release(n: Name | "") {
      await m.out(n, Math.max(1, held.filter((h) => h.name === n).length));
      held.splice(held.findIndex((h) => h.name === n), 1)[0]!.go();
      await page.quiet(held.length + page.heldAnswers.length);
    },
    toBot: async (botName: string) => {
      page.$(`.bot-pill[data-bot="${botName}"]`)!.click();
      await until("the bot's thread", () => !!page.$(".thread-item.active"));
      await page.quiet(held.length + page.heldAnswers.length);
    },
    /** Gives the page the answers it has not got, oldest first. */
    async deliver() {
      page.holdAnswer = null;
      page.heldAnswers.splice(0).forEach((go) => go());
      await page.quiet(held.length);
    },
    async send(text: string) {
      const n = sends(page);
      page.send(text);
      await until("sent", () => sends(page) > n);
      await page.quiet(held.length + page.heldAnswers.length);
    },
  };
  return m;
}
