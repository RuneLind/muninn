import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { classifyFailure, withoutProviderText } from "./failure.ts";
import { endsWithFailureSentence, failureSentence, FAILURE_SENTENCES, type FailureKind } from "./failure-text.ts";
import { AnswerInterruptedError, ModelCallError, ModelConnectionError, ModelTimeoutError, OpenAiCompatHttpError } from "./connectors/openai-compat-errors.ts";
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
    ["interrupted", new AnswerInterruptedError(4, new ModelConnectionError(new Error("closed")))],
    ["timeout", new AnswerInterruptedError(4, new ModelTimeoutError(1000))],
    ["other", "a string"],
  ])("%s: %s", (kind, error) => {
    expect(classifyFailure(error)).toBe(kind);
  });

  // The texts the connectors throw, as Claude Code 2.1.281, the Copilot runtime
  // and the local model servers write them.
  const CLAUDE = ["Claude error: ", "Claude Agent SDK error: ", "Claude Code returned an error result: "];
  test.each<[FailureKind, string]>([
    ["limit", "You've hit your limit · resets 3pm (Europe/Oslo)"],
    ["limit", "You've hit your session limit · resets 4:50am (Europe/Oslo)"],
    ["limit", "You've hit your weekly limit · resets 11am (Europe/Oslo) · out of usage credits"],
    ["limit", "You've hit your org's monthly usage limit"],
    ["limit", "You've hit your monthly spend limit · raise it at claude.ai/settings/usage"],
    ["limit", "You've hit your team's shared budget · ask your admin to raise it"],
    ["limit", "You're out of extra usage · resets 11pm (Europe/Oslo)"],
    ["limit", "Usage credits are required for this model."],
    ["limit", "Claude AI usage limit reached|1734620400"],
    ["limit", "Credit balance is too low"],
    ["limit", 'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."}}'],
    ["busy", "API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited"],
    ["busy", "API Error: 529 Overloaded. This is a server-side issue, usually temporary"],
    ["busy", "API Error: Repeated 529 Overloaded errors"],
    ["busy", 'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your rate limit"}}'],
    ["login", "OAuth token has expired. Please run /login"],
    ["login", "OAuth token revoked · Please run /login"],
    ["login", "Login expired · Please run /login"],
    ["login", "Not logged in · Please run /login"],
    ["login", "Invalid API key · Fix external API key"],
    ["login", 'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}'],
    ["login", "API Error: 401 <html><head><title>502 Bad Gateway</title></head></html>"],
    ["login", "Failed to authenticate. API Error: 403 Attention Required! | Cloudflare"],
    ["login", "Your organization has disabled API key authentication · Unset ANTHROPIC_API_KEY"],
    ["timeout", "API Error: Request timed out."],
    ["timeout", "API Error: Request timed out. Check your internet connection and proxy settings"],
    ["down", "API Error: Unable to connect to API (ConnectionRefused)"],
    ["down", "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"],
    ["down", "API Error: Connection refused — a firewall or proxy may be blocking it (ConnectionRefused)"],
    ["down", "API Error: The socket connection was closed unexpectedly. For more information, pass `verbose: true`"],
    ["down", "API Error: Connection to the API was lost (ECONNRESET). This is usually temporary"],
    ["down", "API Error: 500 Internal server error. This is a server-side issue, usually temporary"],
    ["interrupted", "API Error: Connection closed mid-response. The response above may be incomplete."],
    ["interrupted", "API Error: Stream idle timeout - partial response received"],
    ["busy", "API Error: Server is temporarily limiting requests"],
    ["busy", "Opus is experiencing high load, please use /model to switch to Sonnet"],
    ["login", "OAuth token has expired. Please obtain a new token or refresh your existing token."],
    ["login", "Login expired"],
    ["login", "Please run /login"],
    ["login", "Not logged in. Run claude auth login to authenticate."],
    ["login", "Failed to authenticate: no credentials"],
    ["login", "authentication_failed"],
    ["too_long", "Prompt is too long"],
    ["too_long", "The model has reached its context window limit."],
    ["too_long", "Autocompact is thrashing: the context refilled to the limit within 3 turns of the previous compact"],
    ["too_long", "API Error: 400 input length and `max_tokens` exceed context limit: 190000 + 20000 > 200000"],
    ["other", "There's an issue with the selected model (claude-opus). It may not exist or you may not have access to it."],
    ["other", "API Error: 404 model: opus-4-5"],
  ])("Claude, %s: %s", (kind, text) => {
    expect(CLAUDE.map((by) => classifyFailure(new Error(by + text)))).toEqual([kind, kind, kind]);
  });

  test.each<[FailureKind, string]>([
    // The connectors' own.
    ["timeout", "Claude timed out after 300000ms"],
    ["timeout", "Claude Agent SDK timed out after 300000ms"],
    ["timeout", "Copilot SDK timed out after 300000ms"],
    ["other", "No result event in stream-json output"],
    ["limit", "Claude exited with code 1: Credit balance is too low"],
    // Copilot.
    ["limit", "You have no quota"],
    ["limit", "quota_exceeded"],
    ["busy", "Too many requests"],
    ["limit", "402 You have no quota (Request ID: A1:500)"],
    ["limit", "You've hit your session rate limit. Please wait for your limit to reset"],
    ["limit", "You've reached your weekly rate limit. Learn More"],
    ["busy", "You've hit the rate limit for this model. Please switch models"],
    ["login", "Not authenticated. Please authenticate first."],
    ["down", "TypeError: fetch failed"],
    ["down", "fetch failed"],
    ["down", "getaddrinfo ENOTFOUND api.example.test"],
    ["timeout", "Timeout after 305000ms waiting for session.idle"],
    // Not the model service's doing.
    ["other", "Wrote 500 rows"],
    ["other", "500 rows were written"],
    ["other", "MCP server github: rate limit exceeded"],
    ["other", "mcp__gmail__search is overloaded"],
    ["other", "Could not read 502 of the files"],
    ["other", "Claude exited with code 1: MCP server knowledge: connect ECONNREFUSED 127.0.0.1:8321"],
    ["other", "MCP server gmail returned 502 Bad Gateway"],
    ["other", "MCP error -32001: Request timed out"],
    ["other", "knowledge timed out after 5000ms"],
    ["other", "connect ECONNREFUSED 127.0.0.1:9120"],
    ["other", 'MCP server "gmail" is unauthorized'],
    ["other", 'password authentication failed for user "muninn"'],
    ["other", "cannot resolve context window config"],
  ])("by text, %s: %s", (kind, text) => {
    expect(classifyFailure(new Error(text))).toBe(kind);
  });

  test.each<[FailureKind, number, string]>([
    ["limit", 402, '{"error":{"message":"Insufficient credits"}}'],
    ["limit", 429, '{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota"}}'],
    ["busy", 429, '{"error":{"code":429,"message":"Quota exceeded for aiplatform requests per minute","status":"RESOURCE_EXHAUSTED"}}'],
    ["busy", 429, '{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.","status":"RESOURCE_EXHAUSTED"}}'],
    ["too_long", 400, '{"error":{"code":400,"message":"request (9000 tokens) exceeds the available context size (8192 tokens), try increasing it","type":"exceed_context_size_error"}}'],
    ["too_long", 400, '{"error":{"message":"This model\'s maximum context length is 8192 tokens.","code":"context_length_exceeded"}}'],
    ["too_long", 400, '{"error":"The number of tokens to keep from the initial prompt is greater than the context length. Try to load the model with a larger context length"}'],
    ["limit", 400, '{"error":{"message":"Billing hard limit has been reached","code":"billing_hard_limit_reached"}}'],
    ["too_long", 400, '{"error":{"message":"Your input is 9000 tokens.","code":"context_length_exceeded"}}'],
    ["too_long", 400, '{"error":{"message":"Your input is 9000 tokens.","type":"exceed_context_size_error"}}'],
    ["too_long", 400, "This model's maximum context length is 8192 tokens."],
    ["too_long", 400, '{"message":"The decoder prompt (length 9000) is longer than the maximum model length of 8192."}'],
    ["busy", 429, "The input token count per minute exceeds the quota"],
  ])("openai-compat, %s: %i %s", (kind, status, body) => {
    expect(classifyFailure(http(status, body))).toBe(kind);
  });
});

