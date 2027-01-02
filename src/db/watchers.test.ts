import { test, expect, describe } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { makeWatcher } from "../test/fixtures.ts";
import {
  saveWatcher,
  getWatchersDueNow,
  updateWatcherLastRun,
  markWatcherSuccess,
  getAllWatchers,
  getWatchersForUser,
  deleteWatcher,
  toggleWatcher,
  updateWatcher,
  getWatcherSnapshot,
  setWatcherSnapshot,
  getEnabledWatcherOwners,
} from "./watchers.ts";
import { getDb } from "./client.ts";

setupTestDb();

describe("watchers", () => {
  test("saveWatcher returns an id", async () => {
    const id = await saveWatcher(makeWatcher());
    expect(id).toBeTruthy();
  });

  test("saveWatcher uses default interval for email (5min)", async () => {
    const id = await saveWatcher(makeWatcher({ type: "email" }));
    const all = await getAllWatchers();
    const watcher = all.find((w) => w.id === id)!;
    expect(watcher.intervalMs).toBe(300000);
  });

  test("saveWatcher uses 1 hour interval for news", async () => {
    const id = await saveWatcher(makeWatcher({ type: "news" }));
    const all = await getAllWatchers();
    const watcher = all.find((w) => w.id === id)!;
    expect(watcher.intervalMs).toBe(3600000);
  });

  test("saveWatcher uses custom interval when specified", async () => {
    const id = await saveWatcher(makeWatcher({ intervalMs: 60000 }));
    const all = await getAllWatchers();
    const watcher = all.find((w) => w.id === id)!;
    expect(watcher.intervalMs).toBe(60000);
  });

  test("saveWatcher stores config", async () => {
    const id = await saveWatcher(makeWatcher({ config: { filter: "from:github.com" } }));
    const all = await getAllWatchers();
    const watcher = all.find((w) => w.id === id)!;
    expect(watcher.config).toEqual({ filter: "from:github.com" });
  });

  test("getAllWatchers filters by botName", async () => {
    await saveWatcher(makeWatcher({ botName: "bot1", name: "bot1 watcher" }));
    await saveWatcher(makeWatcher({ botName: "bot2", name: "bot2 watcher" }));

    const watchers = await getAllWatchers("bot1");
    expect(watchers).toHaveLength(1);
    expect(watchers[0]!.name).toBe("bot1 watcher");
  });

  test("getWatchersForUser filters by userId", async () => {
    await saveWatcher(makeWatcher({ userId: "u1", botName: "bot1", name: "u1 watcher" }));
    await saveWatcher(makeWatcher({ userId: "u2", botName: "bot1", name: "u2 watcher" }));

    const watchers = await getWatchersForUser("u1", "bot1");
    expect(watchers).toHaveLength(1);
    expect(watchers[0]!.name).toBe("u1 watcher");
  });

  test("getEnabledWatcherOwners returns distinct enabled owners for the bot", async () => {
    // Two enabled watchers owned by u1 (must dedupe to one), one by u2, and a
    // disabled one by u3 (excluded), plus an enabled watcher on another bot.
    await saveWatcher(makeWatcher({ userId: "u1", botName: "owbot", name: "u1 a" }));
    await saveWatcher(makeWatcher({ userId: "u1", botName: "owbot", name: "u1 b" }));
    await saveWatcher(makeWatcher({ userId: "u2", botName: "owbot", name: "u2 a" }));
    const disabledId = await saveWatcher(makeWatcher({ userId: "u3", botName: "owbot", name: "u3 a" }));
    await toggleWatcher(disabledId, false);
    await saveWatcher(makeWatcher({ userId: "u4", botName: "otherbot", name: "other" }));

    const owners = await getEnabledWatcherOwners("owbot");
    expect(owners.sort()).toEqual(["u1", "u2"]);
  });

  test("getEnabledWatcherOwners returns [] for a bot with no enabled watchers", async () => {
    expect(await getEnabledWatcherOwners("nonexistent-bot")).toEqual([]);
  });

  test("deleteWatcher removes the watcher", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1" }));
    await deleteWatcher(id);

    const all = await getAllWatchers("bot1");
    expect(all.find((w) => w.id === id)).toBeUndefined();
  });

  test("toggleWatcher enables/disables", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1" }));

    await toggleWatcher(id, false);
    let all = await getAllWatchers("bot1");
    expect(all.find((w) => w.id === id)!.enabled).toBe(false);

    await toggleWatcher(id, true);
    all = await getAllWatchers("bot1");
    expect(all.find((w) => w.id === id)!.enabled).toBe(true);
  });

  test("getWatchersDueNow returns watchers that have never run", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1" }));

    const due = await getWatchersDueNow("bot1");
    expect(due.some((w) => w.id === id)).toBe(true);
  });

  test("getWatchersDueNow excludes recently run watchers", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1" }));
    await updateWatcherLastRun(id, ["email-1"]);

    const due = await getWatchersDueNow("bot1");
    // Should not be due since it just ran (interval is 5min)
    expect(due.find((w) => w.id === id)).toBeUndefined();
  });

  test("getWatchersDueNow returns watchers past their interval", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1" }));

    // Set last_run_at to 10 minutes ago (interval is 5 min)
    const sql = getDb();
    await sql`UPDATE watchers SET last_run_at = now() - interval '10 minutes' WHERE id = ${id}`;

    const due = await getWatchersDueNow("bot1");
    expect(due.some((w) => w.id === id)).toBe(true);
  });

  test("getWatchersDueNow brings a row with a set hour along inside its interval, for the day rule to judge", async () => {
    const WEEK = 7 * 86_400_000;
    const at10 = await saveWatcher(makeWatcher({ botName: "bot1", intervalMs: WEEK, config: { hour: 10 } }));
    const noHour = await saveWatcher(makeWatcher({ botName: "bot1", intervalMs: WEEK, config: { hour: null } }));
    for (const id of [at10, noHour]) await updateWatcherLastRun(id, []);

    for (const due of [await getWatchersDueNow("bot1"), await getWatchersDueNow()]) {
      expect(due.map((w) => w.id)).toEqual([at10]);
    }
  });

  test("getWatchersDueNow excludes disabled watchers", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1" }));
    await toggleWatcher(id, false);

    const due = await getWatchersDueNow("bot1");
    expect(due.find((w) => w.id === id)).toBeUndefined();
  });

  test("updateWatcherLastRun stores notified IDs", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1" }));
    await updateWatcherLastRun(id, ["email-1", "email-2"]);

    const all = await getAllWatchers("bot1");
    const watcher = all.find((w) => w.id === id)!;
    expect(watcher.lastNotifiedIds).toEqual(["email-1", "email-2"]);
    expect(watcher.lastRunAt).not.toBeNull();
  });

  test("updateWatcherLastRun does NOT touch last_success_at", async () => {
    // It is called on every outcome — success, quiet-hours skip, failure — so it
    // must never imply coverage. Only the checker knows that; see
    // markWatcherSuccess.
    const id = await saveWatcher(makeWatcher({ botName: "bot1" }));
    await markWatcherSuccess(id, new Date(Date.now() - 90_000));
    const before = (await getAllWatchers("bot1")).find((x) => x.id === id)!.lastSuccessAt;

    await updateWatcherLastRun(id, ["email-1"]);

    const w = (await getAllWatchers("bot1")).find((x) => x.id === id)!;
    expect(w.lastRunAt).not.toBeNull();
    expect(w.lastSuccessAt).toBe(before);
  });

  test("markWatcherSuccess records the watermark and leaves it NULL until called", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1" }));
    expect((await getAllWatchers("bot1")).find((x) => x.id === id)!.lastSuccessAt).toBeNull();

    const at = new Date(Date.now() - 90_000);
    await markWatcherSuccess(id, at);

    const w = (await getAllWatchers("bot1")).find((x) => x.id === id)!;
    expect(w.lastSuccessAt).toBe(at.getTime());
  });

  test("markWatcherSuccess scopes its write to the given watcher", async () => {
    const a = await saveWatcher(makeWatcher({ botName: "bot1", name: "a" }));
    const b = await saveWatcher(makeWatcher({ botName: "bot1", name: "b" }));
    await markWatcherSuccess(a, new Date());

    const all = await getAllWatchers("bot1");
    expect(all.find((x) => x.id === a)!.lastSuccessAt).not.toBeNull();
    expect(all.find((x) => x.id === b)!.lastSuccessAt).toBeNull();
  });

  test("getAllWatchers sorts enabled first", async () => {
    const id1 = await saveWatcher(makeWatcher({ botName: "bot1", name: "disabled" }));
    await toggleWatcher(id1, false);
    await saveWatcher(makeWatcher({ botName: "bot1", name: "enabled" }));

    const all = await getAllWatchers("bot1");
    expect(all[0]!.enabled).toBe(true);
  });

  test("updateWatcher does not touch last_run_at when interval is unchanged", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1", intervalMs: 300000 }));
    const sql = getDb();
    const pinned = new Date(Date.now() - 60 * 60 * 1000); // 1h ago
    await sql`UPDATE watchers SET last_run_at = ${pinned} WHERE id = ${id}`;

    // Editing an unrelated field must not shift the next fire time
    await updateWatcher(id, { name: "renamed" });
    let [row] = await sql`SELECT last_run_at FROM watchers WHERE id = ${id}`;
    expect(new Date(row!.last_run_at).getTime()).toBe(pinned.getTime());

    // Passing the SAME intervalMs also must not shift it (no-op "update")
    await updateWatcher(id, { intervalMs: 300000 });
    [row] = await sql`SELECT last_run_at FROM watchers WHERE id = ${id}`;
    expect(new Date(row!.last_run_at).getTime()).toBe(pinned.getTime());
  });

  test("updateWatcher resets last_run_at when interval actually changes", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1", intervalMs: 300000 }));
    const sql = getDb();
    const pinned = new Date(Date.now() - 60 * 60 * 1000);
    await sql`UPDATE watchers SET last_run_at = ${pinned} WHERE id = ${id}`;

    await updateWatcher(id, { intervalMs: 600000 });
    const [row] = await sql`SELECT last_run_at FROM watchers WHERE id = ${id}`;
    expect(new Date(row!.last_run_at).getTime()).toBeGreaterThan(pinned.getTime());
  });

  test("updateWatcher stores config as a proper JSONB object (regression: double-encoding)", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1" }));

    const nestedConfig = {
      model: "claude-sonnet-4-6",
      slackChannels: ["#a", "#b"],
      nested: { k: "v", n: 1 },
      minScore: 0.85,
      quietMode: true,
    };
    const updated = await updateWatcher(id, { config: nestedConfig });
    expect(updated?.config).toEqual(nestedConfig);

    // Raw JSONB shape check — previously stored as a JSON string inside JSONB,
    // which broke jsonb path queries like config->'slackChannels'.
    const sql = getDb();
    const [row] = await sql`
      SELECT
        jsonb_typeof(config) AS t,
        config->'slackChannels' AS channels,
        config->>'model' AS model,
        config->'nested'->>'k' AS nested_k
      FROM watchers WHERE id = ${id}
    `;
    expect(row!.t).toBe("object");
    expect(row!.channels).toEqual(["#a", "#b"]);
    expect(row!.model).toBe("claude-sonnet-4-6");
    expect(row!.nested_k).toBe("v");
  });

  test("setWatcherSnapshot round-trips a value and null clears it (regression: NOT NULL violation)", async () => {
    const id = await saveWatcher(makeWatcher({ botName: "bot1" }));

    await setWatcherSnapshot(id, "backlog:run", { startedAt: 123, batchKeys: ["a", "b"] });
    expect(await getWatcherSnapshot(id, "backlog:run")).toEqual({ startedAt: 123, batchKeys: ["a", "b"] });

    // Clearing with null previously tried to upsert SQL NULL into the NOT NULL
    // jsonb column (postgres.js sends sql.json(null) as SQL NULL) — the gardener
    // drain's clearRunJournal path. It must delete instead.
    await setWatcherSnapshot(id, "backlog:run", null);
    expect(await getWatcherSnapshot(id, "backlog:run")).toBeNull();

    // Clearing an already-missing key is a no-op, not an error.
    await setWatcherSnapshot(id, "backlog:run", null);
    expect(await getWatcherSnapshot(id, "backlog:run")).toBeNull();
  });
});
