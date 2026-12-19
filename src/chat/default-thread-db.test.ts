/**
 * `GET /chat/threads/:userId/:botName` gives a signed-in user with nothing to
 * list their «main» thread, against the REAL test database: for themselves
 * only, for a served bot only, and never for a user who already has a thread.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { setupTestDb } from "../test/setup-db.ts";
import { TEST_DATABASE_URL } from "../test/test-db-url.ts";
import { openPostgres } from "../../db/postgres-connection.ts";
import { getDb } from "../db/client.ts";
import { createThread, getOrCreateSlackThread, switchThread } from "../db/threads.ts";
import { createChatRoutes } from "./routes.ts";
import type { Identity } from "../auth/introspect.ts";
import type { AuthRole } from "../auth/role.ts";
import type { BotConfig } from "../bots/config.ts";
import type { Config } from "../config.ts";

setupTestDb();

const BOT = "ivar";
const bot = { name: BOT, dir: "/nonexistent" } as unknown as BotConfig;

function appAs(userId: string | null, role: AuthRole = "user") {
  const app = new Hono();
  app.use("*", async (c, next) => {
    if (userId) {
      c.set("identity", { userId, displayName: userId, navIdent: null, oid: null, provider: "entra", expiresAt: null } satisfies Identity);
      c.set("role", role);
    }
    await next();
  });
  app.route("/", createChatRoutes([bot], {} as unknown as Config));
  return app;
}

const rows = async () => [...(await getDb()`SELECT user_id, bot_name, name, is_active FROM threads ORDER BY user_id, name`)].map((r) => ({ ...r }));
const list = async (app: Hono, userId: string, botName = BOT) => {
  const res = await app.request(`/threads/${userId}/${botName}`);
  return { status: res.status, names: res.ok ? ((await res.json()) as { threads: { name: string }[] }).threads.map((t) => t.name) : [] };
};

describe("the default thread on the first listing", () => {
  beforeEach(async () => {
    await getDb()`DELETE FROM threads`;
  });

  test("a user with no thread gets an active main, listed in the same answer, and once", async () => {
    const app = appAs("kari");
    expect(await list(app, "kari")).toEqual({ status: 200, names: ["main"] });
    expect(await list(app, "kari")).toEqual({ status: 200, names: ["main"] });
    expect(await rows()).toEqual([{ user_id: "kari", bot_name: BOT, name: "main", is_active: true }]);
  });

  // The other visit is held open: its active thread is inserted and not yet
  // committed, so each listing here has read «no threads» and waits on
  // idx_threads_active. The commit then fails every one of their inserts. A
  // held «main» would not: ON CONFLICT on the name absorbs that one.
  test("listings that lose the race to another visit leave its one thread, and each answers with it", async () => {
    const LISTINGS = 3; // under the pool's 5, so all of them can wait at once
    const app = appAs("kari");
    const { sql: other } = openPostgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
    try {
      let answers: ReturnType<typeof list>[] = [];
      await other.begin(async (tx) => {
        await tx`INSERT INTO threads (user_id, bot_name, name, is_active) VALUES ('kari', ${BOT}, 'ferge', true)`;
        answers = Array.from({ length: LISTINGS }, () => list(app, "kari"));
        let waiting = 0;
        for (const end = Date.now() + 3000; waiting < LISTINGS && Date.now() < end; await Bun.sleep(5)) {
          const [row] = await tx`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND locktype = 'transactionid' AND transactionid = pg_current_xact_id()::xid`;
          waiting = row!.n;
        }
        expect(waiting).toBe(LISTINGS);
      });
      expect(await Promise.all(answers)).toEqual(Array.from({ length: LISTINGS }, () => ({ status: 200, names: ["ferge"] })));
      expect(await rows()).toEqual([{ user_id: "kari", bot_name: BOT, name: "ferge", is_active: true }]);
    } finally {
      await other.end({ timeout: 1 });
    }
  });

  test("a user who has threads but no main gets none, and no thread changes", async () => {
    await switchThread("kari", BOT, "ferge");
    await createThread("kari", BOT, "kai");
    const before = await rows();
    expect((await list(appAs("kari"), "kari")).names.sort()).toEqual(["ferge", "kai"]);
    expect(await rows()).toEqual(before);
  });

  // Threads made on the web are inactive, so no index stops a wrong insert here.
  test("the same when none of their threads is active", async () => {
    await createThread("kari", BOT, "ferge");
    await createThread("kari", BOT, "kai");
    expect((await list(appAs("kari"), "kari")).names.sort()).toEqual(["ferge", "kai"]);
    expect((await rows()).map((r) => [r.name, r.is_active])).toEqual([["ferge", false], ["kai", false]]);
  });

  test("an inactive main is listed and not activated", async () => {
    await createThread("kari", BOT, "main");
    expect((await list(appAs("kari"), "kari")).names).toEqual(["main"]);
    expect((await rows())[0]!.is_active).toBe(false);
  });

  test("a user whose only thread is one the page never lists still gets a main", async () => {
    await getOrCreateSlackThread("kari", BOT, "C1", "1.2");
    expect((await list(appAs("kari"), "kari")).names).toEqual(["main"]);
  });

  test("nobody creates one for somebody else: role user is refused, an admin reads an empty list", async () => {
    expect((await list(appAs("per"), "kari")).status).toBe(403);
    expect(await list(appAs("sjef", "admin"), "kari")).toEqual({ status: 200, names: [] });
    expect(await rows()).toEqual([]);
  });

  test("an unknown bot name creates nothing", async () => {
    expect(await list(appAs("kari"), "kari", "ukjent")).toEqual({ status: 200, names: [] });
    expect(await rows()).toEqual([]);
  });

  test("auth off creates nothing", async () => {
    expect(await list(appAs(null), "kari")).toEqual({ status: 200, names: [] });
    expect(await rows()).toEqual([]);
  });
});
