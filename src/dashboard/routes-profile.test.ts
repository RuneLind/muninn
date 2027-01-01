import { afterEach, test, expect, describe } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import type { Config } from "../config.ts";
import { createDashboardRoutes } from "./routes.ts";
import { NAIS_DROPPED_ROUTE_GROUPS, servesWikiReadSliceOnly, wikiToolsRegistered } from "./route-groups.ts";
import { quizBankFile, quizBlock } from "../test/quiz-fixture.ts";
import { testTempDirSync } from "../test/temp-dir.ts";
import { routeRows, wikiRouteTable } from "../test/wiki-route-table.ts";
import { answerBodyLimit } from "./routes/wiki-answers.ts";
import { quizNavHref } from "./routes/wiki-quiz.ts";
import { __resetWikiRegistryForTest, __setWikiRegistryForTest } from "../wiki/registry-memo.ts";
import { __setReadonlyWikiRootsForTest } from "../wiki/readonly.ts";
import { PAGE_MAP_CARD_PATH, PAGE_MAP_OPENED_PATH, PAGE_MAP_PATH } from "../wiki/work-map/page-map-types.ts";
import { LAST_WIKI_KEY } from "./views/components/wiki-home.ts";
import { HEADER_HIDDEN_CLASS, HEADER_HIDDEN_KEY, HEADER_HIDDEN_USER_KEY, renderNav } from "./views/shared-styles.ts";

/**
 * The `nais` serving profile's surface — the routes it drops, and the nav that
 * must stop linking to them.
 *
 * The distinction under test on the DROPPED half is ABSENT versus DENIED, so
 * those cases issue a real request through a real `createDashboardRoutes`: a
 * dropped group has no handler at all, so the answer is Hono's own 404 — not a
 * 403 from the zone middleware, which is a policy someone can later relax, and
 * not a 500 from a route reaching for a working tree a pod does not have.
 *
 * The PRESENT half reads `app.routes` instead of issuing the same request
 * against a live registration. That is not squeamishness: `/api/events` is an
 * SSE stream that never closes, `/api/claude-usage/overview` fetches an
 * external service, and `/api/wiki/pages` reads whatever `WIKI_EXTRA` this
 * machine carries — a presence check that runs handlers is a presence check
 * that depends on the machine.
 *
 * The profile is passed on the `Config`, never through `MUNINN_PROFILE`: the
 * variable is in `AMBIENT_INSTANCE_ENV` (the preload deletes it), and an
 * env-driven test here would be the one thing that flips behaviour for every
 * OTHER file in the same `bun test` process.
 */
const CONFIG = { dashboardPort: 3010, profile: "default" } as Config;

/** One representative path per dropped group — the address a client would use. */
const DROPPED_PATHS: Record<string, string> = {
  "wiki": "/api/wiki/similar",
  "wiki-gardener": "/api/wiki/proposals",
  "plans": "/api/plans/board",
  "sync": "/api/sync/status",
  "claude-usage": "/api/claude-usage/overview",
  "benchmark": "/api/benchmark/runs",
  "logs": "/api/logs",
  "summaries": "/api/summaries/documents",
  "anthropic": "/api/anthropic/candidates",
  "article": "/api/articles/summarize",
  "youtube": "/api/youtube/summarize",
  "x-article": "/api/x-articles/summarize",
  "tiktok": "/api/tiktok/summarize",
  "vimeo": "/api/vimeo/summarize",
};

/** The page routes that go with them — a dropped group must take its HTML
 *  surface with it, or a `/plans` bookmark renders a shell whose every fetch
 *  404s and reads as a broken page rather than as an absent feature. */
const DROPPED_PAGES = ["/wiki/issues", "/wiki/map", "/wiki/gardener", "/plans", "/logs", "/benchmark", "/summaries"];

function build(profile: "default" | "nais"): Hono {
  const app = new Hono();
  app.route("/", createDashboardRoutes({ ...CONFIG, profile } as Config));
  return app;
}

/** A HEAD-free status probe: GET for reads, POST for the capture verticals
 *  (which register no GET). A 404 means "no handler"; anything else — 400 on a
 *  missing body, 500 from an unreachable huginn — means the route EXISTS. */
