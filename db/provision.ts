/**
 * "Provision this database" — apply `db/init.sql` and record the shipped
 * migrations, as the APP user, from the image the pod already runs.
 *
 * This is the step that had no runnable form. `db/require-provisioned.ts`
 * refuses an empty database and names `psql "<url>" -f db/init.sql`, then says
 * psql is not in the image — "run it from a machine that has it and can reach
 * this database". On a nais deployment there is no such machine: a post-
 * 2024-04-18 Cloud SQL instance is private-IP, and the app user's credentials
 * exist only inside the pod. So the one command our own refusal prints was
 * unrunnable exactly where it is printed, and the schema step stalled there.
 *
 * The image ships bun, `db/` and `postgres` — everything except psql. So the
 * applier is the missing piece, not the tooling:
 *
 *   kubectl debug deploy/<app> --copy-to=<app>-provision --container=<app> \
 *     --profile=general -- bun db/provision.ts --yes
 *
 * The copy inherits the Deployment's env, its secret mounts (the Cloud SQL
 * client certificate `openPostgres` translates for postgres.js) and its
 * sidecars, and this script reads nais's `DB_URL` itself — which matters
 * because `--copy-to … -- <command>` REPLACES the entrypoint that would
 * otherwise export `DATABASE_URL` from it (see ./database-url.ts).
 *
 * **What it deliberately does not do.** It never writes into a database that
 * already has a schema — and "has a schema" is the WHOLE table set, not one
 * table: see `db/schema-state.ts` for why a `users`-only predicate is the
 * unrepairable-pod path. `db/init.sql` is bare `CREATE TABLE` throughout, so
 * the honest answer to "this already has some of it" is an operator decision. And it
 * does not run pending migrations — `--baseline` records the shipped ones as
 * applied, which is the whole contract of a database built from the
 * consolidated schema; the container entrypoint runs anything newer on the
 * next start.
 *
 * **Why the whole file lands or none of it does.** `sql.unsafe(text)` with no
 * parameters selects postgres.js's SIMPLE protocol (`src/index.js`: `simple:
 * args.length === 0`), and Postgres wraps a multi-statement simple query in one
 * implicit transaction. `db/init.sql` contains no transaction control of its
 * own — its `BEGIN`s are plpgsql function bodies — so a failure anywhere rolls
 * the whole schema back rather than leaving a half-built one for the next
 * reader to diagnose. `provision.test.ts` asserts that against a real database
 * rather than trusting the paragraph.
 *
 * Exit codes, matching ./require-provisioned.ts: 0 done, 1 refused (a state an
 * operator must resolve), 2 could not use or reach the database.
 *
 * Usage:
 *   bun db/provision.ts --yes            # apply init.sql, then baseline
 *   bun db/provision.ts --dry-run        # report the state, change nothing
 *   bun run db:provision -- --yes
 *
 * `--yes` is required for the writing form, and the resolved host/database is
 * printed before it is asked for: Bun auto-loads `.env`, so a bare invocation in
 * a checkout resolves whatever that file names, with nothing typed and nothing
 * exported. An unrecognised flag is refused rather than ignored, so a typo'd
 * `--dryrun` cannot become a real run. `--dry-run` needs no `--yes`; against a
 * database it would refuse it exits 1, not 0.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { resolveCliDatabaseUrl, DATABASE_URL_ENV_NAMES } from "./database-url.ts";
import { openPostgres, parsePostgresUrl } from "./postgres-connection.ts";
import type { BehindEvidence, PendingMigrationCreator, SchemaState } from "./schema-state.ts";
import {
  classifySchemaState,
  LEDGER_TABLE,
  NO_BEHIND_EVIDENCE,
  pendingMigrationCreators,
  pendingMigrationTablesPresent,
  pendingVersionsBelowRecorded,
  appliedMigrationCreators,
  classifyIncomplete,
  plural,
  tablesDeclaredByInitSql,
} from "./schema-state.ts";
import { DatabaseUrlError, runMigrations } from "./migrate.ts";

/** Same budget and reason as ./require-provisioned.ts: under `kubectl debug
 *  --copy-to` the Cloud SQL proxy sidecar starts alongside this process, so a
 *  refused CONNECTION for the first seconds is normal. An ANSWER is never
 *  retried — it will not change.
 *
 *  One difference from that mirror, stated because the reader would otherwise
 *  assume equivalence: it rebuilds the client on every attempt, this retries
 *  `SELECT 1` on ONE client. postgres.js reconnects underneath, so the
 *  ECONNREFUSED case behaves identically (measured) — but a client wedged in an
 *  unrecoverable internal state is retried here rather than replaced. Accepted:
 *  the alternative moves `openPostgres`, whose throw is a DIFFERENT exit code,
 *  inside the retry loop. */
