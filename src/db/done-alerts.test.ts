/** Marking alerts as done on the real test database, on invented alerts. */
import { expect, test } from "bun:test";
import type postgres from "postgres";
import { makeMessage } from "../test/fixtures.ts";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "./client.ts";
import { alertRefOf, listDoneAlerts, setAlertDone, type AlertRef } from "./done-alerts.ts";
import { saveMessage } from "./messages.ts";

setupTestDb();

const [BOT, USER] = ["harbourbot", "u1"];
const HOUR = 3_600_000;
const done = (from = Date.now() - HOUR, to = Date.now() + HOUR, user = USER, bot = BOT) => listDoneAlerts(bot, user, from, to).then((r) => r.sort());
let n = 0;
const held = async (): Promise<AlertRef> => {
  const [row] = await getDb()`
    INSERT INTO held_alerts (bot_name, user_id, watcher_type, watcher_name, alert_id, urgency, body)
    VALUES (${BOT}, ${USER}, 'email', 'Mail', ${`a${++n}`}, 'low', '') RETURNING id`;
  return `held:${Number(row!.id)}`;
};
const message = (source: string | null) => saveMessage(makeMessage({ userId: USER, botName: BOT, role: "assistant", content: "x", ...(source && { source }) }));

test("a mark is kept once, listed by the alert's own time, and taken back alone", async () => {
  const [a, b, id] = [await held(), await held(), await message("watcher:email")];
  const refs: AlertRef[] = [a, `sent:${id}:0`, `sent:${id}:2`];
  for (const ref of [...refs, ...refs]) expect(await setAlertDone(BOT, USER, ref, true)).toBe(true);
  expect(await done()).toEqual(refs.toSorted());
  // Before them, after them, and another bot's.
  expect(await done(Date.now() - 2 * HOUR, Date.now() - HOUR)).toEqual([]);
  expect(await done(Date.now() + HOUR, Date.now() + 2 * HOUR)).toEqual([]);
  expect(await done(undefined, undefined, USER, "meadowbot")).toEqual([]);
  for (const ref of [a, refs[1]!, b]) expect(await setAlertDone(BOT, USER, ref, false)).toBe(true);
  expect(await done()).toEqual([refs[2]!]);
});

test("another owner's alert, a chat answer and an alert that is gone cannot be marked, nor another's mark taken back", async () => {
  const [a, id, answer] = [await held(), await message("watcher:email"), await message(null)];
  const asked = await saveMessage(makeMessage({ userId: USER, botName: BOT, role: "user", content: "x", source: "watcher:email" }));
  const refs: AlertRef[] = [a, `sent:${id}:0`];
  for (const ref of refs) for (const [bot, user] of [[BOT, "u2"], ["meadowbot", USER]] as const) expect(await setAlertDone(bot, user, ref, true)).toBe(false);
  for (const ref of [`sent:${answer}:0`, `sent:${asked}:0`, "held:999999999", `sent:${crypto.randomUUID()}:0`] as AlertRef[]) expect(await setAlertDone(BOT, USER, ref, true)).toBe(false);
  expect(await getDb()`SELECT 1 FROM done_alerts`).toHaveLength(0);
  for (const ref of refs) await setAlertDone(BOT, USER, ref, true);
  for (const ref of refs) expect(await setAlertDone(BOT, "u2", ref, false)).toBe(false);
  expect(await done()).toEqual(refs.toSorted());
  expect(await done(undefined, undefined, "u2")).toEqual([]);
});

test("a mark goes with its alert", async () => {
  const [a, id] = [await held(), await message("watcher:email")];
  for (const ref of [a, `sent:${id}:0`] as AlertRef[]) await setAlertDone(BOT, USER, ref, true);
  await getDb()`DELETE FROM held_alerts`;
  await getDb()`DELETE FROM messages WHERE id = ${id}`;
  expect(await getDb()`SELECT 1 FROM done_alerts`).toHaveLength(0);
});

test("an alert that is being deleted at that moment cannot be marked, and it is no error", async () => {
  const [a, id] = [await held(), await message("watcher:email")];
  for (const [ref, remove] of [[a, (sql: postgres.TransactionSql) => sql`DELETE FROM held_alerts`], [`sent:${id}:0`, (sql: postgres.TransactionSql) => sql`DELETE FROM messages WHERE id = ${id}`]] as const) {
    let marked: Promise<boolean | Error> | undefined;
    await getDb().begin(async (sql) => {
      await remove(sql);
      marked = setAlertDone(BOT, USER, ref as AlertRef, true).catch((err: Error) => err);
      // Until it waits for this delete. Asked outside the transaction, which would see one moment only.
      while ((await getDb()`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).length === 0) await Bun.sleep(5);
    });
    expect(await marked).toBe(false);
  }
});

test("only a written ref is one", () => {
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  for (const good of ["held:12", `sent:${id}:0`]) expect(alertRefOf(good)).toBe(good as AlertRef);
  for (const bad of [null, 12, "", "held:", "held:1x", "held:-1", "held:1:0", "held:9999999999999999", "sent:12:0", `sent:${id}`, `sent:${id}:-1`, `sent:${id}:0;`, `held:1\nheld:2`]) expect(alertRefOf(bad)).toBeNull();
});
