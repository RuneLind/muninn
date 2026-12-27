# `src/auth/` — the `MUNINN_AUTH` switch

This module answers **who is calling**, **which user id a route is allowed to
act on** (PR C), **whose row a route is allowed to touch** (PR D) and — since
the zone model landed — **which routes a role may call at all** (`zones.ts`).
Reading a closed boundary into the presence of this directory is still the
mistake to avoid: what remains open is listed under *What this does not close*
below, and it is now a shorter list about different things.

## The three modes

| `MUNINN_AUTH` | What happens |
|---|---|
| unset / `off` | **No identity middleware is mounted**: the user dropdown, `sim-user-1`, no tokens. Only the origin/CSRF guard runs, in its `off` shape (see `origin.ts` below). One deliberate exception to "unchanged" — refusal (2) below means an instance with `NAIS_CLUSTER_NAME` set now refuses to boot where it previously started. |
| `local` | One **pinned identity** behind a **shared secret**. The shape for a single human's instance that is reachable beyond loopback. |
| `entra` | **The NAV path, and it BOOTS.** Every credential is a Bearer access token introspected against Texas (`NAIS_TOKEN_INTROSPECTION_ENDPOINT`); the claims are linked to a `users` row through `user_identities` (migration 073); role comes from `MUNINN_ADMIN_IDENTS` matched against the token's own `NAVident`/`oid`. No muninn cookie is minted — the sidecar owns the session. |

An unrecognised value **throws** rather than degrading to `off`. That inverts
`optionalEnvFlag`'s "a typo must not brick an instance" rule on purpose: a typo'd
`MUNINN_WIKI_READONLY` degrades to a nuisance, whereas `MUNINN_AUTH=entraa`
degrading to `off` is an instance its operator believes is authenticated and
which is wide open.

## Boot refusals (`resolveAuthConfig`), in firing order

1. `MUNINN_AUTH` is not a known mode.
2. `NAIS_CLUSTER_NAME` is set and the mode is not authenticating.
3. **`entra` while `AUTH_ZONES_IMPLEMENTED` is `false`.** INERT today — the
   constant is `true`. It is kept, not deleted: it is the one line a future
   change to the identity half can flip back to close the mode without touching
   a route. The order still matters if it is ever flipped: it fires *before* the
   per-mode config checks, so a fully-configured deployment is told the zone
   model is the reason rather than being waved through by having every other
   variable set.
