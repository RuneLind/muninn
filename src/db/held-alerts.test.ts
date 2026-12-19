/** The digest queue on the real test database, on invented alerts. */
import { describe, expect, test } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { makeMessage, makeWatcher } from "../test/fixtures.ts";
import type { Watcher } from "../types.ts";
import { getDb } from "./client.ts";
import { saveMessage } from "./messages.ts";
import { deleteWatcher, saveWatcher } from "./watchers.ts";
import {
  claimHeldAlerts,
  failStaleHeldAlerts,
  holdAlerts,
  linkHeldAlertsToMessage,
  listAlertUrlsListedSince,
  listOwnersWithDueAlerts,
  markHeldAlertsFailed,
  markHeldAlertsSent,
  releaseHeldAlerts,
  type AlertToHold,
  type ClaimedAlert,
} from "./held-alerts.ts";

setupTestDb();

const BOT = "harbourbot";
const MIN = 60_000;
const soon = () => Date.now() + MIN;

type Source = Pick<Watcher, "id" | "botName" | "userId" | "type" | "name">;
async function source(over: Partial<Omit<Source, "type">> = {}): Promise<Source> {
  const w = { botName: BOT, userId: "u1", type: "email" as const, name: "Harbour mail", ...over };
  return { ...w, id: await saveWatcher(makeWatcher({ ...w })) };
}
const alert = (id: string, over: Partial<AlertToHold> = {}): AlertToHold => ({ id, summary: `Berth ${id}`, urgency: "low", ...over });
const claim = (user = "u1") => claimHeldAlerts(BOT, user, soon());
const rows = () => getDb()`SELECT * FROM held_alerts ORDER BY id`;

/** One held row, claimed; `later` is what the caller holds after another tick took a newer claim. */
async function oneClaimed(): Promise<ClaimedAlert[]> {
  await holdAlerts(await source(), [alert("a1")]);
  return claim();
}
const reclaim = () => getDb()`UPDATE held_alerts SET claimed_at = claimed_at + interval '1 millisecond'`;

describe("holdAlerts", () => {
  test("holds one run's alerts in the order given, and adds nothing for an alert already held", async () => {
    const w = await source();
    expect(await holdAlerts(w, [alert("a2"), alert("a1", { headline: "H", url: "https://example.com/a_b", score: 0.7, sender: "S", subject: "T" })])).toBe(2);
    expect(await holdAlerts(w, [alert("a1", { summary: "reworded" }), alert("a3")])).toBe(1);
    expect(await holdAlerts(await source({ name: "Other" }), [alert("a1")])).toBe(1);
    expect(await holdAlerts(w, [])).toBe(0);
    const claimed = await claim();
    expect(claimed.map((r) => r.alertId)).toEqual(["a2", "a1", "a3", "a1"]);
    expect(claimed[1]).toMatchObject({
      botName: BOT, userId: "u1", watcherId: w.id, watcherType: "email", watcherName: "Harbour mail", sender: "S", subject: "T",
      headline: "H", url: "https://example.com/a_b", score: 0.7, urgency: "low", body: "Berth a1", attempts: 0,
    });
    expect(claimed[0]).toMatchObject({ sender: null, subject: null, headline: null, url: null, score: null });
    expect(Math.abs(claimed[0]!.queuedAt - Date.now())).toBeLessThan(MIN);
  });

  test("a deleted watcher leaves its held alerts", async () => {
    const w = await source();
    await holdAlerts(w, [alert("a1")]);
    await deleteWatcher(w.id);
    expect((await claim()).map((r) => [r.watcherId, r.watcherName])).toEqual([[null, "Harbour mail"]]);
  });
});

