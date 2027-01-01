import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import type { App } from "@slack/bolt";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import { startSlackApp } from "./index.ts";

type Answer = object | (() => Response | Promise<Response>);
type Socket = "hello" | "silent" | "close";

/** A Slack that gives each call and each socket its answers in turn, and the last one again after that. */
const asked: string[] = [];
const tokens: (string | null)[] = [];
let answers: Record<string, Answer[]> = {};
let sockets: Socket[] = [];
let opened = 0;
let sayHello: (() => void) | undefined;
const nth = <T>(list: T[], i: number): T => list[Math.min(i, list.length - 1)]!;
const slack = Bun.serve({
  port: 0,
  idleTimeout: 0,
  async fetch(req, server) {
    const path = new URL(req.url).pathname;
    if (path === "/socket") return server.upgrade(req) ? undefined : new Response(null, { status: 400 });
    const call = path.replace("/api/", "");
    asked.push(call);
    tokens.push(req.headers.get("authorization"));
    const answer = nth(answers[call]!, asked.filter((c) => c === call).length - 1);
    return typeof answer === "function" ? answer() : Response.json(answer);
  },
  websocket: {
    open(ws) {
      const does = nth(sockets, opened++);
      sayHello = () => ws.send(JSON.stringify({ type: "hello" }));
      if (does === "hello") sayHello();
      if (does === "close") ws.close();
    },
    message() {},
  },
});
let app: App | undefined;
afterAll(() => { void slack.stop(true); }); // not waited for: a call that is never answered holds it
beforeEach(() => { asked.length = 0; tokens.length = 0; opened = 0; sockets = ["hello"]; answers = { [WHO]: [who], [OPEN]: [socket] }; });
afterEach(async () => { await app?.stop(); app = undefined; });

const WHO = "auth.test";
const OPEN = "apps.connections.open";
const who = { ok: true, user_id: "U1", bot_id: "B1" };
const socket = { ok: true, url: `ws://127.0.0.1:${slack.port}/socket` };
const no = (error: string) => ({ ok: false, error });
const never = () => new Promise<Response>(() => {});

/** The start, with the waits recorded instead of waited. Fails when it is still trying after `limitMs`. */
async function start(limitMs = 4000, slowStartMs = 60_000) {
  const waits: number[] = [];
  const reasons: string[] = [];
  const off: string[] = [];
  const started = startSlackApp(
    {} as Config,
    { name: "tidebot", dir: "/tmp/tidebot", slackBotToken: "xoxb-invented", slackAppToken: "xapp-invented" } as unknown as BotConfig,
    (reason, turnedOff) => { reasons.push(reason); if (turnedOff) off.push(reason); },
    { slackApiUrl: `http://127.0.0.1:${slack.port}/api/`, sleep: async (ms) => { waits.push(ms); }, askLimitMs: 200, slowStartMs },
  );
  app = await Promise.race([started, Bun.sleep(limitMs).then(() => { throw new Error(`still trying: ${reasons.join(" | ")}`); })]);
  return { waits, reasons, off };
}

test("the start asks who the bot is and for a socket, each with its own token, before Bolt opens one", async () => {
  const told = await start(4000, 300);
  expect(asked).toEqual([WHO, OPEN, OPEN]);
  expect(tokens).toEqual(["Bearer xoxb-invented", "Bearer xapp-invented", "Bearer xapp-invented"]);
  expect(opened).toBe(1);
  // Bolt knows the bot's own messages by these two.
  const { authorize } = app as unknown as { authorize: (source: object) => Promise<object> };
  expect(await authorize({ isEnterpriseInstall: false })).toMatchObject({ botId: "B1", botUserId: "U1" });
  await Bun.sleep(400); // past the time a slow start is told at
  expect(told).toEqual({ waits: [], reasons: [], off: [] });
});