4. **`entra` without `NAIS_TOKEN_INTROSPECTION_ENDPOINT` or `MUNINN_TENANT`.**
   Written behind (3) while the mode was unreachable, LIVE since PR 2: without
   either, the mode comes up able to authenticate nobody. The endpoint must also
   be an **http(s)** URL, not merely parseable: `new URL` accepts any scheme, so
   `mailto:x`, `file:///…` and `texas.nais:8080` — a host with the scheme left
   off, parsed as scheme `texas.nais:` — all booted a pod that looked healthy and
   401'd every request; the introspection call is a `fetch` POST, which speaks
   http(s) and nothing else. That is the same failure the parse check was written
   for, one typo to its left. (The SLASH spelling `texas.nais/introspect` is the
   *parse* check's case, not this one — measured, `new URL` refuses it outright.)
5. An authenticating mode with an empty `MUNINN_ADMIN_IDENTS` or
   `MUNINN_ALLOWED_ORIGINS`.
6. `local` without `MUNINN_LOCAL_TOKEN` / `MUNINN_LOCAL_USER`, or with a secret
   shorter than `LOCAL_TOKEN_MIN_LENGTH`.
7. `MUNINN_LOCAL_ROLE` set to anything other than `user` / `admin`. The same
   inverted direction as `MUNINN_AUTH` itself: this variable only ever GRANTS,
   so a typo degrading to `user` would be a silent lockout while `…=admin` sits
   in the `.env` looking correct.
8. `MUNINN_LOCAL_IDENT` set to anything but a NAV ident (one letter, six
   digits), in `local` mode. A typo would leave a role preview with no role
   while the variable looks correct.

`AUTH_ZONES_IMPLEMENTED` is a **constant, not an env var**, and it is `true`
since PR 2. An override would let exactly the deploy that must not happen happen
anyway — which is why it stays a constant even now that it is on.

## ⚠️ The loopback bypass — read this before changing it

A **direct** loopback request is granted the pinned identity with no credential,
and **no auth config can revoke it** — a wrong secret on an always-on instance
would otherwise be a lockout with no console.

The trap: **a reverse proxy on the same host makes every remote request look
loopback.** Measured 2026-08-25 against a live `tailscale serve` publishing
`127.0.0.1:3010` to a tailnet — a request from *another tailnet device* arrives
with peer address `127.0.0.1`, identical to a local `curl`. A loopback check on
the peer address alone therefore hands the bypass to every device on the tailnet,
which is the exact exposure this campaign exists to close.

What separates them is `PROXY_HEADER_PREFIXES` / `PROXY_HEADER_NAMES`: an HTTP
proxy stamps `x-forwarded-*`, `forwarded`, `via`, `tailscale-*`, `cf-*` and the
rest, and a direct `curl` sends none of them. Also measured: a tailnet client
that tries to strip or blank those headers **does not succeed** — the proxy
overwrites them.

**The direction is what makes this safe.** Header presence can only *remove* the
bypass, never grant it, so a forged header yields a request that must
authenticate normally rather than one that gets in. Any future edit here must
preserve that direction — which is also why the list is prefix-based rather than
nine literal names, and why it must never become env-configurable.

### 🚨 What the bypass CANNOT see, and what that voids

The test is on the socket's peer address, so **an L4 forward is invisible to
it**. Demonstrated in review with a byte-forwarding proxy: a request from a
non-loopback address returned `200` with the full pinned identity and no
credential. These configurations **void the mode's protection entirely**:

- `tailscale serve --tcp …` (as opposed to HTTP mode)
- an nginx `stream` block, or a bare `proxy_pass` with **no** `proxy_set_header`
- `ssh -L`, `socat`, `kubectl port-forward`

No header list can close this: at the socket layer a relayed connection and a
local one are identical. `src/index.ts` warns about it at boot. **If muninn is
fronted that way, `MUNINN_AUTH=local` is not protection** — the durable fix is to
stop deriving the escape hatch from the peer address (e.g. a token file only a
host user can read), which is a re-plan decision, not a patch.

Conversely, the bypass **does not exist** where the peer is never loopback —
notably this repo's own `docker-compose.yml`, which sets
`DASHBOARD_HOST=0.0.0.0`, so every request arrives from the docker gateway. A
forgotten `MUNINN_LOCAL_TOKEN` there IS a lockout.

A browser running **on the muninn host** is also inside the bypass: it reaches
`127.0.0.1` with no proxy headers and is authenticated before any cookie is
consulted. A malicious page in that browser can therefore issue authenticated
requests, and `SameSite` is irrelevant to it.

The bypass resolves to role **`user`**, not `admin` — see below.

`__setLoopbackBypassForTest` exists because every automated test runs over
loopback, so the 401 path would otherwise be unreachable. It is an in-process
seam (the `src/wiki/readonly.ts` idiom), not an env var, and is therefore not
"auth config" for the purposes of the rule above.

## The credential

`local` accepts the shared secret on `X-Muninn-Token`, `Authorization: Bearer`,
or `?muninn_token=`, and exchanges it for a **signed session cookie**
(`muninn_session`, `HttpOnly`, `SameSite=Lax`, 7 days). A GET or HEAD carrying
the secret on the query string is **redirected** to the same URL without it —
whenever the parameter is present, not only on the request that authenticated
with it, or a bookmarked login URL keeps the secret in the address bar forever.
Note the redirect does **not** remove the secret from the fronting proxy's own
access log, which records the original request line.

The cookie channel accepts **sessions only**. The introspector also recognises
the raw shared secret, but honouring that on the cookie would let a hand-set
`muninn_session=<MUNINN_LOCAL_TOKEN>` put the long-lived secret into every
request's jar with no expiry — precisely what `session.ts` exists to prevent.
The cookie is a signed `{userId, expiry}`, not the secret. Rotating
`MUNINN_LOCAL_TOKEN` invalidates every session.

**What `SameSite=Lax` covers:** it blocks the
cross-site *POST* half of the CSRF surface **for requests arriving through the
proxy** — so a CSRF test written against a proxied POST is green whether or not
the origin check exists. Two halves it does not cover: the side-effecting
top-level **GET** (`GET /chat/pending/:threadId`, `GET /api/research/ask`), and
**anything at all from a browser on the muninn host**, which the loopback bypass
authenticates before the cookie is read. The origin check's tests target those
(*Why the tests are where they are*, below).

## Roles

`resolveRole(identity, adminIdents)` is the single seam, so the source can move
from the env allowlist to an Entra `groups` claim without touching a call site.
Two answers skip the list entirely:

- **a `null` identity ⇒ `admin`** — "auth off". Nothing passes `null` today:
  with auth off no identity middleware is mounted, so `c.get("identity")` is `undefined`
  and `resolveRole` is never called. The branch is for PRs C–D's guards, which
  run in both modes. Do not read it as something enforced now.
- **a `local` identity ⇒ `MUNINN_LOCAL_ROLE`, default `user`.** The default is
  load-bearing, not a shrug: `requireOwnUser`'s admin passthrough (PRs C–D)
  makes every claimed-id guard a no-op for an admin, so a pinned identity
  resolving to `admin` by default would make the central acceptance of that
  pass pass *without the diff*. The cost — NULL-owner resources being
  admin-only — is paid instead by allowing a NULL owner in local mode, where
  there is one human and the distinction has no meaning yet.

### `MUNINN_LOCAL_ROLE` — the operator escape hatch the zone model needed

Default-deny plus three shipped facts — `resolveRole` answers `user` for a local
identity, `MUNINN_ADMIN_IDENTS` is inert in `local` mode, and (until PR 2)
`entra` could not boot — means **no admin identity is reachable on a `local`
instance**. The zone
model as first drafted therefore made the operator's own dashboard permanently
403 on every `MUNINN_AUTH=local` instance. `MUNINN_LOCAL_ROLE=admin` is the
explicit opt-in, and it is deliberately NOT a promotion of `MUNINN_ADMIN_IDENTS`.

⚠️ **It does not reach the loopback bypass, and that is the whole design.** The
bypass grants the pinned identity with **no credential at all** and is blind to
an L4 forward, so promoting it would hand full admin over every user's data to
anyone behind `ssh -L`, `socat`, `tailscale serve --tcp` or a bare `proxy_pass`.
The predicate is therefore **the channel that established the identity**, carried
as `IdentityVia` (`"session" | "credential" | "bypass"`) on `IdentityResolution`
and applied in exactly one place, `resolveGrantedRole`, which both the HTTP
middleware and the WebSocket upgrade call. Three near-misses, all rejected:

| spelling | why it is wrong |
|---|---|
| "a credential was **presented**" | `presentedToken` reads header/bearer/query and **never the cookie**, so the operator's next request after the login redirect drops to `user` permanently. |
| "did not take the bypass branch" | the bypass branch runs first and can itself carry a valid token, so `ssh` + `curl -H 'x-muninn-token: …'` would be refused admin. |
| `IdentityResolution.mint` | `mint` is `false` in the cookie branch — the first bug again. |

**The consequence, stated because it will be met:** a browser running ON the
muninn host resolves through the bypass (`resolveRequestIdentity` fills
`identity` there and reads the cookie only `if (!identity)`), so a cookie-only
request from localhost stays role `user` **regardless of the variable**. Through
a reverse proxy — which stamps `x-forwarded-*` and therefore removes the bypass —
the cookie branch runs and the operator gets `admin`. Reach the dashboard through
the proxy, or from the host with the token on the request. The bypass/cookie
ordering is shipped PR D behaviour and is deliberately not restructured.

`MUNINN_LOCAL_ROLE` is in `AUTH_FLAGS` (`src/test/ambient-env.ts`), so neither
`bun test` nor a Playwright-spawned muninn inherits it — a machine whose `.env`
sets it would otherwise spawn e2e servers at role `admin` while the other machine
spawns `user`, and the acceptance rows would flip by host.

`MUNINN_ADMIN_IDENTS` is matched case-insensitively on trimmed values against
**both** `NAVident` and `oid`, because a claim set missing one of them would
otherwise leave *nobody* resolving to admin.

### `MUNINN_LOCAL_IDENT` — answer groups for the pinned identity

The pinned `local` identity carries no NAV ident by default, so
`viewerGroupKeys` gives it no role. `MUNINN_LOCAL_IDENT` sets the ident
(upper-cased) on that identity, on every channel: the credential, the session
cookie and the loopback bypass all hand out `localIdentity(config.local)`. The
reader then orders and marks lanes for the groups that hold it, and an answer
from it counts as asked.

It is **never a role grant**. `resolveRole` returns `MUNINN_LOCAL_ROLE` for a
`provider: "local"` identity before it reads any ident, so an ident that is
also in `MUNINN_ADMIN_IDENTS` stays `user` (`role.test.ts` pins this).

Its one caller in the repo is `bun run preview:role` (`scripts/preview-role.ts`),
which boots a second muninn on port 3013 shaped like the nais pod for one answer
group: `MUNINN_PROFILE=nais`, `local` at role `user`, synthetic groups from the
wiki's `roleKeys`, the `_test` database, a temp bots dir with one token-less
bot, every platform token blanked, `LOG_DIR=none` and `RESEARCH_MCP_PORT=0`
(a free port, never dev's 9190). `e2e/wiki-oppfolging-roles.spec.ts` boots it from the same
`previewRoleEnv`. It is in `AUTH_FLAGS` (`src/test/ambient-env.ts`).

## `AUTH_EXCLUDED_PATHS` is the two health endpoints, and nothing else

`/api/live` (dependency-free) and `/api/ready` (a cached `SELECT 1`) are the only
paths an authenticating instance answers with **no credential at all**. Both are
registered inline in `createDashboardRoutes` and both are in the open zone, so
the zone middleware cannot re-close them.

This list was empty until the zone model landed, described as "exclusion and zone
are the same axis" — true only while there were no zones. An entry here now means
"the open zone, reached with no credential", which is exactly what a platform's
liveness and readiness probes need and what nothing else should get. So: neither
may carry a byte of per-user data, neither may become a lever (the readiness
verdict is cached ~2 s precisely because it is unauthenticated and instance-wide),
and the list stays a constant rather than an env list. The login flow still needs
no exclusion, because the *middleware itself* is what accepts the secret.

## PR C — the session id wins over a claimed one

Five new modules (`guard`, `origin`, `cors`, `policy`, `inventory`), plus the
`scope = 'shared'` narrowing in `src/db/memories.ts` and the client half in
`src/chat/views/page.ts`.

### `guard.ts` — `requireOwnUser(c, claimedUserId, claimedUsername?)`

A *claimed* id is one the client names: `:userId` in a path, `body.userId`,
`?userId=`. The guard answers the **claim verbatim** with auth off, the
**session id** in any authenticating mode (403 when a claim is present and
differs), and the **claim plus an audit line** for role `admin`. The branch is
on *authenticating vs off*, never on `entra` — keying it to `entra` is what made
the first cut of this plan deliver nothing.

It returns a **result object rather than throwing**. Most call sites sit inside
a `try { … } catch { return c.json(…, 500) }`, and a thrown `HTTPException`
would be swallowed by those catches and answered as a 500 — a guard that denies
with the wrong status is one nobody notices is misfiring.

`userId` is `string | undefined`: absent stays absent with auth off, so
`own.userId ?? "sim-user-1"` still works there, and is *never* undefined in an
authenticating mode, which is exactly what makes `sim-user-1` unreachable.

`username` is the **second claimed identity** and the `:userId` greps miss it.
It never clobbers `users.username` (the web path passes `lockUsername`), but it
does reach the prompt's speaker label, `traces.username`, the `activity_log` row
and `AgentRun.username`. It is forced from the session at the same seam.

⚠️ On `/chat/reports/*` and `/chat/specs/*` the id becomes a **path segment**
(`resolve(bot.dir, "reports", userId, …)`). `VALID_USER_ID` is therefore tested
**after** the substitution — guarding the claim and then writing an unchecked
session id would move the traversal surface onto `MUNINN_LOCAL_USER`.

### `origin.ts` — the CSRF check

Global, mounted in **every** mode. In an authenticating mode it runs **after**
the auth middleware, so a request with no credential is answered 401 by
identity rather than 403 by origin. With auth **off** it is the only
middleware, mounted as `createOriginMiddleware(…, "off")`: there is no session
to ride, but any page the user visits could otherwise POST to
`localhost:3010` — a preflighted JSON POST to `/api/research/chat` or a capture
route spent a model turn, and a `text/plain` POST reached every ungated write
route.

**The `off` shape** adds three arms to the `Origin` branch, so an unconfigured
laptop or mini keeps working:

- **any `chrome-extension:` origin.** The four extensions carry no manifest
  `key`, so their ids are per install and cannot be listed. This admits ANY
  installed extension, including one WITHOUT host permission for this host —
  it now gets a CORS echo and passes preflight. The `*` this replaced granted
  every extension the same, so it is not a regression. No web page can send
  that scheme.
- **`Origin` equal to the request's own `Host`** (`originMatchesHost`: scheme
  from the `Origin`, host and port from `Host`, both normalised — case, default
  port, trailing dot, IPv6 brackets; a missing or malformed `Host` never
  matches). This covers the dashboard over **plain http** on a LAN or tailnet
  address (`DASHBOARD_HOST=0.0.0.0`, `http://mini:3010`): a browser sends Fetch
  Metadata only to potentially-trustworthy URLs (https, localhost, 127/8), so
  that page's own POST carries `Origin` and no `Sec-Fetch-Site`, and without
  this arm every write it made answered 403 (measured). It also covers
  **https** through `tailscale serve` (`Origin: https://<tailnet-name>`):
  serve forwards the browser's `Host` to a TCP backend (`r.Out.Host =
  r.In.Host`; it rewrites only for a unix-socket backend), HTTP and the WS
  handshake alike — and the handshake carries no `Sec-Fetch-Site`. The arm is
  **skipped when `Sec-Fetch-Site` is `cross-site` or `same-site`**: Fetch
  Metadata, when present, is authoritative. Without that, an http page on :80
  of the name serve publishes sends a matching `Origin` with `cross-site` and
  passed (measured). The same page's `new WebSocket` carries no
  `Sec-Fetch-Site`, so the arm also requires **the `Origin`'s scheme to equal
  `X-Forwarded-Proto`** when that header names `http` or `https` (first hop of
  a list; `originSchemeMatchesForwarded`). serve sets it, so an http page on
  :80 of the tailnet name no longer opens the https socket (it got a 101 and a
  chat snapshot before). An absent or unrecognised value constrains nothing,
  so plain-http LAN use keeps working; the header can only narrow the arm,
  never admit a request. Both `createOriginMiddleware` and the WS upgrade pass
  it. A same-host proxy that terminates https and does NOT set the header
  leaves the gap open.
- **`Sec-Fetch-Site: same-origin`**, a second path for an https proxy that
  rewrites `Host`, so the arm above does not match.

The last two admit DNS rebinding — accepted: `off` has no `Host` allowlist, so
a rebound name already reads and writes everything. The guard targets drive-by
cross-site pages. An authenticating mode has none of the three; the Host arm
in particular is the comparison that mode rejected (below) and must never
reach it.

`MUNINN_ALLOWED_ORIGINS` is also read with auth off — optional there, an extra
accepted origin, never a boot requirement; a stale `*` in it warns at boot. The
WebSocket upgrade runs the same `off` rule (`createWsUpgradeAuthorizer`), with
no identity.

**Known residual in `off`, on a plain-http non-loopback host.** A cross-site
`<img>`/`<script>` GET to a `SIDE_EFFECTING_GETS` path carries neither `Origin`
nor `Sec-Fetch-Site` there, so it passes the "neither header" arm — measured:
`<img src=http://muninn.lan:3987/chat/pending/…>` consumed the message. It
cannot be closed without also refusing that page's own same-origin GETs, which
look identical. Remedy: serve over https (`tailscale serve`) or run an
authenticating mode.

Under docker-compose the container's `DASHBOARD_PORT` is 3000, so the loopback
arm targets `localhost:3000` while the browser uses `localhost:3010`, which
passes through the Host / same-origin arms instead — known, not fixed.

Scoped to **side effects, not to methods**. `SIDE_EFFECTING_GETS` (`origin.ts`)
is the enumerated exception list — the pending consume (and its `/simulator/`
alias), the research synthesis GET, the wiki ask/digest/explain/fact-check
model-and-egress GETs and their `/api/summaries/factcheck` twin, the provenance, graph and find-everywhere amplifiers, the
search/similarity/embedding amplifiers (`/api/search/search`, `/api/memsearch`,
the `*/similar` proxies, `/api/graph/{similarity,author}`, same-story, the
atlas), the spawning wiki reads (plan-card, the work map's GitHub check, the
decision inbox, felles-status, and `/api/wiki/step-checks`, whose probes spawn
git and run one network `ls-remote` per named repo, only on a wiki in Done's
triage scope and never on a `WIKI_READONLY_ROOTS` root, plus its peer half
`/api/checks/answer`, the same probes run for the other machine, and
`/api/wiki/boot-line`, git in muninn's own checkout on every read and one
`ls-remote` per 30 s, plus its peer half `/api/checks/boot-line`, this
machine's own line read for the other machine's card and never relayed; all
four are admin-only under `MUNINN_AUTH` by default-deny, being in no zone
list), the MCP-status probe and
the two WS upgrade paths. A second list,
`REFRESH_SIDE_EFFECTING_GETS`, holds the GETs whose plain read stays open but
whose `?refresh=1` forces a rebuild — `/api/wiki/pages`,
`/api/wiki/index-coverage` and `/api/wiki/stale` (a full index build with its git reads),
`/api/wiki/ingest-backlog` and `/api/summaries/stats` (an uncached recompute
over every summary collection); those count as side-effecting only when a
`refresh` value is `"1"`, HEAD included. `/api/wiki/page` reads no `refresh`
and is on neither list.
**`side-effecting-gets.test.ts` is the carrier**: it walks every registered GET
and requires each on this list or on its `READ_ONLY_GETS` allowlist with a
reason, so a new GET starts red; it also scans for `refresh` reads, so a GET
that grows one starts red until it is classified — but only a read spelled
`.query("refresh")` or `.queries("refresh")` with a literal name, in a non-test
`.ts` file under `src/dashboard/` or `src/chat/`, attributed to the nearest
literal `.get("…")` above it in the same file. A destructured `c.req.query()`,
an indexed `queries()["refresh"]`, a `searchParams` read, or a read in any other
directory is not seen. The routes' `c.req.query("refresh")` takes the FIRST
value of a repeated parameter, so the gate matches any value equal to `"1"`. The criterion is written in its header: a
model call, a spawn, a consume, a search/similarity/embedding computation the
caller drives, or a fan-out the data sizes is listed; a fixed set of listings
or one bounded sibling read is not. Three examples: `GET /chat/pending/:threadId` is a one-time *consume*
(a cross-site `<img>` destroys the victim's pending message without reading a
response) and `GET /api/research/ask` spends a retrieval + synthesis turn;
`GET /chat/mcp-status/:bot` spawns every stdio MCP server in the bot's
`.mcp.json` when its cache is missing or stale.

The decision order is **Origin, then `Sec-Fetch-Site`**, and it is load-bearing
in both directions:

- An `<img>` cross-site GET sends **no `Origin` at all**, so an Origin-only
  check is structurally blind to the case the list exists for. `Sec-Fetch-Site`
  is what catches it.
- An allowlisted `chrome-extension://…` fetch can arrive with
  `Sec-Fetch-Site: cross-site`, so the allowlist has to be consulted first or
  the Chrome extensions break.
- Neither header ⇒ **allowed**. A non-browser client sends neither; refusing
  there would break every script to close nothing.

**In an authenticating mode the accepted set is CONFIGURED, never derived from
the request.** An earlier
cut compared `Origin` against the request's own `Host` header — which asks "does
this request agree with itself", not "is this my origin" — and review
demonstrated the consequence on a live server: `Host: evil.example:3013` with
`Origin: http://evil.example:3013` created a real conversation. That is exactly
the DNS-rebinding shape an origin check exists to stop, since the loopback
bypass then supplies the pinned identity. So: `MUNINN_ALLOWED_ORIGINS` plus the
loopback literals at the configured `DASHBOARD_PORT`, and nothing else. A
consequence worth stating — every origin muninn is REACHED at (the tailnet name
`tailscale serve` publishes, a LAN address, an extension) must be listed,
spelled as the browser sends it, **scheme included**: the proxy terminates TLS,
so the browser sends `https://<tailnet-name>` while muninn itself is plain HTTP.

⚠️ **HEAD is not safe.** Hono routes `HEAD /x` to the `app.get("/x")` handler and
RUNS its body, so exempting HEAD skips the same side effect with the response
discarded — measured: `GET /chat/pending/x` cross-site answered 403 and consumed
nothing, `HEAD` on the same path answered 200 and consumed the message. HEAD
falls through to the GET rule; only `OPTIONS` is exempt.

**Why the tests are where they are.** `SameSite=Lax` already blocks the
cross-site POST half *for requests arriving through the proxy*, so a
proxied-POST test is green whether or not this middleware exists. The suite
therefore drives **raw sockets from loopback** — i.e. from inside the bypass,
the "browser on the muninn host" case — plus the side-effecting GETs. `fetch` is
not used: it normalises the target and will not let a caller set `Origin`
freely.

### `GET /chat/me` — and a name collision worth knowing about

⚠️ **`mode: "local"` from `/chat/me` means "auth is OFF", which is the OPPOSITE
of `MUNINN_AUTH=local`.** The wire value is the plan's and the Entra half reads
it, so it is kept — but read it as "this page picks its own user", never as "the
local auth mode". An authenticating instance, `local` included,
answers `mode: "session"`.

### `cors.ts` + `policy.ts` — the per-site CORS disposition

The wildcard `Access-Control-Allow-Origin` literals — **13 of them across 7
files**, counted on `main` — became one helper, and no mode answers `*` any
more. (`article-routes.ts` is an eighth file that only NAMES the header in a
comment; it never set one.) Both modes **echo** the request's own `Origin`
when it is accepted and otherwise send no header, with `Vary: Origin` on both
outcomes. With auth **off**, accepted means `offModeOriginAccepted`: a loopback
literal at the configured port, any `chrome-extension:` origin, or an entry on
the optional `MUNINN_ALLOWED_ORIGINS` — the origin guard's `off` rule minus its
same-origin arm, since a same-origin reader needs no CORS header. So the four
extensions work unconfigured. In an authenticating mode accepted means
`MUNINN_ALLOWED_ORIGINS` only, and an extension keeps working by being named:
`MUNINN_ALLOWED_ORIGINS=…,chrome-extension://<id>`.

`normalizeOrigin` (in `src/config.ts`) exists because `new URL(…).origin`
answers the opaque string `"null"` for those schemes, so an extension origin
could not be allowlisted at all. Both the allowlist parser and the request-time
check go through it, so a configured origin can never be normalised two
different ways.

`policy.ts` publishes the mode (and `DASHBOARD_PORT`, for the off-mode loopback
echo) once at boot, because the two readers that need it —
`src/db/memories.ts` and the CORS sites — have no Hono context. The default is
`off` with no port, and `wiring.test.ts` pins the single
`setAuthPolicy(auth, config.dashboardPort)` call site, since a missed call
would fail **open**.

### `scope = 'shared'` memory reads

`sharedMemoryReadsAllowed()` narrows the memory filter to `user_id = $1` on an
authenticating instance — the reader keeps their own `shared` rows and stops
seeing anyone else's. Applied at **both** call sites (`searchMemoriesHybrid`
*and* the `searchMemories` fallback it delegates to when there is no embedding),
because a fix applied to one is inert on exactly the path that happens to be
taken.