async function status(app: Hono, path: string): Promise<number> {
  const method = path.endsWith("/summarize") ? "POST" : "GET";
  const res = await app.request(path, {
    method,
    ...(method === "POST" ? { headers: { "content-type": "application/json" }, body: "{}" } : {}),
  });
  return res.status;
}

/** Registered path patterns — presence without running a handler. */
function registeredPaths(app: Hono): ReadonlySet<string> {
  return new Set(app.routes.map((r) => r.path));
}

describe("MUNINN_PROFILE=nais route surface", () => {

  test("the dropped groups answer 404 — no handler, not a denial", async () => {
    const app = build("nais");
    const answers: Record<string, number> = {};
    for (const [group, path] of Object.entries(DROPPED_PATHS)) {
      answers[group] = await status(app, path);
    }
    expect(answers).toEqual(Object.fromEntries(Object.keys(DROPPED_PATHS).map((g) => [g, 404])));
  });

  test("their page routes are gone too", async () => {
    const app = build("nais");
    for (const path of DROPPED_PAGES) {
      expect(`${path} → ${(await app.request(path)).status}`).toBe(`${path} → 404`);
    }
  });

  test("the work map's GitHub check is off the pod: it would spawn `gh` on the pod's login", async () => {
    const path = "/api/wiki/work-map/checks";
    expect(await status(build("nais"), `${path}?wiki=w`)).toBe(404);
    expect(registeredPaths(build("nais")).has(path)).toBe(false);
    expect(registeredPaths(build("default")).has(path)).toBe(true);
  });

  test("what a theme's sources found is off the pod, with the map it reads", async () => {
    const path = "/api/wiki/theme-facts";
    expect(await status(build("nais"), `${path}?wiki=w&id=t`)).toBe(404);
    expect(registeredPaths(build("nais")).has(path)).toBe(false);
    expect(registeredPaths(build("default")).has(path)).toBe(true);
  });

  test("the status date check goes with the wiki tool group: it reads what that check cached", async () => {
    const path = "/api/wiki/claim-check";
    expect(await status(build("nais"), `${path}?wiki=w&relPath=plans/a.mdx`)).toBe(404);
    expect(registeredPaths(build("nais")).has(path)).toBe(false);
    expect(registeredPaths(build("default")).has(path)).toBe(true);
  });

  test("the key mentions route (Discuss v2) is off the pod: it spawns git and gh on this machine", async () => {
    const path = "/api/wiki/mentions";
    expect(await status(build("nais"), `${path}?wiki=w&key=MEL-1`)).toBe(404);
    expect(registeredPaths(build("nais")).has(path)).toBe(false);
    expect(registeredPaths(build("default")).has(path)).toBe(true);
  });

  test("the find box of the other pages is off the pod: its code and its names", async () => {
    for (const path of ["/find-box.js", "/api/wiki/find-names", "/api/wiki/find-card"]) {
      expect([path, await status(build("nais"), path)]).toEqual([path, 404]);
      expect(registeredPaths(build("default")).has(path)).toBe(true);
    }
  });

  test("the page map is off the pod: its data, its card and the count of its openings", async () => {
    const app = build("nais");
    for (const path of [PAGE_MAP_PATH, PAGE_MAP_CARD_PATH, PAGE_MAP_OPENED_PATH]) {
      const method = path === PAGE_MAP_OPENED_PATH ? "POST" : "GET";
      expect([path, (await app.request(path, { method })).status]).toEqual([path, 404]);
      expect(registeredPaths(app).has(path)).toBe(false);
      expect(registeredPaths(build("default")).has(path)).toBe(true);
    }
  });

  test("the same paths are REGISTERED on the default profile", () => {
    // The other half of the pin: a 404 above has to mean "dropped", not "that
    // path never existed" — a typo'd path would make the whole suite vacuous.
    const paths = registeredPaths(build("default"));
    for (const [group, path] of Object.entries({ ...DROPPED_PATHS, ...Object.fromEntries(DROPPED_PAGES.map((p) => [p, p])) })) {
      expect(`${group} ${path} → ${paths.has(path)}`).toBe(`${group} ${path} → true`);
    }
  });

  test("the surfaces the profile KEEPS are still registered", () => {
    const paths = registeredPaths(build("nais"));
    for (const path of ["/api/stats", "/traces", "/api/events", "/models", "/agents", "/jira", "/graph", "/research", "/answer-checks", "/api/answer-checks", "/api/answer-checks/:messageId", "/usage", "/api/usage", "/usage/conversation/:threadId"]) {
      expect(`${path} → ${paths.has(path)}`).toBe(`${path} → true`);
    }
  });
});

