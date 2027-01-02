/**
 * The provisioning applier, against a real database.
 *
 * Every case here needs Postgres — the whole point of `db/provision.ts` is
 * applying 881 lines of DDL as the app user, and nothing about that is provable
 * against a mock. It builds and drops its OWN database rather than reusing
 * `muninn_test`, because "apply init.sql to an empty database" and "the suite's
 * shared schema" are the same tables; the guard below is what keeps a typo from
 * pointing `DROP DATABASE` at either of the two real ones.
 *
 * ⚠️ **This file needs MORE than `bun run db:setup:test` provides.** That script
 * builds `muninn_test`; this one connects to the `muninn` database as an admin
 * and runs `CREATE DATABASE` / `DROP DATABASE` / `CREATE ROLE`. CI has both (the
 * `pgvector/pgvector:pg17` service declares `POSTGRES_DB: muninn` and its role
 * is superuser), and so does `bun run db:up`. A container built by hand without
 * a `muninn` database, or with a role lacking `CREATEDB`/`CREATEROLE`, fails
 * here with a connection or privilege error rather than with the documented
 * setup step — hence this paragraph.
 */
import { describe, expect, test, beforeEach, afterAll, setDefaultTimeout } from "bun:test";
import { fileURLToPath } from "node:url";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { TEST_DATABASE_URL } from "../src/test/test-db-url.ts";
import { provisionDatabase, ProvisionPrivilegeError, unreachableMessage } from "./provision.ts";
import { DatabaseUrlError, runMigrations } from "./migrate.ts";

/** A database this file owns outright. Derived from the shared test URL so the
 *  host, port and credentials stay in ONE place (see test-db-url.ts), with only
 *  the name replaced. */
// bun's default is 5s per test, and the heaviest case here applies db/init.sql
// — 881 lines of DDL — and baselines 69 migrations TWICE, to reach the
// "already provisioned" branch. That fits on a developer laptop and does NOT
// fit on a CI runner: measured, `refuses a database that already has a schema`
// died at exactly 5000.05ms on GitHub Actions while taking ~100ms here. The
// timeout then took the NEXT test with it — the abandoned `beforeEach` was
// still mid-`CREATE DATABASE`, so the following one collided with
// `duplicate key value violates unique constraint "pg_database_datname_index"`,
// which reads as a test bug rather than as fallout.
//
// Set here rather than as a `--timeout` flag in package.json so it travels with
// the file: running `bun test db/provision.test.ts` directly is exactly how
// these cases get iterated on.
setDefaultTimeout(60_000);

const SCRATCH_DB = "muninn_provision_test";
const SCRATCH_URL = new URL(TEST_DATABASE_URL).toString().replace(/\/[^/]*$/, `/${SCRATCH_DB}`);
const ADMIN_URL = new URL(TEST_DATABASE_URL).toString().replace(/\/[^/]*$/, "/muninn");

// The guard, not decoration: this file runs DROP DATABASE, and the fallible
// part is the DERIVATION above, not the constant. A regex that stopped matching
// would leave SCRATCH_URL still naming `muninn_test` while SCRATCH_DB still read
// correctly, and the suite would drop the shared database on someone's laptop —
// silently, once. So assert that the URL and the name agree, and that neither
// real database is what came out.
{
  const scratchPath = new URL(SCRATCH_URL).pathname;
  if (scratchPath !== `/${SCRATCH_DB}`) {
    throw new Error(`refusing to run: the scratch database URL resolved to ${scratchPath}`);
  }
}

/** `fileURLToPath`, never `.pathname` — a checkout under a path with a space
 *  (or any percent-encodable byte) comes back encoded and the spawn fails. The
 *  same reason `src/db/require-provisioned.test.ts` gives. */
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Scratch space for the one case that needs a checkout WITHOUT db/init.sql.
 *  `os.tmpdir()`, never a literal — CI has no developer scratchpad. */
const SCRATCH_DIR = join(tmpdir(), "muninn-provision-test");

/** Drive the CLI as a PROCESS. Half of what this PR ships is an exit code and
 *  an operator instruction on stderr, and neither exists in-process. */
async function runCli(
  args: string[],
  env: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "db/provision.ts", ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code: await proc.exited, stdout, stderr };
}