const CONNECT_BUDGET_MS = 30_000;
const RETRY_DELAY_MS = 1_000;

/** Postgres codes that will not resolve by waiting, shared with
 *  ./require-provisioned.ts: retrying a config mistake for the full budget buys
 *  30 seconds of silence in front of the message that names it. */
export const FATAL_PG_CODES: ReadonlySet<string> = new Set([
  "3D000", // invalid_catalog_name — no such database
  "28P01", // invalid_password
  "28000", // invalid_authorization_specification
  "42501", // insufficient_privilege — e.g. CONNECT revoked: a GRANT, not a schema state
]);

/** An error the database itself raised (it answered), as opposed to a socket
 *  or driver error. postgres.js names these `PostgresError`. */
export function isPostgresError(err: unknown): boolean {
  return err instanceof Error && err.name === "PostgresError";
}

/**
 * The role running this may not do something `db/init.sql` asks for. Its own
 * class because the CLI answers it with exit 1 (an operator resolves it) rather
 * than exit 2 (this URL is unusable), and because the remedy differs by
 * statement — which is why the underlying Postgres message is carried verbatim
 * instead of being replaced by a guess about which grant is missing.
 */
export class ProvisionPrivilegeError extends Error {
  constructor(readonly pgMessage: string) {
    super(pgMessage);
    this.name = "ProvisionPrivilegeError";
  }
}

/**
 * The database is neither empty nor provisioned — tables present, no `users`.
 * Its own class because it is a STATE an operator resolves, not a driver fault,
 * and because it has a likely cause worth naming: a `psql -f db/init.sql` that
 * died mid-file. psql without `-1` is not atomic, so the remedy this applier
 * replaces is itself the most common way to reach this state.
 */
export class ProvisionStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProvisionStateError";
  }
}

/**
 * `db/init.sql` applied and the baseline did not. Separated from every other
 * failure because the operator-facing fact is the opposite of what a bare stack
 * trace implies: the schema IS there, and one command finishes the job. Without
 * this, `console.error("Provisioning failed:", err)` prints a bun source
 * snippet for a database that is most of the way provisioned.
 */
export class ProvisionBaselineError extends Error {
  constructor(cause: unknown) {
    // The standard `cause`, not a field beside it. A `PostgresError` carries
    // `code`, `detail`, `hint` and `position`, and for a baseline failure that
    // IS the diagnosis — a wrapper that keeps only `String(err)` has traded a
    // stack trace for a sentence with no cause in it.
    super(
      "db/init.sql applied, but recording the shipped migrations did not. " +
        "The schema IS present — finish it with `bun db/migrate.ts --baseline`.",
      { cause },
    );
    this.name = "ProvisionBaselineError";
  }
}

/**
 * The refusal for a database that is neither empty nor complete — one summary
 * and one remedy per state.
 *
 * The remedy FORKS with the state, and that is the whole point: the generic
 * answer is `DROP SCHEMA public CASCADE`, which is a fine thing to say about a
 * half-applied muninn schema on a throwaway database and a terrible thing to
 * say about somebody else's tables or about one empty ledger. Exported so
 * `db/require-provisioned.ts` prints the SAME words the applier does.
 */
