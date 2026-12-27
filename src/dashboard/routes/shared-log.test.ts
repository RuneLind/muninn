/** On the shared instance no property of a log line from its routes holds what a person wrote or
 *  searched for; on any other the line says what it always said. */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { checkPromptResolved } from "../../ai/one-shot.ts";
import { createChatRoutes } from "../../chat/routes.ts";
import type { BotConfig } from "../../bots/config.ts";
import * as chatConfig from "../../chat/chat-config.ts";
import type { Config } from "../../config.ts";
import * as devRuns from "../../db/dev-runs.ts";
import * as memories from "../../db/memories.ts";
import * as messages from "../../db/messages.ts";
import * as threads from "../../db/threads.ts";
import { loggedPath } from "../../observability/logged-error.ts";
import { loggedOn } from "../../test/logged.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { constantJsonErrors } from "./json-request.ts";
import { logUncaughtRouteErrors } from "../uncaught-route-error.ts";
import { registerDataRoutes } from "./data-routes.ts";
import { registerMemsearchRoutes } from "./memsearch-routes.ts";
import { registerResearchRoutes } from "./research-routes.ts";
import { registerSearchRoutes } from "./search-routes.ts";

const ASKED = "why does Kari Zeppelin owe tax";
const ID = "11111111-2222-4333-8444-555555555555";
/** No service listens there. */
const CONFIG = { knowledgeApiUrl: "http://127.0.0.1:1", dashboardPort: 3010 } as Config;
const has = (log: string) => /zeppelin/i.test(log);

let bots = "";
const botsBefore = process.env.MUNINN_BOTS_DIR;
beforeAll(() => {
  bots = testTempDirSync(path.join(tmpdir(), "muninn-shared-log-"));
  mkdirSync(path.join(bots, "ola"));
  writeFileSync(path.join(bots, "ola", "CLAUDE.md"), "You are kind.");
  process.env.MUNINN_BOTS_DIR = bots;
});
afterAll(() => {
  if (botsBefore === undefined) delete process.env.MUNINN_BOTS_DIR;
  else process.env.MUNINN_BOTS_DIR = botsBefore;
  rmSync(bots, { recursive: true, force: true });
});