describe("claimHeldAlerts", () => {
  test("two callers at once never get the same row", async () => {
    const w = await source();
    await holdAlerts(w, Array.from({ length: 30 }, (_, k) => alert(`a${k}`)));
    // The first claim is held open, so the second one meets its row locks.
    let second!: Promise<ClaimedAlert[]>;
    const first = await getDb().begin(async (tx) => {
      const got = await tx`UPDATE held_alerts SET claimed_at = now() WHERE alert_id <> 'a7' RETURNING alert_id`;
      second = claim();
      await Bun.sleep(150);
      return got.map((r) => r.alert_id as string);
    });
    expect(first.length).toBe(29);
    expect((await second).map((r) => r.alertId)).toEqual(["a7"]);
    await getDb()`UPDATE held_alerts SET claimed_at = NULL`;
    const both = (await Promise.all([claim(), claim(), claim()])).flat().map((r) => r.id);
    expect([both.length, new Set(both).size]).toEqual([30, 30]);
  });

  test("takes only this bot and owner's rows queued before the time, and none closed, claimed or waiting for a retry", async () => {
    const w = await source();
    await holdAlerts(w, ["open", "sent", "failed", "claimed", "waiting", "retry", "late"].map((id) => alert(id)));
    await holdAlerts(await source({ userId: "u2" }), [alert("u2")]);
    await holdAlerts(await source({ botName: "otherbot" }), [alert("b2")]);
    const sql = getDb();
    await sql`UPDATE held_alerts SET sent_at = now(), placement = 'line' WHERE alert_id = 'sent'`;
    await sql`UPDATE held_alerts SET failed_at = now() WHERE alert_id = 'failed'`;
    await sql`UPDATE held_alerts SET claimed_at = now() WHERE alert_id = 'claimed'`;
    await sql`UPDATE held_alerts SET retry_at = now() + interval '1 minute' WHERE alert_id = 'waiting'`;
    await sql`UPDATE held_alerts SET retry_at = now() - interval '1 second' WHERE alert_id = 'retry'`;
    await sql`UPDATE held_alerts SET queued_at = now() + interval '1 hour' WHERE alert_id = 'late'`;
    expect(await listOwnersWithDueAlerts(BOT, soon())).toEqual(["u1", "u2"]);
    expect((await claim()).map((r) => r.alertId)).toEqual(["open", "retry"]);
    expect(await listOwnersWithDueAlerts(BOT, soon())).toEqual(["u2"]);
    expect(await listOwnersWithDueAlerts("quietbot", soon())).toEqual([]);
    expect(await claim()).toEqual([]);
  });
});

