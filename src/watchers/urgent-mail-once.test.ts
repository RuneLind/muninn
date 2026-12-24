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

  test.each([["the search did not return its id", ["m1"]], ["the search output cannot be read", null]] as const)(
    "an urgent mail is sent also when %s", async (_label, search) => {
      await run([mail("m1", "the gate was painted", "low")], search && [...search]);
      await run([mail("m2", "call us now", "high")], search && [...search]);
      expect(sent.length).toBe(1);
    });

  test("the same ordinary mail offered again under an id the search did not return is held once", async () => {
    await run([mail("m1", "the gate was painted", "low")]);
    await run([mail("m1-garbled", "painting of the gate", "low")], ["m1"]);
    expect(await queue()).toEqual(["m1"]);
  });

  test.each([["the search output cannot be read", ["m1", "m2"], null], ["the mails have no id", ["", ""], ["m1", "m2"]]] as const)(
    "two ordinary mails are both held when %s", async (_label, [first, second], search) => {
      await run([mail(first, "the gate was painted", "low")], search && [...search]);
      await run([mail(second, "the gate is open again", "low")], search && [...search]);
      expect((await queue()).length).toBe(2);
    });
});

describe("the urgency as the model wrote it", () => {
  test.each([
    ...["high", "High", " HIGH ", "HIGH ", "critical", "urgent", "høy", "now", 1, "0.9"].map((word) => [word, "sent"]),
    ...["low", "low.", "low priority", "lav", "Lavt", "info", "none.", "n/a", "not urgent", "ikke viktig", 0, false, "", " ", null, undefined].map((word) => [word, "low"]),
    ...["Medium", "medium-low", "middels", "moderate", "normal"].map((word) => [word, "medium"]),
  ])("%p is %s", async (urgency, route) => {
    await run([mail("m1", "a notice", urgency)]);
    const held = (await getDb()`SELECT urgency FROM held_alerts`).map((r) => r.urgency);
    expect([sent.length, held]).toEqual(route === "sent" ? [1, []] : [0, [route]]);
  });
});

describe("an answer with a broken alert in it", () => {
  test("an item with nothing to show is left out, the others go out, and the window is done", async () => {
    const after = await run([null, "text", { id: "m0", urgency: "high" }, mail("m2", "call us now", "high")], ["m0", "m2"]);
    expect(sent).toEqual([expect.stringContaining("call us now")]);
    expect(after.lastNotifiedIds.filter((entry) => entry.startsWith("m"))).toEqual(["m2"]);
    expect(await covered()).toBe(true);
  });

  test.each([
    [{ summary: "" }, "Harbour office — call us now"],
    [{ summary: 7, subject: undefined }, "Harbour office"],
    [{ summary: " ", sender: "" }, "call us now"],
  ])("an urgent mail with %j is sent with the text it has", async (fields, text) => {
    await run([{ ...mail("m1", "call us now", "high"), ...fields }]);
    expect(sent).toEqual([expect.stringMatching(new RegExp(`(\\s|>)${text}$`))]);
    expect(await covered()).toBe(true);
  });

  test.each([[{ alerts: [mail("m1", "call us now", "high")] }], [mail("m1", "call us now", "high")], [null], [[1]], [[[mail("m1", "call us now", "high")]]]])(
    "an answer that is not a list of alerts fails the run and covers nothing: %j", async (whole) => {
      await run(whole as never, ["m1"]);
      const errors = await getDb()`SELECT 1 FROM watcher_snapshots WHERE value::text LIKE '%not a list of alerts%'`;
      expect([sent, await covered(), errors.length]).toEqual([[], false, 1]);
    });

  test("urgent mails without an id are each sent, and none again", async () => {
    const [a, b] = [mail("", "call us now", "high"), { ...mail("", "the pier is on fire", "high"), summary: "**Fra:** Harbour office — call us now" }];
    const c = { ...a, sender: "Pier office" };
    const counts: number[] = [];
    for (const mails of [[a], [b], [c], [{ ...a, summary: "a call is wanted" }, b, c]]) {
      await run(mails, []);
      counts.push(sent.length);
    }
    expect(counts).toEqual([1, 2, 3, 3]);
  });

  test("two urgent mails with only a summary are both sent, and neither again", async () => {
    const [a, b] = [{ summary: "call us now", urgency: "high" }, { summary: "the pier is on fire", urgency: "high" }];
    await run([a], []);
    await run([a, b], []);
    await run([a, b], []);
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

  const health = async () => (await getDb()`SELECT value FROM watcher_snapshots WHERE key = 'run:health'`)[0]!.value["watcher:run"];

  test("the save: one send over two runs, the window is done, and the run counts as failed", async () => {
    failing(messagesDb, "saveMessage", 1);
    await run(urgent);
    const doneAfterOne = await covered();
    expect(await health()).toMatchObject({ outcome: "error", detail: "The alerts were sent, but not saved: invented: saveMessage" });
    await run(urgent);
    expect([sent.length, doneAfterOne, (await health()).outcome]).toEqual([1, true, "ok"]);
  });

  test("every save: each alert is sent once, and the owner is told once that the watcher fails", async () => {
    const save = spyOn(messagesDb, "saveMessage").mockRejectedValue(new Error("invented: saveMessage"));
    const mails: Mail[] = [];
    for (const n of [1, 2, 3, 4]) {
      mails.push(mail(`m${n}`, `call berth ${n}`, "high"));
      await run(mails);
    }
    save.mockRestore();
    expect(sent.map((text) => text.match(/berth \d|Watcher failing/g))).toEqual([["berth 1"], ["berth 2"], ["berth 3"], ["Watcher failing"], ["berth 4"]]);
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