export function describeUnusableState(
  state: Exclude<SchemaState, { kind: "empty" | "complete" }>,
  evidence: BehindEvidence = NO_BEHIND_EVIDENCE,
  ledgerError?: string,
): {
  summary: string;
  remedy: string[];
} {
  const doNotBaseline = [
    "  Do NOT baseline it: `bun db/migrate.ts --baseline` would record every migration as",
    "  applied against a schema that does not have them, and nothing could repair it",
    "  afterwards.",
    "",
  ];

  if (state.kind === "lone-ledger") {
    return {
      summary:
        "This database contains only `schema_migrations` and none of the schema — which is " +
        "what `bun db/migrate.ts` against an EMPTY database leaves behind: it creates the " +
        "ledger table and then has nothing to migrate.",
      // Deliberately regardless of whether it carries ROWS. `--baseline` on an
      // empty database succeeds and leaves the ledger full, and that database
      // needs the same one line — an earlier version required the table to be
      // empty, so the likelier of the two states got the schema-drop remedy.
      remedy: [
        "  The safe remedy is one line:",
        "",
        "    DROP TABLE schema_migrations;",
        "",
        "  then run this script again.",
      ],
    };
  }

  if (state.kind === "foreign") {
    return {
      summary:
        `This database is not empty and carries no muninn schema at all: ` +
        `${plural(state.present.length, "unrelated table")} in \`public\` ` +
        `(${state.present.slice(0, 5).join(", ")}${state.present.length > 5 ? ", …" : ""}).`,
      // No `Do NOT baseline` line and no schema drop: nothing here was ever
      // init.sql, so neither the diagnosis nor the destructive remedy applies.
      // Saying "most likely a psql that died mid-file" about someone else's
      // database is a false diagnosis attached to `DROP SCHEMA public CASCADE`.
      // No caller-specific wording. This block is printed by BOTH
      // db/provision.ts (which echoes a `Database:` line) and
      // db/require-provisioned.ts (which does not, and never writes) — so a
      // sentence naming either one sends half its readers looking for output
      // that is not there.
      remedy: [
        "  Nothing here came from db/init.sql, so this is almost certainly not the database",
        "  you meant. Check the connection this process resolved against the one you intended.",
        "  Nothing has been written to it.",
      ],
    };
  }

  const summary =
    `This database has an INCOMPLETE muninn schema: ` +
    `${plural(state.present.length, "table")} of ${plural(state.missing.length + state.present.length, "table")} ` +
    `db/init.sql declares are present (${state.present.slice(0, 5).join(", ")}` +
    `${state.present.length > 5 ? ", …" : ""}), and ` +
    `${plural(state.missing.length, "table")} missing (${state.missing.slice(0, 5).join(", ")}` +
    `${state.missing.length > 5 ? ", …" : ""}).`;

  if (ledgerError !== undefined) {
    return {
      summary,
      remedy: [
        `  \`schema_migrations\` could not be read: ${ledgerError}`,
        "  Without it the cause of the missing tables cannot be told. Fix that first (for a",
        "  permission error, grant the role SELECT on schema_migrations), then run this again.",
        "",
        ...doNotBaseline,
      ],
    };
  }

  const named = (rows: readonly PendingMigrationCreator[]) => rows.map((p) => `    ${p.table} (${p.migration})`);
  const doNotMigrate = [
    "  Do NOT run `bun db/migrate.ts` either: it would re-run migrations this schema already",
    "  carries, and a migration that is not idempotent fails or changes data twice.",
  ];

  switch (classifyIncomplete(state, evidence)) {
    case "no-ledger":
      return {
        summary,
        remedy: [
          ...doNotBaseline,
          "  `schema_migrations` is missing too, and a database that is merely behind a newer",
          "  image always has it — so the migrator is not the fix here.",
          "",
          ...lastResortDrop(),
        ],
      };
    case "empty-ledger":
      return {
        summary,
        remedy: [
          ...doNotBaseline,
          "  `schema_migrations` is empty, so nothing records which migrations this schema carries.",
          ...doNotMigrate,
          "  Restore `schema_migrations` from a backup, or provision a fresh database.",
        ],
      };
    case "ledger-lags":
      return {
        summary,
        remedy: [
          "  `schema_migrations` records fewer migrations than this schema carries:",
          ...(evidence.pendingBelowRecorded.length > 0
            ? [`    unrecorded below the highest recorded version: ${evidence.pendingBelowRecorded.join(", ")}`]
            : []),
          ...(evidence.pendingCreatesPresent.length > 0
            ? [`    unrecorded migrations create tables that exist: ${evidence.pendingCreatesPresent.join(", ")}`]
            : []),
          ...doNotMigrate,
          "  Compare each unrecorded migration with the schema, and record the ones it carries:",
          "    INSERT INTO schema_migrations (version, name) VALUES ('<NNN>', '<name>');",
          "",
          ...doNotBaseline,
        ],
      };
    case "applied-but-missing":
      return {
        summary,
        remedy: [
          "  These tables are missing although the migration that creates each is recorded as applied:",
          ...named(evidence.appliedCreatesMissing),
          "  That migration did not create the table, or the table was dropped by hand. An applied",
          "  migration never runs again, editing it included: add a NEW migration that creates the",
          "  table (`CREATE TABLE IF NOT EXISTS …`), or restore it from a backup.",
          "  Do NOT drop the schema: the rest of it is intact.",
          "",
          ...doNotBaseline,
        ],
      };
    case "behind":
      // The boot gate passes this state; db/provision.ts, which only writes into
      // an empty database, reaches it.
      return {
        summary,
        remedy: [
          "  The schema is behind this image: every missing table is created by a migration",
          "  this database has not applied:",
          ...named(evidence.pending),
          "  Run the migrations:",
          "",
          "    bun db/migrate.ts",
          "",
          "  The container's entrypoint does this by itself on its next start.",
        ],
      };
    case "half-applied":
      return {
        summary,
        remedy: [
          ...doNotBaseline,
          ...(evidence.pending.length > 0
            ? [
                "  Unapplied migrations create some of the missing tables, but not all of them:",
                ...named(evidence.pending),
                "",
              ]
            : []),
          "  The other missing tables come only from db/init.sql, which no migration recreates.",
          ...lastResortDrop(),
        ],
      };
  }
}

