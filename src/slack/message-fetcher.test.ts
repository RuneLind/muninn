import { expect, test } from "bun:test";
import { fetchThreadMessages } from "./message-fetcher.ts";
import { FAILURE_SENTENCES } from "../ai/failure-text.ts";

test("a thread's context keeps the bot's answers and a person's quote of a failure, and leaves out its failed turns", async () => {
  const own = (text: string) => ({ user: "UBOT", bot_id: "B1", text });
  const client = {
    token: "t-failure",
    auth: { test: async () => ({ user_id: "UBOT" }) },
    conversations: { replies: async () => ({ messages: [own("An answer."), own(`Half an answer\n\n${FAILURE_SENTENCES.interrupted.en}`), own(FAILURE_SENTENCES.busy.nb), { text: FAILURE_SENTENCES.busy.nb }] }) },
  };
  expect(await fetchThreadMessages({} as never, client as never, "C1", "1.0", "ivar")).toEqual(["assistant: An answer.", `unknown: ${FAILURE_SENTENCES.busy.nb}`]);
});
