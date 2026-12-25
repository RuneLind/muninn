import { expect, test } from "bun:test";
import { fetchThreadMessages } from "./message-fetcher.ts";
import { FAILURE_SENTENCES } from "../ai/failure-text.ts";
import { formatNotice } from "../core/response-handler.ts";
import { changedNotice, savedNotice } from "../scheduler/schedule-notice.ts";

test("a thread's context keeps the bot's answers and a person's quote of a failure, and leaves out its failed turns", async () => {
  const own = (text: string) => ({ user: "UBOT", bot_id: "B1", text });
  const client = {
    token: "t-failure",
    auth: { test: async () => ({ user_id: "UBOT" }) },
    conversations: { replies: async () => ({ messages: [own("An answer."), own(`Half an answer\n\n${FAILURE_SENTENCES.interrupted.en}`), own(FAILURE_SENTENCES.busy.nb), { text: FAILURE_SENTENCES.busy.nb }] }) },
  };
  expect(await fetchThreadMessages({} as never, client as never, "C1", "1.0", "ivar")).toEqual(["assistant: An answer.", `unknown: ${FAILURE_SENTENCES.busy.nb}`]);
});

test("nor the bot's own lines about a stored schedule", async () => {
  const row = { title: "Ferns", prompt: "Two cups", scheduleHour: 7, scheduleMinute: 0, scheduleDays: null, scheduleIntervalMs: null, timezone: "Europe/Oslo", platform: "slack_channel" as const, nextRunAt: null };
  const lines = [savedNotice(row, true), changedNotice(row, { ...row, scheduleHour: 8 }, true)!, changedNotice(row, { ...row, scheduleHour: 8 }, false)!].map((n) => formatNotice(n, "slack_channel"));
  const answers = ["Schedule saved, I think.", "Schedule changed: `deploy.sh` now runs before the tests."];
  const own = (text: string) => ({ user: "UBOT", bot_id: "B1", text });
  const client = {
    token: "t-line",
    auth: { test: async () => ({ user_id: "UBOT" }) },
    conversations: { replies: async () => ({ messages: [...lines.map(own), ...answers.map(own), { text: lines[1] }] }) },
  };
  expect(await fetchThreadMessages({} as never, client as never, "C1", "1.0", "ivar")).toEqual([...answers.map((a) => `assistant: ${a}`), `unknown: ${lines[1]}`]);
});
