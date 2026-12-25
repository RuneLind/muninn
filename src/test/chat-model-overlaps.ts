/**
 * Two writes of a thread's model that are out at the same time, for the tests
 * of the served /chat page's model selector: they can reach the server in either
 * order, and their answers can come back in either, or not at all. Whatever
 * happened, the page ends up showing what the thread's row holds.
 */
import { expect, test } from "bun:test";
import * as preferencesDb from "../db/chat-preferences.ts";
import { createThread, switchThread } from "../db/threads.ts";
import { DEFAULT, dropdown, isPatch, isRowRead, patches, setUp, type Name } from "./chat-models.ts";
import { BOT, BOT2, USER, until, type Call } from "./chat-page.ts";

type Model = Awaited<ReturnType<typeof setUp>>;
/** Has the two writes on their way when `hold.on`, on a thread of the page. */
interface Overlap { own: Name | ""; send: (m: Model, picked: Name | "", hold: { on: boolean }, out: (n: number) => Promise<void>, threadId: string) => Promise<void> }
const OVERLAPS = {
  "a message's write, then a pick": { own: "", async send(m, picked, _, out) {
    m.page.send("Hello");
    await out(1);
    m.pick(picked);
  } },
  "a pick, then a message's write": { own: "", async send(m, picked, _, out) {
    m.pick(picked);
    await out(1);
    m.page.send("Hello");
  } },
  "a pick, and another one after a pick at another bot": { own: "Alpha", async send(m, picked, hold, out, threadId) {
    m.pick("Gamma");
    await out(1);
    hold.on = false;
    m.page.$(`.bot-pill[data-bot="${BOT2}"]`)!.click();
    await until("the other bot's thread", () => !!m.page.$(".thread-item.active"));
    m.pick("Beta");
    await m.page.quiet(1);
    m.page.$(`.bot-pill[data-bot="${BOT}"]`)!.click();
    await until("its threads", () => !!m.page.$(".thread-item.active"));
    m.page.pickThread(threadId);
    await m.page.quiet(1);
    hold.on = true;
    m.pick(picked);
  } },
} satisfies Record<string, Overlap>;
const ORDER = { "in order": [0, 1], reversed: [1, 0] };
const LOST = { "both come back": -1, "the first is lost": 0, "the second is lost": 1 };

/** The tests of one overlap: every order the two can arrive and be answered in, a model or the default picked. */
export function testOverlap(what: keyof typeof OVERLAPS): void {
  const overlap: Overlap = OVERLAPS[what];
  for (const picked of ["Beta", ""] as const) {
    test(`${what}, of ${picked ? "a model" : "the bot's default"}: page and row agree in every order`, async () => {
      const hold = { on: false };
      const requests: (() => void)[] = [];
      const m = await setUp({ answer: (c) => (hold.on && isPatch(c) ? new Promise<undefined>((r) => requests.push(() => r(undefined))) : undefined) });
      const { page } = m;
      await switchThread(USER, BOT2, "main");

      // A pick of the default leaves a message with nothing to write: one write.
      const writes = what.startsWith("a pick, then") && !picked ? 1 : 2;
      let n = 0;
      for (const [arrive, arrival] of Object.entries(ORDER)) for (const [come, answers] of Object.entries(ORDER)) for (const [loss, lost] of Object.entries(LOST)) {
        // With an answer lost, the order of the other says nothing new.
        if ((lost >= 0 && come === "reversed") || (writes === 1 && (arrive === "reversed" || come === "reversed" || lost === 1))) continue;
        const at = `reach the server ${arrive}, answered ${come}, ${loss}`;
        const thread = await createThread(USER, BOT, `t${n++}`, undefined, overlap.own ? m.id[overlap.own] : undefined);
        await preferencesDb.setPreferredConnector(USER, BOT, m.id.Alpha);
        page.storage.clear();
        page.storage.setItem("muninn-skip-extractions", "1");
        await m.toBot(BOT);
        page.pickThread(thread.id);
        await page.quiet();

        const mine = () => patches(page).filter((c) => c.url.includes(thread.id));
        requests.length = 0;
        hold.on = true;
        await overlap.send(m, picked, hold, (k) => until(`${k} is out`, () => requests.length === k), thread.id);
        await until("both are out", () => requests.length === writes);
        await page.quiet(writes);
        hold.on = false;

        // The server does them one at a time; its answers wait.
        const back: (() => void)[] = [];
        let row = overlap.own ? m.id[overlap.own] : null;
        page.holdAnswer = isPatch;
        for (const i of arrival.slice(0, writes === 1 ? 1 : 2)) {
          requests[i]!();
          await until("the server has done it", () => page.heldAnswers.length === 1);
          back[i] = page.heldAnswers.pop()!;
          const { connectorId, onlyIfEmpty } = mine()[i]!.body as { connectorId: string | null; onlyIfEmpty?: boolean };
          if (!onlyIfEmpty || !row) row = connectorId;
        }
        page.holdAnswer = null;
        const gone: Call | undefined = mine()[lost];
        page.loseAnswer = (c) => c === gone;
        for (const i of answers.slice(0, writes === 1 ? 1 : 2)) {
          const out = page.out;
          back[i]!();
          await until("it is back", () => page.out < out || page.calls.some((c) => isRowRead(c) && c.url.endsWith(thread.id)));
        }
        await page.quiet();
        page.loseAnswer = null;

        const has = m.nameOf(row);
        const [local, stored] = await m.remembered();
        const accepted = page.storage.getItem(`muninn-connector-${BOT}`) !== null;
        const shows = has || stored;
        expect([at, m.shown().chip, await m.threadHas(), m.shown().dropdown, m.shown().inspector, dropdown(page).disabled]).toEqual([at, has, has, shows, shows ? shows.toLowerCase() : DEFAULT, false]);
        expect([at, stored]).toEqual([at, accepted ? local : "Alpha"]);
      }
      // The row decides what the server runs, so one turn at the end is enough.
      expect(await m.turn()).toBe(m.shown().inspector);
      await page.quiet();
    }, 30_000);
  }
}
