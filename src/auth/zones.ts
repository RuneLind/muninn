/**
 * The zone model: **which routes a role may call.**
 *
 * Until this file existed, `src/auth/CLAUDE.md`'s "what this does not close"
 * opened with the sentence "There is no zone middleware, so an authenticated
 * `user` still reaches /traces, /agents, /logs, /models and the rest of the
 * operator surface." That is what this file closes. It was the last thing
 * `MUNINN_AUTH=entra` waited on inside muninn. It is no longer waiting: the
 * Texas token introspector (`introspect.ts`) and the `user_identities` link
 * (migration 073) shipped, `AUTH_ZONES_IMPLEMENTED` is `true`, and every rule
 * below is what an authenticated NAV colleague is actually held to.
 *
 * ## Shape: a short deny list, two allowlists, and default-deny
 *
 * Evaluated in that order, and the order is the whole design:
 *
 *  1. **The deny list.** A handful of routes that sit UNDER a user-zone prefix
 *     and must not be admitted by it: what only the chat's Details panel
 *     asks for, and the
 *     `/chat/bot-preferences/:botName/default-user` trio (GET, PUT and its
 *     OPTIONS preflight), which lives inside `/chat/*` but sets BOT-GLOBAL state
 *     (`claimed-id-inventory.txt` calls it `admin-zone` for that reason).
 *  2. **The open zone.** Reachable with no credential at all — the two health
 *     endpoints — plus the two favicon paths, which need an identity but no
 *     role. Kept tiny on purpose: an entry here is a route nothing protects.
 *  3. **The user zone.** The routes the composed chat page actually calls,
 *     enumerated. `src/auth/chat-page-zone-inventory.txt` is the derived proof
 *     that the list covers the page and nothing more.
 *  4. **Everything else is admin.** Default-deny is what makes a route added
 *     next month arrive CLOSED rather than open — the inverse of the
 *     claimed-id inventory, which can only report a route it knows to look for.
 *
 * ## Two things this file deliberately is not
 *
 * It is **pure data plus one pure function**, so the decision is unit-testable
 * without a Hono context, a server or a database; `zone-middleware.ts` is the
 * only consumer that touches a request. And it decides **role**, never
 * authentication: `createAuthMiddleware` has already answered 401 for a request
 * with no credential by the time this runs, which is why a zone refusal is
 * always a 403.
 */
import type { AuthRole } from "./role.ts";

/** Liveness: dependency-free, answers whether the process is up. */
export const HEALTH_LIVE_PATH = "/api/live";
/** Readiness: pings the database, so it answers whether the process can serve. */
export const HEALTH_READY_PATH = "/api/ready";

/**
 * The wonderwall sidecar's login path, as ONE constant.
 *
 * It is written by `unauthenticatedBody` (`middleware.ts`) into every `entra`
 * 401 and READ by the chat page's HTTP expiry predicate
 * (`src/chat/views/components/authed-fetch.ts`): a 401 whose `loginUrl` is this
 * exact string is the evidence that reloading lands on a login page. Producer
 * and consumer sat in different files as hand-copied literals, plus a third and
 * fourth copy in their tests — four places for one string that a sidecar
 * upgrade could move. It lives here because this module is a leaf (one type
 * import), so the browser-script builder and a Playwright spec can both import
 * it without dragging the Hono middleware in.
 */
export const LOGIN_URL_HINT = "/oauth2/login";

export interface ZoneDenyEntry {
  /** Methods this row denies. `GET` implies `HEAD`: Hono dispatches `HEAD /x`
   *  to the `app.get("/x")` handler and RUNS its body (the measured rule in
   *  `origin.ts`'s HEAD callout), so a HEAD-shaped hole here would execute the
   *  same handler with the response discarded. */
  readonly methods: readonly string[];
  /** A path pattern. A `:name` segment matches exactly one non-empty segment. */
  readonly pattern: string;
  readonly note: string;
}

/**
 * Routes a role `user` is refused even though an allowlist below would admit
 * them. Checked FIRST, so a prefix can never widen its way past this.
 */