const served = (register: (app: Hono) => void) => {
  const app = new Hono();
  register(app);
  return app;
};
/** A database error as postgres.js gives it: the row is quoted in the message and in a field. */
const quoting = () => Object.assign(new RangeError(`invalid input: "${ASKED}"`), { code: "22P02", detail: `Failing row contains (${ASKED})` });
const deleted = async (app: Hono, url: string) => {
  const row = spyOn(threads, "deleteThreadById").mockResolvedValue({ id: ID, name: ASKED.toLowerCase(), userId: "u1" } as threads.Thread);
  try {
    expect((await app.request(url, { method: "DELETE" })).status).toBe(200);
  } finally {
    row.mockRestore();
  }
};
/** Saves a report or a spec under `key`, as the page does after an answer. */
const saved = async (what: "reports" | "specs", key: string) => {
  const spies = [spyOn(messages, "getSimMessages").mockResolvedValue([]), spyOn(devRuns, "linkSpecToDevRun").mockResolvedValue(null)];
  try {
    const app = createChatRoutes([{ name: "ola", dir: path.join(bots, "ola") } as BotConfig], CONFIG);
    expect((await app.request(`/${what}/ola/u1/${key}`, { method: "POST", body: JSON.stringify({ content: "x", status: "spec_draft" }) })).status).toBe(201);
  } finally {
    spies.forEach((s) => s.mockRestore());
  }
};
/** An admin makes a user with this name. */
const made = async (username: unknown) => {
  const row = spyOn(chatConfig, "addChatUser").mockResolvedValue(undefined as never);
  try {
    expect((await served(registerDataRoutes).request("/api/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: "u1", username, botName: "ola" }) })).status).toBe(201);
  } finally {
    row.mockRestore();
  }
};
const q = new URLSearchParams({ q: ASKED });

const LINES: [string, () => Promise<unknown>, string][] = [
  ["a search the knowledge service did not answer", async () => {
    const res = await served((a) => registerSearchRoutes(a, CONFIG)).request(`/api/search/search?${q}&limit=4&collection=wiki-a&collection=wiki-b`);
    expect(res.status).toBe(503);
  }, "on /api/search?collection=wiki-a,wiki-b: KnowledgeApiError 503"],
  ["a search of memories the database refused", async () => {
    const search = spyOn(memories, "dashboardSearchMemories").mockRejectedValue(quoting());
    try {
      expect((await served(registerMemsearchRoutes).request(`/api/memsearch?${q}&mode=text`)).status).toBe(500);
    } finally {
      search.mockRestore();
    }
  }, "Search failed: RangeError 22P02 src/dashboard/routes/shared-log.test.ts:"],
  ["a question to the research page", async () => {
    const app = served((a) => registerResearchRoutes(a, CONFIG, { getFactcheck: async () => null, stream: (c) => c.text("ok") }));
    expect((await app.request(`/api/research/ask?${q}`)).status).toBe(200);
  }, `q=(${ASKED.length} characters)`],
  ["a conversation deleted in the chat", () => deleted(createChatRoutes([], CONFIG), `/threads/${ID}`), `Deleted thread ${ID} ((${ASKED.length} characters)) for user u1`],
  ["a conversation deleted on the dashboard", () => deleted(served(registerDataRoutes), `/api/threads/${ID}`), `Deleted thread ${ID} ((${ASKED.length} characters)) for user u1`],
  ["a report on a Jira issue", () => saved("reports", "ZEPPELIN-1"), "/ola/reports/u1/(10 characters).md"],
  ["a spec for a Jira issue", () => saved("specs", "ZEPPELIN-1"), "/ola/specs/u1/(10 characters).md"],
  ["a spec with no run to link", () => saved("specs", "ZEPPELIN-1"), "no dev_run to link (10 characters)"],
  ["a user an admin makes", () => made("Kari Zeppelin"), "Created user u1 ((13 characters)) for bot ola"],
  ["a prompt with a hole in it", async () => checkPromptResolved(`${ASKED} undefined/`), `Prompt head: (${ASKED.length + 11} characters)`],
];

test.each(LINES)("%s: its words are in the log elsewhere and not on the shared instance", async (_, run, says) => {
  const [there, here] = [await loggedOn("default", run), await loggedOn("nais", run)];
  expect([has(there), has(here)]).toEqual([true, false]);
  expect(here).toContain(says);
});

test("a user whose name is no text is made, and the line says the name elsewhere and its kind on the shared instance", async () => {
  const there = await loggedOn("default", () => made(7));
  expect(there).toContain("Created user u1 (7) for bot ola");
  expect(there).toContain("username: 7,");
  expect(await loggedOn("nais", () => made(["Kari Zeppelin"]))).toContain("Created user u1 ((no text: object)) for bot ola");
});

test.each(["reports", "specs"] as const)("the shared log names the file of one of the %s with no Jira key: it is the start of the conversation's id", async (what) => {
  expect(await loggedOn("nais", () => saved(what, "research-1111aaaa"))).toContain(`/ola/${what}/u1/research-1111aaaa.md `);
});

test.each([
  ["no query", "", ""],
  ["no collection", "?q=zeppelin", ""],
  ["only short names", "?q=zeppelin&collection=a&collection=b-1", "?collection=a,b-1"],
  ["some that are no short name", "?q=x&collection=a%2Fzeppelin&collection=ok&collection=zeppelin+b", "?collection=ok (2 collections left out)"],
  ["only one that is no short name", "?collection=a%2Fzeppelin", " (1 collection left out)"],
  ["an empty one", "?collection=&collection=ok", "?collection=ok (1 collection left out)"],
  ["repeated ones", "?collection=ok&collection=ok&collection=%C3%B8+zeppelin&collection=%C3%B8+zeppelin", "?collection=ok,ok (2 collections left out)"],
])("the shared log says of a call's collections which it names and how many it does not: %s", async (_, query, says) => {
  const path = `/api/search${query}`;
  const said: string[] = [];
  for (const profile of ["default", "nais"] as const) await loggedOn(profile, () => said.push(loggedPath(path)));
  expect(said).toEqual([path, `/api/search${says}`]);
});

test("an error no route caught: the shared log says its kind, elsewhere Hono prints it, and the answer is the same", async () => {
  const printed: unknown[] = [];
  const print = spyOn(console, "error").mockImplementation((...a) => void printed.push(...a));
  const error = quoting();
  const answers: [number, string][] = [];
  const run = async () => {
    const app = new Hono();
    logUncaughtRouteErrors(app);
    app.use("*", constantJsonErrors);
    app.route("/", served((a) => a.get("/broken", () => { throw error; }).post("/read", async (c) => c.json(await c.req.json()))));
    for (const res of [await app.request(`/broken?${q}`), await app.request("/read", { method: "POST", body: `{"q": ${ASKED}` })]) answers.push([res.status, await res.text()]);
  };
  try {
    expect(await loggedOn("default", run)).toBe("");
    expect(printed).toEqual([error]);
    const here = await loggedOn("nais", run);
    expect(printed).toEqual([error]);
    expect(here).toContain("GET /broken failed: RangeError 22P02 src/dashboard/routes/shared-log.test.ts:");
    expect(has(here)).toBe(false);
  } finally {
    print.mockRestore();
  }
  expect(answers.slice(0, 2)).toEqual([[500, "Internal Server Error"], [400, expect.stringContaining("bad_json")]]);
  expect(answers.slice(2)).toEqual(answers.slice(0, 2));
});

test("src/index.ts gives its app that handler before the first request can come", async () => {
  const index = await Bun.file(path.join(import.meta.dir, "../../index.ts")).text();
  const at = index.indexOf("logUncaughtRouteErrors(app);");
  expect(at).toBeGreaterThan(index.indexOf("const app = new Hono()"));
  expect(at).toBeLessThan(index.indexOf("Bun.serve"));
});
