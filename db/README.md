# Database and Docker

Muninn stores everything in PostgreSQL with pgvector. Locally it runs in Docker (`bun run db:up`, published on `127.0.0.1:5435`). This page covers the schema, migrations, provisioning an empty database, backups, and running the full stack in Docker.

Back to the [main README](../README.md). For agents: [`src/db/CLAUDE.md`](../src/db/CLAUDE.md).

## Database

PostgreSQL with pgvector, running in Docker.

### Schema

`db/init.sql` is the full consolidated schema — it creates all tables, indexes, triggers, and extensions. Docker applies it automatically on first container creation.

**Tables:** `users`, `messages`, `activity_log`, `memories` (with vector embeddings + scope), `goals`, `scheduled_tasks`, `watchers`, `connectors` (named AI connector configurations), `threads` (per-user+bot with optional connector FK), `user_settings`, `haiku_usage`, `traces` (spans with parent-child hierarchy + JSONB attributes)

Incremental changes go in `db/migrations/` as numbered files. Both `.sql` and `.ts` migrations are supported.

### Migration runner

A Flyway-style migration runner tracks applied migrations in a `schema_migrations` table:

```bash
bun run db:provision -- --yes # Empty database → apply init.sql, then baseline
bun run db:migrate            # Apply pending migrations
bun run db:migrate:status     # Show which migrations are applied/pending
bun run db:migrate:baseline   # Mark all migrations as applied (for fresh DBs)
```

`db:provision` is the one to reach for on a database that has never been
provisioned — the schema comes from `db/init.sql`, not from the runner, so
`db:migrate` against an empty database applies migrations onto nothing.