async function withAdmin<T>(fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

async function withScratch<T>(fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(SCRATCH_URL, { max: 1, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

/** A genuinely empty database — dropped and recreated, not truncated, since
 *  what is under test is what happens to a database with NO schema at all. */
async function resetScratch() {
  await withAdmin(async (admin) => {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${SCRATCH_DB}`);
  });
}

beforeEach(resetScratch);

afterAll(async () => {
  await withAdmin((admin) => admin.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`));
});

describe("provisionDatabase", () => {
  test("lays down the schema and records the shipped migrations", async () => {
    const result = await provisionDatabase(SCRATCH_URL);
    expect(result.status).toBe("provisioned");

    const [state] = await withScratch(
      (sql) => sql`
        SELECT to_regclass('public.users') IS NOT NULL AS users,
               to_regclass('public.memories') IS NOT NULL AS memories,
               (SELECT count(*)::int FROM schema_migrations) AS recorded
      `,
    );
    expect(state?.users).toBe(true);
    expect(state?.memories).toBe(true);
    // The exact predicate `db/require-provisioned.ts` refuses on: a schema with
    // NO recorded migration is the "provisioned but never baselined" state that
    // crash-loops the pod inside migration 006. Provisioning must not leave the
    // database in it.
    expect(state?.recorded).toBeGreaterThan(0);
  });

  test("refuses a database that already has a schema, and writes nothing", async () => {
    await provisionDatabase(SCRATCH_URL);
    const before = await withScratch(
      (sql) => sql`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`,
    );

    const result = await provisionDatabase(SCRATCH_URL);
    expect(result.status).toBe("already-provisioned");
    // What the note SAYS is the "already-provisioned note" pair below; this
    // case is about the write, and the two were entangled until a review
    // pointed out that the baseline remedy was being printed at healthy
    // databases as though it were a diagnosis.

    const after = await withScratch(
      (sql) => sql`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  test("--dry-run reports what it would do and leaves the database empty", async () => {
    const result = await provisionDatabase(SCRATCH_URL, { dryRun: true });
    expect(result.status).toBe("would-provision");

    const [state] = await withScratch(
      (sql) => sql`SELECT to_regclass('public.users') IS NOT NULL AS users`,
    );
    expect(state?.users).toBe(false);
  });

  test("refuses a database that does not exist, rather than waiting out the connect budget", async () => {
    const missing = new URL(TEST_DATABASE_URL).toString().replace(/\/[^/]*$/, "/muninn_no_such_db");
    const started = Date.now();
    await expect(provisionDatabase(missing)).rejects.toBeInstanceOf(DatabaseUrlError);
    // 3D000 is in FATAL_PG_CODES, so this must not sit through the connect
    // budget. Below bun's own 5s per-test timeout ON PURPOSE: at 10_000 the
    // harness timeout fired first, so removing FATAL_PG_CODES failed the case
    // by timing out rather than by this assertion — green-looking evidence for
    // a property nothing was actually checking.
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe("the assumption provision.ts rests on", () => {
  test("a multi-statement sql.unsafe is ONE implicit transaction — a later failure rolls the earlier statements back", async () => {
    // This is the property that makes "the whole file lands or none of it does"
    // true, and it is a property of postgres.js's protocol choice
    // (`simple: args.length === 0`) rather than of anything in this repo. Pinned
    // here so a postgres.js upgrade that moved `unsafe` to the extended protocol
    // — which cannot carry multiple statements in one transaction — fails this
    // case instead of silently leaving half-built schemas in production.
    await withScratch(async (sql) => {
      // An explicit catch, not `expect(…).rejects`: a postgres.js `Query` is a
      // LAZY thenable that only runs when something subscribes to it, and
      // handing one to bun 1.3.10's `.rejects` hangs the test file forever
      // (measured — no output, no timeout, the process spinning). The same
      // statement under a plain try/catch resolves in milliseconds.
      let thrown: unknown;
      try {
        await sql.unsafe(`CREATE TABLE prov_atomic (i int); SELECT 1 / 0;`);
      } catch (err) {
        thrown = err;
      }
      // Named, so this cannot pass on a failure to CONNECT — which would leave
      // `prov_atomic` absent for the wrong reason and the assertion below green.
      expect(String(thrown)).toContain("division by zero");

      const [row] = await sql`SELECT to_regclass('public.prov_atomic') IS NOT NULL AS present`;
      expect(row?.present).toBe(false);
    });
  });
});

describe("ProvisionPrivilegeError", () => {
  test("carries the Postgres message verbatim rather than a guess about the grant", () => {
    const err = new ProvisionPrivilegeError('permission denied for schema public');
    expect(err.pgMessage).toBe("permission denied for schema public");
    expect(err.message).toBe("permission denied for schema public");
  });
});

describe("provisionDatabase — states that are neither empty nor provisioned", () => {
  /** A stray table and no `users`: exactly what a `psql -f db/init.sql` that
   *  died mid-file leaves behind (psql without `-1` is not atomic), which is
   *  the remedy this applier replaces. So it is the likeliest partial state
   *  there is, not a hypothetical. */
  async function seedPartial() {
    await withScratch((sql) => sql.unsafe(`CREATE TABLE memories (id int)`));
  }

  test("refuses a partially applied schema by NAME, not with a driver stack trace", async () => {
    await seedPartial();
    let thrown: unknown;
    try {
      await provisionDatabase(SCRATCH_URL);
    } catch (err) {
      thrown = err;
    }
    // The whole contract of this script is a one-line answer in a container
    // log. A raw `PostgresError: relation "memories" already exists` with a
    // node_modules stack is the failure mode it exists to remove.
    // Asserted by NAME rather than by importing the class: this test has to be
    // runnable — and red — against the version that had no such class, which is
    // the only evidence that it pins the diagnosis rather than describing it.
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).name).toBe("ProvisionStateError");
    expect(String(thrown)).toContain("memories");
  });

  test("a failed apply leaves the partial schema exactly as it was", async () => {
    await seedPartial();
    await provisionDatabase(SCRATCH_URL).catch(() => {});
    const [row] = await withScratch(
      (sql) => sql`
        SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'
      `,
    );
    expect(row?.n).toBe(1);
  });

  test("--dry-run does NOT predict success for a run that cannot succeed", async () => {
    await seedPartial();
    const result = await provisionDatabase(SCRATCH_URL, { dryRun: true });
    // The bug this pins: the only predicate was `users`, so a dry run answered
    // "would provision" for every non-empty-but-unprovisioned database — i.e.
    // it reported green for the one state guaranteed to fail.
    expect(result.status).toBe("not-empty");
    expect(result.notes.join("\n")).toContain("would refuse");
  });
});

describe("provisionDatabase — the already-provisioned note", () => {
  test("does NOT prescribe --baseline on a database that IS baselined", async () => {
    await provisionDatabase(SCRATCH_URL);
    const result = await provisionDatabase(SCRATCH_URL);
    expect(result.status).toBe("already-provisioned");
    // Printed unconditionally, this is the wrong instruction presented as the
    // diagnosis: `require-provisioned.ts` goes to some length to distinguish
    // "provisioned" from "provisioned but never baselined", and echoing the
    // baseline remedy at a healthy database collapses the two back together.
    expect(result.notes.join("\n")).not.toContain("--baseline");
  });

  test("DOES prescribe --baseline when the schema is COMPLETE and nothing is recorded", async () => {
    // The genuine never-baselined state, and the ONLY one that may be answered
    // with a baseline: `db/init.sql` applied in full — every table it declares
    // present — and `schema_migrations` empty, which is what init.sql leaves,
    // since it creates that table empty.
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) => sql`DELETE FROM schema_migrations`);
    const result = await provisionDatabase(SCRATCH_URL);
    expect(result.status).toBe("already-provisioned");
    expect(result.notes.join("\n")).toContain("--baseline");
  });
});

describe("db/init.sql stays applicable in one transaction", () => {
  test("carries no statement that breaks out of an implicit transaction block", async () => {
    // The atomicity pin above proves postgres.js uses the simple protocol. This
    // one proves the OTHER half of the same claim — that db/init.sql is a file
    // the simple protocol can carry. `db/migrate.ts` already special-cases
    // `CREATE INDEX CONCURRENTLY` for migrations, so the construct is reached
    // for in this repo; the day it lands in init.sql, `sql.unsafe` fails with
    // "cannot run inside a transaction block" and the README, CLAUDE.md and the
    // refusal text in require-provisioned.ts all become wrong at once.
    const initSql = await Bun.file(new URL("./init.sql", import.meta.url)).text();
    // Comments stripped first: init.sql explains itself, and a `--` line saying
    // the word would fail this for the wrong reason.
    const code = initSql
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    for (const forbidden of [
      /\bCONCURRENTLY\b/i,
      /^\s*(COMMIT|ROLLBACK|START\s+TRANSACTION)\b/im,
      /\bVACUUM\b/i,
      /\bCREATE\s+DATABASE\b/i,
      /\bALTER\s+SYSTEM\b/i,
    ]) {
      expect(code).not.toMatch(forbidden);
    }
  });
});

describe("db/provision.ts — the CLI contract", () => {
  test("an empty database provisions and exits 0", async () => {
    const { code, stdout } = await runCli(["--yes"], { DATABASE_URL: SCRATCH_URL });
    expect(code).toBe(0);
    // Host and database, never credentials — the only line naming what is
    // about to be written, on a path that bypasses the entrypoint's own echo.
    expect(stdout).toContain(SCRATCH_DB);
  });

  test("a second run exits 1 — 'already provisioned' is not success", async () => {
    await runCli(["--yes"], { DATABASE_URL: SCRATCH_URL });
    const { code } = await runCli(["--yes"], { DATABASE_URL: SCRATCH_URL });
    // Deliberately not 0: someone ran this expecting a schema to be laid down
    // and none was, so a script chaining on it must stop.
    expect(code).toBe(1);
  });

  test("REFUSES to write without --yes, and names the database it would have written to", async () => {
    const { code, stderr } = await runCli([], { DATABASE_URL: SCRATCH_URL });
    expect(code).toBe(2);
    expect(stderr).toContain("--yes");
    expect(stderr).toContain(SCRATCH_DB);
    // And it really did not write: the confirmation is a gate, not a warning.
    const [row] = await withScratch(
      (sql) => sql`SELECT to_regclass('public.users') IS NOT NULL AS users`,
    );
    expect(row?.users).toBe(false);
  });

  test("the refusal is what stands between a bare invocation and a database nobody named", async () => {
    // The hazard in one case. Bun auto-loads `.env`, which on a developer
    // machine carries a real DATABASE_URL — so a bare `bun db/provision.ts`
    // resolves a live database with nothing typed and nothing exported, and
    // before --yes existed it applied 881 lines of DDL to whatever that named.
    // `.env` is in `.dockerignore`, so this hazard is a laptop one, which is
    // exactly where an unattended agent runs the command.
    //
    // ⚠️ Driven with an EXPLICIT throwaway URL, never by inheriting the ambient
    // one. Inheriting is the faithful reproduction and it is unacceptable here:
    // measured, with the gate mutated out, inheriting fired 881 lines of DDL at
    // whatever `.env` named and left 33 tables behind. The test that proves the
    // guard must not be the one that does the damage the day the guard
    // regresses.
    const { code, stderr } = await runCli([], { DATABASE_URL: SCRATCH_URL });
    expect(code).toBe(2);
    expect(stderr).toContain("--yes");
  });

  test("a URL it cannot parse is refused WITHOUT echoing it — passwords included", async () => {
    // The refusal names the target so an operator can check it, and the
    // fallback for an unparseable URL was the raw string. `DB_URL` on nais
    // carries a password, and this repo already documents nais injecting bytes
    // that break parsing (the `??` in db/postgres-connection.ts) — so the bare
    // invocation the refusal text tells operators to run first would have
    // written a secret to the pod's shared log aggregator.
    const secret = "S3cr3tP@ssw0rd";
    const { code, stdout, stderr } = await runCli([], {
      DATABASE_URL: `postgres://appuser:${secret}@[bad host]:5432/mydb`,
    });
    expect(code).toBe(2);
    expect(stdout + stderr).not.toContain(secret);
  });

  test("--dry-run needs no --yes: it is the form that cannot write", async () => {
    const { code } = await runCli(["--dry-run"], { DATABASE_URL: SCRATCH_URL });
    expect(code).toBe(0);
  });

  test("REFUSES an unrecognised argument instead of silently provisioning", async () => {
    // `--dryrun`, `--dry_run`, `-n` all used to fall through to a real run: the
    // flag was read with `argv.includes`, and anything unmatched was ignored.
    // For the one command in this repo whose purpose is applying a schema, a
    // typo in the safety valve must not BE the unsafe path.
    const { code, stderr } = await runCli(["--yes", "--dryrun"], { DATABASE_URL: SCRATCH_URL });
    expect(code).toBe(2);
    expect(stderr).toContain("--dryrun");
    const [row] = await withScratch(
      (sql) => sql`SELECT to_regclass('public.users') IS NOT NULL AS users`,
    );
    expect(row?.users).toBe(false);
  });

  test("an unset DATABASE_URL is its own exit code, not a crash", async () => {
    // An explicit empty string, never a delete: Bun's dotenv fills only names
    // that are ABSENT, so unsetting is what makes `.env` win (the
    // `src/test/ambient-env.ts` rule).
    const { code, stderr } = await runCli(["--yes"], { DATABASE_URL: "", DB_URL: "" });
    expect(code).toBe(2);
    expect(stderr).toContain("DATABASE_URL");
    expect(stderr).toContain("DB_URL");
  });

  test("DB_URL is adopted when DATABASE_URL is unset — the nais envVarPrefix form", async () => {
    // `kubectl debug --copy-to … -- bun db/provision.ts` REPLACES the entrypoint
    // that exports DATABASE_URL from DB_URL, so this is the shape the pod
    // actually presents.
    const { code } = await runCli(["--yes"], { DATABASE_URL: "", DB_URL: SCRATCH_URL });
    expect(code).toBe(0);
  });
});

describe("a baseline that fails partway", () => {
  test("records all the shipped migrations or none of them", async () => {
    // Why this matters more than it looks. `require-provisioned.ts` refuses
    // only on `recorded === 0`, so a PARTIAL baseline PASSES it — and the
    // entrypoint then runs the migration runner, which applies everything after
    // the last recorded version onto a schema that already has it, dying with
    // `column "bot_name" of relation "messages" already exists` under a restart
    // policy. That is the exact crash-loop `require-provisioned.ts` exists to
    // prevent, reachable through a state its predicate cannot see.
    await provisionDatabase(SCRATCH_URL);

    // Read from disk rather than pinned to a number: a new migration must not
    // turn this into a test that rejects a version nothing inserts, which would
    // pass for the wrong reason (nothing fails ⇒ nothing partial).
    const versions = (await readdir(new URL("./migrations/", import.meta.url)))
      .filter((f) => /^\d{3}-/.test(f) && !f.includes(".test."))
      .map((f) => f.slice(0, 3))
      .sort();
    const lastVersion = versions.at(-1)!;
    expect(versions.length).toBeGreaterThan(1);

    await withScratch(async (sql) => {
      await sql`DELETE FROM schema_migrations`;
      // Reject the LAST version, so the failure lands after every other insert
      // has succeeded — which is what makes "partial" and "none" distinguishable.
      await sql.unsafe(
        `ALTER TABLE schema_migrations ADD CONSTRAINT refuse_last CHECK (version <> '${lastVersion}')`,
      );
    });

    await runMigrations(SCRATCH_URL, { baseline: true, quiet: true }).catch(() => {});

    const [after] = await withScratch(
      (sql) => sql`SELECT count(*)::int AS n FROM schema_migrations`,
    );
    expect(after?.n).toBe(0);
  });
});

describe("the privilege wall on a managed instance", () => {
  /** A role that is NOT superuser, which is what the nais app user is. Cluster-
   *  wide, so it is dropped and recreated rather than assumed absent. */
  const ROLE = "muninn_provision_test_appuser";
  const ROLE_PASSWORD = "provision-test-only";
  const roleUrl = () =>
    SCRATCH_URL.replace("//muninn:muninn@", `//${ROLE}:${ROLE_PASSWORD}@`);

  beforeEach(async () => {
    await withAdmin(async (sql) => {
      await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
      await sql.unsafe(
        `CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PASSWORD}' NOSUPERUSER NOCREATEDB NOCREATEROLE`,
      );
    });
    // On Postgres 15+ CREATE on schema `public` is no longer granted to PUBLIC,
    // so without this the role fails on `CREATE TABLE` and the case would prove
    // the wrong wall.
    await withScratch((sql) => sql.unsafe(`GRANT CREATE, USAGE ON SCHEMA public TO ${ROLE}`));
  });

  afterAll(async () => {
    // The database FIRST. A successful provisioning run leaves this role owning
    // ~44 objects, and `DROP ROLE` refuses while any exist (2BP01) — the
    // file-level afterAll drops the database too, but hook ordering between two
    // `afterAll`s is not a contract to lean on.
    await withAdmin(async (sql) => {
      await sql.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
      await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
    });
  });

  test("names CREATE EXTENSION as the wall, with the Postgres message verbatim", async () => {
    // The real path, not a constructed error object. A test that only asserts
    // `new ProvisionPrivilegeError(x).pgMessage === x` stays green when the
    // whole `42501` catch is deleted — which is the branch that matters, since
    // it is the one an operator meets on a managed instance.
    let thrown: unknown;
    try {
      await provisionDatabase(roleUrl());
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ProvisionPrivilegeError);
    expect(String(thrown)).toContain("extension");
  });

  test("the CLI answers it with exit 1 and BOTH remedies, not a driver stack", async () => {
    const { code, stderr } = await runCli(["--yes"], { DATABASE_URL: roleUrl() });
    expect(code).toBe(1);
    // The elevated one-liner, and the other cause of 42501 — a role that does
    // not own the database on Postgres 15+. Which one applies is decided by the
    // verbatim Postgres message between them.
    expect(stderr).toContain("CREATE EXTENSION IF NOT EXISTS vector");
    expect(stderr).toContain("permission denied for schema public");
    expect(stderr).not.toContain("node_modules");
  });

  test("and once an elevated role has created the extension, the app user applies the rest", async () => {
    // The claim CLAUDE.md, the README and require-provisioned.ts's refusal all
    // make: `IF NOT EXISTS` short-circuits BEFORE the privilege check. Asserted
    // end to end rather than quoted.
    await withScratch((sql) => sql.unsafe(`CREATE EXTENSION IF NOT EXISTS vector`));
    const result = await provisionDatabase(roleUrl());
    expect(result.status).toBe("provisioned");
  });
});

describe("the state space, enumerated against db/init.sql's OWN table list", () => {
  test("a half-applied init.sql is INCOMPLETE, not 'provisioned but unbaselined'", async () => {
    const initSql = await Bun.file(new URL("./init.sql", import.meta.url)).text();
    // The real prefix of the real file, cut at its second CREATE TABLE — so
    // this is the state psql actually leaves, not an approximation of it.
    const secondTable = initSql.indexOf("CREATE TABLE", initSql.indexOf("CREATE TABLE") + 1);
    await withScratch((sql) => sql.unsafe(initSql.slice(0, secondTable)));

    let thrown: unknown;
    try {
      await provisionDatabase(SCRATCH_URL);
    } catch (err) {
      thrown = err;
    }
    expect((thrown as Error | undefined)?.name).toBe("ProvisionStateError");
    // The load-bearing half: it must not send the operator to `--baseline`,
    // which is the one action that makes this state unrecoverable. Asserted as
    // the explicit warning rather than as the absence of the substring — the
    // message names the command in order to forbid it, and "does not mention
    // it" would be satisfied by a message that says nothing at all.
    expect(String(thrown)).toContain("Do NOT baseline");
    expect(String(thrown)).toContain("INCOMPLETE");
  });

  test("a lone empty `schema_migrations` gets the one-line remedy, not a schema drop", async () => {
    // Reachable and documented: `bun db/migrate.ts` against an empty database
    // creates exactly this table (`ensureMigrationsTable`) and then fails.
    // `DROP SCHEMA public CASCADE` is a dangerous answer to it.
    await withScratch(
      (sql) => sql.unsafe(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, name TEXT NOT NULL)`),
    );
    const result = await provisionDatabase(SCRATCH_URL, { dryRun: true });
    expect(result.status).toBe("not-empty");
    expect(result.notes.join("\n")).toContain("DROP TABLE schema_migrations");
    expect(result.notes.join("\n")).not.toContain("DROP SCHEMA");
  });

  test("a complete schema with rows recorded is 'already provisioned' and says nothing about baselining", async () => {
    await provisionDatabase(SCRATCH_URL);
    const result = await provisionDatabase(SCRATCH_URL);
    expect(result.status).toBe("already-provisioned");
    expect(result.notes.join("\n")).not.toContain("--baseline");
  });
});

describe("the diagnoses that only exist to be read once, in a log", () => {
  test("a baseline that fails AFTER init.sql applied says the schema IS there", async () => {
    // Driven through the real race the runner's own advisory lock exists for:
    // two rollouts at once. A second session holds the lock; this run carries a
    // `lock_timeout` (postgres.js forwards an unknown query parameter into the
    // startup packet — the same mechanism db/postgres-connection.ts translates
    // `ssl*` away from, used here on purpose), so init.sql applies and the
    // baseline then gives up waiting.
    const holder = postgres(SCRATCH_URL, { max: 1, onnotice: () => {} });
    try {
      await holder`SELECT pg_advisory_lock(${0x6d756e6e})`;
      const impatient = `${SCRATCH_URL}?options=${encodeURIComponent("-c lock_timeout=1000")}`;

      let thrown: unknown;
      try {
        await provisionDatabase(impatient);
      } catch (err) {
        thrown = err;
      }
      expect((thrown as Error | undefined)?.name).toBe("ProvisionBaselineError");
      // The operator-facing fact is the opposite of what a bare rethrow implied:
      // the schema IS present and ONE command finishes the job. Without this the
      // CLI printed a bun source snippet under "Provisioning failed:", which
      // reads as "nothing happened" and sends the operator to re-run instead.
      expect(String(thrown)).toContain("--baseline");
      // And the Postgres diagnosis has to survive the wrapping, or the wrapper
      // has traded a stack trace for a sentence with no cause in it.
      expect(String((thrown as { cause?: unknown }).cause)).toContain("lock timeout");

      const [row] = await withScratch(
        (sql) => sql`SELECT to_regclass('public.users') IS NOT NULL AS users`,
      );
      expect(row?.users).toBe(true);
    } finally {
      await holder.end();
    }
  });

  test("a name that collides but is not a BASE TABLE is answered by name, not by a driver stack", async () => {
    // The pre-flight counts BASE TABLEs, so a VIEW sharing a name with one of
    // init.sql's tables is invisible to it — and then `CREATE TABLE` fails with
    // 42P07. This is the race the mapping exists for, reachable without one:
    // whatever slips past the probe must still come back as a sentence.
    await withScratch((sql) => sql.unsafe(`CREATE VIEW connectors AS SELECT 1 AS x`));
    let thrown: unknown;
    try {
      await provisionDatabase(SCRATCH_URL);
    } catch (err) {
      thrown = err;
    }
    expect((thrown as Error | undefined)?.name).toBe("ProvisionStateError");
    expect(String(thrown)).toContain("connectors");
    expect(String(thrown)).not.toContain("node_modules");
  });

  test("an unreachable database reports how long it actually waited, not the budget", async () => {
    // The budget is checked only AFTER an attempt returns, and postgres.js adds
    // its own connect handling on top, so a 30s budget was measured taking 41s.
    // A message naming 30s for a 41s wait sends an operator hunting a second
    // timeout that does not exist. A pure helper because the alternative is a
    // 41-second test.
    expect(unreachableMessage(41_000, "connect ECONNREFUSED")).toContain("after 41s");
    expect(unreachableMessage(41_000, "connect ECONNREFUSED")).not.toContain("30s");
    expect(unreachableMessage(41_000, "connect ECONNREFUSED")).toContain("ECONNREFUSED");
  });
});

describe("db/migrate.ts --baseline reports only what it kept", () => {
  test("prints no '✓ recorded' line for rows a rollback discarded", async () => {
    // `sql.begin` made the progress lines lie: 68 checkmarks, then a rollback,
    // then zero rows — in the same file whose thesis is an honest one-line
    // answer in a container log.
    await provisionDatabase(SCRATCH_URL);
    const versions = (await readdir(new URL("./migrations/", import.meta.url)))
      .filter((f) => /^\d{3}-/.test(f) && !f.includes(".test."))
      .map((f) => f.slice(0, 3))
      .sort();
    await withScratch(async (sql) => {
      await sql`DELETE FROM schema_migrations`;
      await sql.unsafe(
        `ALTER TABLE schema_migrations ADD CONSTRAINT refuse_last CHECK (version <> '${versions.at(-1)}')`,
      );
    });

    const proc = Bun.spawn(["bun", "db/migrate.ts", "--baseline"], {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: SCRATCH_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;

    const [after] = await withScratch(
      (sql) => sql`SELECT count(*)::int AS n FROM schema_migrations`,
    );
    expect(after?.n).toBe(0);
    expect(stdout).not.toContain("recorded");
  });

  test("but DOES print one per row when the transaction commits", async () => {
    // The other half, and it is not decoration: without it, deleting the
    // emit-after-commit loop outright leaves the suite green — the rollback
    // case above is satisfied by a runner that never reports anything at all.
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) => sql`DELETE FROM schema_migrations`);

    const proc = Bun.spawn(["bun", "db/migrate.ts", "--baseline"], {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: SCRATCH_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;

    const [after] = await withScratch(
      (sql) => sql`SELECT count(*)::int AS n FROM schema_migrations`,
    );
    expect(after?.n).toBeGreaterThan(0);
    expect(stdout.match(/\(recorded\)/g)?.length).toBe(after?.n);
  });
});

describe("the entrypoint's OWN check, on the state that used to be fatal", () => {
  /** The stump a `psql -f db/init.sql` leaves: the real file, cut at its second
   *  CREATE TABLE, so `users` exists and nothing else does. */
  async function seedStump() {
    const initSql = await Bun.file(new URL("./init.sql", import.meta.url)).text();
    const second = initSql.indexOf("CREATE TABLE", initSql.indexOf("CREATE TABLE") + 1);
    await withScratch((sql) => sql.unsafe(initSql.slice(0, second)));
  }

  async function runRequireProvisioned(): Promise<{ code: number; stdout: string; stderr: string }> {
    const proc = Bun.spawn(["bun", "db/require-provisioned.ts"], {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: SCRATCH_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code: await proc.exited, stdout, stderr };
  }

  test("does NOT prescribe --baseline for a half-applied schema", async () => {
    // THE finding. `db/require-provisioned.ts` is what the container entrypoint
    // runs and what PRINTS the remedies, and it kept its own `users`-only
    // predicate after the applier's was fixed. Measured before this change:
    //   require-provisioned → "HAS the schema (`users` exists) … --baseline"
    //   migrate --baseline  → "Done. All migrations marked as applied."
    //   require-provisioned → rc=0, and the pod boots on a ONE-table schema
    //     with every migration recorded, so nothing can repair it.
    // The applier refusing is not enough: nothing routes an operator to the
    // applier in that state. The check itself has to refuse.
    await seedStump();
    const { code, stderr } = await runRequireProvisioned();
    expect(code).toBe(1);
    expect(stderr).toContain("Do NOT baseline");
    expect(stderr).toContain("INCOMPLETE");
  });

  test("a schema one migration behind a newer image passes, and the migrator then creates the table", async () => {
    // The entrypoint runs this check BEFORE db/migrate.ts, so a production
    // database at 092 meeting an image that ships 093-095 lacks 093's table.
    // That used to be a refusal, and on nais a hand-run Naisjob (melosys-muninn's
    // nais/migrate-job.yaml). Every missing table comes from a pending
    // migration and the ledger has rows, so the check lets the migrator run.
    // 093-095 replay cleanly onto the current schema (IF NOT EXISTS, DROP
    // CONSTRAINT IF EXISTS), so deleting their rows is a faithful "behind".
    // 096, 099 and 102 to 105 create tables: "behind" them means those tables are gone
    // too (a table whose migration is unrecorded is a refusal of its own).
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) =>
      sql.unsafe(`DROP TABLE wiki_proposal_group_leases; DROP TABLE wiki_quiz_verdicts; DROP TABLE done_alerts; DROP TABLE held_alerts; DROP TABLE answer_source_checks; DROP TABLE summary_points; DROP TABLE summary_compares; DROP TABLE summary_saved_times; DROP TABLE summary_compare_tries; DELETE FROM schema_migrations WHERE version >= '093'`),
    );
    const { code, stdout } = await runRequireProvisioned();
    expect(code).toBe(0);
    expect(stdout).toContain("wiki_proposal_group_leases (093-wiki-proposal-group-leases.sql)");

    const migrate = Bun.spawn(["bun", "db/migrate.ts"], {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: SCRATCH_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await migrate.exited).toBe(0);
    const after = await runRequireProvisioned();
    expect(after.code).toBe(0);
    expect(after.stdout).not.toContain("behind");
  });

  test("behind AND missing a table a recorded migration created: refused, both tables explained", async () => {
    // The pass is all-or-nothing. wiki_stale_verdicts comes from 085, which is
    // recorded, so the migrator will not create it again: a release bug or a
    // table dropped by hand, and never a reason to drop the schema.
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) =>
      sql.unsafe(
        `DROP TABLE wiki_proposal_group_leases; DROP TABLE wiki_quiz_verdicts; DROP TABLE done_alerts; DROP TABLE held_alerts; DROP TABLE answer_source_checks; DROP TABLE summary_points; DROP TABLE summary_compares; DROP TABLE summary_saved_times; DROP TABLE summary_compare_tries; DROP TABLE wiki_stale_verdicts; DELETE FROM schema_migrations WHERE version >= '093'`,
      ),
    );
    const { code, stderr } = await runRequireProvisioned();
    expect(code).toBe(1);
    expect(stderr).toContain("wiki_stale_verdicts: created by 085-wiki-stale-verdicts.sql, recorded as applied");
    expect(stderr).toContain("wiki_proposal_group_leases: created by 093-wiki-proposal-group-leases.sql, not yet applied");
    expect(stderr).toContain("Repair it by hand");
    expect(stderr).not.toContain("DROP SCHEMA");
  });
  test("a missing table with an EMPTY ledger is not behind: refused", async () => {
    // An empty ledger makes every migration pending, so every missing table
    // has a "creator" — and the migrator would replay 001 onwards onto
    // init.sql's tables. Rows in the ledger are what make "behind" true.
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) => sql.unsafe(`DROP TABLE wiki_answers; DELETE FROM schema_migrations`));
    const { code } = await runRequireProvisioned();
    expect(code).toBe(1);
  });

  test("a stump with no ledger is not told to migrate, and the drop says it destroys data", async () => {
    await seedStump();
    const { stderr } = await runRequireProvisioned();
    expect(stderr).not.toContain("Run the migrations");
    expect(stderr).toContain("DROP SCHEMA");
    expect(stderr).toContain("DESTROYS EVERY ROW");
  });

  test("and running the command it DOES print leaves the database repairable", async () => {
    // The whole chain, end to end: the fatal version's own instruction, run.
    await seedStump();
    await runRequireProvisioned();

    const baseline = Bun.spawn(["bun", "db/migrate.ts", "--baseline"], {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: SCRATCH_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    await baseline.exited;

    // Even if somebody baselines it anyway, the check must still refuse — the
    // stump is not a bootable database, and `recorded > 0` must not be what
    // decides that.
    const after = await runRequireProvisioned();
    expect(after.code).toBe(1);
  });

  test("still passes a complete, baselined database", async () => {
    await provisionDatabase(SCRATCH_URL);
    const { code } = await runRequireProvisioned();
    expect(code).toBe(0);
  });

  test("still refuses a complete database that was never baselined, WITH the baseline remedy", async () => {
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) => sql`DELETE FROM schema_migrations`);
    const { code, stderr } = await runRequireProvisioned();
    expect(code).toBe(1);
    expect(stderr).toContain("--baseline");
    expect(stderr).not.toContain("Do NOT baseline");
  });
});

describe("the boot gate's behind pass, and what it says when it refuses", () => {
  async function runGate(url = SCRATCH_URL): Promise<{ code: number; stdout: string; stderr: string; ms: number }> {
    const started = Date.now();
    const proc = Bun.spawn(["bun", "db/require-provisioned.ts"], {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: url },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code: await proc.exited, stdout, stderr, ms: Date.now() - started };
  }

  test("a ledger that lags its schema is not behind: a pending migration would re-run onto a table it made", async () => {
    // Rows 082 onwards deleted, so 082-085 read as pending although their
    // tables exist; one table dropped, so the schema is incomplete. Every
    // missing table has a pending creator, and the migrator would still replay
    // 082-085 and die at 086.
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) =>
      sql.unsafe(`DELETE FROM schema_migrations WHERE version >= '082'; DROP TABLE wiki_discuss_turns`),
    );
    const { code, stderr } = await runGate();
    expect(code).toBe(1);
    expect(stderr).toContain("unrecorded migrations create tables that exist");
    expect(stderr).toContain("Do NOT run `bun db/migrate.ts`");
    expect(stderr).not.toContain("DROP SCHEMA");
  });

  test("an empty ledger with a missing table is not told to run the migrator", async () => {
    // The migrator would replay 001 onwards onto init.sql's tables, so the
    // remedy must not lead there.
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) => sql.unsafe(`DROP TABLE wiki_answers; DELETE FROM schema_migrations`));
    const { code, stderr } = await runGate();
    expect(code).toBe(1);
    expect(stderr).not.toContain("Run the migrations");
    expect(stderr).not.toContain("may be behind a newer image");
    expect(stderr).toContain("`schema_migrations` has no rows");
    expect(stderr).toContain("Do NOT run `bun db/migrate.ts`");
    expect(stderr).not.toContain("DROP SCHEMA");
  });

  test("a missing table no migration will create gets no behind-the-image remedy", async () => {
    // What the entrypoint's second run meets when a migration ran but did not
    // create its table: nothing is pending, so "behind" is not a cause.
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) => sql.unsafe(`DROP TABLE wiki_answers`));
    const { code, stderr } = await runGate();
    expect(code).toBe(1);
    expect(stderr).not.toContain("may be behind a newer image");
    expect(stderr).not.toContain("Nothing has been written");
    expect(stderr).toContain("wiki_answers: created by 082-wiki-answers.sql, recorded as applied");
    expect(stderr).toContain("Repair it by hand");
    expect(stderr).not.toContain("DROP SCHEMA");
  });

  test("a gap in the ledger is not behind: the migrator would re-run the migrations in the gap", async () => {
    // 086-088 unrecorded, 089 onwards recorded, and the two tables 088 creates
    // dropped: every missing table has a pending creator, no pending migration
    // creates a present table, and 086's ALTER would still fail on replay.
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) =>
      sql.unsafe(
        `DELETE FROM schema_migrations WHERE version IN ('086','087','088');
         DROP TABLE youtube_discover_hits; DROP TABLE youtube_discover_runs`,
      ),
    );
    const { code, stderr } = await runGate();
    expect(code).toBe(1);
    expect(stderr).toContain("unrecorded migrations below the highest recorded one: 086, 087, 088");
    expect(stderr).toContain("applied by hand and");
    expect(stderr).toContain("Do NOT run `bun db/migrate.ts`");
    expect(stderr).not.toContain("DROP SCHEMA");
  });

  test("a missing table only init.sql creates, with the ledger intact: repair by hand, never the drop", async () => {
    // A ledger with rows means init.sql completed (schema_migrations is its
    // last table), so this is a release or a hand-drop, not a half-applied file.
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) => sql.unsafe(`DROP TABLE haiku_usage`));
    const { code, stderr } = await runGate();
    expect(code).toBe(1);
    expect(stderr).toContain("haiku_usage: created only by db/init.sql, by no migration");
    expect(stderr).toContain("Repair it by hand");
    expect(stderr).not.toContain("DROP SCHEMA");
    expect(stderr).not.toContain("died mid-file");
  });

  test("a mix of causes lists every missing table, and claims nothing is intact", async () => {
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) => sql.unsafe(`DROP TABLE haiku_usage; DROP TABLE wiki_answers`));
    const { code, stderr } = await runGate();
    expect(code).toBe(1);
    expect(stderr).toContain("haiku_usage: created only by db/init.sql");
    expect(stderr).toContain("wiki_answers: created by 082-wiki-answers.sql, recorded as applied");
    expect(stderr).not.toContain("intact");
    expect(stderr).not.toContain("DROP SCHEMA");
  });

  test("only the ledger missing on an otherwise complete schema: no drop", async () => {
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) => sql.unsafe(`DROP TABLE schema_migrations`));
    const { code, stderr } = await runGate();
    expect(code).toBe(1);
    expect(stderr).toContain("Only `schema_migrations` is missing");
    expect(stderr).not.toContain("DROP SCHEMA");
  });

  test("a ledger the role has no privilege on at all reads as missing, and gets no drop", async () => {
    const ROLE = "muninn_gate_test_invisible_ledger";
    await withAdmin(async (sql) => {
      await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
      await sql.unsafe(`CREATE ROLE ${ROLE} LOGIN PASSWORD 'gate-test-only' NOSUPERUSER`);
    });
    try {
      await provisionDatabase(SCRATCH_URL);
      await withScratch((sql) =>
        sql.unsafe(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${ROLE}; REVOKE ALL ON schema_migrations FROM ${ROLE};`),
      );
      const url = SCRATCH_URL.replace("//muninn:muninn@", `//${ROLE}:gate-test-only@`);
      const { code, stderr } = await runGate(url);
      expect(code).toBe(1);
      expect(stderr).toContain("no privilege on it");
      expect(stderr).not.toContain("DROP SCHEMA");
      const dry = await provisionDatabase(url, { dryRun: true });
      expect(dry.notes.join("\n")).not.toContain("DROP SCHEMA");
    } finally {
      await withAdmin(async (sql) => {
        await sql.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
        await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
      });
    }
  });

  test("a role without CONNECT is answered at once, not retried", async () => {
    const ROLE = "muninn_gate_test_noconnect";
    await withAdmin(async (sql) => {
      await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
      await sql.unsafe(`CREATE ROLE ${ROLE} LOGIN PASSWORD 'gate-test-only' NOSUPERUSER`);
      await sql.unsafe(`REVOKE CONNECT ON DATABASE ${SCRATCH_DB} FROM PUBLIC`);
    });
    try {
      const { code, ms, stderr } = await runGate(SCRATCH_URL.replace("//muninn:muninn@", `//${ROLE}:gate-test-only@`));
      expect(code).toBe(2);
      expect(ms).toBeLessThan(15_000);
      expect(stderr).toContain("permission denied for database");
    } finally {
      await withAdmin(async (sql) => {
        await sql.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
        await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
      });
    }
  });
  test("a ledger the database cannot query is reported at once with its error, not retried", async () => {
    await provisionDatabase(SCRATCH_URL);
    await withScratch((sql) =>
      sql.unsafe(`DROP TABLE wiki_answers; ALTER TABLE schema_migrations RENAME COLUMN version TO v`),
    );
    const { code, ms, stderr } = await runGate();
    expect(code).toBe(2);
    expect(ms).toBeLessThan(15_000);
    expect(stderr).toContain("Cannot read schema_migrations");
    expect(stderr).not.toContain("Could not reach");
  });

  test("the applier names an unreadable ledger too, instead of the schema drop", async () => {
    const ROLE = "muninn_gate_test_noledger_provision";
    await withAdmin(async (sql) => {
      await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
      await sql.unsafe(`CREATE ROLE ${ROLE} LOGIN PASSWORD 'gate-test-only' NOSUPERUSER`);
    });
    try {
      await provisionDatabase(SCRATCH_URL);
      await withScratch((sql) =>
        sql.unsafe(
          `DROP TABLE wiki_answers;
           GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${ROLE};
           REVOKE SELECT ON schema_migrations FROM ${ROLE};
           GRANT INSERT ON schema_migrations TO ${ROLE};`,
        ),
      );
      const result = await provisionDatabase(SCRATCH_URL.replace("//muninn:muninn@", `//${ROLE}:gate-test-only@`), {
        dryRun: true,
      });
      const text = result.notes.join("\n");
      expect(text).toContain("could not be read");
      expect(text).toContain("permission denied for table schema_migrations");
      expect(text).not.toContain("DROP SCHEMA");
    } finally {
      await withAdmin(async (sql) => {
        await sql.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
        await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
      });
    }
  });

  test("a complete schema whose ledger the role cannot read is named at once too", async () => {
    const ROLE = "muninn_gate_test_noledger_complete";
    await withAdmin(async (sql) => {
      await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
      await sql.unsafe(`CREATE ROLE ${ROLE} LOGIN PASSWORD 'gate-test-only' NOSUPERUSER`);
    });
    try {
      await provisionDatabase(SCRATCH_URL);
      await withScratch((sql) =>
        sql.unsafe(
          `GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${ROLE};
           REVOKE SELECT ON schema_migrations FROM ${ROLE};
           GRANT INSERT ON schema_migrations TO ${ROLE};`,
        ),
      );
      const { code, ms, stderr } = await runGate(SCRATCH_URL.replace("//muninn:muninn@", `//${ROLE}:gate-test-only@`));
      expect(code).toBe(2);
      expect(ms).toBeLessThan(15_000);
      expect(stderr).toContain("permission denied for table schema_migrations");
    } finally {
      await withAdmin(async (sql) => {
        await sql.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
        await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
      });
    }
  });

  test("a ledger the role cannot read is named as the cause at once, not retried as unreachable", async () => {
    const ROLE = "muninn_gate_test_noledger";
    await withAdmin(async (sql) => {
      await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
      await sql.unsafe(`CREATE ROLE ${ROLE} LOGIN PASSWORD 'gate-test-only' NOSUPERUSER`);
    });
    try {
      await provisionDatabase(SCRATCH_URL);
      await withScratch((sql) =>
        sql.unsafe(
          `DROP TABLE wiki_answers; DELETE FROM schema_migrations WHERE version = '082';
           GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${ROLE};
           REVOKE SELECT ON schema_migrations FROM ${ROLE};
           GRANT INSERT ON schema_migrations TO ${ROLE};`,
        ),
      );
      const { code, ms, stderr } = await runGate(SCRATCH_URL.replace("//muninn:muninn@", `//${ROLE}:gate-test-only@`));
      // It could not ASK, so 2, at once, with the Postgres message: a missing
      // GRANT is not a half-applied schema, and must not be answered with one's
      // remedy (the schema drop).
      expect(code).toBe(2);
      expect(ms).toBeLessThan(15_000);
      expect(stderr).toContain("permission denied for table schema_migrations");
      expect(stderr).not.toContain("DROP SCHEMA");
    } finally {
      await withAdmin(async (sql) => {
        await sql.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH_DB} WITH (FORCE)`);
        await sql.unsafe(`DROP ROLE IF EXISTS ${ROLE}`);
      });
    }
  });
});

describe("the remedy forks with the state", () => {
  test("someone else's database is not diagnosed as our own half-applied one", async () => {
    await withScratch((sql) => sql.unsafe(`CREATE TABLE customers (id int); CREATE TABLE orders (id int)`));
    const result = await provisionDatabase(SCRATCH_URL, { dryRun: true });
    expect(result.status).toBe("not-empty");
    const text = result.notes.join("\n");
    // Nothing here ever came from init.sql, so "a psql that died mid-file" is a
    // false diagnosis — and it used to arrive attached to an instruction to
    // drop somebody else's schema.
    expect(text).not.toContain("died mid-file");
    expect(text).not.toContain("DROP SCHEMA");
    expect(text).toContain("not the database");
  });

  test("a lone ledger WITH rows gets the one-line remedy too", async () => {
    // `bun run db:migrate:baseline` against an empty database — a documented
    // command, and the one require-provisioned.ts prescribes — succeeds and
    // leaves the ledger holding every version. An earlier version required the
    // table to be EMPTY, so the likelier of the two states got the schema drop.
    await withScratch(
      (sql) => sql.unsafe(
        `CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, name TEXT NOT NULL);
         INSERT INTO schema_migrations VALUES ('001','x'), ('002','y')`,
      ),
    );
    const result = await provisionDatabase(SCRATCH_URL, { dryRun: true });
    expect(result.status).toBe("not-empty");
    expect(result.notes.join("\n")).toContain("DROP TABLE schema_migrations");
    expect(result.notes.join("\n")).not.toContain("DROP SCHEMA");
  });
});

describe("the CLI prints the Postgres diagnosis, not just its message", () => {
  test("a baseline failure names the code, and the line survives to stderr", async () => {
    // `describePgError` had no test at all: replacing its whole body with
    // `String(err)` — exactly the behaviour it was written to replace — left the
    // suite green. This drives the CLI's ProvisionBaselineError branch, which
    // nothing did.
    const holder = postgres(SCRATCH_URL, { max: 1, onnotice: () => {} });
    try {
      await holder`SELECT pg_advisory_lock(${0x6d756e6e})`;
      const impatient = `${SCRATCH_URL}?options=${encodeURIComponent("-c lock_timeout=1000")}`;
      const { code, stderr } = await runCli(["--yes"], { DATABASE_URL: impatient });
      expect(code).toBe(1);
      expect(stderr).toContain("The schema IS present");
      // The Postgres SQLSTATE. `String(err)` on a PostgresError drops it, along
      // with `detail` and `hint` — which for a baseline failure is most of the
      // diagnosis an operator has to work from.
      expect(stderr).toContain("code 55P03");
    } finally {
      await holder.end();
    }
  });
});

describe("the boot gate diagnoses a FILE problem as a file problem", () => {
  afterAll(async () => {
    // The staging tree is rebuilt at the start of the case, but nothing removed
    // it afterwards — 384 KB and a symlink into node_modules, left in tmpdir on
    // every run, forever.
    await Bun.$`rm -rf ${SCRATCH_DIR}`.quiet().nothrow();
  });

  test("a missing db/init.sql answers at once, not after the connect budget", async () => {
    // Read inside the connect-retry loop, an ENOENT was caught by the catch that
    // treats every non-fatal error as "not up yet" — so a crash-looping pod
    // burned 30s per restart and then reported
    // `Could not reach the database within 30s: ENOENT … db/init.sql`.
    // A file problem wearing a connectivity diagnosis, on the boot gate.
    const stage = `${SCRATCH_DIR}/no-init`;
    await Bun.$`rm -rf ${stage}`.quiet();
    await Bun.$`mkdir -p ${stage}/db`.quiet();
    for (const f of ["require-provisioned.ts", "database-url.ts", "postgres-connection.ts", "schema-state.ts", "provision.ts", "migrate.ts"]) {
      await Bun.$`cp ${REPO_ROOT}/db/${f} ${stage}/db/${f}`.quiet();
    }
    await Bun.$`cp -R ${REPO_ROOT}/db/migrations ${stage}/db/migrations`.quiet();
    await Bun.$`ln -sfn ${REPO_ROOT}/node_modules ${stage}/node_modules`.quiet();

    const started = Date.now();
    const proc = Bun.spawn(["bun", "db/require-provisioned.ts"], {
      cwd: stage,
      env: { ...process.env, DATABASE_URL: SCRATCH_URL },
      stdout: "pipe",
      stderr: "pipe",
    });
    const stderr = await new Response(proc.stderr).text();
    const code = await proc.exited;

    expect(code).toBe(2);
    expect(stderr).toContain("db/init.sql");
    expect(stderr).not.toContain("Could not reach the database");
    // A backstop, not the assertion that carries the case. At 4s under bun's
    // default 5s per-test timeout the RED arrived as a harness timeout, so the
    // per-test timeout is raised to sit above the 30s budget being asserted
    // against — but what actually fails against the unfixed code is the
    // `not.toContain("Could not reach the database")` line above, which is the
    // better failure anyway: a readable diff rather than a stopwatch. Measured
    // on the fixed path: 19–22 ms.
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 45_000);
});