/** The schema drop, said as what it is. */
function lastResortDrop(): string[] {
  return [
    "  Most likely a `psql -f db/init.sql` that died mid-file — psql without `-1` is not atomic.",
    "  On a throwaway database, drop it and provision again:",
    "  `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` — this DESTROYS EVERY ROW in the",
    "  database, so never run it on one that holds data. Or provision a fresh database.",
  ];
}

/** The shipped migrations, read once: every version `db/migrate.ts` would
 *  apply, and the `.sql` files' text. Read before any connection, so a file
 *  problem is reported as one. */
export interface ShippedMigrations {
  versions: string[];
  sqlFiles: { version: string; filename: string; sql: string }[];
}

export async function readShippedMigrations(
  migrationsDir = join(import.meta.dir, "migrations"),
): Promise<ShippedMigrations> {
  const versions: string[] = [];
  const sqlFiles: ShippedMigrations["sqlFiles"] = [];
  // The same filter as db/migrate.ts's discoverMigrations.
  for (const filename of (await readdir(migrationsDir)).sort()) {
    if (!/^\d{3}-/.test(filename) || filename.includes(".test.") || !/\.(sql|ts)$/.test(filename)) continue;
    const version = filename.slice(0, 3);
    versions.push(version);
    if (filename.endsWith(".sql")) {
      sqlFiles.push({ version, filename, sql: await Bun.file(join(migrationsDir, filename)).text() });
    }
  }
  return { versions, sqlFiles };
}