export const ADMIN_DENY_LIST: readonly ZoneDenyEntry[] = [
  {
    methods: ["GET", "HEAD"],
    pattern: "/chat/bot-preferences/:botName/default-user",
    note: "reads bot-global state; `claimed-id-inventory.txt` calls it admin-zone",
  },
  {
    methods: ["PUT"],
    pattern: "/chat/bot-preferences/:botName/default-user",
    note: "WRITES bot-global state — there is no 'own' version of it",
  },
  {
    methods: ["OPTIONS"],
    pattern: "/chat/bot-preferences/:botName/default-user",
    note:
      "reachable from a LOOPBACK request (the bypass supplies the pinned " +
      "identity with no credential, so auth does not 401 and zones DO run — " +
      "measured: OPTIONS from loopback answers 403 here, not 401). Through a " +
      "proxy a credential-less preflight is 401'd by auth first. Listed so the " +
      "row cannot be the one method left open either way.",
  },
  {
    methods: ["GET", "HEAD"],
    pattern: "/chat/mcp-status/:botName",
    note: "the servers and tools behind a bot, for the Details panel, which role `user` does not have",
  },
  {
    methods: ["POST"],
    pattern: "/chat/mcp-status/:botName/refresh",
    note: "starts the bot's servers anew, for everybody",
  },
  {
    methods: ["GET", "HEAD"],
    pattern: "/chat/context-usage/:userId/:botName",
    note: "tokens, model and trace of the last answer, for the Details panel",
  },
  {
    methods: ["GET", "HEAD"],
    pattern: "/chat/tool-usage/:userId/:botName",
    note: "the tools behind the answers, for the Details panel",
  },
];

/**
 * Reachable without an admin role. The two health paths are additionally in
 * `AUTH_EXCLUDED_PATHS`, i.e. reachable with no credential at all; the favicons
 * and the two scripts are not — they authenticate like everything else and
 * merely need no role.
 */
export const OPEN_ZONE_PATHS: readonly string[] = [
  HEALTH_LIVE_PATH,
  HEALTH_READY_PATH,
  "/favicon.svg",
  "/favicon.ico",
  // Every page's stub loads it; client-only, no data (theme-lab.ts).
  "/theme-lab.js",
  // marked for the chat and four other pages, from the installed package (marked-script.ts).
  "/marked.min.js",
];

/**
 * The user zone, as exact paths and prefixes (a trailing `/` makes an entry a
 * prefix). Derived over the COMPOSED chat page rather than remembered — see
 * `zone-inventory.ts` and the checked-in `chat-page-zone-inventory.txt`, which
 * fails when the page starts calling something this list does not carry.
 *
 * Three entries are worth stating rather than leaving to be inferred:
 *
 *  - **`/` is here** because `GET /` is role-aware in the HANDLER
 *    (`dashboard/routes.ts`): role `user` is redirected to `/chat`, or to
 *    `/wiki` where the read slice is in this zone (nais). Denying it
 *    in the middleware instead would 403 the address people type.
 *  - **The collection routes are absent by construction.** `/api/goals/` is a
 *    prefix and does not match `/api/goals`; the same holds for
 *    `/api/traces` and `/api/memories`. Those lists hand out the ids every
 *    resource guard then refuses, so they stay admin.
 *  - **`/api/users` is absent** although the chat page names it. PR C's client
 *    change skips `loadUsersForBot` entirely under a session, so the fetch does
 *    not happen in the mode where a zone exists.
 */
export const USER_ZONE_PATHS: readonly string[] = [
  // The chat surface itself, and the legacy alias `src/index.ts` 301s from.
  "/",
  "/chat",
  "/chat/",
  "/simulator",
  "/simulator/",
  // The dashboard routes the composed chat page fetches. All but the two
  // `/api/search/` reads are already owner-guarded, so this is enumeration
  // rather than new protection.
  "/api/dashboard-build-hash",
  "/api/goals/",
  "/api/memories/user/",
  "/api/scheduled-tasks/",
  "/api/traces/",
  "/api/search/collection/",
  "/api/search/document/",
  // The Jira draft card: templates, the one write, the thread-keyed listing and
  // the per-draft read/save. `/api/jira/archive` and the `/jira` page are NOT
  // here — the archive is an operator surface.
  "/api/jira/templates",
  "/api/jira/drafts",
  "/api/jira/draft/",
];