const failures: [string, Answer, string][] = [
  ["a refusal Bolt would stop at", no("invalid_auth"), "An API error occurred: invalid_auth"],
  ["a refusal Bolt would repeat in silence", no("token_revoked"), "An API error occurred: token_revoked"],
  ["a passing error at Slack", no("internal_error"), "An API error occurred: internal_error"],
  ["an HTTP error", () => new Response("", { status: 500 }), "500"],
  ["no answer", never, "Slack did not answer in 0.2 s"],
  ["half an answer", () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"ok":')) })), "Slack did not answer in 0.2 s"],
  ["a login page", () => new Response(`<html>${"x".repeat(5000)}`), "<html>"],
];
for (const call of [WHO, OPEN]) {
  for (const [name, answer, says] of failures) {
    test(`${call}: ${name} is told, and the start is made again from the top`, async () => {
      answers[call] = [answer, call === WHO ? who : socket];
      const { waits, reasons } = await start();
      expect(waits).toEqual([1000]);
      expect(reasons).toHaveLength(1);
      expect(reasons[0]).toContain(says);
      expect(reasons[0]!.length).toBeLessThanOrEqual(200);
      expect(asked).toEqual(call === WHO ? [WHO, WHO, OPEN, OPEN] : [WHO, OPEN, WHO, OPEN, OPEN]);
      expect(opened).toBe(1);
    });
  }
}

test("a yes without an address for the socket is told", async () => {
  answers[OPEN] = [{ ok: true }, socket];
  expect((await start()).reasons).toEqual(["Slack gave no address for the socket"]);
});

test("Slack's own waiting time is kept when it is longer", async () => {
  answers[OPEN] = [() => new Response("", { status: 429, headers: { "retry-after": "30" } }), socket];
  expect((await start()).waits).toEqual([30_000]);
});

test("each reason is told once, also when two take turns, and the waits grow to 5 minutes", async () => {
  const turns = Array.from({ length: 11 }, (_, i) => no(i % 2 ? "token_revoked" : "account_inactive"));
  answers[WHO] = [...turns, who];
  const { waits, reasons, off } = await start();
  expect(reasons).toHaveLength(2);
  // Only the account that is turned off is no fault of muninn's.
  expect(off).toEqual(["An API error occurred: account_inactive"]);
  expect(waits.map((ms) => ms / 1000)).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
});

test("a refusal of Bolt's own call is told, and the start is made again", async () => {
  answers[OPEN] = [socket, no("invalid_auth"), socket];
  const { reasons } = await start();
  expect(reasons).toEqual(["An API error occurred: invalid_auth"]);
  expect(asked).toEqual([WHO, OPEN, OPEN, WHO, OPEN, OPEN]);
  expect(opened).toBe(1);
});

const SLOW = "no connection after 0.3 s. It may still come; if it does not, restart muninn";

// Bolt waits 5 s before its second try.
test("a socket that ends before hello is told, and the same app connects at Bolt's second try", async () => {
  sockets = ["close", "hello"];
  expect((await start(8000, 300)).reasons).toEqual([SLOW]);
  expect(asked).toEqual([WHO, OPEN, OPEN, OPEN]);
  expect(opened).toBe(2);
}, 10_000);

test("a socket that says hello late is told as not connected, gets no second app beside it, and is then the bot's", async () => {
  sockets = ["silent"];
  const starting = start(4000, 300);
  await Bun.sleep(800);
  expect(asked).toEqual([WHO, OPEN, OPEN]);
  sayHello!();
  expect(await starting).toEqual({ waits: [], reasons: [SLOW], off: [] });
  expect(asked).toEqual([WHO, OPEN, OPEN]);
});

test("no network at all is told", async () => {
  const reasons: string[] = [];
  const bot = { name: "tidebot", slackBotToken: "xoxb-invented", slackAppToken: "xapp-invented" } as unknown as BotConfig;
  const starting = startSlackApp({} as Config, bot, (reason) => reasons.push(reason), {
    slackApiUrl: "http://127.0.0.1:1/api/",
    sleep: async () => { throw new Error("enough"); },
  });
  await expect(starting).rejects.toThrow("enough");
  expect(reasons).toHaveLength(1);
});