### The inventory is a command, not a number

`inventory.ts` re-derives §2's two claimed-id greps (in their widened form,
which is what catches the two `app.on("HEAD", …)` routes) plus the CORS grep,
and `inventory.test.ts` compares the result against
`claimed-id-inventory.txt`. Every row carries a **disposition**; a row with none
fails. A route added next month therefore lands as unassigned work rather than
as a silently unguarded surface.

Two dispositions are deliberately *not* guards. `GET /api/messages/:userId`,
`GET /api/users/:userId/overview` and `POST /api/users` are **`admin-zone`**: an
"own" version is meaningless (minting a user row has none, and a guard there
would only make the route un-callable), so what protects them is the ZONE — role
`user` cannot call them at all. The same is true of
**`PUT /chat/bot-preferences/:botName/default-user`**, which additionally needs
a deny-list entry because it sits under the `/chat/*` user-zone prefix; the GET
beside it reads no claimed id, it *returns* one, and is denied for the same
reason.

That value REPLACED `admin-zone-deferred` when the zone model landed — replaced,
not added, so a row still carrying the old spelling fails the fixture loudly
instead of quietly reading as covered.

## PR D — the row's owner, and the two channels

Two new modules (`resource-guard`, `ws-upgrade`), plus the socket's own filter in
`src/chat/ws.ts` and the replacement event stream in `src/chat/routes.ts`.

### `resource-guard.ts` — `requireOwnedResource(c, kind, id)`

The shape `requireOwnUser` structurally cannot reach: a route addressed by the
RESOURCE's id, carrying no claimed user at all. Seven kinds — `conversation`
(resolved from `chatState`), `thread`, `message`, `trace`, `jiraDraft`,
`scheduledTask` and `watcher`.

The last two are **not** in §4's list, and the review round is why they are
here: the empirical pass demonstrated an authenticated non-admin renaming and
DISABLING another user's email watcher and morning-briefing task, and
force-queueing their Gmail-MCP watcher to run now. They are exactly this
guard's shape, so leaving them to the zone model would have shipped a cross-user
WRITE behind a PR whose subject is resource ownership.

**It answers 404, never 403**, because a web conversation id is
`sha256("<userId>:<botName>:web")[0:16]` and therefore derivable: a 403 would
confirm "this exists and is someone else's". That only works if the denial is
byte-identical to the route's own miss, which is why the guard returns a
**verdict, not a Response** — the call site answers with the expression it
already had. Two call sites do not answer 404 at all, and that is the same rule:
`GET /chat/pending/:threadId` answers `{ text: null }` and `GET
/api/traces/:traceId` answers `{ spans: [] }`, because that is what each already
says for an id it does not know.

Every call is placed **BEFORE the side effect**. `GET /chat/pending/:threadId`
is the sharpest case — it DESTROYS what it reads — and `POST
/api/jira/draft/:id/save` and `DELETE /chat/conversations/:id` are the same
class. HEAD needs no special handling on the body: measured on Bun 1.3.14, a
`c.json(…, 404)` returned from a HEAD is emitted with `content-length: 0`.

**A NULL owner is admin-only, relaxed in `local` mode.** A watcher or gardener
trace has no user. §4 makes those admin-only — but a `local` identity resolves
to `MUNINN_LOCAL_ROLE`, default `user` (the default is deliberate: see *Roles*
above), so at the default the rule would lock the operator out of their own
instance. The cost is paid the other way instead: `pinnedLocalUserId() !== null`
allows it.

⚠️ **The operator consequence, stated because it will be met:** on
`MUNINN_AUTH=local` at the DEFAULT `MUNINN_LOCAL_ROLE=user`, the session is ONE
`users.id`, so a trace, thread or conversation belonging to a DIFFERENT
`users.id` — a Telegram bot's user row, say — answers 404/empty to the
operator's own `/traces` page. That is the resource model working as specified.
**It IS lifted by `MUNINN_LOCAL_ROLE=admin`** (on a credential-channel request):
`decideResourceAccess` returns ALLOWED for role `admin` BEFORE any owner
comparison, so a `MUNINN_LOCAL_ROLE=admin` operator reads every row whatever its
owner — measured, the full span tree at admin versus `{spans:[]}` at `user`.
The 404 is the DEFAULT-role experience, not one `MUNINN_LOCAL_ROLE=admin` shares.

**No `jira_drafts.user_id` migration**, though §4 assigns PR D one. Re-grepped at
PR D time, as §4 itself instructs: the Jira composer's PR 4 deleted every
`source = 'notes'` writer, `createJiraDraft`'s one remaining caller passes a
`threadId`, and `getJiraDraft` already joins `threads.user_id`. A column whose
only justification has been deleted is one more thing to keep in step with the
join. Residual, stated rather than hidden: `jira_drafts.thread_id` has no FK, so
a DELETED thread orphans its drafts into the NULL-owner class.