/**
 * The wiki READ slice — the `wiki-read` route group: the reader page, the
 * listing, one page, its provenance block, another page's Related work (the
 * reader's second hop), explainer HTML, graph mode, a page's decision
 * chain as lineage lines, another page's cross-page id targets
 * (`/api/wiki/ref`, the hover and link of `D9 i [[page]]`), an areas
 * wiki's map (`/api/wiki/areas`, without the owner's «Without me» name) and
 * the slim effort file (`/api/wiki/efforts`).
 *
 * In the user zone ONLY when the caller says the read slice is the served wiki
 * surface (`ZoneDecisionInput.wikiReadSlice`, from `servesWikiReadSliceOnly` —
 * the `nais` profile). On `default` the same paths are the operator's full
 * reader over every registered wiki, and role `user` gets 403 there, as before
 * the slice existed. Exact paths and GET/HEAD only: a later POST on one of
 * these paths stays admin by default-deny rather than arriving user-reachable.
 * One entry is a pattern ({@link matchPathPattern}, `:file` = one non-empty
 * segment): the page's own content-hashed script and stylesheet, which the
 * reader cannot boot without. Never a prefix: `/wiki/assets/a/b` stays admin.
 */
export const WIKI_READ_SLICE_PATHS: readonly string[] = [
  "/wiki",
  "/wiki/assets/:file",
  "/api/wiki/pages",
  "/api/wiki/page",
  "/api/wiki/page/provenance",
  "/api/wiki/related",
  "/api/wiki/decision-chain",
  "/api/wiki/ref",
  "/api/wiki/html",
  "/api/wiki/graph",
  "/api/wiki/areas",
  // The pod's slim effort file in the work-map GET's shape (plan
  // muninn-wiki-rail-tabs, slice 5): without it a colleague's rail has no efforts.
  "/api/wiki/efforts",
  // The fag quiz's bank, filtered for the viewer on the server (plan
  // muninn-fag-quiz, P1). P2's verdict POST is in the method entries.
  "/api/wiki/quiz",
  // P8: the quiz overview; the handler refuses a viewer in no answer group.
  "/api/wiki/quiz/overview",
  // The notes that wait for the group `fag`; the handler refuses everybody else.
  "/api/wiki/open-notes",
];

/**
 * Method-scoped user-zone rows: an exact path plus the methods role `user` may
 * call on it — the deny list's shape, read the other way. `GET` implies `HEAD`
 * here too ({@link ZoneDenyEntry}).
 */
export interface ZoneMethodEntry {
  readonly methods: readonly string[];
  /** An exact path: never a prefix, so a sub-path stays default-deny. */
  readonly path: string;
  readonly note: string;
}

/**
 * The read slice's write rows: in the user zone ONLY when
 * `ZoneDecisionInput.wikiReadSlice` is true, like {@link WIKI_READ_SLICE_PATHS}.
 * The answer card's GET and POST (answer cards PR 5), the first non-GET route
 * the slice opened, the fag quiz's verdict POST (plan muninn-fag-quiz,
 * P2), and the search of a wiki's first page. The exports, their confirms and the redact under `/api/wiki/answers/*`
 * and `/api/wiki/quiz/export*` are not here and stay admin.
 */
export const WIKI_READ_SLICE_METHOD_ENTRIES: readonly ZoneMethodEntry[] = [
  {
    methods: ["GET", "POST"],
    path: "/api/wiki/answers",
    note: "a colleague reads and writes their own answers; the handler owns authorship and the scanner",
  },
  {
    methods: ["POST"],
    path: "/api/wiki/quiz/verdict",
    note: "a member of an answer group gives a verdict on a quiz question; the handler owns the group gate, authorship, the rate and the scanner",
  },
  {
    methods: ["POST"],
    path: "/api/wiki/start-search",
    note: "the search box on a wiki's first page; a read, sent as a POST so no proxy logs the text; the handler scans it",
  },
];

/**
 * The unfiltered collection reads: every row, for every user, from one call.
 *
 * They stay admin-only, and an admin reading one writes an `activity_log` row
 * (`audit.ts`). Exact paths, never prefixes — `/api/memories/by-user` is a
 * SEPARATE registration beside `/api/memories` and a prefix entry would also
 * swallow `/api/memories/user/:userId`, which is owner-guarded and in the user
 * zone.
 */