It **requires `--yes`**, and prints the host and database it resolved before
asking for it. That is not ceremony: Bun auto-loads `.env`, so a bare invocation
in a checkout resolves whatever `DATABASE_URL` that file names, with nothing
typed and nothing exported — and this command writes a schema. (`--dry-run`
needs no `--yes` — it is the form that cannot write, though against a database it
would refuse it exits 1 rather than 0. An unrecognised flag is refused rather
than ignored, so a typo'd `--dryrun` cannot become a real run.)

**The predicate is the whole table set, not one table — and it is shared.**
`db/schema-state.ts` parses the tables `db/init.sql` declares out of the file
itself and compares them with what is actually in `public`; both `db/provision.ts`
and `db/require-provisioned.ts` classify with it. The sharing is the load-bearing
part: the entrypoint's check is what an operator actually reads, and while it
kept a `users`-only copy of its own it printed the fatal instruction below. That is not fussiness: `users` is
init.sql's *first* table and `schema_migrations` its *last*, so a
`psql -f db/init.sql` that died mid-file — psql without `-1` is not atomic —
leaves `users` present and `schema_migrations` absent in almost every case. Read
through a `users`-only predicate, that state looks like "provisioned but never
baselined", whose remedy is `bun db/migrate.ts --baseline` — and that command
*succeeds*, satisfies `db/require-provisioned.ts`, boots the pod on a stump of a
schema, and records every migration as applied so nothing can repair it
afterwards.

**One incomplete state passes the boot check: a database behind its image.**
When the ledger has rows, every missing table is created by a migration it has
not recorded, and no such migration creates a table that is already there,
`db/require-provisioned.ts` passes and names the tables. `db/migrate.ts` runs
next and creates them, and the entrypoint runs the check a second time, which
passes only on a complete schema. A release that adds a table therefore deploys
with no manual step.

So five states, and only one of them writes: **complete** (refused, and told to
baseline only when `schema_migrations` is genuinely empty), **incomplete**
(passes the boot check when it is only behind its image, above; otherwise
refused by name, listing what is present and what is missing, with one remedy
per cause, and explicitly told *not* to baseline), **lone ledger** (only `schema_migrations` — what
`db:migrate` or `db:migrate:baseline` against an empty database leaves, with or
without rows; the remedy is `DROP TABLE schema_migrations`, never a schema
drop), **foreign** (tables present, none of them init.sql's — which gets neither
the mid-file diagnosis nor `DROP SCHEMA public CASCADE`, because nothing there
came from init.sql), and **empty**, which is the one it provisions. A role that may not run what `init.sql` asks for is
refused separately, with the Postgres message verbatim.

**Applying `init.sql` is all-or-nothing** — `sql.unsafe` on a parameterless
string uses the simple protocol and Postgres wraps it in one implicit
transaction — and so is the baseline that follows it, separately. On a managed
instance have an elevated role run `CREATE EXTENSION vector` once first: the app
user may not create an extension, and `init.sql`'s own `IF NOT EXISTS` then
short-circuits before the privilege check.

### Creating a new migration

1. Create a numbered file in `db/migrations/`:
   ```bash
   touch db/migrations/021-my-change.sql   # SQL (schema changes)
   touch db/migrations/021-my-change.ts    # TypeScript (data transforms)
   ```

2. For TypeScript, export a `migrate` function:
   ```ts
   import type postgres from "postgres";
   export async function migrate(db: postgres.Sql) {
     await db`UPDATE ...`;
   }
   ```

3. Run it: `bun run db:migrate`

4. Update `db/init.sql` to include the change (so fresh installs get the full schema).

### Backup & Restore

```bash
bun run db:backup    # Saves to backups/muninn_backup_<timestamp>.sql
bun run db:restore   # Restores from latest backup in backups/
```


## Docker Production

The `prod` profile in `docker-compose.yml` runs the full stack (Postgres + app) in Docker.

### Starting

```bash
docker compose --profile prod up -d
```

This starts:
- **postgres** — pgvector/pg17 with the schema from `db/init.sql`
- **app** — Bun + ffmpeg + Claude CLI, running as non-root `muninn` user

The image is built from one `Dockerfile` with three build args. Two are **on** by default (so the compose image is unchanged): `--build-arg WITH_MEDIA=false` drops ffmpeg and `--build-arg WITH_CLI=false` drops the Claude CLI. The third is **off** by default: `--build-arg WITH_EMBEDDINGS=true` bakes the ~23 MB embedding model into the image instead of downloading it at first use — worth it wherever runtime egress is restricted, since the download failure is swallowed and shows up only as memory search returning nothing. It moves the requirement rather than removing it: the **builder** then needs egress to the model host. Anything other than `true`/`false` fails the build rather than silently meaning "off".

### Database provisioning (the container will not do it for you)

The container's entrypoint runs, in order: adopt `DB_URL` as `DATABASE_URL` if only the former is set, refuse an unready database, apply pending migrations (serialised across replicas by an advisory lock), check the schema again (it must now be complete), then `exec` the CMD. Both scripts it calls resolve the same pair themselves (`DATABASE_URL` → `DB_URL`, then — for the migration runner only — the dev default; `db/database-url.ts`), so the remedies below still find nais's credentials when they replace the entrypoint.

"Unready" is three distinct states, each answered with the command that fixes it rather than a raw SQL error. The predicate is the whole table set (see above), so a *partly* applied schema is its own answer rather than being mistaken for the second row:

| State | What the entrypoint says |
|---|---|
| No tables at all — never provisioned | Run `bun db/provision.ts --yes` (`bun run db:provision -- --yes`) — it applies `db/init.sql` **and** records the shipped migrations, from the image itself. No psql, no checkout, no file transport (see the one-off forms below). `psql -f db/init.sql` still works from a machine that has psql *and* can reach the database — but a private-IP Cloud SQL instance has no such machine, which is why this is not the leading answer |
| Partly applied — some of `db/init.sql`'s tables, not all | Passes when it is only behind the image (every missing table comes from a migration still to run, and the ledger has rows with no gap); the migrations then create the tables. Otherwise refused by name, listing what is present and what is missing (`classifyIncomplete` in `db/schema-state.ts`). Only a missing `schema_migrations` together with other tables — what a `psql -f db/init.sql` that died mid-file leaves — is offered the schema drop. Every other case lists where each missing table comes from and says to repair it by hand: no migrator, no baseline, no drop. `--baseline` here succeeds, satisfies this very check, and boots the pod on a stump of a schema with every migration recorded — so nothing could repair it afterwards. (A lone `schema_migrations`, with or without rows, gets `DROP TABLE schema_migrations` instead of a schema drop; tables that never came from `init.sql` get neither.) |
| Complete schema, `schema_migrations` empty — provisioned but never baselined | Run `bun db/migrate.ts --baseline` (`bun run db:migrate:baseline`) — from the image itself, no psql and no checkout needed (see the one-off forms below) |

**The baseline command cannot be an `exec`.** The refusal makes the entrypoint exit, so under `restart: unless-stopped` (or a Deployment) there is no running process to exec into — `docker compose exec app …` answers `service "app" is not running`. Run it as a one-off container instead:

```bash
docker compose run --rm --entrypoint bun app db/migrate.ts --baseline
```

The `--entrypoint` override is required; without it the same refusal runs first. On Kubernetes the equivalent is ad-hoc off the Deployment's own pod spec — the copied pod inherits its env and secrets, and `db/migrate.ts` resolves `DATABASE_URL` → `DB_URL` itself (`db/database-url.ts`), so it finds nais's credentials even though this command replaces the entrypoint that normally exports one from the other:

```bash
kubectl debug deploy/<app> --copy-to=<app>-baseline --container=<app> \
  --profile=general -- bun db/migrate.ts --baseline   # delete the copied pod afterwards
```

The same shape provisions a database that has never been provisioned at all —
which is the case on a nais deployment, where the Cloud SQL instance is
private-IP and the app user's credentials exist only inside the pod:

```bash
kubectl debug deploy/<app> --copy-to=<app>-provision --container=<app> \
  --profile=general -- bun db/provision.ts --yes     # delete the copied pod afterwards
```

`--profile=general` is what kubectl wants; without it it warns that the legacy profile is deprecated. A one-off Job from the same image carrying the same env and secrets (nais: a naisjob) works too — but it **must set its own command**, or the image's default entrypoint re-runs the refusal before it gets to the baseline.

The second state is the one a fresh compose `prod` stack lands in: `db/init.sql` creates `schema_migrations` **empty**, so without a baseline the migration runner reads "everything is pending" and dies inside migration 006 with `column "bot_name" of relation "messages" already exists` — a crash-loop about a database that is in fact fine. Neither state is auto-repaired: baselining a schema laid down by an older `init.sql` would record migrations it has never seen.

### Volume Mounts

| Mount | Container Path | Description |
|---|---|---|
| `~/.claude` | `/home/muninn/.claude` (read-only) | Claude CLI authentication credentials |
| `./bots` | `/app/bots` (read-only) | Bot persona, MCP config, and permissions |

Bot configuration is mounted (not baked in) so you can change personas and MCP tools without rebuilding the image.

### Environment

The app container reads `.env` via `env_file`, with `DATABASE_URL` overridden to point at the Postgres container:

```
DATABASE_URL=postgresql://muninn:${POSTGRES_PASSWORD:-muninn}@postgres:5432/muninn
```

Postgres publishes on `127.0.0.1:5435` only, and its password comes from `POSTGRES_PASSWORD` in `.env` (default `muninn`).

The dashboard port maps `DASHBOARD_PORT` (default 3010) on the host to port 3000 inside the container. The **image** pins `DASHBOARD_PORT=3000` and `DASHBOARD_HOST=0.0.0.0` so a bare `docker run -p 3000:3000` works: the app's own defaults (3010, loopback) would otherwise serve on a port nothing maps and bind to an address no probe outside the container can reach.

### Health Check

The app container polls `GET /api/live` every 30 seconds — the dependency-free open-zone path, which answers with no credential on an authenticating instance (the old `/api/stats` probe is an admin-zone DB read and reported a healthy process as unhealthy the moment `MUNINN_AUTH` was on). The probe reads its port from `DASHBOARD_PORT` at runtime, and `--start-period` is 120s because the entrypoint's connect budget alone is 30s before migrations run. Use `docker compose ps` to verify the app is healthy.

### Limitations

- **TTS on Linux**: macOS `say` is not available — TTS gracefully degrades (text replies only, no voice output)
- **whisper-cli**: Not installed in the Docker image — voice input requires adding whisper-cpp to the Dockerfile