/**
 * What the ledger says about an `incomplete` database, for `classifyIncomplete`.
 * Only with the ledger present and holding rows: without rows every migration
 * reads as unapplied, which says nothing. The ledger query is not caught: the
 * caller reports an error the database raised with Postgres's own message.
 */
export async function readBehindEvidence(
  sql: ReturnType<typeof openPostgres>["sql"],
  state: SchemaState,
  shipped: ShippedMigrations,
): Promise<BehindEvidence> {
  if (state.kind !== "incomplete" || !state.present.includes(LEDGER_TABLE)) return NO_BEHIND_EVIDENCE;
  const applied = new Set((await sql`SELECT version FROM schema_migrations`).map((r) => String(r.version)));
  if (applied.size === 0) return NO_BEHIND_EVIDENCE;
  return {
    pending: pendingMigrationCreators(state.missing, shipped.sqlFiles, applied),
    recorded: applied.size,
    pendingCreatesPresent: pendingMigrationTablesPresent(state.present, shipped.sqlFiles, applied),
    pendingBelowRecorded: pendingVersionsBelowRecorded(shipped.versions, applied),
    appliedCreatesMissing: appliedMigrationCreators(state.missing, shipped.sqlFiles, applied),
  };
}

/** The "could not reach it" message. A function so the elapsed number can be
 *  asserted without a 41-second test. */
export function unreachableMessage(elapsedMs: number, detail: string): string {
  return `Could not reach the database after ${Math.round(elapsedMs / 1000)}s: ${detail}`;
}

/** A Postgres error, said in full. `String(err)` on a `PostgresError` prints
 *  only the message, dropping `code`, `detail` and `hint` — which for a
 *  provisioning failure is most of the diagnosis. */
export function describePgError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const e = err as Error & { code?: string; detail?: string; hint?: string };
  const parts = [e.message];
  if (e.code) parts.push(`(code ${e.code})`);
  if (e.detail) parts.push(`detail: ${e.detail}`);
  if (e.hint) parts.push(`hint: ${e.hint}`);
  return parts.join(" ");
}

export type ProvisionStatus =
  /** init.sql applied and the shipped migrations recorded. */
  | "provisioned"
  /** `users` was already there. Nothing was written. */
  | "already-provisioned"
  /** --dry-run against a database that would be provisioned. */
  | "would-provision"
  /** --dry-run against a database that is neither empty nor provisioned. A dry
   *  run REPORTS this rather than throwing, because its whole contract is to
   *  say what would happen without failing; the real run throws
   *  `ProvisionStateError` for the same state. */
  | "not-empty";

export interface ProvisionResult {
  status: ProvisionStatus;
  /** Operator-facing lines the CLI prints. Returned rather than logged so a
   *  test can assert on the decision instead of on stdout. */
  notes: string[];
}

/** Wait for the database to ANSWER, distinguishing "not up yet" from "will
 *  never work". Returns nothing; throws on a fatal code or a spent budget. */
