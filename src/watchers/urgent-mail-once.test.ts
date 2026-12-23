/**
 * What becomes of a mail over several runs: the real `runWatchers` and `checkEmail` on the test
 * database, with an invented model answer, Gmail search and Telegram.
 *
 * Own `bun test` process: `mock.module` on the model call.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api } from "grammy";
import type { BotConfig } from "../bots/config.ts";
import type { Watcher } from "../types.ts";
import { makeWatcher } from "../test/fixtures.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { testTempDirSync } from "../test/temp-dir.ts";

/** The ids the Gmail search returned; null: an output that cannot be read. */
let searched: string[] | null;
let answer: unknown;
const executor = await import("../scheduler/executor.ts");
mock.module("../scheduler/executor.ts", () => ({
  ...executor,
  spawnHaiku: async () => ({
    result: JSON.stringify(answer), inputTokens: 1, outputTokens: 1, model: "m",
    toolCalls: [{
      name: "mcp__gmail__search_emails",
      output: searched ? searched.map((id) => `ID: ${id}\nSubject: Invented\n`).join("\n") : "Found some messages",
    }],
  }),
}));

const { runWatchers, __resetCheckerGuardForTest } = await import("./runner.ts");
const { getDb } = await import("../db/client.ts");
const messagesDb = await import("../db/messages.ts");
const { saveWatcher, getWatcherById } = await import("../db/watchers.ts");

setupTestDb();

const botDir = testTempDirSync(join(tmpdir(), "urgent-mail-"));
writeFileSync(join(botDir, ".mcp.json"), JSON.stringify({ mcpServers: { gmail: { command: "true" } } }));

const USER = "4242";
const bot = { name: "harbourbot", dir: botDir, persona: "", alertDigest: { slots: ["08:00"] } } as unknown as BotConfig;

let sent: string[];
let telegramDown: boolean;
const api = {
  sendMessage: async (_chat: string, text: string) => {
    if (telegramDown) throw new Error("invented outage");
    sent.push(text);
    return { message_id: 700 + sent.length };
  },
} as unknown as Api;

let id: string;
beforeEach(async () => {
  [sent, telegramDown, searched, answer] = [[], false, [], []];
  __resetCheckerGuardForTest();
  id = await saveWatcher({ ...makeWatcher({ userId: USER, botName: bot.name, name: "Harbour mail" }), type: "email" } as Parameters<typeof saveWatcher>[0]);
});
afterEach(() => mock.restore());

const mail = (mailId: string, subject: string, urgency?: unknown) =>
  ({ id: mailId, source: "email", sender: "Harbour office", subject, summary: `**Fra:** Harbour office — ${subject}`, urgency });
type Mail = ReturnType<typeof mail>;

/** One check: Gmail returns these mails, and the model answers with them. */
async function run(mails: unknown[], search: string[] | null = (mails as Mail[]).map((m) => m.id)): Promise<Watcher> {
  [answer, searched] = [mails, search];
  await runWatchers(api, bot, undefined, [(await getWatcherById(id))!]);
  return (await getWatcherById(id))!;
}
const queue = async () => (await getDb()`SELECT alert_id FROM held_alerts ORDER BY id`).map((r) => r.alert_id as string);
const covered = async () => (await getDb()`SELECT last_success_at FROM watchers`)[0]!.last_success_at !== null;

describe("a mail from a sender who wrote something similar before", () => {
  test("an urgent mail after an ordinary one is sent, once", async () => {
    await run([mail("m1", "the gate was painted", "low")]);
    expect([sent, await queue()]).toEqual([[], ["m1"]]);
    const urgent = [mail("m2", "call us now", "high")];
    await run(urgent);
    await run(urgent);
    expect(sent).toEqual([expect.stringContaining("call us now")]);
  });

  test("an ordinary mail after another waits for the digest", async () => {
    await run([mail("m1", "the gate was painted", "low")]);
    await run([mail("m2", "the gate is open again", "low")]);
    expect(await queue()).toEqual(["m1", "m2"]);
  });

  test("an urgent mail is sent also when the search output cannot be read", async () => {
    await run([mail("m1", "the gate was painted", "low")], null);
    await run([mail("m2", "call us now", "high")], null);
    expect(sent.length).toBe(1);
  });

  test.each([["an id the search did not return", ["m1"]], ["a search output that cannot be read", null]] as const)(
    "the same ordinary mail offered again under a wrong id is held once: %s", async (_label, search) => {
      await run([mail("m1", "the gate was painted", "low")]);
      await run([mail("m1-garbled", "painting of the gate", "low")], search && [...search]);
      expect(await queue()).toEqual(["m1"]);
    });
});