describe("withoutProviderText", () => {
  const profile = process.env.MUNINN_PROFILE;
  beforeEach(() => void (process.env.MUNINN_PROFILE = "nais"));
  afterEach(() => {
    if (profile === undefined) delete process.env.MUNINN_PROFILE;
    else process.env.MUNINN_PROFILE = profile;
  });
  const body = JSON.stringify({ error: { code: 404, message: "No model for Ola Nordmann", status: "NOT_FOUND" } });

  test.each<[string, unknown, string, number | undefined, string | undefined, FailureKind]>([
    ["an SDK's error", new ModelCallError("Ola Nordmann", 529, "overloaded"), "x call failed: 529 overloaded", 529, "overloaded", "busy"],
    ["a reason of several words", new ModelCallError("Ola Nordmann", 400, "Ola Nordmann"), "x call failed: 400", 400, undefined, "other"],
    ["a provider's HTTP error", http(404, body), "x call failed: 404 404 NOT_FOUND", 404, undefined, "other"],
    ["its body cut halfway", http(503, body.slice(0, 60)), "x call failed: 503", 503, undefined, "down"],
    ["an error with a status beside its text", Object.assign(new Error("Ola Nordmann"), { status: 429 }), "x call failed: 429", 429, undefined, "other"],
    ["a status that is text, a reason on an unknown error", Object.assign(new Error("e"), { status: "Ola", reason: "Ola" }), "x call failed: no status", undefined, undefined, "other"],
    ["no error at all", undefined, "x call failed: no status", undefined, undefined, "other"],
  ])("on nais, %s: its status, its codes and its kind", (_, error, message, status, reason, kind) => {
    const safe = withoutProviderText(error, "x") as ModelCallError;
    expect([safe.message, safe.status, safe.reason, safe.cause, classifyFailure(safe)]).toEqual([message, status, reason, undefined, kind]);
  });

  test("muninn's own words stay, and elsewhere every error does", () => {
    const own = [new ModelTimeoutError(1000), new GcpCredentialError("no credential")];
    for (const error of own) expect(withoutProviderText(error, "x")).toBe(error);
    process.env.MUNINN_PROFILE = "default";
    const theirs = new ModelCallError("Ola Nordmann", 400);
    expect(withoutProviderText(theirs, "x")).toBe(theirs);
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
    for (const profile of ["nais", "default"] as const) {
      expect(endsWithFailureSentence(failureSentence({ kind: "limit", resets: { hour: 15, minute: 0, utc: false } }, profile))).toBe(true);
    }
    expect(endsWithFailureSentence(`${FAILURE_SENTENCES.down.en} That is what it said.`)).toBe(false);
  });
});