/**
 * The wiki READ slice: the one wiki group `nais` keeps. Its routes answer and
 * every other wiki route is absent — the split the user zone's wiki entries
 * rest on (`src/auth/zones.ts`).
 */
describe("the wiki read slice under nais", () => {
  test("the read routes are registered", () => {
    const read = wikiRouteTable("read", "nais");
    expect(read.length).toBeGreaterThanOrEqual(7);
    expect(read.some((r) => r.path === "/api/wiki/related")).toBe(true);
    expect(read.some((r) => r.path === "/api/wiki/decision-chain")).toBe(true);
    expect(read.some((r) => r.path === "/api/wiki/ref")).toBe(true);
    expect(read.some((r) => r.method === "GET" && r.path === "/api/wiki/areas")).toBe(true);
    expect(read.some((r) => r.method === "GET" && r.path === "/api/wiki/efforts")).toBe(true);
    const paths = registeredPaths(build("nais"));
    for (const { path } of read) {
      expect(`${path} → ${paths.has(path)}`).toBe(`${path} → true`);
    }
  });

  test("…and ANSWER — a handler runs, not Hono's 404", async () => {
    // Parameters that each handler refuses before any filesystem read, so the
    // answer is the route's own and does not depend on this machine's wikis.
    const app = build("nais");
    const answers: Record<string, number> = {};
    for (const path of ["/api/wiki/page", "/api/wiki/page/provenance", "/api/wiki/related", "/api/wiki/decision-chain", "/api/wiki/ref", "/api/wiki/html", "/api/wiki/areas", "/api/wiki/efforts", "/api/wiki/pages?wiki=__no_such_wiki__"]) {
      answers[path] = (await app.request(path)).status;
    }
    expect(answers).toEqual({
      "/api/wiki/page": 400, "/api/wiki/page/provenance": 400, "/api/wiki/related": 400, "/api/wiki/decision-chain": 400, "/api/wiki/ref": 400, "/api/wiki/html": 400,
      "/api/wiki/areas": 400,
      "/api/wiki/efforts": 400,
      "/api/wiki/pages?wiki=__no_such_wiki__": 200,
    });
  });

  test("every other wiki route is 404 — Explain, Ask, Stamp and every write", async () => {
    const routes = wikiRouteTable("tools");
    for (const must of ["/api/wiki/explain", "/api/wiki/ask", "/api/wiki/provenance/stamp", "/api/wiki/series", "/api/wiki/similar"]) {
      expect(routes.some((r) => r.path === must), must).toBe(true);
    }
    const app = build("nais");
    for (const r of routes) {
      const res = await app.request(r.path, {
        method: r.method,
        ...(r.method === "POST" ? { headers: { "content-type": "application/json" }, body: "{}" } : {}),
      });
      expect(`${r.method} ${r.path} → ${res.status}`).toBe(`${r.method} ${r.path} → 404`);
    }
  });

  test("the default profile registers both halves", async () => {
    const paths = registeredPaths(build("default"));
    for (const r of wikiRouteTable("tools")) {
      expect(`${r.path} → ${paths.has(r.path)}`).toBe(`${r.path} → true`);
    }
    expect(paths.has("/api/wiki/page")).toBe(true);
  });

  test("the answer routes (`wiki-answers`) are KEPT by nais and registered on default (D14)", () => {
    const answers = wikiRouteTable("answers");
    expect(answers.map((r) => `${r.method} ${r.path}`).sort()).toEqual([
      "GET /api/wiki/answers",
      "GET /api/wiki/answers/export",
      "POST /api/wiki/answers",
      "POST /api/wiki/answers/export/confirm",
      "POST /api/wiki/answers/redact",
    ]);
    for (const profile of ["nais", "default"] as const) {
      const app = build(profile);
      for (const r of answers) {
        expect(`${profile} ${r.method} ${r.path} → ${app.routes.some((x) => x.method === r.method && x.path === r.path)}`)
          .toBe(`${profile} ${r.method} ${r.path} → true`);
      }
    }
  });

  test("the fag quiz's verdict POST, export and confirm, and the first page's search, are registered with the answers, on nais and default (P2)", async () => {
    for (const profile of ["nais", "default"] as const) {
      const app = build(profile);
      for (const [method, path] of [
        ["POST", "/api/wiki/quiz/verdict"],
        ["GET", "/api/wiki/quiz/export"],
        ["POST", "/api/wiki/quiz/export/confirm"],
        ["POST", "/api/wiki/start-search"],
      ] as const) {
        expect(`${profile} ${method} ${path} → ${app.routes.some((x) => x.method === method && x.path === path)}`).toBe(`${profile} ${method} ${path} → true`);
      }
    }
    const res = await build("nais").request("/api/wiki/quiz/verdict", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(400);
  });

  test("…and ANSWER on nais — a handler runs, not Hono's 404", async () => {
    const app = build("nais");
    expect((await app.request("/api/wiki/answers")).status).toBe(400);
    const res = await app.request("/api/wiki/answers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(400);
  });
});

describe("the header's links per role", () => {
  const QUIZ = "/wiki?wiki=w&quiz=1";
  const hrefs = (html: string) => [...(html.match(/<nav [\s\S]*?<\/nav>/)?.[0] ?? "").matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

  test("role user on nais gets Wiki, Chat and, where a served wiki has one, Quiz", () => {
    expect(hrefs(renderNav("chat", { profile: "nais", role: "user", quizHref: QUIZ }))).toEqual(["/wiki", "/chat", "/wiki?wiki=w&amp;quiz=1"]);
    expect(hrefs(renderNav("wiki", { profile: "nais", role: "user" }))).toEqual(["/wiki", "/chat"]);
  });

  test("role user off nais reaches only /chat, so it gets no links", () => {
    const html = renderNav("chat", { profile: "default", role: "user", quizHref: QUIZ });
    expect(html).not.toContain("<nav");
    expect(html).not.toContain('a[href="/wiki"]');
  });

  test("admin and auth off keep the operator's links and never get the Quiz link", () => {
    for (const role of ["admin", null] as const) {
      const out = hrefs(renderNav("chat", { profile: "default", role, quizHref: QUIZ }));
      expect(out).toContain("/traces");
      expect(out.some((h) => h?.includes("quiz"))).toBe(false);
    }
    expect(renderNav("chat", { profile: "default", role: null })).toBe(renderNav("chat", { profile: "default" }));
  });

  /** Run the header's own scripts as a page load would, on a fake document:
   *  whether the header ends up hidden, and where the Wiki link points. */
  const load = (options: Parameters<typeof renderNav>[1], stored: Record<string, string> = {}) => {
    const html = renderNav("chat", options);
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!).filter((s) => /__navToggle|__fullscreenNav/.test(s));
    expect(scripts).toHaveLength(2);
    const classes = new Set<string>();
    const ready: (() => void)[] = [];
    let wikiHref: string | undefined = hrefs(html).find((h) => h === "/wiki");
    const document = {
      documentElement: { classList: { add: (name: string) => classes.add(name) } },
      addEventListener: (type: string, fn: () => void) => { if (type === "DOMContentLoaded") ready.push(fn); },
      querySelector: () => null,
      querySelectorAll: (selector: string) =>
        selector === 'body > header a[href="/wiki"]' && wikiHref ? [{ setAttribute: (_: string, value: string) => { wikiHref = value; } }] : [],
    };
    const storage = { getItem: (key: string) => stored[key] ?? null };
    new Function("window", "document", "localStorage", "sessionStorage", scripts.join("\n"))({ matchMedia: () => ({ addEventListener: () => {} }) }, document, storage, { getItem: () => null });
    for (const fn of ready) fn();
    return { hidden: classes.has(HEADER_HIDDEN_CLASS), wikiHref };
  };

  test("the header starts shown for every role and profile, and a stored ⇧M hides it, under role user's own key on nais", () => {
    for (const profile of ["nais", "default"] as const) {
      for (const role of ["user", "admin", null] as const) {
        const onSlice = profile === "nais" && role === "user";
        const own = onSlice ? HEADER_HIDDEN_USER_KEY : HEADER_HIDDEN_KEY;
        const other = onSlice ? HEADER_HIDDEN_KEY : HEADER_HIDDEN_USER_KEY;
        const hidden = (stored?: Record<string, string>) => load({ profile, role }, stored).hidden;
        expect({ profile, role, first: hidden(), shown: hidden({ [own]: "0" }), hid: hidden({ [own]: "1" }), otherKey: hidden({ [other]: "1" }) })
          .toEqual({ profile, role, first: false, shown: false, hid: true, otherKey: false });
      }
    }
  });

  test("the Wiki link leads back to the wiki last opened, for role user on nais too", () => {
    for (const role of ["user", "admin"] as const) {
      expect(load({ profile: "nais", role }, { [LAST_WIKI_KEY]: "Harbour notes" }).wikiHref).toBe("/wiki?wiki=Harbour%20notes");
      expect(load({ profile: "nais", role }).wikiHref).toBe("/wiki");
    }
  });
});

describe("quizNavHref", () => {
  const base = testTempDirSync(path.join(tmpdir(), "muninn-quiz-nav-"));
  const root = (name: string) => path.join(base, name);
  const entry = (name: string) => ({ name, root: root(name), source: "extra" as const });
  /** A bank directory holding `text`, or an empty one. */
  const bank = (name: string, text?: string, parent = base) => {
    const dir = path.join(parent, name);
    mkdirSync(dir, { recursive: true });
    if (text !== undefined) writeFileSync(path.join(dir, "bank.md"), text);
    return dir;
  };
  const good = bank("bank-good", quizBankFile([quizBlock({ id: "one" })]));
  const href = (names: string[], banks: Record<string, string>, opts: { profile?: "nais" | "default"; role?: "admin" | null; served?: string[]; mirrors?: string[] } = {}) => {
    for (const n of names) mkdirSync(root(n), { recursive: true });
    __setWikiRegistryForTest(names.map(entry));
    __setReadonlyWikiRootsForTest((opts.served ?? names).map(root));
    return quizNavHref({
      ...CONFIG,
      profile: opts.profile ?? "nais",
      wikiQuizBanks: { byWiki: new Map(Object.entries(banks)), warnings: [] },
      wikiBucketMirrors: { mirrors: (opts.mirrors ?? []).map((m) => ({ root: root(m) })) },
    } as unknown as Config, opts.role === undefined ? "user" : opts.role);
  };
  afterEach(() => {
    __resetWikiRegistryForTest();
    __setReadonlyWikiRootsForTest();
  });

  test("names the first served wiki with a bank", async () => {
    expect(await href(["first", "Harbour"], { harbour: good })).toBe("/wiki?wiki=Harbour&quiz=1");
  });

  test("null where the wiki with the bank is not served, where none has one, off nais, and for a role with no such link", async () => {
    expect(await href(["first", "harbour"], { harbour: good }, { served: ["first"] })).toBeNull();
    expect(await href(["first", "harbour"], { harbour: good }, { profile: "default" })).toBeNull();
    expect(await href(["first"], { harbour: good })).toBeNull();
    expect(await href(["harbour"], { harbour: good }, { role: "admin" })).toBeNull();
    expect(await href(["harbour"], { harbour: good }, { role: null })).toBeNull();
  });

  const broken: [string, () => string][] = [
    ["missing", () => path.join(base, "bank-nowhere")],
    ["inside a wiki root", () => bank("bank", quizBankFile([quizBlock({ id: "one" })]), root("second"))],
    ["not a directory", () => path.join(good, "bank.md")],
    ["without a question that can be read", () => bank("bank-bad", "# Bank\n\n```quiz\nid: one\n```\n")],
  ];
  for (const [why, dir] of broken) {
    test(`a bank that is ${why} gives no link, and does not hide the next wiki's`, async () => {
      expect(await href(["first", "second"], { first: dir() })).toBeNull();
      expect(await href(["first", "second"], { first: dir(), second: good })).toBe("/wiki?wiki=second&quiz=1");
    });
  }

  test("the pod's bank, in a dot-folder of its wiki's mirror root, counts", async () => {
    const dir = bank(".quiz", quizBankFile([quizBlock({ id: "one" })]), root("mirrored"));
    expect(await href(["mirrored"], { mirrored: dir }, { mirrors: ["mirrored"] })).toBe("/wiki?wiki=mirrored&quiz=1");
    expect(await href(["mirrored"], { mirrored: dir })).toBeNull();
  });
});