describe("the urgency as the model wrote it", () => {
  test.each([
    ["high", "sent"], ["High", "sent"], [" HIGH ", "sent"], ["critical", "sent"],
    ["Medium", "held"], ["low", "held"], ["", "held"], [" ", "held"], [null, "held"], [undefined, "held"],
  ])("%p is %s", async (urgency, route) => {
    await run([mail("m1", "a notice", urgency)]);
    expect([sent.length, (await queue()).length]).toEqual(route === "sent" ? [1, 0] : [0, 1]);
  });
});

describe("an answer with a broken alert in it", () => {
  test("the others go out, and the window is offered again", async () => {
    const after = await run([null, "text", { id: "m0", urgency: "high" }, { ...mail("m1", "x"), summary: 7 }, mail("m2", "call us now", "high")], ["m0", "m1", "m2"]);
    expect(sent).toEqual([expect.stringContaining("call us now")]);
    expect(after.lastNotifiedIds).toContain("m2");
    expect(await covered()).toBe(false);
    await run([mail("m3", "all is well", "low")]);
    expect(await covered()).toBe(true);
  });

  test("an answer that is not a list fails nothing and covers nothing", async () => {
    await run({ note: "invented" } as never, ["m1"]);
    expect([sent, await covered(), (await getDb()`SELECT 1 FROM watcher_snapshots WHERE value::text LIKE '%error%'`).length]).toEqual([[], false, 0]);
  });

  test("two urgent mails without an id are both sent, and neither again", async () => {
    const [a, b] = [mail("", "call us now", "high"), mail("", "the pier is on fire", "high")];
    await run([a]);
    await run([a, b]);
    await run([a, b]);
    expect(sent.map((t) => t.match(/now|fire/g))).toEqual([["now"], ["fire"]]);
  });

  test("characters the database refuses are taken out, so the mail is stored and sent once", async () => {
    const urgent = [mail("m1\u0000\ud800", "call\u0000 us now", "high")];
    await run(urgent, ["m1"]);
    expect((await run(urgent, ["m1"])).lastNotifiedIds).toContain("m1\ufffd");
    expect([sent.length, (await getDb()`SELECT content FROM messages`).map((r) => r.content)]).toEqual([1, [expect.stringContaining("call us")]]);
  });

  test("a field muninn gives an alert itself is not taken from the model", async () => {
    await run([{ ...mail("m1", "call us now", "high"), silent: true, trackingIds: 5, source: "watcher-health" }]);
    expect(sent.length).toBe(1);
  });
});

describe("a write that fails after Telegram has the alert", () => {
  const urgent = [mail("m1", "call us now", "high")];
  const failing = (target: object, name: string, times: number) => {
    const spy = spyOn(target as Record<string, () => Promise<unknown>>, name);
    for (let i = 0; i < times; i++) spy.mockRejectedValueOnce(new Error(`invented: ${name}`));
    return spy;
  };

  test("the save: one send over two runs, and the run counts as done", async () => {
    failing(messagesDb, "saveMessage", 1);
    await run(urgent);
    const doneAfterOne = await covered();
    await run(urgent);
    expect([sent.length, doneAfterOne]).toEqual([1, true]);
  });

  test("every write to the watcher's row too: one send over four runs, and the ids are written when the database is back", async () => {
    await getDb().unsafe(`
      CREATE FUNCTION refuse_watcher_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'invented outage'; END $$;
      CREATE TRIGGER refuse_watcher_write BEFORE UPDATE ON watchers FOR EACH ROW EXECUTE FUNCTION refuse_watcher_write()`);
    try {
      failing(messagesDb, "saveMessage", 1);
      await run(urgent);
      expect((await run(urgent)).lastNotifiedIds).toEqual([]);
    } finally {
      await getDb().unsafe("DROP FUNCTION refuse_watcher_write CASCADE");
    }
    expect((await run(urgent)).lastNotifiedIds).toContain("m1");
    await run(urgent);
    expect(sent.filter((text) => text.includes("call us now")).length).toBe(1);
  });

  test("ids that were written are not kept beside the row", async () => {
    await run(urgent);
    await getDb()`UPDATE watchers SET last_notified_ids = '[]'`;
    await run(urgent);
    expect(sent.length).toBe(2);
  });

  test("the ids are on the row before the message is saved", async () => {
    let atSave: string[] = [];
    spyOn(messagesDb, "saveMessage").mockImplementation(async () => {
      atSave = (await getWatcherById(id))!.lastNotifiedIds;
      return "invented";
    });
    await run(urgent);
    expect(atSave).toContain("m1");
  });

  test("a send that failed is tried again", async () => {
    telegramDown = true;
    await run(urgent);
    telegramDown = false;
    await run(urgent);
    expect(sent.length).toBe(1);
  });
});