**A route that already read the row uses the verdict, not the guard.**
`decideResourceAccess` over an owner in hand (`ownsJiraDraft`, `ownsResourceRow`)
is the same decision without a second query — `POST /api/tasks/:id/trigger`,
`POST /chat/feedback` and the Jira draft routes all take that shape. The vote adds
one rule: with logins only the message's own person casts it, an admin included,
because it is stored as that person's.

`filterToOwner(c, rows, ownerOf)` is the third shape, for a COLLECTION route
that cannot be gated at all. `GET /chat/conversations` is the one that matters:
it publishes `id`, `userId` and `username` for every conversation in memory —
the derivable id set every guard above is protecting. Gating the per-id routes
behind an ungated index protects nothing — which is also why `GET
/api/jira/archive` and the `/jira` page's list are scoped. That one cannot be a
`.filter()` on the result: it is paginated and its `capped` flag is a fact from
the read, so the constraint reaches the SQL through `ownerScope(c)`, the same
decision in a second shape.

### `ws-upgrade.ts` — the one surface no middleware can see

`src/index.ts` handles `/chat/ws` and `/simulator/ws` inside `Bun.serve`'s
`fetch`, before `app.fetch`. Until PR D an authenticating instance answered 401
to every REST call and then streamed every conversation in the process to
anyone who opened a socket.

**Both decisions are borrowed, not rewritten.** Identity is
`resolveRequestIdentity` — the same function `createAuthMiddleware` calls, moved
out of it for exactly this — so the upgrade grants precisely what HTTP grants,
loopback bypass included. Origin is `decideOrigin` with the same CONFIGURED
accepted set, and `/chat/ws` + `/simulator/ws` are entries in
`SIDE_EFFECTING_GETS` so that rule evaluates them. With auth off only this
origin half runs, in its `off` shape, and identity stays null. Since a
handshake carries no `Sec-Fetch-Site` (re-measured in Chromium on localhost and
on a LAN IP), a page served through an https proxy opens its socket in `off`
only through the Host arm — which holds when the proxy forwards the browser's
`Host` — or by listing its origin in `MUNINN_ALLOWED_ORIGINS`. ⚠️ **Do not
write a second origin check here.** PR C's first cut compared `Origin` to the request's own
`Host` and review demonstrated `Host: evil.example` with a matching Origin
creating a real conversation.

Identity is checked first (401), then origin (403) — the same order as HTTP,
where the auth middleware is mounted before the origin middleware.

What a browser actually sends on a handshake: `Origin`, always. `Sec-Fetch-*`,
never — they are excluded from WebSocket handshakes — so the Origin branch is
the whole browser story and the `Sec-Fetch-Site` branch is unreachable from one.
A non-browser client sends neither and is allowed through to the credential
check, the same trade `decideOrigin` documents for HTTP.

**Measured, not assumed:** `server.upgrade` still returns `true` after an
`await` inside `fetch` (Bun 1.3.14, `ws-upgrade.test.ts`) — asserted before the
async introspection path was built on it, because the bundled Bun docs and types
show only the synchronous form. That is acceptance item 13.

### The socket's own filter, and its lifetime

`src/chat/ws.ts` filters the opening snapshot AND every event by owner
(`eventVisibleTo`). `mcp_status` is delivered to everyone: it carries no
`conversationId` and no user data, the inspector panel consumes it, and dropping
it silently is the "passes every security test while breaking the product"
failure §4 warns about. An event for an unknown conversation is DROPPED.

`wsDataFor` builds `ws.data` rather than `src/index.ts` writing a literal — a
literal spelling `userId: null` typechecks, upgrades fine and delivers an
unfiltered socket.

The upgrade authenticates ONCE, so a socket is capped at the introspected
`expiresAt` and closed with **4401** (application range; the client turns it
into a reload-to-login rather than the ordinary 2 s reconnect). `expiresAt` is
null for the raw shared secret and with auth off, where there is nothing to cap.

### `GET /api/events` is denied to role `user`

Directly, via `resolveRole` — a second lock BESIDE the zone model, which also
keeps the route out of the user zone: a regression that added it to the user
zone would still be refused here. The `?viewer=` guard PR C added scopes only two of its
four channels; the other two are the leak — `activity` replays 50 events
carrying the full message text of every turn, and `agent_runs` is
`snapshotAll()` process-wide. `EventSource` delivers every event over the wire
regardless of which the page reads.

The chat page consumes **`GET /chat/events`** instead: the same `?viewer=` guard,
`agent_status` and `request_progress` and nothing else.

⚠️ **The operator consequence:** a `local` identity is role `user`, so on an
authenticating instance this route is denied to EVERYONE, and the dashboard's
activity feed, the `/agents` live zone and the connection indicator stop
updating and show Disconnected — measured: a 403 fails an `EventSource`
permanently (`readyState` 2, one request in nine seconds), so those pages
freeze rather than retry.
That is now the zone model's ordinary shape rather than a preview of it, and
`MUNINN_LOCAL_ROLE=admin` is what lifts it: an admin identity passes both this
per-route check and the zone. With auth off — the default — nothing changes.

### What the wonderwall sidecar actually does (measured)

`scripts/wonderwall-ws-harness.sh` stands up wonderwall + mock-oauth2-server
locally and answers the question §6 refused to assume. Measured 2026-08-26
against wonderwall `2026-08-21-123251-1e1066a`: a WebSocket **upgrade** through
the sidecar reaches the upstream carrying `Authorization: Bearer <access_token>`
and the 101 is proxied back; the session cookie is sent as **`SameSite=Lax`**
(read off the real `Set-Cookie`, not the config dump — which is what the CSRF
reasoning above leans on); and with `--auto-login` an unauthenticated upgrade is
refused 401 by the sidecar and never reaches the app. None of it is exercised
today by an automated test, but `MUNINN_AUTH=entra` BOOTS since PR 2 and the
Bearer-on-upgrade measurement is what `src/auth/ws-upgrade.ts` now relies on in
production: there is no muninn cookie in `entra` mode, so the socket
authenticates from the Bearer channel wonderwall forwards.

## PR 2 — the Entra identity: one introspector, one linking table

### `createEntraIntrospector` (`introspect.ts`)

