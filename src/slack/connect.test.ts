import { afterAll, beforeEach, expect, test } from "bun:test";
import type { Config } from "../config.ts";
import type { BotConfig } from "../bots/config.ts";
import { createSlackApp } from "./index.ts";

/** A Slack that refuses the account, as it does for a deactivated one. */
const asked: string[] = [];
const slack = Bun.serve({
  port: 0,
  fetch(req) {
    asked.push(new URL(req.url).pathname);
    return Response.json({ ok: false, error: "account_inactive" });
  },
});
afterAll(() => slack.stop(true));
beforeEach(() => { asked.length = 0; });

test("an account Slack refuses fails the start, before a socket is asked for", async () => {
  const bot = { name: "tidebot", dir: "/tmp/tidebot", slackBotToken: "xoxb-invented", slackAppToken: "xapp-invented" } as unknown as BotConfig;
  const started = createSlackApp({} as Config, bot, `http://127.0.0.1:${slack.port}/api/`);
  await expect(started).rejects.toThrow("account_inactive");
  expect(asked).toEqual(["/api/auth.test"]);
});
