import { expect, test } from "bun:test";
import { fetchThreadMessages } from "./message-fetcher.ts";
import { FAILURE_SENTENCES } from "../ai/failure-text.ts";
import { formatNotice } from "../core/response-handler.ts";
import { changedNotice, goneNotice, MORE_ASKED, NO_DATES, NOT_FOUND, notSavedNotice, savedNotice } from "../scheduler/schedule-notice.ts";
import { NO_REMINDERS, titleLiteral } from "../utils/chat-notice.ts";

test("a thread's context keeps the bot's answers and a person's quote of a failure, and leaves out its failed turns", async () => {
  const own = (text: string) => ({ user: "UBOT", bot_id: "B1", text });
  const client = {
    token: "t-failure",
    auth: { test: async () => ({ user_id: "UBOT" }) },
    conversations: { replies: async () => ({ messages: [own("An answer."), own(`Half an answer\n\n${FAILURE_SENTENCES.interrupted.en}`), own(FAILURE_SENTENCES.busy.nb), { text: FAILURE_SENTENCES.busy.nb }] }) },
  };
  expect(await fetchThreadMessages({} as never, client as never, "C1", "1.0", "ivar")).toEqual(["assistant: An answer.", `unknown: ${FAILURE_SENTENCES.busy.nb}`]);
});

test("nor a line about a stored schedule or goal, whichever it is", async () => {
  const long = { title: `Ferns ${"x".repeat(300)}`, prompt: "Two cups", scheduleHour: 7, scheduleMinute: 0, scheduleDays: null, scheduleIntervalMs: null, timezone: "Europe/Oslo", platform: "slack_dm" as const, nextRunAt: null };
  const lines = [long, { ...long, title: "Ferns `x` <!here>" }].flatMap((row) => [false, true].flatMap((shared) => [
    savedNotice(row, { shared }), changedNotice(row, { ...row, scheduleHour: 8 }, { shared })!, changedNotice(row, row, { shared, unusable: ["time"] })!,
    goneNotice(row, shared), notSavedNotice(row.title, ["time"]), [NO_DATES], [NOT_FOUND], [MORE_ASKED.trim()], ["Goal saved: ", ...titleLiteral(row.title), ".", NO_REMINDERS],
  ])).map((notice) => formatNotice(notice, "slack_dm"));
  const own = (text: string) => ({ user: "UBOT", bot_id: "B1", text });
  const kept = ["Schedule saved, I think.", "The schedule `Ferns` was not changed: see above.", "`x` was not changed there.", "Your goal saved: `x`"];
  const client = {
    token: "t-notice",
    auth: { test: async () => ({ user_id: "UBOT" }) },
    conversations: { replies: async () => ({ messages: [...lines.map(own), ...kept.map(own), { text: lines[0] }] }) },
  };
  expect(await fetchThreadMessages({} as never, client as never, "C1", "1.0", "ivar")).toEqual([...kept.map((t) => `assistant: ${t}`), `unknown: ${lines[0]!.slice(0, 300)}`]);
});
