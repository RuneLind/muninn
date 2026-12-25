/**
 * What the tests of the served /chat page's model selector share: three models,
 * a page on a thread, and `ends`: once the page is quiet, it, the thread's row,
 * what is remembered and the model the next turn asks must agree.
 */
import { expect } from "bun:test";
import { getDb } from "../db/client.ts";
import { getChatPreferences } from "../db/chat-preferences.ts";
import { createConnector } from "../db/connectors.ts";
import { getThreadById, switchThread } from "../db/threads.ts";
import { BOT, BOT2, USER, autoAnswer, bot, modelTurns, openPage, plainThread, until, type Call, type Page, type PageOptions } from "./chat-page.ts";

export const NAMES = ["Alpha", "Beta", "Gamma"] as const;
export type Name = (typeof NAMES)[number];
/** The bot's own model in the inspector (`setupChatPage`). */
export const DEFAULT = "m";

export const REFUSED = "The model was not changed: the server did not accept the choice.";
export const UNKNOWN = "The model may not have been changed: the server gave no clear answer.";
export const STAMP_REFUSED = "The server did not accept the remembered model, so this thread answers with the bot’s default.";

export const isPatch = (c: Call) => c.method === "PATCH" && c.url.endsWith("/connector");
export const isPut = (c: Call) => c.method === "PUT" && c.url.startsWith("/chat/preferences/");
/** The page's read of one thread's row. */
export const isRowRead = (c: Call) => c.method === "GET" && /^\/chat\/threads\/[^/]+$/.test(c.url);
export const isPreferenceRead = (c: Call) => c.method === "GET" && c.url === `/chat/preferences/${USER}/${BOT}`;

export interface Ends {
  /** The model in the thread's row, "" for none. */
  row: Name | "";
  /** What the page shows when that is another one: the next message sends it. */
  shows?: Name | "";
  notice?: string;
  /** In this browser, and on the server. */
  remembered: [Name | "", Name | ""];
}

/** A page on the thread «work». `own` is its model, `remembered` the user's for the bot. */
export async function setUp(opts: { own?: Name; remembered?: Name; page?: PageOptions } = {}) {
  autoAnswer.on = true;
  await getDb()`DELETE FROM connectors`;
  const id = {} as Record<Name, string>;
  for (const n of NAMES) id[n] = (await createConnector({ name: n, connectorType: "openai-compat", model: n.toLowerCase(), baseUrl: bot.baseUrl })).id;
  await switchThread(USER, BOT2, "main");
  const other = await switchThread(USER, BOT, "other");
  const thread = await plainThread();
  const setRow = (n: Name | "", threadId = thread.id) => getDb()`UPDATE threads SET connector_id = ${n ? id[n] : null} WHERE id = ${threadId}`;
  if (opts.own) await setRow(opts.own);
  if (opts.remembered) await getDb()`INSERT INTO chat_preferences (user_id, bot_name, preferred_connector_id) VALUES (${USER}, ${BOT}, ${id[opts.remembered]})`;
  const page = await openPage(opts.page);
  await until("a thread is open", () => !!page.$(".thread-item.active") || page.heldAnswers.length > 0);
  if (page.heldAnswers.length === 0) {
    page.pickThread(thread.id);
    await page.quiet();
  }
  return { id, other, thread, setRow, page, ...models(page, id) };
}

export function models(page: Page, id: Record<Name, string>) {
  const nameOf = (connectorId: unknown) => NAMES.find((n) => id[n] === connectorId) ?? "";
  const dropdown = page.$("#connectorDropdown") as unknown as HTMLSelectElement;
  const sends = () => page.calls.filter((c) => c.method === "POST" && c.url.endsWith("/messages")).length;
  const held = () => page.heldAnswers.length;
  const m = {
    dropdown: () => nameOf(dropdown.value),
    notice: () => page.$("#chatModelNotice:not([hidden])")?.textContent ?? "",
    chip: (threadId?: string) => page.$(`.thread-item${threadId ? `[data-id="${threadId}"]` : ".active"} .thread-chip:not(.count)`)?.textContent ?? "",
    patches: () => page.calls.filter(isPatch),
    pick: (n: Name | "") => page.choose("#connectorDropdown", n ? id[n] : ""),
    /** The model is deleted while the page still offers it. */
    remove: (n: Name) => getDb()`DELETE FROM connectors WHERE id = ${id[n]}`,
    /** Every answer that is not held has come. */
    settled: () => page.quiet(held()),
    /** Gives the page the answers held back: all of them, or one by its number. */
    async deliver(which?: number) {
      if (which === undefined) page.holdAnswer = null;
      page.heldAnswers.splice(which ?? 0, which === undefined ? Infinity : 1).forEach((go) => go());
      await page.quiet(held());
    },
    async toBot(botName: string) {
      page.$(`.bot-pill[data-bot="${botName}"]`)!.click();
      await until("the bot's thread", () => !!page.$(".thread-item.active"));
      await page.quiet(held());
    },
    /** «+ New Thread» as it is offered; the model it suggested. */
    async newThread(name: string) {
      page.$("#newThreadBtn")!.click();
      const suggested = nameOf((page.$("#threadModalConnector") as unknown as HTMLSelectElement).value);
      (page.$("#threadModalName") as unknown as HTMLInputElement).value = name;
      page.$("#threadModalSave")!.click();
      await until("it is open", () => page.$(".thread-item.active .thread-item-name")?.textContent === name);
      await page.quiet(held());
      return suggested;
    },
    remembered: async (botName = BOT) => [nameOf(page.storage.getItem(`muninn-connector-${botName}`)), nameOf((await getChatPreferences(USER, botName)).preferredConnectorId)] as [Name | "", Name | ""],
    /** Sends a message in the open thread; the model its turn asked. */
    async turn(): Promise<string> {
      const n = sends();
      await until("the turns so far have asked their model", () => modelTurns.length === n);
      page.send("And the next one");
      await until("the turn asks its model", () => modelTurns.length === n + 1);
      await page.quiet(held());
      return modelTurns[n]!.model;
    },
    async ends(want: Ends) {
      await page.quiet();
      const shows = want.shows ?? want.row;
      const model = shows ? shows.toLowerCase() : DEFAULT;
      const threadId = page.$(".thread-item.active")!.dataset.id!;
      expect({ dropdown: m.dropdown(), disabled: dropdown.disabled, inspector: page.$("#inspectorContent .ins-info-value-mono")!.textContent, chip: m.chip(), notice: m.notice(), row: nameOf((await getThreadById(threadId))!.connectorId), remembered: await m.remembered() })
        .toEqual({ dropdown: shows, disabled: false, inspector: model, chip: want.row, notice: want.notice ?? "", row: want.row, remembered: want.remembered });
      expect({ turn: await m.turn() }).toEqual({ turn: model });
    },
  };
  return m;
}
