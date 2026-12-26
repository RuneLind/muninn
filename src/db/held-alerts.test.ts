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
  cleanupOldHeldAlerts,
  failStaleHeldAlerts,
  holdAlerts,
  linkHeldAlertsToMessage,
  listHeldAlertIds,
  listAlertsQueued,
  listAlertUrlsListedSince,
  listOwnersWithDueAlerts,
  listOwnersWithFailedAlerts,
  listPostsListedSince,
  markHeldAlertsFailed,
  markHeldAlertsSent,
  releaseHeldAlerts,
  reserveFailureNotice,
  settleFailureNotice,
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
    const first = [alert("a2"), alert("a1", { headline: "H", url: "https://example.com/a_b", score: 0.7, sender: "S", subject: "T" })];
    expect(await holdAlerts(w, first)).toEqual([{ alertId: "a2", held: true }, { alertId: "a1", held: true }]);
    expect(await holdAlerts(w, [alert("a1", { summary: "reworded" }), alert("a3")])).toEqual([{ alertId: "a1", held: false }, { alertId: "a3", held: true }]);
    expect(await holdAlerts(await source({ name: "Other" }), [alert("a1")])).toEqual([{ alertId: "a1", held: true }]);
    expect(await holdAlerts(w, [])).toEqual([]);
    const claimed = await claim();
    expect(claimed.map((r) => r.alertId)).toEqual(["a2", "a1", "a3", "a1"]);
    expect(claimed[1]).toMatchObject({
      botName: BOT, userId: "u1", watcherId: w.id, watcherType: "email", watcherName: "Harbour mail", sender: "S", subject: "T",
      headline: "H", url: "https://example.com/a_b", score: 0.7, urgency: "low", body: "Berth a1", attempts: 0,
    });
    expect(claimed[0]).toMatchObject({ sender: null, subject: null, headline: null, url: null, score: null });
    expect(Math.abs(claimed[0]!.queuedAt - Date.now())).toBeLessThan(MIN);
  });

  test("an alert that waits for its watcher's row is queued when it gets it: a slot passed meanwhile does not get a second digest", async () => {
    const w = await source();
    let held!: Promise<unknown>;
    let released = 0;
    await getDb().begin(async (tx) => {
      await tx`SELECT 1 FROM watchers WHERE id = ${w.id} FOR UPDATE`;
      held = holdAlerts(w, [alert("a1")]);
      await Bun.sleep(150);
      released = Date.now();
    });
    await held;
    expect((await claim())[0]!.queuedAt).toBeGreaterThanOrEqual(released);
  });

  // What a model may write where an alert belongs, beside a good one in the same call.
  const bad: Record<string, unknown> = {
    "no id": { summary: "x", urgency: "low" },
    "a null id": alert(null as never),
    "an empty id": alert(""),
    "a blank id": alert("  "),
    "a number for an id": alert(17 as never),
    // Not one repeated word: Postgres packs that small enough for an index.
    "a very long id": alert(Array.from({ length: 900 }, (_, k) => Bun.hash(String(k)).toString(36)).join("")),
    "a NUL in the id and every text": alert("i\0d", { summary: "b\0", sender: "s\0", subject: "t\0", headline: "h\0", url: "https://example.com/\0u", urgency: "h\0igh" as never }),
    "half a surrogate pair": alert("i\ud83d", { summary: "b\ud83d" }),
    "a word for a score": alert("i", { score: "high" as never }),
    "NaN for a score": alert("i", { score: Number.NaN }),
    "no urgency and no texts": { id: "i" },
    "other types for the texts": alert("i", { summary: 4 as never, sender: {} as never, subject: [] as never, urgency: null as never }),
    "null for an alert": null,
  };
  for (const [name, value] of Object.entries(bad)) {
    test(`${name}: held beside the good alert, and not again`, async () => {
      const w = await source();
      const run = [value as AlertToHold, alert("good")];
      const first = await holdAlerts(w, run);
      expect(first.map((r) => r.held)).toEqual([true, true]);
      expect(first[0]!.alertId.length).toBeGreaterThan(0);
      expect(await holdAlerts(w, run)).toEqual(first.map((r) => ({ ...r, held: false })));
      const claimed = await claim();
      expect(claimed.map((r) => r.alertId)).toEqual(first.map((r) => r.alertId));
      expect(claimed[1]).toMatchObject({ alertId: "good", body: "Berth good" });
    });
  }

  test("a bad field costs the field only", async () => {
    const w = await source();
    await holdAlerts(w, [
      bad["a NUL in the id and every text"], bad["no urgency and no texts"], alert("s", { score: "0.9" as never, url: " " }), bad["a number for an id"],
    ] as AlertToHold[]);
    const [nul, none, score, number] = await claim();
    expect(nul).toMatchObject({ alertId: "id", body: "b", sender: "s", subject: "t", headline: "h", url: "https://example.com/u", urgency: "high" });
    expect(none).toMatchObject({ alertId: "i", body: "", sender: null, subject: null, headline: null, url: null, score: null, urgency: "low" });
    expect(score).toMatchObject({ alertId: "s", score: null, url: null, body: "Berth s" });
    expect(number!.alertId).toBe("17");
  });

  test("only a web address of sane length is kept as a link", async () => {
    const long = `https://example.com/${"a".repeat(1980)}`; // 2,000 characters
    const urls = [
      " https://example.com/a ", "HTTPS://Example.com/b", "https://exa\nmple.com/c\td", "http://example.com:8080/e f", long,
      `${long}a`, "javascript:alert('https://example.com')", "mailto:a@example.com", "/wiki/gardener", "not a url", "https://", "http://[bad", 4,
    ];
    await holdAlerts(await source(), urls.map((url, k) => alert(`u${k}`, { url: url as string })));
    expect((await claim()).map((r) => r.url)).toEqual([
      "https://example.com/a", "https://example.com/b", "https://example.com/cd", "http://example.com:8080/e%20f", long,
      null, null, null, null, null, null, null, null,
    ]);
  });

  test("different alerts under one id, or under none, are a row each, also when the run is offered twice", async () => {
    const w = await source();
    const run = [alert("a", { summary: "one" }), alert("a", { summary: "two" }), alert("a", { summary: "one" }), alert("", { summary: "three" }), alert("", { summary: "four" })];
    const first = await holdAlerts(w, run);
    expect(first.map((r) => r.held)).toEqual([true, true, false, true, true]);
    expect(first[2]!.alertId).toBe("a");
    expect(await holdAlerts(w, run)).toEqual(first.map((r) => ({ ...r, held: false })));
    expect((await claim()).map((r) => r.body)).toEqual(["one", "two", "three", "four"]);
  });

  test("two holds of the same alerts at once, in opposite orders, both succeed", async () => {
    const w = await source();
    for (let round = 0; round < 20; round++) {
      const run = Array.from({ length: 30 }, (_, k) => alert(`r${round}-${k}`));
      const [one, two] = await Promise.all([holdAlerts(w, run), holdAlerts(w, [...run].reverse())]);
      expect([...one, ...two].filter((r) => r.held)).toHaveLength(run.length);
    }
  });

  test.each([["a number", 17 as unknown as string], ["an over-long id", "x".repeat(501)]])("%s is one row also when the text was reworded", async (_, id) => {
    const w = await source();
    expect((await holdAlerts(w, [alert("", { id, summary: "Berth moved" })]))[0]!.held).toBe(true);
    expect((await holdAlerts(w, [alert("", { id, summary: "The berth has moved" })]))[0]!.held).toBe(false);
    expect(await rows()).toHaveLength(1);
  });

  test("two over-long ids with the same start stay apart", async () => {
    const w = await source();
    const long = "x".repeat(600);
    await holdAlerts(w, [alert(`${long}1`)]);
    expect((await holdAlerts(w, [alert(`${long}2`)]))[0]!.held).toBe(true);
  });

  test("holds for a watcher that is gone are refused at once, also two of them", async () => {
    const w = await source();
    await deleteWatcher(w.id);
    const run = Array.from({ length: 30 }, (_, k) => alert(`g${k}`));
    for (let round = 0; round < 10; round++) {
      const both = await Promise.allSettled([holdAlerts(w, run), holdAlerts(w, [...run].reverse())]);
      expect(both.map((r) => r.status === "rejected" && String(r.reason.message))).toEqual(Array(2).fill("watcher Harbour mail is gone: its alerts cannot be held"));
    }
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

  test("takes only this bot and owner's rows queued before the time, and none closed or claimed", async () => {
    const w = await source();
    await holdAlerts(w, ["open", "sent", "failed", "claimed", "retry", "late"].map((id) => alert(id)));
    await holdAlerts(await source({ userId: "u2" }), [alert("u2")]);
    await holdAlerts(await source({ botName: "otherbot" }), [alert("b2")]);
    const sql = getDb();
    await sql`UPDATE held_alerts SET sent_at = now(), placement = 'line' WHERE alert_id = 'sent'`;
    await sql`UPDATE held_alerts SET failed_at = now() WHERE alert_id = 'failed'`;
    await sql`UPDATE held_alerts SET claimed_at = now() WHERE alert_id = 'claimed'`;
    await sql`UPDATE held_alerts SET retry_at = now() - interval '1 second' WHERE alert_id = 'retry'`;
    await sql`UPDATE held_alerts SET queued_at = now() + interval '1 hour' WHERE alert_id = 'late'`;
    expect(await listOwnersWithDueAlerts(BOT, soon())).toEqual(["u1", "u2"]);
    expect((await claim()).map((r) => r.alertId)).toEqual(["open", "retry"]);
    expect(await listOwnersWithDueAlerts(BOT, soon())).toEqual(["u2"]);
    expect(await listOwnersWithDueAlerts("quietbot", soon())).toEqual([]);
    expect(await claim()).toEqual([]);
  });

  test("an open row that waits for a retry holds back its owner's other rows and notice, at this bot only", async () => {
    const w = await source();
    await holdAlerts(w, [alert("waiting"), alert("open"), alert("failed")]);
    await holdAlerts(await source({ userId: "u2" }), [alert("u2")]);
    await holdAlerts(await source({ botName: "otherbot" }), [alert("b2")]);
    await getDb()`UPDATE held_alerts SET retry_at = now() + interval '1 minute' WHERE alert_id = 'waiting'`;
    await getDb()`UPDATE held_alerts SET failed_at = now() WHERE alert_id = 'failed'`;
    expect([await listOwnersWithDueAlerts(BOT, soon()), await claim()]).toEqual([["u2"], []]);
    expect([await listOwnersWithFailedAlerts(BOT), (await reserveFailureNotice(BOT, "u1", MIN, 5)).rows]).toEqual([[], []]);
    expect(await listOwnersWithDueAlerts("otherbot", soon())).toEqual(["u1"]);
    await getDb()`UPDATE held_alerts SET retry_at = now() WHERE alert_id = 'waiting'`;
    expect((await claim()).map((r) => r.alertId)).toEqual(["waiting", "open"]);
    expect(await listOwnersWithFailedAlerts(BOT)).toEqual(["u1"]);
  });
});