async function awaitAnswer(sql: ReturnType<typeof openPostgres>["sql"]): Promise<void> {
  const start = Date.now();
  const deadline = start + CONNECT_BUDGET_MS;
  for (;;) {
    try {
      await sql`SELECT 1`;
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = (err as { code?: string } | null)?.code;
      if (code && FATAL_PG_CODES.has(code)) {
        throw new DatabaseUrlError(`Cannot use this database (${code}): ${message}`);
      }
      if (Date.now() >= deadline) {
        // Elapsed, not the budget. The deadline is only checked AFTER an
        // attempt returns and postgres.js adds its own connect handling on top,
        // so a 30s budget was measured taking 41s — a message naming "30s" for
        // a 41s wait sends an operator looking for a second timeout that does
        // not exist. (./require-provisioned.ts still names the budget; that is
        // the same overstatement, not a difference in behaviour.)
        throw new DatabaseUrlError(unreachableMessage(Date.now() - start, message));
      }
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
  }
}

export async function provisionDatabase(
  databaseUrl: string,
  opts?: { dryRun?: boolean },
): Promise<ProvisionResult> {
  const notes: string[] = [];

  let sql: ReturnType<typeof openPostgres>["sql"];
  let tlsNotes: string[];
  try {
    ({ sql, notes: tlsNotes } = openPostgres(databaseUrl, { max: 1, onnotice: () => {} }));
  } catch (err) {
    throw new DatabaseUrlError(
      `Cannot use this database URL: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  for (const note of tlsNotes) notes.push(`TLS: ${note}`);

  try {
    await awaitAnswer(sql);

    // `to_regclass` answers NULL for an absent relation instead of throwing, so
    // "no such table" is a VALUE here rather than an error indistinguishable
    // from a connection fault — the same reason ./require-provisioned.ts uses
    // it, and `users` is the same canonical predicate: init.sql owns it, no
    // migration creates it, and unlike `schema_migrations` nothing else creates
    // it as a side effect.
    // ── The state space ──────────────────────────────────────────────────
    //
    // Classified by ONE shared predicate (`db/schema-state.ts`), which is the
    // point: this module and `db/require-provisioned.ts` each had their own,
    // and the weaker one — the one the container entrypoint runs and prints
    // remedies from — was the unrepairable-pod path. See that module's header.
    const initSql = await Bun.file(join(import.meta.dir, "init.sql")).text();
    const declared = tablesDeclaredByInitSql(initSql);

    const presentRows = await sql`
      SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name
    `;
    const present = new Set(presentRows.map((r) => String(r.table_name)));
    const state = classifySchemaState(declared, present);

    if (state.kind === "complete") {
      notes.push(
        `This database already carries all ${plural(declared.length, "table")} db/init.sql declares. Nothing was written.`,
      );
      // The baseline remedy ONLY here, and only when it is true. This is the
      // genuine never-baselined state: init.sql creates the ledger empty, so a
      // COMPLETE schema with nothing recorded is exactly what it leaves. At any
      // other state it is the wrong instruction wearing a diagnosis's clothes —
      // and at an incomplete one it is the instruction that makes the database
      // unrepairable.
      const recorded = Number(
        (await sql`SELECT count(*)::int AS n FROM schema_migrations`)[0]?.n ?? 0,
      );
      if (recorded === 0) {
        notes.push(
          "The schema is complete but `schema_migrations` records nothing. The missing step is",
          "  bun db/migrate.ts --baseline",
        );
      }
      return { status: "already-provisioned", notes };
    }

    if (state.kind !== "empty") {
      let evidence = NO_BEHIND_EVIDENCE;
      let ledgerError: string | undefined;
      try {
        evidence = await readBehindEvidence(sql, state, await readShippedMigrations());
      } catch (err) {
        ledgerError = describePgError(err);
      }
      const { summary, remedy } = describeUnusableState(state, evidence, ledgerError);
      if (opts?.dryRun) {
        notes.push(summary, ...remedy.map((l) => l.trim()).filter(Boolean));
        notes.push("Dry run: would refuse. Nothing here can be provisioned as-is.");
        return { status: "not-empty", notes };
      }
      throw new ProvisionStateError([summary, "", ...remedy].join("\n"));
    }

    // Empty. Probed rather than required: `db/init.sql` opens with
    // `CREATE EXTENSION IF NOT EXISTS vector`, which the app user on a managed
    // instance may not run — but `IF NOT EXISTS` short-circuits BEFORE the
    // privilege check, so once an elevated role has created it the app user
    // applies the whole file. Refusing here would break the case where the role
    // CAN create it (a local superuser, docker-compose), so this is a note and
    // the 42501 handler below does the diagnosing.
    const [ext] = await sql`
      SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS has_vector
    `;
    if (!ext?.has_vector) {
      notes.push(
        "Note: the `vector` extension does not exist yet. init.sql will try to create it,",
        "which needs an elevated role on a managed instance (`CREATE EXTENSION vector`).",
      );
    }

    if (opts?.dryRun) {
      notes.push("Dry run: would apply db/init.sql, then record the shipped migrations.");
      return { status: "would-provision", notes };
    }

    try {
      await sql.unsafe(initSql);
    } catch (err) {
      // 42501 is insufficient_privilege, and it has more than one cause here:
      // `CREATE EXTENSION vector` for a role that may not, and — on Postgres 15
      // and later, where CREATE on schema `public` is no longer granted to
      // PUBLIC — `CREATE TABLE` for a role that does not own the database. The
      // remedies differ, so the underlying message is carried through rather
      // than replaced by whichever guess is written here.
      const code = (err as { code?: string } | null)?.code;
      if (code === "42501") {
        throw new ProvisionPrivilegeError(err instanceof Error ? err.message : String(err));
      }
      // 42P07 is duplicate_table. The pre-flight above catches the ordinary
      // partial-schema case; this catches the race — something created a table
      // between the probe and the apply — and gives it the same named answer
      // rather than a driver stack.
      if (code === "42P07") {
        throw new ProvisionStateError(
          `${err instanceof Error ? err.message : String(err)}\n` +
            "  This database gained a table between the emptiness check and the apply.\n" +
            "  Nothing was written — the whole file is one implicit transaction.",
        );
      }
      throw err;
    }
    notes.push("Applied db/init.sql.");
  } finally {
    await sql.end().catch(() => {});
  }

  // Its own connection, deliberately: `runMigrations` opens, uses and ends one
  // of its own, and it takes the session-level advisory lock that serialises
  // two rollouts. Handing it a connection this function still owned would give
  // it a lock lifetime it does not control.
  try {
    await runMigrations(databaseUrl, { baseline: true, quiet: true });
  } catch (err) {
    // The schema landed. Saying so is the whole point: the naked rethrow
    // printed a bun source snippet under "Provisioning failed:", which reads as
    // "nothing happened" for a database that is most of the way there.
    throw new ProvisionBaselineError(err);
  }
  notes.push("Recorded the shipped migrations as applied (baseline).");

  return { status: "provisioned", notes };
}

const PRIVILEGE_INSTRUCTION = [
  "",
  "  The role this connected as may not run something db/init.sql asks for.",
  "  Nothing was written — the whole file is one implicit transaction, so it",
  "  rolled back.",
  "",
  "  Postgres said:",
  "",
];

const PRIVILEGE_REMEDIES = [
  "",
  "  Two causes, and the message above says which:",
  "",
  "  · `extension \"vector\"` / `CREATE EXTENSION` — the app user may not create",
  "    an extension on a managed instance. Have a role that can run it once:",
  "",
  "      CREATE EXTENSION IF NOT EXISTS vector;",
  "",
  "    then re-run this script as the app user. init.sql's own `IF NOT EXISTS`",
  "    short-circuits before the privilege check, so the rest of the file applies.",
  "",
  "  · `permission denied for schema public` — the role does not own this",
  "    database. On Postgres 15 and later CREATE on `public` is not granted to",
  "    PUBLIC. Grant it, or connect as the owner nais provisioned.",
  "",
];

// --- CLI entrypoint ---

/** Every flag this script accepts. Anything else is refused rather than
 *  ignored: `--dryrun`, `--dry_run` and `-n` all used to fall through to a REAL
 *  provisioning run, because the flag was read with `argv.includes` and an
 *  unmatched argument meant nothing. For the one command in this repo whose
 *  purpose is applying a schema, a typo in the safety valve must not BE the
 *  unsafe path. */
const KNOWN_FLAGS = new Set(["--dry-run", "--yes"]);

const CONFIRM_INSTRUCTION = [
  "",
  "  Re-run with --yes to provision THAT database:",
  "",
  "    bun db/provision.ts --yes",
  "",
  "  Why the confirmation. Bun auto-loads `.env`, so a bare invocation in a",
  "  checkout resolves whatever DATABASE_URL that file names — with nothing",
  "  typed and nothing exported. This script applies db/init.sql's full schema in one transaction, so the",
  "  target is confirmed rather than inferred. (`.env` is in .dockerignore, so",
  "  in a pod the URL can only have come from the platform.)",
  "",
  "  --dry-run needs no --yes: it is the form that cannot write.",
  "",
].join("\n");

if (import.meta.main) {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => !KNOWN_FLAGS.has(a));
  const DRY_RUN = args.includes("--dry-run");
  const CONFIRMED = args.includes("--yes");

  const databaseUrl = resolveCliDatabaseUrl();

  if (unknown.length > 0) {
    console.error(
      `Unrecognised argument(s): ${unknown.join(" ")}. ` +
        `Known flags: ${[...KNOWN_FLAGS].join(", ")}. Nothing was written.`,
    );
    process.exitCode = 2;
  } else if (!databaseUrl) {
    // `DATABASE_URL` → `DB_URL`, and NO dev default. db/migrate.ts falls back to
    // a laptop URL because `bun run db:migrate` relies on it; this script
    // APPLIES A SCHEMA, so guessing is the one outcome worth refusing outright.
    // ./require-provisioned.ts refuses for the same reason.
    console.error(
      `${DATABASE_URL_ENV_NAMES} is not set — refusing to guess which database to provision.`,
    );
    process.exitCode = 2;
  } else {
    // Host and database only, never credentials. This is the only line naming
    // what is about to be written, on a path that bypasses the entrypoint's own
    // echo — and it prints BEFORE the confirmation gate, so the operator being
    // asked to type --yes can see what they would be agreeing to.
    // A URL this cannot parse is refused HERE, and the URL is never echoed.
    // The fallback used to be the raw string, and the refusal below interpolates
    // it — so the bare invocation this script's own refusal text tells operators
    // to run first would write `DB_URL`'s PASSWORD to the pod's shared log
    // aggregator. nais is documented (in db/postgres-connection.ts) to inject
    // bytes that break parsing, so this is not a hypothetical shape.
    let target: string;
    try {
      const parsed = new URL(parsePostgresUrl(databaseUrl).url);
      target = `${parsed.hostname}:${parsed.port || "5432"}${parsed.pathname}`;
    } catch (err) {
      console.error(
        `Cannot use this database URL: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = 2;
      target = "";
    }

    if (target === "") {
      // already refused above
    } else if (!DRY_RUN && !CONFIRMED) {
      console.log(`Database: ${target}`);
      console.error(`Refusing to provision ${target} without confirmation.`);
      console.error(CONFIRM_INSTRUCTION);
      process.exitCode = 2;
    } else {
      // Host and database only, never credentials. The only line naming what is
      // about to be written, on a path that bypasses the entrypoint's own echo.
      console.log(`Database: ${target}`);
      try {
        const result = await provisionDatabase(databaseUrl, { dryRun: DRY_RUN });
        for (const note of result.notes) console.log(`  ${note}`);
        // "already provisioned" and "not empty" are not success: someone ran
        // this expecting a schema to be laid down, and none was. Exit 1 so a
        // script chaining on it stops rather than reporting a database it did
        // not build.
        process.exitCode =
          result.status === "already-provisioned" || result.status === "not-empty" ? 1 : 0;
      } catch (err) {
        if (err instanceof ProvisionPrivilegeError) {
          console.error(PRIVILEGE_INSTRUCTION.join("\n"));
          console.error(`    ${err.pgMessage}`);
          console.error(PRIVILEGE_REMEDIES.join("\n"));
          process.exitCode = 1;
        } else if (err instanceof ProvisionStateError) {
          console.error(`\n  ${err.message}\n`);
          process.exitCode = 1;
        } else if (err instanceof ProvisionBaselineError) {
          console.error(`\n  ${err.message}\n`);
          console.error(`  Underlying failure: ${describePgError(err.cause)}\n`);
          process.exitCode = 1;
        } else if (err instanceof DatabaseUrlError) {
          console.error(err.message);
          process.exitCode = 2;
        } else {
          console.error("Provisioning failed:", err);
          process.exitCode = 1;
        }
      }
    }
  }
}