export const AUDITED_COLLECTION_PATHS: readonly string[] = [
  "/api/traces",
  "/api/tasks",
  "/api/watchers",
  "/api/goals",
  "/api/memories",
  "/api/memories/by-user",
  "/api/threads",
  "/api/users",
  // The red marks quote answers; opening one goes through its owner's guard.
  "/api/answer-checks",
  // The operator's usage page and its JSON link to the conversations people voted down.
  "/usage",
  "/api/usage",
];

/** `:name` matches one non-empty segment; everything else is compared verbatim. */
export function matchPathPattern(pattern: string, path: string): boolean {
  const p = pattern.split("/");
  const q = path.split("/");
  if (p.length !== q.length) return false;
  return p.every((seg, i) => (seg.startsWith(":") ? q[i] !== "" : seg === q[i]));
}

/** Exact match, or prefix match for an entry that ends in `/`. */
export function inPathList(list: readonly string[], path: string): boolean {
  return list.some((entry) => (entry.endsWith("/") && entry !== "/" ? path.startsWith(entry) : entry === path));
}

/** True for a GET/HEAD of one of the unfiltered collection reads. */
export function isAuditedCollectionRead(method: string, path: string): boolean {
  const m = method.toUpperCase();
  if (m !== "GET" && m !== "HEAD") return false;
  return AUDITED_COLLECTION_PATHS.includes(path);
}

export type Zone = "open" | "user" | "admin";

export interface ZoneDecision {
  readonly allowed: boolean;
  readonly zone: Zone;
  /** Log-shaped, never echoed to the client: a refusal naming the rule that
   *  fired would tell a prober which allowlist to aim at. */
  readonly reason: string;
}

export interface ZoneDecisionInput {
  readonly method: string;
  readonly path: string;
  /** The resolved role, or `null` with auth off (no middleware is mounted). */
  readonly role: AuthRole | null | undefined;
  /** True when the wiki read slice is the whole wiki surface served
   *  (`servesWikiReadSliceOnly`). Admits {@link WIKI_READ_SLICE_PATHS} for
   *  GET/HEAD and {@link WIKI_READ_SLICE_METHOD_ENTRIES} for their methods.
   *  Absent ⇒ false. */
  readonly wikiReadSlice?: boolean;
}

export function decideZone(input: ZoneDecisionInput): ZoneDecision {
  const method = input.method.toUpperCase();
  // HEAD is dispatched to the GET handler, so it is judged as one.
  const effective = method === "HEAD" ? "GET" : method;

  const denied = ADMIN_DENY_LIST.find(
    (e) => e.methods.includes(effective) && matchPathPattern(e.pattern, input.path),
  );

  if (input.role == null) {
    // Auth off. No middleware is mounted, so no request is judged here; a caller
    // that asks what a viewer may open (`startBoxFor`) gets the true answer.
    return { allowed: true, zone: "admin", reason: "auth off" };
  }

  // An admin reaches every zone, the deny list included — the deny list is what
  // sends those routes TO admin, not a refusal in its own right.
  if (input.role === "admin") return { allowed: true, zone: "admin", reason: "admin" };

  if (denied) return { allowed: false, zone: "admin", reason: `deny list: ${denied.pattern}` };
  if (inPathList(OPEN_ZONE_PATHS, input.path)) return { allowed: true, zone: "open", reason: "open zone" };
  if (inPathList(USER_ZONE_PATHS, input.path)) return { allowed: true, zone: "user", reason: "user zone" };
  if (input.wikiReadSlice === true && effective === "GET" && WIKI_READ_SLICE_PATHS.some((p) => matchPathPattern(p, input.path))) {
    return { allowed: true, zone: "user", reason: "wiki read slice" };
  }
  if (
    input.wikiReadSlice === true &&
    WIKI_READ_SLICE_METHOD_ENTRIES.some((e) => e.path === input.path && e.methods.includes(effective))
  ) {
    return { allowed: true, zone: "user", reason: "wiki read slice write" };
  }
  return { allowed: false, zone: "admin", reason: "default deny" };
}