test("claims come in the order they were queued, then by id", async () => {
  await holdAlerts(await source(), ["a", "b", "c", "d"].map((id) => alert(id)));
  const sql = getDb();
  await sql`UPDATE held_alerts SET queued_at = now() - interval '1 hour' WHERE alert_id IN ('b', 'd')`;
  await sql`UPDATE held_alerts SET body = body WHERE alert_id = 'b'`; // moves the row in the table
  expect((await claim()).map((r) => r.alertId)).toEqual(["b", "d", "a", "c"]);
});

test("many claimers, with release and mark sent at once: no error, and no row under two claims", async () => {
  const w = await source();
  await holdAlerts(w, Array.from({ length: 200 }, (_, k) => alert(`a${k}`)));
  const owner = new Map<number, number>(); // row id → the worker that holds it
  const sent: number[] = [];
  const worker = async (n: number) => {
    for (let round = 0; round < 12; round++) {
      const mine = await claim();
      for (const r of mine) {
        expect(owner.has(r.id)).toBe(false);
        owner.set(r.id, n);
      }
      // Opposite orders, so a writer that locks rows as they are given would deadlock.
      const given = n % 2 ? mine : [...mine].reverse();
      const keep = given.filter((r) => (r.id + round) % 5 === 0);
      const back = given.filter((r) => (r.id + round) % 5 !== 0);
      for (const r of back) owner.delete(r.id); // before the write: another worker may claim it at once
      const [done, freed] = await Promise.all([
        markHeldAlertsSent(keep.map((r) => ({ ...r, placement: "line" as const }))),
        releaseHeldAlerts(back, { error: "again", countAttempt: false }),
        failStaleHeldAlerts(BOT, 60 * MIN),
      ]);
      expect([done, freed]).toEqual([keep.length, back.length]);
      sent.push(...keep.map((r) => r.id));
    }
  };
  await Promise.all(Array.from({ length: 8 }, (_, n) => worker(n)));
  expect(new Set(sent).size).toBe(sent.length);
  const [left] = await getDb()`SELECT count(*)::int AS n FROM held_alerts WHERE sent_at IS NULL`;
  expect(left!.n + sent.length).toBe(200);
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

  test("an error text Postgres refuses, or none, still frees and fails the rows", async () => {
    expect(await releaseHeldAlerts(await oneClaimed(), { error: "bad \0 byte", countAttempt: false })).toBe(1);
    expect((await rows())[0]!.last_error).toBe("bad  byte");
    expect(await releaseHeldAlerts(await claim(), { error: undefined as unknown as string, countAttempt: false })).toBe(1);
    expect(await markHeldAlertsFailed(await claim(), undefined as unknown as string)).toBe(1);
    expect((await rows())[0]).toMatchObject({ claimed_at: null, last_error: "" });
  });

  test("a NUL in the error of a failed row is dropped", async () => {
    expect(await markHeldAlertsFailed(await oneClaimed(), "bad \0 byte")).toBe(1);
    expect((await rows())[0]).toMatchObject({ claimed_at: null, last_error: "bad  byte" });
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
    const other = await saveMessage(makeMessage({ botName: BOT, role: "assistant" }));
    expect(await linkHeldAlertsToMessage(placed.slice(0, 2), other)).toBe(0); // linked already
    expect((await rows()).map((r) => r.message_id)).toEqual([messageId, messageId, null]);
    await getDb()`DELETE FROM messages WHERE id = ${messageId}`;
    expect((await rows()).map((r) => [r.placement, r.message_id])).toEqual([["line", null], ["more", null], ["repeat", null]]);
    expect(await claim()).toEqual([]);
  });

  test("mark failed counts the last attempt and drops the claim; the stale sweep keeps the claim", async () => {
    const mine = await oneClaimed();
    expect(await markHeldAlertsFailed(mine, "gave up")).toBe(1);
    expect((await rows()).map((r) => [r.last_error, r.failed_at !== null, r.claimed_at, r.attempts])).toEqual([["gave up", true, null, 1]]);
    await holdAlerts(await source(), ["old", "new", "sent", "open"].map((id) => alert(id)));
    await holdAlerts(await source({ botName: "otherbot" }), [alert("other")]);
    const sql = getDb();
    await sql`UPDATE held_alerts SET claimed_at = now() - interval '11 minutes' WHERE alert_id IN ('old', 'sent', 'other')`;
    await sql`UPDATE held_alerts SET claimed_at = now() - interval '9 minutes' WHERE alert_id = 'new'`;
    await sql`UPDATE held_alerts SET sent_at = now(), placement = 'line' WHERE alert_id = 'sent'`;
    expect(await failStaleHeldAlerts(BOT, 10 * MIN)).toBe(1);
    const failed = await sql`SELECT * FROM held_alerts WHERE failed_at IS NOT NULL ORDER BY id`;
    expect(failed.map((r) => [r.alert_id, r.claimed_at !== null, r.attempts])).toEqual([["a1", false, 1], ["old", true, 0]]);
    // Both times survive a trip through TypeScript's epoch ms.
    for (const r of failed) expect((await sql`SELECT 1 FROM held_alerts WHERE id = ${r.id} AND failed_at = ${r.failed_at}`).length).toBe(1);
    expect((await claim()).map((r) => r.alertId)).toEqual(["open"]);
  });

  test("the stale sweep leaves a row that has failed, claimed or not", async () => {
    const mine = await oneClaimed();
    await getDb()`UPDATE held_alerts SET claimed_at = now() - interval '11 minutes'`;
    expect(await failStaleHeldAlerts(BOT, 10 * MIN)).toBe(1);
    const before = [...(await rows())];
    await Bun.sleep(5); // a second sweep would give it a later failed_at, and so a notice of its own
    expect(await failStaleHeldAlerts(BOT, 10 * MIN)).toBe(0);
    expect([...(await rows())]).toEqual(before);
    expect(mine.length).toBe(1);
  });

  // Each write meets a writer that took the same rows in id order and holds the first while it asks for the last.
  const reversed = (c: ClaimedAlert[]) => [...c].reverse();
  const stress: Record<string, (c: ClaimedAlert[]) => Promise<() => Promise<unknown>>> = {
    release: async (c) => () => releaseHeldAlerts(reversed(c), { error: "e", countAttempt: false }),
    "mark sent": async (c) => () => markHeldAlertsSent(line(reversed(c))),
    "mark failed": async (c) => () => markHeldAlertsFailed(reversed(c), "e"),
    "the stale sweep": async () => () => failStaleHeldAlerts(BOT, -MIN),
    "the notice's reservation": async () => {
      await getDb()`UPDATE held_alerts SET failed_at = now()`;
      return () => reserveFailureNotice(BOT, "u1", MIN, 5);
    },
    "the notice's outcome": async () => {
      await getDb()`UPDATE held_alerts SET failed_at = now()`;
      const reserved = await reserveFailureNotice(BOT, "u1", MIN, 5);
      return () => settleFailureNotice({ ...reserved, rows: [...reserved.rows].reverse() }, "sent");
    },
    link: async (c) => {
      const id = await saveMessage(makeMessage({ botName: BOT }));
      await markHeldAlertsSent(line(c));
      return () => linkHeldAlertsToMessage(reversed(c), id);
    },
    claim: async () => {
      await getDb()`UPDATE held_alerts SET claimed_at = NULL`;
      return claim;
    },
  };
  for (const [name, prepare] of Object.entries(stress)) {
    test(`${name} locks its rows in id order`, async () => {
      await holdAlerts(await source(), Array.from({ length: 40 }, (_, k) => alert(`a${k}`)));
      const mine = await claim();
      const sql = getDb();
      const ids = mine.map((r) => r.id);
      const write = await prepare(mine);
      // Rewrite the rows one by one, highest id first and oldest, so a table or an index scan meets them in the opposite order.
      for (const r of reversed(mine)) await sql`UPDATE held_alerts SET queued_at = now() - id * interval '1 second' WHERE id = ${r.id}`;
      let pending!: Promise<unknown>;
      await sql.begin(async (tx) => {
        await tx`SELECT 1 FROM held_alerts WHERE id = ${ids[0]!} FOR UPDATE`;
        pending = write();
        pending.catch(() => {});
        await Bun.sleep(100); // the write now waits for the first row, holding nothing else
        await tx`SET LOCAL lock_timeout = '300ms'`;
        await tx`SELECT 1 FROM held_alerts WHERE id = ANY(${ids}::bigint[]) ORDER BY id FOR UPDATE`;
      });
      await pending;
    });
  }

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
    "a refused row": async (c: ClaimedAlert[]) => void (await markHeldAlertsFailed(c, "refused")),
    "a stale row": async (_: ClaimedAlert[]) => void (await failStaleHeldAlerts(BOT, -MIN)),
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

test("listHeldAlertIds: those asked for that this watcher has held, in every state", async () => {
  const [mine, other] = [await source(), await source({ name: "Other" })];
  await holdAlerts(mine, [alert("sent"), alert("failed")]);
  const [sent, failed] = await claim();
  await markHeldAlertsSent([{ ...sent!, placement: "more" }]);
  await markHeldAlertsFailed([failed!], "invented");
  await holdAlerts(mine, [alert("claimed")]);
  await claim();
  await holdAlerts(mine, [alert("waiting"), alert("not asked for")]);
  await holdAlerts(other, [alert("another's")]);
  const asked = ["sent", "failed", "claimed", "waiting", "another's", "unknown"];
  expect([...(await listHeldAlertIds(mine.id, asked))].sort()).toEqual(["claimed", "failed", "sent", "waiting"]);
  expect((await rows()).map((r) => [r.alert_id, !!r.sent_at, !!r.failed_at, !!r.claimed_at])).toEqual([
    ["sent", true, false, expect.any(Boolean)], ["failed", false, true, false], ["claimed", false, false, true],
    ["waiting", false, false, false], ["not asked for", false, false, false], ["another's", false, false, false],
  ]);
  expect(await listHeldAlertIds(mine.id, [])).toEqual(new Set());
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

test("listPostsListedSince: only X posts shown as a line, for this bot and owner, since the time", async () => {
  const post = (id: string) => alert(id, { headline: `Post ${id}`, url: `https://example.com/${id}` });
  await holdAlerts({ ...(await source()), type: "x" }, ["line", "more", "repeat", "old"].map(post));
  await holdAlerts(await source({ name: "Mail" }), [post("mail")]);
  await holdAlerts({ ...(await source({ userId: "u2" })), type: "x" }, [post("u2")]);
  for (const c of [await claim(), await claim("u2")]) {
    await markHeldAlertsSent(c.map((r) => ({ ...r, placement: r.alertId === "more" || r.alertId === "repeat" ? r.alertId : "line" })));
  }
  await getDb()`UPDATE held_alerts SET sent_at = now() - interval '8 days' WHERE alert_id = 'old'`;
  expect(await listPostsListedSince(BOT, "u1", Date.now() - 7 * 24 * 60 * MIN)).toEqual([{ headline: "Post line", url: "https://example.com/line" }]);
});

test("listAlertsQueued: every row of the bot from the start up to the end, whatever became of it", async () => {
  await holdAlerts(await source(), ["early", "first", "last", "late"].map((id) => alert(id)));
  await holdAlerts(await source({ userId: "u2" }), [alert("theirs")]);
  await holdAlerts(await source({ botName: "otherbot" }), [alert("elsewhere")]);
  const at = (h: number) => Date.UTC(2026, 5, 9, h);
  const sql = getDb();
  await sql`UPDATE held_alerts SET queued_at = ${new Date(at(12))}`;
  for (const [id, time] of [["early", at(0) - 1], ["first", at(0)], ["last", at(24) - 1], ["late", at(24)]] as const) await sql`UPDATE held_alerts SET queued_at = ${new Date(time)} WHERE alert_id = ${id}`;
  await sql`UPDATE held_alerts SET sent_at = now(), placement = 'line' WHERE alert_id = 'first'`;
  const got = async (user: string | null) => (await listAlertsQueued(BOT, user, at(0), at(24))).map((r) => [r.alertId, r.placement]);
  expect(await got("u1")).toEqual([["first", "line"], ["last", null]]);
  expect(await got(null)).toEqual([["first", "line"], ["theirs", null], ["last", null]]);
});

describe("the failure notice's rows", () => {
  const failed = async () => {
    await markHeldAlertsFailed(await oneClaimed(), "invented");
    return reserveFailureNotice(BOT, "u1", MIN, 5);
  };

  test("are reserved by one caller, for a while, and only failed ones", async () => {
    const first = await failed();
    await holdAlerts(await source({ name: "Open" }), [alert("open")]);
    expect(first.rows).toEqual([{ id: expect.any(Number), watcherType: "email", queuedAt: expect.any(Number), failedAt: expect.any(Number), lastError: "invented", unanswered: false }]);
    expect([await reserveFailureNotice(BOT, "u1", MIN, 5), await listOwnersWithFailedAlerts(BOT)]).toEqual([{ until: 0, rows: [], ended: 0 }, []]);
    await getDb()`UPDATE held_alerts SET retry_at = now() - interval '1 second' WHERE failed_at IS NOT NULL`; // its sender died
    expect(await listOwnersWithFailedAlerts(BOT)).toEqual(["u1"]);
    expect((await reserveFailureNotice(BOT, "u1", MIN, 5)).rows).toEqual(first.rows);
    // The first caller's answer comes after another took over: it decides nothing.
    expect(await settleFailureNotice(first, "sent")).toBe(0);
  });

  test("a counted refusal ends the notice at the limit, an uncounted one never does", async () => {
    let reserved = await failed();
    const settle = (countAttempt: boolean) => settleFailureNotice(reserved, { countAttempt, maxAttempts: 2, retryAt: null });
    for (const [counted, ended] of [[false, 0], [true, 0], [false, 0], [true, 1]] as const) {
      expect(await settle(counted)).toBe(ended);
      reserved = await reserveFailureNotice(BOT, "u1", MIN, 5);
    }
    expect(reserved.rows).toEqual([]);
    expect((await rows()).map((r) => [r.notice_attempts, r.notice_done_at !== null])).toEqual([[2, true]]);
  });

  test("a reservation that runs out counts; the fifth that does ends the notice, for those rows only", async () => {
    const ranOut = () => getDb()`UPDATE held_alerts SET retry_at = now() - interval '1 second'`;
    await failed();
    for (let i = 2; i <= 5; i++) {
      await ranOut();
      expect((await reserveFailureNotice(BOT, "u1", MIN, 5)).rows.length).toBe(1);
    }
    await ranOut();
    await holdAlerts(await source({ name: "Later" }), [alert("later")]);
    await getDb()`UPDATE held_alerts SET failed_at = now() WHERE alert_id = 'later'`;
    const last = await reserveFailureNotice(BOT, "u1", MIN, 5);
    expect([last.ended, last.rows.length]).toEqual([1, 1]);
    expect((await rows()).map((r) => [r.alert_id, r.notice_attempts, r.notice_done_at !== null])).toEqual([["a1", 5, true], ["later", 1, false]]);
    expect(await settleFailureNotice(last, "sent")).toBe(1);
  });

  test("a row that fails while another is reserved waits for it", async () => {
    const first = await failed();
    await holdAlerts(await source({ name: "Later" }), [alert("later")]);
    await getDb()`UPDATE held_alerts SET failed_at = now() WHERE alert_id = 'later'`;
    expect([await listOwnersWithFailedAlerts(BOT), (await reserveFailureNotice(BOT, "u1", MIN, 5)).rows]).toEqual([[], []]);
    await settleFailureNotice(first, { countAttempt: false, maxAttempts: 5, retryAt: null });
    expect((await reserveFailureNotice(BOT, "u1", MIN, 5)).rows.length).toBe(2);
  });

  test("a retry time keeps it waiting", async () => {
    await settleFailureNotice(await failed(), { countAttempt: false, maxAttempts: 5, retryAt: Date.now() + MIN });
    expect(await listOwnersWithFailedAlerts(BOT)).toEqual([]);
  });
});

test("two callers at once: one takes every row, in the claim, the stale sweep and the notice's reservation", async () => {
  const takers: [string, () => Promise<number>][] = [
    ["claimed_at = NULL, failed_at = NULL", async () => (await claim()).length],
    ["claimed_at = now(), failed_at = NULL", () => failStaleHeldAlerts(BOT, -MIN)],
    ["claimed_at = NULL, failed_at = now(), retry_at = NULL", async () => (await reserveFailureNotice(BOT, "u1", MIN, 99)).rows.length],
  ];
  await holdAlerts(await source(), Array.from({ length: 12 }, (_, k) => alert(`s${k}`)));
  for (const [state, take] of takers) {
    for (let round = 0; round < 25; round++) {
      await getDb().unsafe(`UPDATE held_alerts SET ${state}`);
      expect((await Promise.all([take(), take()])).sort((a, b) => a - b)).toEqual([0, 12]);
    }
  }
});

test("cleanupOldHeldAlerts: sent and failed rows by when they were queued, never an open one", async () => {
  await holdAlerts(await source(), ["sent", "failed", "open", "claimed", "new"].map((id) => alert(id)));
  const sql = getDb();
  await sql`UPDATE held_alerts SET queued_at = now() - interval '91 days' WHERE alert_id <> 'new'`;
  await sql`UPDATE held_alerts SET sent_at = now(), placement = 'line' WHERE alert_id IN ('sent', 'new')`;
  await sql`UPDATE held_alerts SET failed_at = now() WHERE alert_id = 'failed'`;
  await sql`UPDATE held_alerts SET claimed_at = now() WHERE alert_id = 'claimed'`;
  expect(await cleanupOldHeldAlerts(90, { batchSize: 1 })).toBe(2);
  expect((await rows()).map((r) => r.alert_id)).toEqual(["open", "claimed", "new"]);
  await expect(cleanupOldHeldAlerts(0)).rejects.toThrow();
});
