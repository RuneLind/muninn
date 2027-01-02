/** The next start that `/api/watchers` sends, against the real table: the Watchers card shows it. */
import { test, expect } from "bun:test";
import { createDashboardRoutes } from "../index.ts";
import { getDb } from "../../db/client.ts";
import { saveWatcher } from "../../db/watchers.ts";
import { setupTestDb } from "../../test/setup-db.ts";
import { osloSlotMs } from "../../watchers/schedule.ts";
import type { Config } from "../../config.ts";

setupTestDb();

const WEEK = 7 * 86_400_000;
const app = () => createDashboardRoutes({} as unknown as Config);

async function ranToday(name: string, config: Record<string, string | number> = { hour: 10 }): Promise<string> {
  const id = await saveWatcher({ userId: "u1", botName: "ferns", name, type: "news", intervalMs: WEEK, config });
  await getDb()`UPDATE watchers SET last_run_at = now() WHERE id = ${id}`;
  return id;
}

test("a row whose hour is none does not take the list down", async () => {
  const good = await ranToday("tides");
  await ranToday("ferns", { hour: "abc" });
  expect((await listed(good)).nextRunAt).toBeGreaterThan(Date.now());
});

async function listed(id: string): Promise<{ nextRunAt: number }> {
  const res = await app().request("/api/watchers?bot=ferns");
  expect(res.status).toBe(200);
  const { watchers } = (await res.json()) as { watchers: { id: string; nextRunAt: number }[] };
  return watchers.find((w) => w.id === id)!;
}

test("a row that ran today starts next week, and an edit's answer says the same", async () => {
  const id = await ranToday("tides");
  const { nextRunAt } = await listed(id);
  expect(nextRunAt).toBe(osloSlotMs(Date.now(), 10, 0, 7));

  const res = await app().request(`/api/watchers/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "tides and ferns" }),
  });
  expect(res.status).toBe(200);
  const { watcher } = (await res.json()) as { watcher: { name: string; nextRunAt: number } };
  expect(watcher).toMatchObject({ name: "tides and ferns", nextRunAt });
});
