import { describe, expect, test } from "bun:test";
import { classifyFailure } from "./failure.ts";
import { endsWithFailureSentence, failureSentence, FAILURE_SENTENCES, type FailureKind } from "./failure-text.ts";
import { AnswerInterruptedError, ModelConnectionError, ModelTimeoutError, OpenAiCompatHttpError } from "./connectors/openai-compat-errors.ts";
import { GcpCredentialError } from "../gcp/access-token.ts";

const http = (status: number, body = "") => new OpenAiCompatHttpError(status, body);

describe("classifyFailure", () => {
  test.each<[FailureKind, unknown]>([
    ["busy", http(429)],
    ["down", http(500)],
    ["down", http(503)],
    ["login", http(401)],
    ["login", http(403)],
    ["too_long", http(400, "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).")],
    ["too_long", http(413)],
    ["other", http(400, "Invalid value")],
    ["other", http(404)],
    ["down", new ModelConnectionError(new Error("closed"))],
    ["timeout", new ModelTimeoutError(1000)],
    ["login", new GcpCredentialError("no credential")],
    ["interrupted", new AnswerInterruptedError("half", new ModelConnectionError(new Error("closed")))],
    ["timeout", new AnswerInterruptedError("half", new ModelTimeoutError(1000))],
    // The other connectors, by message.
    ["timeout", new Error("Claude timed out after 300000ms")],
    ["busy", new Error("Claude error: API Error: 529 Overloaded")],
    ["login", new Error("Claude Agent SDK error: authentication_failed")],
    ["too_long", new Error("Claude error: Prompt is too long")],
    ["down", new Error("API Error: 500 Internal server error")],
    ["other", new Error("No result event in stream-json output")],
    ["other", "a string"],
  ])("%s: %s", (kind, error) => {
    expect(classifyFailure(error)).toBe(kind);
  });
});

describe("failureSentence", () => {
  test("bokmål on the nais profile, English elsewhere", () => {
    expect(failureSentence("busy", "nais")).toBe(FAILURE_SENTENCES.busy.nb);
    expect(failureSentence("busy", "default")).toBe(FAILURE_SENTENCES.busy.en);
  });

  test("a failed turn's message is known by its end, in both languages", () => {
    expect(endsWithFailureSentence(`Half an answer\n\n${FAILURE_SENTENCES.interrupted.nb}\n`)).toBe(true);
    expect(endsWithFailureSentence(FAILURE_SENTENCES.down.en)).toBe(true);
    expect(endsWithFailureSentence(`${FAILURE_SENTENCES.down.en} That is what it said.`)).toBe(false);
  });
});