`token → identity | null`, behind the SAME `Introspector` interface the local
shared-secret one implements. It POSTs `{identity_provider: "azuread", token}` to
`NAIS_TOKEN_INTROSPECTION_ENDPOINT`, accepts **`active === true` and nothing
else**, and maps `oid`/`NAVident` verbatim, `name` → `displayName` and
`exp * 1000` → `expiresAt` (the field PR D added to cap a socket's lifetime).

⚠️ **It is built ONCE, in `src/index.ts`, and injected into BOTH consumers.**
`createAuthMiddleware(auth, introspector)` and
`createWsUpgradeAuthorizer(auth, port, introspector)` take it as a parameter for
one reason: the introspector holds the cache AND is the DB-provisioning path. A
cache built inside it would be per-INSTANCE, so the chat page's socket upgrade
would miss the HTTP cache its own first request filled milliseconds earlier —
precisely the pair the cache exists for — and two instances mean two provisioning
transactions racing on a colleague's first login. `wiring.test.ts` pins both
halves: exactly one `createIntrospector(` in `src/index.ts`, and NONE in either
consumer.

**Cache and single flight.** Keyed on a **sha256 of the token**, never the token
(the map is process memory a heap dump reaches). A positive entry expires at
`min(exp, now + INTROSPECTION_CACHE_MAX_MS)` — the `exp` half is correctness, the
5-minute cap is the revocation bound. Concurrent misses collapse onto one
in-flight promise.

**Three-way, not `Identity | null`, and the third value reaches the EDGE.**
`denied` (Texas answered, and the answer was no) is cached for
`INTROSPECTION_NEGATIVE_TTL_MS` (30 s) because a token string is immutable and a
retrying background tab would otherwise be a round-trip per retry. `unavailable`
— Texas unreachable, non-200, unparseable body, or the DATABASE down — caches
**nothing**, because remembering an outage keeps refusing logins for a window
after it clears, and is answered **503 with no `loginUrl`** on HTTP and on the
`/chat/ws` upgrade. It used to answer the same 401 a denial does, which is the
chat page's reload predicate: a Texas blip sent every open tab through the
sidecar and back into the service that was already failing (measured).

⚠️ **"the DATABASE down" is the outage half of that catch, not all of it.**
`resolveUser` also throws when NO `users.id` can be minted from the claims —
neither the NAVident nor the `oid` carries a legal character
(`UnmintableClaimsError`, `src/db/user-identities.ts`). That is a permanent
property of the token, and answered `unavailable` it became 503 + retryable +
cached-for-nothing: every retry from every open tab spent a fresh Texas
round-trip, a fresh provisioning attempt and a fresh log line, indefinitely. It
is classified **`denied`**, so it takes the 30 s negative cache like any other
refusal about immutable bytes. The check is STRUCTURAL
(`unmintableClaims === true` on the thrown value), not an `instanceof`: this
module's only edge to `src/db/` is the lazy `import()` inside
`defaultResolveUser`, which is what keeps it loadable with no database, and an
`instanceof` across two module instances is a false negative anyway. The
PROPERTY is the contract — renaming it silently restores the retry storm — and
`user-identities.test.ts` pins it from the throwing side.

**The cache has a HARD CAP** (`INTROSPECTION_CACHE_MAX_ENTRIES`, 4096). The
sweep only ever evicted EXPIRED rows and a denial is live for its whole 30 s
window, so the map's size was an input an unauthenticated client controlled —
measured, 5000 distinct forged tokens ⇒ 5000 live entries. Eviction takes the
SOONEST-to-expire first, so a flood of 30-second denials evicts itself before it
evicts a colleague's five-minute session.

**Three `exp` rules, all of them defects that shipped:**

- A missing, zero or garbage `exp` yielded `expiresAt: null`, which
  `src/chat/ws.ts` reads as **no cap** — the socket outlived its own credential
  (measured, still open eight seconds past it). An entra identity now defaults
  to `settledAt + INTROSPECTION_CACHE_MAX_MS`, the longest this process goes
  without re-asking Texas anyway.
- A token whose own `exp` has PASSED is **denied**, whatever `active` says.
  Measured: such a token got a 200 and provisioned a user. The cache clamped its
  TTL to `exp` so it was never REUSED, which is why it looked handled — every
  request simply asked again and was let in again.
- The socket's expiry timer is CLAMPED to `2**31-1` ms. Over that, `setTimeout`
  silently fires immediately, so a far-future `exp` closed the socket at once
  with 4401 — which the client reads as an expiry and, on entra, reloads.

**`idtyp` must be `user` when present.** A client-credentials (app) token
introspects as `active: true` WITH an `oid`, so a machine was provisioned a
`users` row and held a role, memories and threads. Absent ⇒ allowed: Texas need
not send the claim, and refusing on its absence refuses every human.

**A refusal that looked active is LOGGED** (`denialReason`, warn-once per shape).
An `active: true` body with no usable `oid` was cached as a denial in silence:
every colleague 401s while the sidecar, the pod and Texas all look healthy.
⚠️ "Per shape" means per **`kind`** (`DenialReasonKind`, two literals), never per
message: the message interpolates `idtyp`, a value that arrives in a response
body, and keying the never-sweeping `warnedReasons` set on it made the set's size
an input a caller grows — one distinct `idtyp` per token being one entry and one
log line each, i.e. unbounded in exactly the state the discipline exists to
bound. Every key put in that set must come from a closed set.

**The credential channels are per mode.** `Authorization: Bearer` is the only one
`entra` reads. `X-Muninn-Token` and `?muninn_token=` are `local`-mode channels:
in `entra` they can only carry something Texas will refuse, so reading them
spends a round-trip per forged value — and the query one also fired the
strip-redirect, which DISCARDED the credential (entra mints no cookie, so the
redirect target 401'd). The `local`-only gate travels as `IdentityDeps.localChannels`,
so the WebSocket upgrade reads the same set.

⚠️ **In `local` the ORDER is `X-Muninn-Token` → Bearer → query, and it is a
contract.** `presentedToken` reads exactly ONE channel and whatever it returns is
the credential the request is judged on — there is no "try the next one" — so
putting Bearer first (which the entra work briefly did, since Bearer is the only
channel that mode reads) meant any proxy injecting an `Authorization` header of
its own turned a request carrying a CORRECT `X-Muninn-Token` into a 401. The
operator's explicit credential beats an ambient one. `entra` is unaffected: it
returns the Bearer and never reaches the rest of the list.

**The `session` channel is refused outright**, with no Texas call. `entra` mints
no muninn cookie (`writeSessionCookie` returns early on `!config.local`), so a
`muninn_session` value can only be something a client made up — introspecting it
would hand any browser a request amplifier against the platform's auth service.

### `user_identities` (migration 073, mirrored in `db/init.sql`)

`(provider, tenant, oid) → user_id`, plus `nav_ident` / `display_name` refreshed
on every login. Three rules:

- **The match key is `oid`.** It is the only claim immutable for a person within
  a tenant; a NAVident is RE-ISSUED when someone leaves, so keying on it would
  eventually resolve two humans to one account.
- **`tenant` is provenance, never a check.** It comes from `MUNINN_TENANT` and is
  written verbatim, deliberately NOT compared against the token's own `tid`:
  Texas is the authority on which directory it introspected, and a config value
  overruling that would be a second, weaker check in front of the real one. It is
  in the key because an `oid` is unique per tenant, not globally.
- **A first login mints `nav-<navident>` lowercased, or `nav-<oid>` when the
  token carries no NAVident.** The oid fallback is not a degraded mode: the
  `claims.extra: ["NAVident"]` entry lives in another repository, so this half
  defends itself — and `resolveRole` already matches `MUNINN_ADMIN_IDENTS`
  against the oid too.

⚠️ **NOT `ON CONFLICT (id) DO NOTHING` on the `users` insert.** A taken minted id
belongs to somebody else (this oid has no identity row, or we would be on the hit
path), so swallowing the conflict provisions a newcomer *onto the previous
holder's account* — their memories, goals, threads and traces. `resolveNavUser`
detects the taken id, mints `nav-<navident>-<oid-prefix>`, logs a warning and
continues. A concurrent first login for one oid is caught as a unique violation
and retried once, which re-reads the winner's row.

**The default thread is NOT created in that transaction.** `ensureDefaultThread`
opens its own connection and takes no `sql` handle, and at first-login time no bot
has been chosen anyway. Provisioning is `users` + `user_identities` and nothing
else; the thread is created by the first listing
(`GET /chat/threads/:userId/:botName`, the caller's own only; the chat page and
the wiki reader's Explained tab both fetch it) or the first turn.

### Session expiry, client side (`src/chat/views/components/authed-fetch.ts`)

An Entra access token expires in about an hour and nothing on the page renews it,
so every open tab reaches the moment its requests are refused. Three channels,
three predicates, **one breaker**:

| channel | predicate | why it differs |
|---|---|---|
| HTTP | the 401 body's `loginUrl === LOGIN_URL_HINT` | it HAS a body, and that is the more direct evidence a login page exists |
| HTTP, body unreadable | cached `provider === "entra"` ⇒ **banner, never reload** | a proxy's own HTML 401, a `loginUrl` that is something else, and every **HEAD** (no body by definition) land here. Refused, but with no evidence a reload lands on a login page |
| `/chat/ws` | cached `provider === "entra"` | a `close` event carries a CODE and nothing else |
| `EventSource` | cached `provider === "entra"` | it exposes neither status nor body, so it cannot go through a fetch wrapper at all |

**`provider === null` means auth is off, and it never reloads.** On `ws`/`sse`
the verdict there is `ignore` — the silent reconnect those instances had before
this module existed. Banner'ing instead told readers of an auth-OFF instance,
which has no sessions, that their session had expired on any permanent stream
failure. The page render writes in the session's provider, so it is known even
when `/chat/me` fails at load. `/chat/me` is asked at init and not again, so such
a tab keeps no identity until a reload. What it shows, on `entra`:

- `/chat/me` answers a 401 whose body is not JSON, and the socket is refused: its
  probe gets a 401 too, which spends the one reload and then banners.
- That 401 with a socket that opens: the banner shows, and the next 2xx takes it
  down, because only `http` was latched. Nothing is left on screen.
- `/chat/me` keeps failing any other way (a 403, a 5xx, a transport failure, a 200
  that is not JSON): no expiry banner. A 200 that is not JSON brings the amber
  stall bar once the socket's ladder is spent.
- `/chat/me` fails at load, and a later probe gets a 401: the reload as above.

**A refused UPGRADE carries no code.** The browser reports a 401'd handshake as
an ordinary 1006 close, so the 4401 rule was structurally blind to it and the
2 s retry ran forever in silence (measured: five refused handshakes, zero
reloads, no banner). `connectWs` tracks whether the socket ever fired `open` and
PROBES `/chat/me` before retrying one that did not.

⚠️ **That probe has THREE answers, and the middle one is the only bounded path**
(`src/chat/views/components/ws-retry.ts`, `classifyChatSessionProbe`):

| probe | meaning | what the page does |
|---|---|---|
| **401** | the session is gone | the mode-conditional expiry rule — reload, or banner. Terminal |
| **2xx** | alive, and the upgrade is STILL refused | one rung of the bounded ladder below |
| anything else — **5xx**, a transport failure | an outage that says nothing about the session | retry every 2 s, **unbounded**, no rung, no notice |

The first cut asked a yes/no question ("is it alive?") and answered **yes** to
everything that was not a 401. Measured on the composed page, that spent the
whole ladder in ~12 s and then stopped permanently — under an amber "the chat
connection was refused" bar — on **muninn restarting**, on a **laptop waking
with the network still down** (every 2 s retry builds a new `connectWs` closure
whose `everOpened` is false, so post-open drops degrade into pre-open attempts),
and on the **503 an authenticating instance answers while introspection is
unavailable**. All three self-heal; none of them is a refusal.

The bounded path is the 2xx one, and only it. `src/auth/ws-upgrade.ts` answers
**403** to an origin-refused handshake while `/chat/me` answers **200**, so
"alive, and still refused" is a real state — a configuration fact (an origin
missing from `MUNINN_ALLOWED_ORIGINS`, a proxy that drops `Origin`) that never
self-heals — and the page retried it every 2 s for as long as the tab stayed
open, silently, since a refusal that is not an expiry gets no banner. That
ladder backs off over `WS_PREOPEN_BACKOFF_MS` (2 s / 4 s / 6 s), gives up, and
renders its OWN amber bar (`WS_STALLED_NOTICE_ID`) saying live updates are
unavailable, the session is still valid, and to reload. Deliberately not the
expiry banner: nothing has expired, and saying so would be the same lie the
`provider === null` rule exists to prevent. A socket that OPENED and then dropped
is untouched — still 2 s, still unbounded — because that one self-heals, and a
`ws.onopen` resets the ladder and clears the bar.

Both bars are `position:fixed; top:0`, and the expiry banner outranks the amber
one in z-index — so when both are up the amber bar is **stacked under** it
(`window.__muninnRestackNotices`, which `authed-fetch.ts` calls whenever the
banner appears or is removed) rather than hidden behind it.

The page runs `ws-retry.ts`'s own functions rather than a hand-port: `connectWs`
is a template string `tsc` cannot see, and the first cut left it indexing
`WS_PREOPEN_BACKOFF_MS` by hand beside a `nextPreOpenRetryDelayMs` only the unit
test called. `wsRetryScript()` emits the functions themselves, and the unit test
drives the emitted script through a simulated retry loop — a transport-failing
probe must grow past the ladder's length, a 2xx one must cap at it.

**A spent verdict LATCHES the channel** (`__muninnAuthLatched`). The SSE error
path used to fall through to its 3-second reconnect after a banner, re-entering
the rule every cycle and re-arming the breaker every 60 s: measured on a
permanent 403 for `/chat/events`, one reload a minute forever.

⚠️ **A latch has to be RELEASABLE, and for one round it was not.** Its only
release was the successful-`/chat/me` clear, whose sole caller is init — so a
latch set *after* init lived for the life of the tab. Measured on a `local`
instance, where the verdict is a banner and there is no reload to re-run init:
ONE transient `/chat/events` failure killed the stream permanently and left
"your session expired" over a session that was fine, where the pre-latch page
recovered in 3 s. There are four releases now, and the ones added are driven by
evidence rather than by a timer:

| release | latch | banner |
|---|---|---|
| a successful `/chat/me` (`__muninnClearAuthReloadStamp`, init) | cleared | left |
| `reconnectChatSse()` → `__muninnAuthReleaseLatch('sse')` | cleared | left — a request is not an outcome |
| the stream/socket OPENS → `__muninnAuthChannelRecovered(channel)` | cleared | removed, **but only once NO channel is still latched** |
| a **2xx through `authedFetch`** → `__muninnAuthChannelRecovered('http')`, only while `http` is latched and only from a request started after the latch | cleared | same rule |

That third condition is the non-obvious half: the banner is one page-level bar
shared by three channels, so an SSE recovery clearing it while a 4401'd socket
is still refused would hide a live expiry behind a stream that happens to work.

⚠️ The fourth row exists because **`http` has no `open` event**, so for one round
it had no release at all: the other two are a stream opening and an explicit SSE
reconnect, neither of which a `fetch` can produce. A latched `http` therefore
pinned the shared banner up for the life of the tab — and blocked every OTHER
channel's recovery from taking it down, since that clear requires nothing to be
latched. A 2xx is the http channel's own open evidence, and it is consulted only
while `http` is latched, and only from a request started after the latch: on an
ordinary page every response would otherwise be a second, decision-free door onto
removing someone else's banner, and an older response says nothing about now.

**Accepted, not fixed: a FLAPPING stream on an `entra` instance.** The releases
are evidence-driven, so open → error → open → error re-enters the rule every
cycle, each error being a fresh unlatched refusal whose `entra` verdict is a
reload. The breaker is the bound: **at most one reload per 60 s window per tab**
while the flapping lasts, with a banner in between. The alternative is a failure
COUNTER that outlives a genuine recovery — which is precisely the un-releasable
latch above — and this shape converges the moment the stream settles either way.

NB the SSE handler reads `readyState`
BEFORE closing the stream — `close()` sets it to 2, so a state read afterwards
reports every transient reconnect as permanent (that reorder shipped, briefly,
and the e2e suite caught it).

**The banner is a fixed page-level bar**, not a child of `#chatMessages`:
`clearChat()` and `loadThreadMessages()` both assign that container's
`innerHTML`, so the old banner vanished on the next thread or bot switch while
the session was still expired.

`authedFetch` is a `window.`-installed global — every client script on the chat
page is an inline `<script>` template string, so there is no module graph to
import through (the `window.__muninnViewerId` precedent) — and it is interpolated
FIRST, ahead of every other script constant. It is transparent: same arguments,
same promise, same response object, and the 401 body is read off a CLONE. A unit
test refuses any bare `fetch(` under `src/chat/views/`; three call sites reach the
page from SHARED `src/dashboard/views/` modules and are dispositioned in that
test rather than converted (they serve five other pages with no `authedFetch`).

**The breaker is a TIMESTAMP, not a boolean** — a boolean gives one transparent
re-login and then a static banner for every later hourly expiry. At most one
reload per 60 s across all three channels. It is kept in `sessionStorage` AND in
a module-scope variable, because `sessionStorage` THROWS in a context that blocks
site data and `armReload` used to return `true` on that throw — the breaker was
inert exactly where nobody could see it (measured: 11.5 reloads per second).
⚠️ **It is per TAB**, which is the right scope for "each tab gets its own one
reload" and means ten open tabs can spend ten reloads in one window.

⚠️ The successful-`/chat/me` clear releases the LATCHES but is
**window-guarded for the stamp**: it drops the stamp only when it is already
outside the window, so it can never SHORTEN the breaker. That is what keeps a
PARTIAL refusal bounded — in the measured case `/chat/me` answers 200 while
`/chat/events` answers 403, so an unconditional clear would re-arm the budget on
every page load. (Review round 1 asked for the clear to be unconditional; it is
not, and this is why. The latch release is what that finding actually needed.)

## Operator notes for a `local` instance (config traps PR C created)

None of these refuse the boot, and all three are silent until someone uses the
feature — which is why they are written down here rather than left to be found.

- **`MUNINN_LOCAL_USER` should be one of the bot's chat-config users.** With auth
  off, `POST /api/research/chat` and `POST /api/wiki/ask/chat` fall through to
  `botUsers[0]` when no id is named. Under a session the id is ALWAYS supplied,
  so if the pinned identity is not a member of `bots/<name>/`'s users, every one
  of those requests is a permanent `needsUser` 400. Nothing cross-checks this at
  boot.
- **`MUNINN_LOCAL_USER` should match `/^[a-zA-Z0-9_-]+$/`.** It becomes a path
  segment on `/chat/reports/*` and `/chat/specs/*`. An id with `.`, `@` or `:`
  makes those six routes 400, and the chat client reads that as "no saved
  report" and disables the buttons. `resolveAuthConfig` warns once at boot.
- **The four Chrome extensions in `extensions/` do NOT work on an authenticating
  instance, and allowlisting their origin does not change that.** Allowlisting
  `chrome-extension://<id>` in `MUNINN_ALLOWED_ORIGINS` fixes the CORS header and
  the origin check, but the extensions' capture and research routes are NOT in
  the user zone — measured, they answer 403 by ZONE for role `user` however the
  origin is configured — and `requireOwnUser` refuses the Jira extension's
  claimed `userId` on top of that. This is a documented residual (see *What this
  does not close*): the user zone is derived from the composed chat page, and the
  extension routes are deliberately NOT re-zoned into it, because they carry no
  token and `entra` could not authenticate them regardless.

## The zone model — which routes a role may call

`zones.ts` is **pure data plus one pure function**; `zone-middleware.ts` is its
only request-facing consumer, mounted THIRD on the top-level app in
`src/index.ts` (after auth, after origin, before both `app.route()` calls).
Mounting it inside `createDashboardRoutes` would miss the `/chat` sub-app, which
is the one surface the user zone is written around.

**Order: a short deny list, then two allowlists, then default-deny.**

1. **The deny list** — routes that sit UNDER a user-zone prefix and must not be
   admitted by it. Today exactly the `/chat/bot-preferences/:botName/default-user`
   trio (GET, PUT, and its OPTIONS preflight — reachable from a loopback request,
   where the bypass supplies an identity and zones run: measured, OPTIONS from
   loopback answers 403 here, not 401; through a proxy a credential-less preflight
   is 401'd by auth first). They set
   BOT-GLOBAL state, so there is no "own" version. `GET` implies `HEAD`, because
   Hono dispatches `HEAD /x` to the `app.get("/x")` handler and RUNS its body.
2. **The open zone** — `/api/live`, `/api/ready`, `/favicon.svg`, `/favicon.ico`,
   `/theme-lab.js`, `/marked.min.js`. The first two are additionally in
   `AUTH_EXCLUDED_PATHS`; the favicons and the two scripts authenticate like
   everything else and merely need no role (the lab writes only the viewer's
   localStorage).
3. **The user zone** — `/chat` and `/chat/*`, the `/simulator` compat redirects,
   `/` (role-aware in the HANDLER: a `user` is 302'd to `/chat`, or to the wiki
   under `MUNINN_PROFILE=nais`: `startWikiHref`), and the
   dashboard routes the composed chat page fetches. All but the two
   `/api/search/` reads were already owner-guarded, so this is enumeration
   rather than new protection. **Plus, under `MUNINN_PROFILE=nais` only, the
   wiki read slice** (`WIKI_READ_SLICE_PATHS`: `/wiki`, the page's hashed
   script and stylesheet `/wiki/assets/:file` — a one-segment pattern, never a
   prefix — and
   `/api/wiki/{pages,page,page/provenance,related,decision-chain,ref,html,graph,areas,quiz}`, GET/HEAD only; `areas` serves an areas map without the owner's «Without me» name; `quiz` filters the fag quiz's bank for the viewer's answer groups on the server),
   plus the slice's writes: GET/HEAD and POST on the exact path
   `/api/wiki/answers` (`WIKI_READ_SLICE_METHOD_ENTRIES` — rows of `{methods,
   path}`, the deny list's shape read the other way; answer cards PR 5), and
   POST on `/api/wiki/quiz/verdict` (fag quiz P2; the handler refuses a viewer
   in no answer group) and `/api/wiki/start-search` (the first page's search box;
   it writes nothing; its «Ask the bot» posts to `/chat/questions`, in the zone by `/chat/`, which reads an id from the body only with auth off). The exports, their confirms and the redact under
   `/api/wiki/answers/*` and `/api/wiki/quiz/export*` are exact-path misses, so
   they stay default-deny, and PUT/DELETE/OPTIONS on those paths too. The zone middleware is told at mount (`createZoneMiddleware(auth, { wikiReadSlice
   })`, from `servesWikiReadSliceOnly`); on a default-profile instance those
   paths stay admin, because there they are the operator's reader over every
   registered wiki with the host path in the page.
4. **Everything else is admin**, and default-deny is the point: a route added
   next month arrives CLOSED. That is the inverse of the claimed-id inventory,
   which can only report what it knows to look for.

**Entries are exact paths or `/`-suffixed prefixes, and the distinction carries
the design.** `/api/goals/` admits `/api/goals/<user>` and does NOT admit
`/api/goals` — so every unfiltered collection read stays admin while its
owner-guarded sibling is reachable. `/api/memories/by-user` is a separate
registration beside `/api/memories`, which is why the audited-path list carries
both.

**The user zone is derived, not remembered.** `zone-inventory.ts` extracts every
same-origin URL from `renderChatPage()`'s output — bundles included, and by
taking every path-shaped literal rather than grepping `fetch(`, which misses
`<link rel="icon">`, `EventSource`, `new WebSocket` and every non-literal call
site — and `chat-page-zone-inventory.txt` gives each a disposition that is then
CHECKED against `decideZone`. A fetch added to the chat client lands as an
unassigned row rather than as a panel that quietly stops filling. The cost is
that path FRAGMENTS (`'/chat/threads/' + id + '/auto-respond'` yields both
halves) appear too; they are dispositioned rather than filtered, because a filter
is where a real route would hide.

**`GET /api/events` is not in the user zone**, and its own `resolveRole` denial
stays: the zone is the second lock, not a replacement.

**The socket carries no zone decision.** `/chat/ws` and `/simulator/ws` are
handled inside `Bun.serve`'s `fetch` before `app.fetch`; they are `/chat/*`
surfaces, already identity-authenticated and owner-scoped. `createWsUpgradeAuthorizer`
still resolves a ROLE (it rides `ws.data`), through the same `resolveGrantedRole`
the HTTP path uses — threading `MUNINN_LOCAL_ROLE` through only one call site
would leave HTTP `admin` and the socket `user` for one credential.

### The admin audit trail

`audit.ts` writes an `activity_log` row for the two ways an admin reaches
somebody else's data, alongside the LogTape lines that already existed:

- **Passthrough** — an id-addressed guard let an admin through
  (`requireOwnUser`, `requireOwnedResource`). The row names reader AND owner.
  Deduped per (reader, kind, resource) per 5 minutes: it hooks
  `requireOwnedResource`, which sits on polled routes (`GET
  /api/jira/drafts?thread=`, `GET /api/traces/:id`), so an operator watching a
  colleague's thread would otherwise write one row per poll tick.
- **Collection read** — one of the nine unfiltered collection paths (eight
  collections; `memories` has two, `/api/memories` and `/api/memories/by-user`),
  or the usage page and its JSON (`/usage`, `/api/usage`). The row names reader and ROUTE, and is deduped per (reader, route) per 5
  minutes, because `/api/traces` is polled every 15 s by every open `/traces`
  tab. Hooked in ONE
  place — a path list in the zone middleware, the `SIDE_EFFECTING_GETS` idiom —
  and written BEFORE the handler runs, so an attempted read that 404s still rows.

Two properties that are easy to get wrong: the row type is **`system`**, because
`activity_log.type` carries a DB CHECK and `ActivityLog.push` persists
fire-and-forget with a swallowed `.catch`, so a TS-only `"audit"` value would
compile, render on the live feed and never reach the table (`src/db/auth-audit.test.ts`
reads the rows back OUT of the database for exactly that reason); and the whole
thing is **gated to `entra`**, since on a `local` instance every row would be the
operator auditing themselves on their own feed.

## What this does not close

- **The READ collections still return everyone's rows** — `GET /api/traces` (the
  list), `GET /api/tasks`, `/api/watchers`, `/api/goals`, `/api/memories`,
  `/api/threads`, `/api/users`. They are admin-only now and audited, but they are
  not FILTERED: an admin still gets every user's rows from one call, and
  `GET /api/tasks` returns another user's task `prompt` verbatim. That is the
  admin zone working as specified, not a leak — but the day there is more than
  one operator it becomes one.
- **The four claimed-`userId` routes are admin-zone, not guarded.**
  `GET /api/messages/:userId`, `GET /api/users/:userId/overview`,
  `POST /api/users` and `PUT /chat/bot-preferences/:botName/default-user` still
  take a client-named id; what changed is that role `user` can no longer call
  them. An "own" version of each is meaningless, so the zone IS the answer.
- **The `/traces` page lists traces it cannot open.** `GET /api/traces` is
  unfiltered while `/api/traces/:traceId` is owner-guarded, so on a `local`
  instance an admin sees rows whose spans answer empty. The waterfall SAYS so;
  filtering the list is a separate change.
- **On `nais`, every colleague is led into `/chat`.** `GET /` sends role `user`
  to `/wiki?wiki=<name>` when a bot's `startPage` names a served wiki, else to
  `/wiki` (`startWikiHref`), and `renderNav` links Wiki, Chat and,
  when a served wiki has a usable bank, Quiz. #683 kept chat unlinked while
  retention on `messages` was unsettled. The sweep is off unless
  `CHAT_TEXT_RETENTION_DAYS` is set, so a pod that links chat must set it.
  Closing chat on the pod is a zone change (`USER_ZONE_PATHS`), not a nav
  change.
- **A resource guard's owner is a `users.id`, and `local` mode pins ONE.** So on
  an authenticating instance at the DEFAULT `MUNINN_LOCAL_ROLE=user`, the
  operator's own Telegram-owned traces and threads answer 404 to their own web
  session — the guard keys on the id, and the pinned `user`-role session does not
  own those rows. This IS lifted by `MUNINN_LOCAL_ROLE=admin`:
  `decideResourceAccess` returns ALLOWED for role `admin` before any owner
  comparison, so an admin operator reads every row whatever its owner. See the
  PR D section above.
- **`MUNINN_ADMIN_IDENTS` is still inert in `local` mode.** The pinned identity's
  role comes from `MUNINN_LOCAL_ROLE`, never from the allowlist. In `entra` it IS
  the role source, matched against the token's own `NAVident`/`oid`.
- **Role in `entra` is the env allowlist, not a group claim.** `MUNINN_ADMIN_IDENTS`
  is a redeploy to change and carries no group membership; sourcing the role from
  an Entra `groups` claim is a later change, and `resolveRole` is the single seam
  it moves through.
- **There is no in-app login allowlist: muninn provisions anyone Texas
  accepts.** Every `active: true` human token with an `oid` gets a `users` row
  on first sight. What decides WHO MAY LOG IN is the nais sidecar's own group
  gate (`allowAllUsers: false` plus the AAD group in the manifest, which lives
  in another repository) — so on an instance whose manifest says
  `allowAllUsers: true`, every colleague in the tenant is provisioned an
  account with role `user`. Deliberate: a second allowlist here would be a
  weaker copy of a check the platform already makes, and it would fail closed
  in the wrong place (an operator adding someone to the group would then also
  have to redeploy muninn).
- **`aud` is not validated here, and that is an assumption about Texas.** Texas
  introspects a token FOR THIS APPLICATION's client id, so a token minted for a
  different audience is expected to come back `active: false`. muninn does not
  check the claim itself. If that assumption is ever wrong, any token in the
  tenant would authenticate here — it is written down rather than defended
  twice, for the same reason `tenant` is provenance and not a check.
- **A re-issued NAVident inherits admin from `MUNINN_ADMIN_IDENTS`.** The
  allowlist is matched against the token's own `NAVident` AND `oid`, and a
  NAVident is re-issued when someone leaves: the newcomer who takes it resolves
  to `admin` on their first login. The linking TABLE is safe (it keys on `oid`
  and mints a collision id rather than adopting the account), but the role
  allowlist has no such protection. **Prefer `oid` entries** — the boot refusal
  now says so, and so does the env-var row in the `muninn-env` skill.
- **A revoked token keeps working for up to `INTROSPECTION_CACHE_MAX_MS`** (5
  minutes). That is the price of not asking Texas once per request; the socket's
  own cap is the token's `exp`, which the cache never extends past.
- **The loopback bypass is unchanged, and so are its limits.** It grants role
  `user` and nothing promotes it; an L4 forward still makes every client look
  local, which now means every client gets a `user`-role session rather than an
  admin one. That is a smaller blast radius, not a fix.
- **Credential guessing is not rate-limited**, and `LOCAL_TOKEN_MIN_LENGTH` is a
  length check only: a 16-character passphrase boots. Use `openssl rand -hex 24`.
- **An unauthenticated browser gets raw 401 JSON, not a login page.** There is
  still no login route — `AUTH_EXCLUDED_PATHS` carries only the two health
  endpoints, and the middleware itself is what accepts the secret.
- **The user-zone search reads are NOT bot-scoped.** `GET
  /api/search/collection/:col/documents` and `GET /api/search/document/:col/:id`
  are in the user zone (the chat page fetches them) but take ANY collection name,
  so role `user` reads every huginn collection's document bodies — internal
  Confluence included — not just the selected bot's `wikiCollections`. The user
  zone is wider than the chat-page fetch it was derived from, and the exposure
  predates the zone model; scoping these two routes to the caller's bot is a follow-up.
- **`GET /chat/bots` (user zone) discloses filesystem layout and the prompt
  corpus.** It returns each bot's absolute server `dir` path and full prompt
  bodies, so any colleague on `entra` reads muninn's directory layout and every
  persona/system prompt. A follow-up should trim the payload; not re-zoned,
  because the chat page needs the bot list.
- **`POST /chat/mcp-status/:botName/refresh` (user zone via the `/chat/` prefix)
  is a bot-global side effect at role `user`.** It re-probes / re-spawns every
  MCP server for the bot — a process-spawn amplifier, the same class as the
  `default-user` deny-list entries — but the inspector panel fetches it, so
  denying it degrades a user-zone feature. Needs a product decision, not a
  reflexive deny.
- **The four `extensions/` Chrome extensions have no config remedy on an
  authenticating instance.** Their capture/research routes are denied by the zone
  model (not in the user zone), allowlisting the origin does not lift it (F5
  above), and they carry no token so `entra` could not authenticate them
  regardless. Deliberately NOT re-zoned — the user zone is the composed chat
  page's surface.

`src/index.ts` logs all of this at boot in an authenticating mode rather than
letting the mode's presence imply a boundary it does not have.

## Wiring

Three middlewares, in this order, inside the `isAuthenticatingMode` branch on the
TOP-LEVEL app and before both `app.route()` calls:
`createAuthMiddleware` → `createOriginMiddleware` → `createZoneMiddleware`. Each
answers a different refusal — 401 "you are not logged in", 403 "this side effect
did not come from a page of mine", 403 "you are not an operator" — and the order
is what keeps them distinguishable: zones LAST because a request with no identity
has no role. `src/auth/wiring.test.ts` pins all three by reading the file, since
every one of them fails silently and in the fail-OPEN direction.

`src/index.ts` must call `app.fetch(req, server)` — `hono/bun`'s `getConnInfo`
reads the peer address off that second argument, and without it the loopback
bypass is **inert**, which turns a wrong secret into a lockout. The middleware
logs an error once if it ever cannot resolve a peer. `src/auth/middleware.test.ts`
drives a real `Bun.serve` for exactly this reason: a hand-built `app.request()`
cannot exercise that wiring at all.


<!-- moved out of the root CLAUDE.md by /doctor on 2026-09-08 -->

## The `Auth` entry from the root `CLAUDE.md` module table

The `MUNINN_AUTH` switch, PR C's claimed-id guard and PR D's resource guard. `mode.ts` (the modes + every fail-closed boot refusal; `AUTH_ZONES_IMPLEMENTED` is now `true`, so `entra` BOOTS — the two entra asserts, `NAIS_TOKEN_INTROSPECTION_ENDPOINT` + `MUNINN_TENANT`, went live with it), `introspect.ts` (the seam: one interface, `token → identity | null` — the local shared-secret one, plus `createEntraIntrospector`: a Texas introspection POST (`identity_provider: "azuread"`, `active === true` the only accepted answer) behind a **token-hash-keyed cache** expiring at `min(exp, now + 5 min)` and a **single flight**. It is BUILT ONCE in `src/index.ts` and injected into both `createAuthMiddleware` and `createWsUpgradeAuthorizer` — a per-instance cache would make the chat page's socket upgrade miss the HTTP cache its own first request just filled, and in entra mode the introspector is also the DB-provisioning path, so two instances race two first-login transactions. Its answer is THREE-way internally: a definitive `active:false` caches 30 s, an OUTAGE — Texas unreachable, non-200, or the DB down — refuses and caches nothing. The `session` cookie channel is refused with no Texas call at all, since entra mints no muninn cookie), `session.ts` (the signed local cookie), `role.ts` (`resolveRole`), `middleware.ts` (the top-level Hono middleware — it TAKES the introspector rather than building one — plus `resolveRequestIdentity` — the whole identity decision over primitives, so the WebSocket upgrade grants exactly what HTTP grants rather than reading the three credential channels a second time), `guard.ts` (`requireOwnUser`: the session id beats a claimed `:userId`/`body.userId`/`username`; returns a RESULT rather than throwing, because most call sites sit inside a `catch → 500` that would swallow an `HTTPException`), `origin.ts` (the global CSRF check, mounted in every mode with a looser `off` shape — scoped to side effects, not methods, with `SIDE_EFFECTING_GETS` enumerating the one-time consume, the synthesis GET, the wiki egress/amplifier GETs, the MCP-status probe and the two WS upgrade paths), `cors.ts` + `policy.ts` (the per-site `Access-Control-Allow-Origin` disposition: an echoed accepted origin in every mode, never `*` — with auth off, loopback, any `chrome-extension:` origin or the optional allowlist), `inventory.ts` + `claimed-id-inventory.txt` (the route inventory as a re-derived COMMAND with a disposition per row, not a remembered count) — PR D's two: `resource-guard.ts` (`requireOwnedResource(c, kind, id)` over seven kinds — `conversation`/`thread`/`message`/`trace`/`jiraDraft`/`scheduledTask`/`watcher` — answering **404, never 403**, since a web conversation id is derivable; it returns a VERDICT rather than a Response so the call site denies with the expression it already had and a refusal is byte-identical to a genuine miss, and it is always called BEFORE the side effect; plus `filterToOwner` for `GET /chat/conversations`) and `ws-upgrade.ts` (the `/chat/ws` + `/simulator/ws` handshake, the one surface no Hono middleware can see — identity via `resolveRequestIdentity`, origin via `decideOrigin` with the same CONFIGURED accepted set; **do not write a second origin check there**) — and the ZONE model's four: `zones.ts` (pure data + `decideZone`: a short deny list, the open zone, the user zone, then **default-deny**, so a route added next month arrives CLOSED; entries are exact paths or `/`-suffixed PREFIXES, which is what keeps `/api/goals/:userId` in the user zone while the unfiltered `/api/goals` list stays admin), `zone-middleware.ts` (the consumer, mounted THIRD on the top-level app in `src/index.ts` — after auth so a credential-less request is 401 not 403, after origin, and before both `app.route()` calls so the `/chat` sub-app is covered), `audit.ts` (the `activity_log` rows for an admin passthrough and an admin collection read — type **`system`**, since `activity_log.type` has a DB CHECK and `ActivityLog.push` swallows its `.catch`; the collection half is deduped per (reader, route) per 5 min and hooked in ONE place, the middleware's path list) and `zone-inventory.ts` + `chat-page-zone-inventory.txt` (every same-origin URL the COMPOSED chat page references, extracted from `renderChatPage()`'s output and dispositioned — the user zone is an allowlist, so a fetch added to the chat client must land as unassigned work rather than as a panel that quietly 403s). A NULL-owner row is admin-only, relaxed in `local` mode where there is one human. Still open: the admin-zone collection reads return **everyone's** rows (admin-only + audited, not filtered). (Role `user` sees no operator nav: `renderNav` gives it Wiki, Chat and Quiz on nais, nothing elsewhere.) **PR 2's two:** `src/db/user-identities.ts` + migration 073 (`user_identities`, keyed `(provider, tenant, oid) → user_id`, mutable claims refreshed on every login) — the match key is **`oid`**, the only claim immutable for a person in a tenant, because a NAVident is RE-ISSUED and keying on it would eventually resolve two humans to one account; `tenant` comes from `MUNINN_TENANT` and is **provenance, never compared against the token's `tid`**; a first login mints `nav-<navident>` lowercased, or `nav-<oid>` when the token carries no NAVident (the manifest's `claims.extra` lives in another repo, so this half defends itself, and `resolveRole` matches the oid too); and the `users` insert is deliberately **NOT `ON CONFLICT DO NOTHING`** — a taken minted id belongs to someone else, so a `DO NOTHING` would provision a newcomer onto the previous ident-holder's account; the collision takes a `-<oid-prefix>` suffix and a warning. The default thread is created LAZILY on the first thread listing or turn, never in that transaction. And `src/chat/views/components/authed-fetch.ts` — the client half: `window.authedFetch` (every fetch under `src/chat/views/` goes through it; a unit test refuses a bare `fetch(`) plus **three channels with three predicates and ONE breaker** — HTTP reloads when the 401 body's `loginUrl` is `/oauth2/login`, the socket and `EventSource` on the cached `provider === "entra"` (neither can read a body), at most one reload per 60 s from a `sessionStorage` TIMESTAMP whose clear is window-guarded so it can never shorten the breaker. ⚠️ The loopback bypass's proxy-header check is the load-bearing part, and `MUNINN_LOCAL_ROLE` deliberately does NOT reach it: **read `src/auth/CLAUDE.md` before touching it, before adding a route that reads a client-supplied `userId`, before adding one addressed by a resource id, or before adding a route the chat page fetches**.

## `MUNINN_AUTH` — the full entry from the root `CLAUDE.md` env table

Who-is-calling switch (and, since PR D, a whose-row-is-it switch). `off` (default) mounts **no identity middleware** — only the origin/CSRF guard in its `off` shape (on HTTP and the `/chat/ws` upgrade) and an echoed, never-`*` CORS header — and one boot rule: an instance with `NAIS_CLUSTER_NAME` set now refuses to boot rather than come up unauthenticated. `local` puts ONE pinned identity behind a shared secret (`MUNINN_LOCAL_TOKEN` + `MUNINN_LOCAL_USER`), the shape for a single human's instance reachable beyond loopback. `entra` is the NAV path and it **boots**: every credential is a Bearer access token introspected against `NAIS_TOKEN_INTROSPECTION_ENDPOINT` (one call per token, cached ≤5 min and single-flighted across the HTTP and WebSocket paths), the claims are linked to a `users` row through `user_identities` (migration 073) keyed on the token's `oid`, role comes from `MUNINN_ADMIN_IDENTS` matched against `NAVident`/`oid`, no muninn cookie is minted (the sidecar owns the session), and memory/goal extraction is force-disabled for such accounts. It requires `MUNINN_TENANT` and the introspection endpoint or it refuses to start. An unrecognised value throws rather than degrading to `off` — the inverse of `optionalEnvFlag`'s rule, because here a typo means "open". A **direct** loopback request bypasses auth and no config can revoke that (a wrong secret must never lock the operator out) — ⚠️ but a same-host reverse proxy makes remote requests *look* loopback, so the bypass also requires the absence of forwarding headers (`x-forwarded-*`, `forwarded`, `via`, `tailscale-*`, `cf-*`, …). That test is on the PEER ADDRESS, so it is **blind to an L4 forward** — `tailscale serve --tcp`, an nginx `stream` block, `ssh -L`, `socat`, a bare `proxy_pass` with no `proxy_set_header` — behind which every client gets the pinned identity with no credential, and it does not exist at all under docker-compose (`DASHBOARD_HOST=0.0.0.0`), where a forgotten token IS a lockout. **Read `src/auth/CLAUDE.md` before touching that check or exposing an instance.** Claimed `userId`s are closed on every route that HAS an "own" version (PR C — four admin-zone routes still take one, listed in `src/auth/claimed-id-inventory.txt`), the id-addressed routes resolve their owner from the row and the `/chat/ws` upgrade is authenticated and owner-scoped (PR D). **Role is now enforced too** (`src/auth/zones.ts`): role `user` reaches `/chat` and the routes that page calls; every other route — `/traces`, `/models`, `/plans`, `/agents`, `/logs`, `/api/prompts/:traceId`, the unfiltered collection reads — answers 403, and `GET /` redirects a `user` to `/chat` (to `/wiki` under `MUNINN_PROFILE=nais`, on the wiki a `startPage` names if any, whose user zone also holds the wiki read slice). Only `/api/live` and `/api/ready` are reachable with no credential. ⚠️ Three operator consequences of turning this on, all by design and all easy to read as bugs: a `local` identity is role `user` **unless `MUNINN_LOCAL_ROLE=admin`**, so by default the whole operator dashboard is 403 and `GET /api/events` is denied to EVERYONE (the activity feed and `/agents` live zone freeze at Disconnected; the chat page is unaffected, it uses `/chat/events`); that promotion does NOT apply to a credential-less loopback request, so a browser running ON the muninn host stays `user` and the dashboard must be reached through the proxy or with the token on the request; and the session is ONE `users.id`, so at the default `MUNINN_LOCAL_ROLE=user` a trace or conversation owned by a different `users.id` — a Telegram bot's user row — answers 404 to the operator's own web session (`MUNINN_LOCAL_ROLE=admin` on a credential channel lifts it).

## `MUNINN_LOCAL_TOKEN` — the full entry from the root `CLAUDE.md` env table

The shared secret, min 16 chars (`openssl rand -hex 24`). Presented on `X-Muninn-Token`, `Authorization: Bearer` or `?muninn_token=` and exchanged for a signed `muninn_session` cookie (`HttpOnly`, `SameSite=Lax`, 7 days); the cookie never carries the secret, and rotating this invalidates every session.

## `MUNINN_LOCAL_USER` — the full entry from the root `CLAUDE.md` env table

The single `users.id` every local session acts as. Optional `MUNINN_LOCAL_NAME` is its display name. Resolves to role `MUNINN_LOCAL_ROLE` (default `user`; `admin` only for a credential-channel request — a browser on the host stays `user`), see the row below and `src/auth/CLAUDE.md`.

## `MUNINN_LOCAL_ROLE` — the full entry from the root `CLAUDE.md` env table

The role the pinned `local` identity resolves to — `user` or `admin`; anything else refuses the boot **in `local` mode** (it is validated only there — a typo under `off`/`entra` is silently ignored, since parsing runs inside the `local` branch, the same scoping as `MUNINN_LOCAL_TOKEN`). This variable only ever GRANTS, so a typo degrading to `user` would be a silent lockout while `…=admin` sits in `.env` looking correct. It exists because the zone model's default-deny, plus `MUNINN_ADMIN_IDENTS` being inert in `local` mode, leaves **no admin identity reachable on a `local` instance** — so without it the operator's own dashboard is permanently 403. ⚠️ It is honoured only for an identity established from a CREDENTIAL channel (a token, or a session cookie), never for one the loopback bypass granted: the bypass hands out the pinned identity with no secret and is blind to an L4 forward, so promoting it would be full admin over every user's data to anyone behind `ssh -L`/`socat`/`tailscale serve --tcp`. Consequence: a browser on the muninn host resolves through the bypass and stays `user` — reach the dashboard through the proxy, or from the host with the token on the request.

## `MUNINN_ADMIN_IDENTS` — the full entry from the root `CLAUDE.md` env table

Comma-split role allowlist, matched case-insensitively on trimmed values against **both** `NAVident` and `oid`. ⚠️ **Prefer `oid` entries.** A NAVident is RE-ISSUED when someone leaves, so the newcomer who takes it resolves to `admin` on their first login — the `user_identities` table is keyed on `oid` and refuses to adopt the account, but this list has no such protection. Non-empty is a boot requirement, but it is **INERT in `local` mode** — the pinned identity's role comes from `MUNINN_LOCAL_ROLE`, never from this list; in `entra` it IS the role source, matched against the token's own claims.

## `NAIS_TOKEN_INTROSPECTION_ENDPOINT` — the full entry from the root `CLAUDE.md` env table

The Texas sidecar's token-introspection URL. Every credential on an `entra` instance is validated by a POST to it (`{identity_provider: "azuread", token}`); muninn never verifies a JWT signature itself. Non-empty is a boot requirement in that mode. Answers are cached per token for `min(exp, now + 5 min)` and concurrent misses are single-flighted, so an HTTP request and a `/chat/ws` upgrade on one token cost ONE call.

## `MUNINN_TENANT` — the full entry from the root `CLAUDE.md` env table

The directory the `oid` claims come from, written verbatim into `user_identities.tenant`. **Provenance bookkeeping, never a check** — it is deliberately not compared against the token's own `tid`, since Texas is the authority on which directory it introspected and a config value overruling that would be a second, weaker check in front of the real one. It is part of the identity KEY because an `oid` is unique per tenant, not globally. Non-empty is a boot requirement in that mode.

## `MUNINN_ALLOWED_ORIGINS` — the full entry from the root `CLAUDE.md` env table

Comma-split origin allowlist, normalised through `normalizeOrigin`; `*` and unparseable entries are dropped (a wildcard is the fail-OPEN direction), so a wildcard-only value reaches the boot assert as "empty" and refuses. Browser-extension origins (`chrome-extension://<id>`, `moz-extension://<id>`) are accepted — `new URL(…).origin` answers the opaque `"null"` for those, so without the special case the four Chrome extensions in `extensions/` could not be allowlisted at all and PR C's origin check would refuse every one of them. **Enforced by the global origin/CSRF check and the CORS disposition** (`src/auth/{origin,cors}.ts`) **and on the `/chat/ws` + `/simulator/ws` upgrades** (`src/auth/ws-upgrade.ts`, PR D — the upgrade runs before `app.fetch`, so it calls `decideOrigin` with the same configured accepted set rather than a second check). **Also read with auth off**, where it is optional and only ADDS accepted origins to the off-mode origin guard and CORS echo — the extensions and same-origin pages pass there without it, and an empty value never refuses the boot.
