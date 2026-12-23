import { afterAll, beforeEach, expect, test } from "bun:test";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import { createSlackApp } from "./index.ts";

/** A Slack that gives `answers` in turn. */
const asked: string[] = [];
let answers: object[] = [];
const slack = Bun.serve({
  port: 0,
  fetch(req) {
    asked.push(new URL(req.url).pathname);
    return Response.json(answers[asked.length - 1] ?? { ok: false, error: "account_inactive" });
  },
});
afterAll(() => slack.stop(true));
beforeEach(() => { asked.length = 0; answers = []; });

/** The start, or a failure when it is still trying after 4 s. */
const start = () => Promise.race([Bun.sleep(4000).then(() => { throw new Error("still trying"); }), createSlackApp(
  {} as Config,
  { name: "tidebot", dir: "/tmp/tidebot", slackBotToken: "xoxb-invented", slackAppToken: "xapp-invented" } as unknown as BotConfig,
  `http://127.0.0.1:${slack.port}/api/`,
)]);

test("an account Slack refuses fails the start, before a socket is asked for", async () => {
  await expect(start()).rejects.toThrow("account_inactive");
  expect(asked).toEqual(["/api/auth.test"]);
});

test("a Slack that fails for a moment is asked again, and the start goes on", async () => {
  answers = [
    { ok: false, error: "internal_error" },
    { ok: true, user_id: "U1", bot_id: "B1" },
    { ok: false, error: "invalid_auth" }, // the socket request: ends the test without a socket server
  ];
  await expect(start()).rejects.toThrow("invalid_auth");
  expect(asked).toEqual(["/api/auth.test", "/api/auth.test", "/api/apps.connections.open"]);
});
