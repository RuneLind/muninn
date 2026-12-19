/** Real locks held on a connection of their own, for tests of what a blocked statement does. */
import { openPostgres } from "../../db/postgres-connection.ts";
import { TEST_DATABASE_URL } from "./test-db-url.ts";

/** Hold `LOCK TABLE <table> IN ACCESS EXCLUSIVE MODE` on its own connection until released. */
export async function holdLock(table: string): Promise<{ release: () => Promise<void> }> {
  const { sql: holder } = openPostgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => (locked = r));
  const tx = holder.begin(async (t) => {
    await t.unsafe(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
    locked();
    await released;
  });
  await isLocked;
  return {
    release: async () => {
      release();
      await tx.catch(() => {});
      await holder.end({ timeout: 1 });
    },
  };
}

/** Hold a row lock (`SELECT … FOR UPDATE`) on one row, on its own connection. */
export async function holdRowLock(table: string, id: string): Promise<{ release: () => Promise<void> }> {
  const { sql: holder } = openPostgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => (locked = r));
  const tx = holder.begin(async (t) => {
    await t.unsafe(`SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
    locked();
    await released;
  });
  await isLocked;
  return {
    release: async () => {
      release();
      await tx.catch(() => {});
      await holder.end({ timeout: 1 });
    },
  };
}

/** Settles to the call's outcome, or "still waiting" after `ms`. */
export async function within<T>(p: Promise<T>, ms: number): Promise<{ state: "resolved" | "rejected" | "still waiting"; error?: unknown }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    p.then(
      () => ({ state: "resolved" as const }),
      (error) => ({ state: "rejected" as const, error }),
    ),
    new Promise<{ state: "still waiting" }>((r) => (timer = setTimeout(() => r({ state: "still waiting" }), ms))),
  ]);
  clearTimeout(timer);
  return result;
}