describe("closing a claim", () => {
  test("release frees the rows, and counts an attempt only when told to", async () => {
    const first = await oneClaimed();
    expect(await releaseHeldAlerts(first, { error: "offline", countAttempt: false })).toBe(1);
    const second = await claim();
    expect(second.map((r) => r.attempts)).toEqual([0]);
    const retryAt = Date.now() + MIN;
    expect(await releaseHeldAlerts(second, { error: "refused", countAttempt: true, retryAt })).toBe(1);
    const [r] = await rows();
    expect([r!.claimed_at, r!.last_error, r!.attempts, r!.retry_at.getTime()]).toEqual([null, "refused", 1, retryAt]);
    expect(await claim()).toEqual([]);
  });

  test("mark sent stores each row's placement; the link is separate and may never come", async () => {
    const w = await source();
    await holdAlerts(w, ["a1", "a2", "a3"].map((id) => alert(id)));
    const [a, b, c] = await claim();
    const placed = [{ ...a!, placement: "line" as const }, { ...b!, placement: "more" as const }, { ...c!, placement: "repeat" as const }];
    const messageId = await saveMessage(makeMessage({ botName: BOT, role: "assistant" }));
    expect(await linkHeldAlertsToMessage(placed, messageId)).toBe(0); // not sent yet
    expect(await markHeldAlertsSent(placed)).toBe(3);
    expect((await rows()).map((r) => [r.placement, r.sent_at !== null, r.message_id])).toEqual([["line", true, null], ["more", true, null], ["repeat", true, null]]);
    expect(await linkHeldAlertsToMessage(placed.slice(0, 2), messageId)).toBe(2);
    expect((await rows()).map((r) => r.message_id)).toEqual([messageId, messageId, null]);
    await getDb()`DELETE FROM messages WHERE id = ${messageId}`;
    expect((await rows()).map((r) => [r.placement, r.message_id])).toEqual([["line", null], ["more", null], ["repeat", null]]);
    expect(await claim()).toEqual([]);
  });

  test("mark failed closes the caller's rows; the stale sweep closes only old claims without an answer", async () => {
    const mine = await oneClaimed();
    expect(await markHeldAlertsFailed(mine, "gave up")).toBe(1);
    expect((await rows()).map((r) => [r.last_error, r.failed_at !== null])).toEqual([["gave up", true]]);
    await holdAlerts(await source(), ["old", "new", "sent", "open"].map((id) => alert(id)));
    await holdAlerts(await source({ botName: "otherbot" }), [alert("other")]);
    const sql = getDb();
    await sql`UPDATE held_alerts SET claimed_at = now() - interval '1 hour' WHERE alert_id IN ('old', 'sent', 'other')`;
    await sql`UPDATE held_alerts SET claimed_at = now() WHERE alert_id = 'new'`;
    await sql`UPDATE held_alerts SET sent_at = now(), placement = 'line' WHERE alert_id = 'sent'`;
    expect(await failStaleHeldAlerts(BOT, Date.now() - 10 * MIN)).toBe(1);
    expect((await sql`SELECT alert_id FROM held_alerts WHERE failed_at IS NOT NULL ORDER BY id`).map((r) => r.alert_id)).toEqual(["a1", "old"]);
    expect((await claim()).map((r) => r.alertId)).toEqual(["open"]);
  });

  const line = (c: ClaimedAlert[]) => c.map((r) => ({ ...r, placement: "line" as const }));
  const writes = {
    release: (c: ClaimedAlert[]) => releaseHeldAlerts(c, { error: "late", countAttempt: true }),
    sent: (c: ClaimedAlert[]) => markHeldAlertsSent(line(c)),
    failed: (c: ClaimedAlert[]) => markHeldAlertsFailed(c, "late"),
  };
  const states = {
    "another tick's claim": async (_: ClaimedAlert[]) => void (await reclaim()),
    "a released row": async (c: ClaimedAlert[]) => void (await releaseHeldAlerts(c, { error: "e", countAttempt: false })),
    "a sent row": async (c: ClaimedAlert[]) => void (await markHeldAlertsSent(line(c))),
    "a failed row": async (_: ClaimedAlert[]) => void (await failStaleHeldAlerts(BOT, soon())),
  };
  for (const [state, enter] of Object.entries(states)) {
    for (const [name, write] of Object.entries(writes)) {
      test(`a late ${name} changes nothing on ${state}`, async () => {
        const mine = await oneClaimed();
        await enter(mine);
        const before = [...(await rows())];
        expect(await write(mine)).toBe(0);
        expect([...(await rows())]).toEqual(before);
      });
    }
  }

  test("a link changes nothing on another claim's row", async () => {
    const mine = await oneClaimed();
    await reclaim();
    await getDb()`UPDATE held_alerts SET sent_at = now(), placement = 'line'`;
    expect(await linkHeldAlertsToMessage(mine, await saveMessage(makeMessage({ botName: BOT })))).toBe(0);
  });
});

test("listAlertUrlsListedSince: only links shown as a line, for this bot and owner, since the time", async () => {
  const w = await source();
  const url = (id: string) => `https://example.com/${id}`;
  await holdAlerts(w, [...["line", "more", "repeat", "yesterday"].map((id) => alert(id, { url: url(id) })), alert("no-url")]);
  await holdAlerts(await source({ userId: "u2" }), [alert("u2", { url: url("u2") })]);
  const placement = (id: string) => (id === "more" || id === "repeat" ? id : "line");
  for (const c of [await claim(), await claim("u2")]) {
    await markHeldAlertsSent(c.map((r) => ({ ...r, placement: placement(r.alertId) })));
  }
  await getDb()`UPDATE held_alerts SET sent_at = now() - interval '1 day' WHERE alert_id = 'yesterday'`;
  expect([...(await listAlertUrlsListedSince(BOT, "u1", Date.now() - 60 * MIN))]).toEqual([url("line")]);
});
