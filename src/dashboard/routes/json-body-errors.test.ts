/**
 * A JSON parser's error quotes the token it stopped at, so a malformed body can
 * put what a person typed in the console, the log or the answer. Every write
 * route of the app `src/index.ts` serves is sent one with a number in it.
 */
import { expect, spyOn, test } from "bun:test";
import { configure, reset, type LogRecord } from "@logtape/logtape";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import type { BotConfig } from "../../bots/config.ts";
import type { Config } from "../../config.ts";
import { chatState } from "../../chat/state.ts";
import { createChatRoutes } from "../../chat/routes.ts";
import { SCANNED_NUMBER } from "../../test/input-scanner-fixture.ts";
import { createDashboardRoutes } from "../routes.ts";
import { constantJsonErrors } from "./json-request.ts";

const BOT = "b";
/** Not sent: the handler reads no body, and would run for real. */
const NO_BODY = new Set([
  "POST /api/watchers/:id/trigger", "POST /api/tasks/:id/trigger",
  "POST /api/serena/:name/start", "POST /api/serena/:name/stop", "POST /api/serena/:name/index",
  "POST /api/anthropic/candidates/:id/summarize", "POST /api/anthropic/candidates/:id/dismiss",
  "POST /api/wiki/reindex", "POST /api/wiki/work-map/refresh", "POST /api/wiki/status-sweep/run", "POST /api/wiki/decision-triage/run",
  "POST /api/wiki/gardener/backlog-run", "POST /api/wiki/gardener/backlog-reset", "POST /api/wiki/gardener/backlog-cancel",
  "POST /api/wiki/gardener/backlog-recover", "POST /api/wiki/gardener/backlog-dismiss", "POST /api/wiki/gardener/backlog-docs-dismiss-reset",
  "POST /api/wiki/gardener/source-draft-run", "POST /api/wiki/gardener/source-draft-backlog",
  "POST /api/wiki/proposals/:id/approve", "POST /api/wiki/proposals/:id/reject", "POST /api/wiki/proposals/:id/redraft", "POST /api/wiki/proposals/:id/undo",
  "POST /api/wiki/lint-proposals", "POST /api/wiki/proposals/group/:groupKey/approve", "POST /api/wiki/proposals/group/:groupKey/reject",
  "POST /api/benchmark/cells/live/:traceId/kill", "POST /api/sync/run", "POST /api/jira/draft/:id/save", "POST /chat/mcp-status/:botName/refresh",
]);
/** Not sent: they look up a watcher row or a registered wiki before the body. */
const BEHIND_A_LOOKUP = new Set([
  "POST /api/wiki/gardener/backlog-docs-dismiss", "POST /api/wiki/gardener/backlog-docs-undismiss", "POST /api/wiki/gardener/backlog-doc-delete",
  "POST /api/wiki/plan-status",
]);

test("a malformed body is quoted by no write route: not printed, not logged, not answered", async () => {
  const read = new Set<string>();
  let current = "";
  const app = new Hono();
  app.use("*", async (c, next) => {
    const real = c.req.text.bind(c.req);
    const json = c.req.json.bind(c.req);
    c.req.text = () => (read.add(current), real());
    c.req.json = () => (read.add(current), json());
    await next();
  });
  app.use("*", constantJsonErrors);
  app.route("/", createDashboardRoutes({ dashboardPort: 3010, profile: "default" } as Config));
  app.route("/chat", createChatRoutes([{ name: BOT, dir: "/nonexistent" } as BotConfig], { dashboardPort: 3010, profile: "default" } as Config));
  const registered = [...new Set(app.routes.filter((r) => ["POST", "PUT", "PATCH"].includes(r.method)).map((r) => `${r.method} ${r.path}`))];
  expect([...NO_BODY, ...BEHIND_A_LOOKUP].filter((r) => !registered.includes(r))).toEqual([]);
  const sent = registered.filter((r) => !NO_BODY.has(r) && !BEHIND_A_LOOKUP.has(r));

  const conv = chatState.createConversation({ type: "web", botName: "b", userId: "u", username: "u" }).id;
  const records: LogRecord[] = [];
  const printed: string[] = [];
  const stop = () => { throw new Error("the sweep starts nothing"); };
  await configure({ reset: true, sinks: { mem: (r) => void records.push(r) }, loggers: [{ category: [], sinks: ["mem"], lowestLevel: "debug" }] });
  const spies = [
    ...(["error", "warn", "log"] as const).map((m) => spyOn(console, m).mockImplementation((...a) => void printed.push(a.map((x) => Bun.inspect(x)).join(" ")))),
    spyOn(globalThis, "fetch").mockImplementation(stop as never),
    spyOn(Bun, "spawn").mockImplementation(stop as never),
  ];
  const quoted: string[] = [];
  try {
    for (const route of sent) {
      current = route;
      records.length = printed.length = 0;
      const [method, pattern] = route.split(" ") as [string, string];
      const url = pattern.replace("/conversations/:id/", `/conversations/${conv}/`).replace(":issueKey", "X-1").replace(":botName", BOT).replace(/:[^/{}?]+/g, crypto.randomUUID());
      const res = await app.request(url, { method, headers: { "content-type": "application/json" }, body: `{"text": x${SCANNED_NUMBER}}` });
      const where = { console: printed.join(), log: records.map((r) => JSON.stringify([r.message, r.properties])).join(), answer: await res.text() };
      for (const [k, v] of Object.entries(where)) if (v.includes(SCANNED_NUMBER)) quoted.push(`${route} → ${k}`);
    }
  } finally {
    for (const s of spies) s.mockRestore();
    chatState.deleteConversation(conv);
    await reset();
  }
  expect(quoted).toEqual([]);
  // A route listed nowhere that never asked for its body proves nothing here.
  expect(sent.filter((r) => !read.has(r))).toEqual([]);
  expect(sent.length).toBeGreaterThan(60);
}, 30_000);

test("the uncaught parse error is a 400 that names no token; a good body is read as before", async () => {
  const app = new Hono();
  app.use("*", constantJsonErrors);
  app.post("/a", async (c) => c.json(await c.req.json()));
  const post = (path: string, body: string) => app.request(path, { method: "POST", body });
  const bad = await post("/a", `{"text": x${SCANNED_NUMBER}}`);
  expect([bad.status, await bad.json()]).toEqual([400, { error: "The request body is not valid JSON.", code: "bad_json" }]);
  expect(await (await post("/a", `{"a":[1]}`)).json()).toEqual({ a: [1] });
});

test("a body that stops arriving keeps its own error: it is not called malformed JSON", async () => {
  const app = new Hono();
  app.use("*", constantJsonErrors);
  app.post("/a", async (c) => c.json(await c.req.json()));
  let seen: unknown;
  app.onError((err, c) => ((seen = err), c.text("stopped", 413)));
  const stopped = new Error("over the limit");
  const body = new ReadableStream({ pull: (ctl) => ctl.error(stopped) });
  const res = await app.request(new Request("http://x/a", { method: "POST", body }));
  expect([res.status, seen]).toEqual([413, stopped]);
});

test("src/index.ts mounts it on the top-level app before the first route", () => {
  const index = readFileSync("src/index.ts", "utf8");
  const at = index.indexOf('app.use("*", constantJsonErrors)');
  expect(at).toBeGreaterThan(index.indexOf("const app = new Hono()"));
  expect(at).toBeLessThan(index.indexOf("app.route("));
});
