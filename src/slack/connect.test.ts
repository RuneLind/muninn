import { afterAll, beforeEach, expect, test } from "bun:test";
import type { App } from "@slack/bolt";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import { startSlackApp } from "./index.ts";

/** A Slack that gives `answers` in turn, and the last one again after that. */
const asked: string[] = [];
let answers: object[] = [];
const slack = Bun.serve({
  port: 0,
  fetch(req, server) {
    const path = new URL(req.url).pathname;
    if (path === "/socket") return server.upgrade(req) ? undefined : new Response(null, { status: 400 });
    asked.push(path.replace("/api/", ""));
    return Response.json(answers[asked.length - 1] ?? answers.at(-1));
  },
  websocket: { open: (ws) => { ws.send(JSON.stringify({ type: "hello" })); }, message() {} },
});
let app: App | undefined;
afterAll(async () => { await app?.stop(); slack.stop(true); });
beforeEach(() => { asked.length = 0; });

const WHO = { ok: true, user_id: "U1", bot_id: "B1" };
const SOCKET = { ok: true, url: `ws://127.0.0.1:${slack.port}/socket` };
const no = (error: string) => ({ ok: false, error });

/** The start, with the waits recorded instead of waited. Fails when it is still trying after 4 s. */
async function start() {
  const waits: number[] = [];
  const reasons: string[] = [];
  const started = startSlackApp(
    {} as Config,
    { name: `tidebot-${crypto.randomUUID()}`, dir: "/tmp/tidebot", slackBotToken: "xoxb-invented", slackAppToken: "xapp-invented" } as unknown as BotConfig,
    (reason) => reasons.push(reason),
    { slackApiUrl: `http://127.0.0.1:${slack.port}/api/`, sleep: async (ms) => { waits.push(ms); } },
  );
  app = await Promise.race([started, Bun.sleep(4000).then(() => { throw new Error("still trying"); })]);
  await app.stop();
  return { waits, reasons };
}

test("the start is not reported before Slack has said who the bot is and opened a socket", async () => {
  answers = [WHO, SOCKET];
  expect(await start()).toEqual({ waits: [], reasons: [] });
  expect(asked).toEqual(["auth.test", "apps.connections.open"]);
});

test("a start that fails at either call is made again from the top, whatever the reason", async () => {
  answers = [no("account_inactive"), no("org_login_required"), WHO, no("invalid_auth"), WHO, SOCKET];
  const { reasons } = await start();
  expect(asked).toEqual(["auth.test", "auth.test", "auth.test", "apps.connections.open", "auth.test", "apps.connections.open"]);
  expect(reasons.map((r) => r.split(": ").at(-1))).toEqual(["account_inactive", "org_login_required", "invalid_auth"]);
});

test("a reason that stays is told once, and the waits grow to 5 minutes", async () => {
  answers = [...Array(11).fill(no("token_revoked")), WHO, SOCKET];
  const { waits, reasons } = await start();
  expect(reasons).toHaveLength(1);
  expect(waits.map((ms) => ms / 1000)).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
});
