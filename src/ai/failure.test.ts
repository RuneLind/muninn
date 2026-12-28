import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { USAGE_LIMIT_ERROR_PREFIXES } from "@anthropic-ai/claude-agent-sdk";
import { classifyFailure, describeFailure, httpFailure, withoutProviderText } from "./failure.ts";
import { loggedError, loggedText } from "../observability/logged-error.ts";
import { endsWithFailureSentence, failureSentence, FAILURE_SENTENCES, type FailureKind } from "./failure-text.ts";
import { AnswerInterruptedError, ModelCallError, ModelConnectionError, ModelTimeoutError, OpenAiCompatHttpError } from "./connectors/openai-compat-errors.ts";
import { join } from "node:path";
import { GcpCredentialError } from "../gcp/access-token.ts";

/** The place of an error made in this file. */
const HERE = / src\/ai\/failure\.test\.ts:\d+/g;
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
    // Vertex, then LM Studio.
    ["too_long", 400, '[{"error":{"code":400,"message":"Unable to submit request because the input token count is 1200000 but model only supports up to 1048576. Reduce the input token count and try again.","status":"INVALID_ARGUMENT"}}]'],
    ["too_long", 400, '{"error":"Trying to keep the first 9000 tokens when context the overflows. However, the model is loaded with context length of only 4096 tokens, which is not enough. Try to load the model with a larger context length"}'],
    ["too_long", 400, '{"error":"Cannot truncate prompt with n_keep (4116) >= n_ctx (4096)"}'],
    ["other", 400, '{"error":{"code":400,"message":"Unable to submit request because it has a maxOutputTokens value of 100000 but the supported range is from 1 (inclusive) to 65537 (exclusive).","status":"INVALID_ARGUMENT"}}'],
    // One line that names a tool.
    ["too_long", 400, '{"error":{"code":400,"message":"The input token count (1200000) exceeds the maximum, 900000 of it from mcp__knowledge__search"}}'],
    ["limit", 429, '{"error":{"message":"You exceeded your current quota (mcp)","code":"insufficient_quota"}}'],
    ["other", 400, '{"error":{"message":"Invalid schema for mcp__gmail__search"}}'],
    // Only the message and the codes of a JSON body are read.
    ["other", 400, '{"error":{"message":"Bad request","input":"prompt is too long"}}'],
    ["other", 400, '[{"error":{"message":"Bad request","input":"prompt is too long"}}]'],
    ["other", 400, '{"error":"Bad request","input":"prompt is too long"}'],
    ["other", 400, '{"message":"Bad request","input":"prompt is too long"}'],
    ["other", 400, '{"error":{"message":"Bad request","code":"prompt is too long"}}'],
    ["too_long", 400, '{"message":{"text":"prompt is too long"}}'],
    ["too_long", 400, '{"message":"Bad request","code":"context_length_exceeded"}'],
    ["too_long", 400, '{"error":{"message":"Bad request","status":"context_length_exceeded"}}'],
    ["too_long", 400, `{"error":{"message":"${"x".repeat(9000)}","code":"context_length_exceeded"}}`],
    ["too_long", 400, `{"error":{"message":"${"x ".repeat(990)}prompt is too long"}}`],
    ["other", 400, `{"error":{"message":"${"x ".repeat(992)}prompt is too long"}}`],
    ["too_long", 400, `${"x ".repeat(990)}prompt is too long`],
    ["other", 400, `${"x ".repeat(992)}prompt is too long`],
    ["other", 400, '{"detail":[{"msg":"field required"}]}'],
    ["too_long", 400, '{"detail":"prompt is too long"}'],
    ["other", 400, "null"],
  ])("openai-compat, %s: %i %s", (kind, status, body) => {
    expect(classifyFailure(http(status, body))).toBe(kind);
  });

  // What Claude Code 2.1.281 reports with status 429 and the word `rate_limit`.
  test.each<[FailureKind, string]>([
    ["limit", "You've hit your limit"],
    ["limit", "You've reached your Fable limit. /model to switch models."],
    ["limit", "You're out of usage credits"],
    ["limit", "Your org is out of usage · add funds to continue"],
    ["limit", "Your org is out of usage · contact your admin"],
    ["limit", "Your seat type doesn't include usage credits"],
    ["limit", "Your seat type doesn't include usage"],
    ["limit", "Your usage allocation has been disabled by your admin"],
    ["limit", "Your group's usage limit is set to $0 · ask your admin to raise it"],
    ["limit", "Fable 5 requires usage credits. /model to switch models."],
    ["limit", "You're out of extra usage"],
    ["limit", "Your seat type doesn't include extra usage"],
    ["limit", "API Error: Usage credits required for 1M context · run /usage-credits to turn them on"],
    ["limit", "API Error: Request rejected (429) · Extra usage is required for long context requests."],
    ["limit", "API Error: Request rejected (429) · spend limit reached (daily; resets 2027-01-01 00:00 UTC)"],
    ["busy", "API Error: Request rejected (429) · this may be a temporary capacity issue."],
    ["busy", "API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later."],
    ["busy", "API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited"],
  ])("Claude's 429, %s: %s", (kind, text) => {
    expect(classifyFailure(new ModelCallError(`Claude error: ${text}`, 429, "rate_limit"))).toBe(kind);
  });

  // Fails when an SDK upgrade changes the list: give a new prefix a row above.
  test("the Agent SDK's own list of usage-limit texts is the one above", () => {
    expect([...USAGE_LIMIT_ERROR_PREFIXES]).toEqual([
      "You've hit your",
      "You've reached your",
      "You're out of usage credits",
      "Your org is out of usage · add funds to continue",
      "Your org is out of usage · contact your admin",
      "Your seat type doesn't include usage credits",
      "Your seat type doesn't include usage",
      "Your usage allocation has been disabled by your admin",
      "Your group's usage limit is set to $0",
      "Fable 5 requires usage credits",
      "You're out of extra usage",
      "Your seat type doesn't include extra usage",
    ]);
  });

  // The error words Claude Code and Copilot send where text and status say nothing.
  test.each<[FailureKind, string, string]>([
    ["login", "account_on_hold", "Your account is on hold and can't use Claude Code. View details or appeal: https://claude.ai"],
    ["login", "cloud_credential_error", "API Error: Could not load AWS credentials · No provider. Check or refresh your AWS credentials and try again."],
    ["login", "authorization", "You may not use this model"],
    ["down", "server_error", "API Error: No response from API (waited 60s)"],
    ["busy", "server_error", "API Error: Repeated 529 Overloaded errors. The API is at capacity"],
    ["other", "unknown", "API Error: No response"],
  ])("%s, from the word %s: %s", (kind, reason, text) => {
    expect(classifyFailure(new ModelCallError(text, undefined, reason))).toBe(kind);
  });

  test("a service that cannot be reached, on a later line of what the CLI wrote", () => {
    expect(classifyFailure(new Error("Claude exited with code 1: a warning\nAPI Error: Connection refused (ConnectionRefused)"))).toBe("down");
  });

  test("an MCP name in a text that came with a status", () => {
    expect(classifyFailure(new ModelCallError("400 prompt is too long: mcp__knowledge__search returned 900000 tokens", 400, "query"))).toBe("too_long");
  });

  test.each(["you've hit your ", "token count ", "oauth token ", "you\u2019ve reached your "])("400 kB of %j is read in milliseconds", (unit) => {
    const text = unit.repeat(400_000 / unit.length);
    const start = performance.now();
    expect([httpFailure(400, text), httpFailure(400, JSON.stringify({ error: { message: text } })), describeFailure(new Error(text))]).toEqual([{ kind: "other" }, { kind: "other" }, { kind: "other" }]);
    expect(performance.now() - start).toBeLessThan(1000);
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
    ["an SDK's error", new ModelCallError("Ola Nordmann", 529, "overloaded"), "ModelCallError 529 overloaded", 529, "overloaded", "busy"],
    ["a reason of several words", new ModelCallError("Ola Nordmann", 400, "Ola Nordmann"), "ModelCallError 400", 400, undefined, "other"],
    ["a provider's HTTP error", http(404, body), "OpenAiCompatHttpError 404 NOT_FOUND", 404, undefined, "other"],
    ["its body cut halfway", http(503, body.slice(0, 60)), "OpenAiCompatHttpError 503", 503, undefined, "down"],
    ["an error with a status beside its text", Object.assign(new Error("Ola Nordmann"), { status: 429 }), "Error 429", 429, undefined, "other"],
    ["a status that is text, a reason on an unknown error", Object.assign(new Error("e"), { status: "Ola", reason: "Ola" }), "Error", undefined, undefined, "other"],
    ["no error at all", undefined, "a thrown undefined", undefined, undefined, "other"],
  ])("on nais, %s: its class, status, codes, place and kind", (_, error, facts, status, reason, kind) => {
    const safe = withoutProviderText(error, "x") as ModelCallError;
    // The log line has the same words as the trace, which holds the message.
    expect(loggedError(safe)).toBe(safe.message);
    expect([safe.message.replace(HERE, ""), safe.status, safe.reason, safe.cause, classifyFailure(safe)]).toEqual([`x call failed: ${facts}`, status, reason, undefined, kind]);
    if (error) expect(safe.message).toMatch(HERE);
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
    // Written before the sentence was changed, and still in a Slack thread.
    expect(endsWithFailureSentence("Samtalen er for lang for modellen. Start en ny tråd, eller send en kortere melding.")).toBe(true);
    for (const profile of ["nais", "default"] as const) {
      expect(endsWithFailureSentence(failureSentence({ kind: "limit", resets: { hour: 15, minute: 0, utc: false } }, profile))).toBe(true);
    }
    expect(endsWithFailureSentence(`${FAILURE_SENTENCES.down.en} That is what it said.`)).toBe(false);
  });
});

describe("what a log line says of an error", () => {
  const before = process.env.MUNINN_PROFILE;
  afterEach(() => {
    if (before === undefined) delete process.env.MUNINN_PROFILE;
    else process.env.MUNINN_PROFILE = before;
  });
  const quoted = "bad input: 01017012345 Ola Nordmann";
  class LookupError extends Error {}
  const loop = new Error(quoted);
  loop.cause = loop;

  test.each<[string, unknown, string]>([
    ["a class that sets no name", new LookupError(quoted), "LookupError"],
    ["status, code and reason", new ModelCallError(quoted, 400, "invalid_request"), "ModelCallError 400 invalid_request"],
    ["a code that is a sentence or an identity number", Object.assign(new Error(quoted), { status: quoted, code: "01017012345" }), "Error"],
    ["the codes read before the body was cut", new OpenAiCompatHttpError(400, "", undefined, undefined, "400 INVALID_ARGUMENT"), "OpenAiCompatHttpError 400 INVALID_ARGUMENT"],
    ["its causes", new Error(quoted, { cause: Object.assign(new TypeError(quoted), { code: "ECONNRESET" }) }), "Error, caused by TypeError ECONNRESET"],
    ["causes that go in a ring", loop, "Error, caused by Error, caused by Error, caused by Error"],
    ["muninn's own words on a timeout", new ModelTimeoutError(1000), new ModelTimeoutError(1000).message],
    ["muninn's own words on the login", new GcpCredentialError("no credential"), "no credential"],
    ["something that is no error", quoted, "a thrown string"],
  ])("on nais: %s", (_, error, line) => {
    process.env.MUNINN_PROFILE = "nais";
    expect(loggedError(error).replace(HERE, "")).toBe(line);
  });

  test.each<[string, string, boolean]>([
    ["an identity number after a word", "sak-01017012345", false],
    ["six digits in a row", "010170", false],
    ["five digits in a row", "42P01-12345", true],
    ["65 characters", "e".repeat(65), false],
    ["64 characters", "e".repeat(64), true],
  ])("on nais, a code with %s", (_, code, written) => {
    process.env.MUNINN_PROFILE = "nais";
    expect(loggedError(Object.assign(new Error(quoted), { code })).replace(HERE, "")).toBe(written ? `Error ${code}` : "Error");
  });

  describe("on nais, the place it was thrown", () => {
    beforeEach(() => void (process.env.MUNINN_PROFILE = "nais"));
    const root = join(import.meta.dir, "../..");
    /** Lines that look like the stack's own, for files that exist. */
    const FALSE_FRAMES = `Ola Nordmann\n    at ask (${root}/src/config.ts:4321:1)\n    at ${root}/src/index.ts:4322:1\nslutt`;
    const thrown = (run: () => unknown): Error => { try { run(); } catch (e) { return e as Error; } throw new Error("nothing was thrown"); };

    test("is the line in muninn's source, also when it was thrown below that", () => {
      const at = Number(new Error().stack!.match(/failure\.test\.ts:(\d+)/)![1]);
      expect(loggedError(thrown(() => (undefined as any).nordmann))).toBe(`TypeError src/ai/failure.test.ts:${at + 1}`);
      expect(loggedError(thrown(() => { JSON.parse("{Nordmann"); }))).toBe(`SyntaxError src/ai/failure.test.ts:${at + 2}`);
    });

    test.each<[string, () => Error]>([
      ["as it was thrown", () => new Error(FALSE_FRAMES)],
      ["with a stack that was read before", () => { const e = new Error(FALSE_FRAMES); void e.stack; return e; }],
      ["with a name of its own", () => Object.assign(new Error(FALSE_FRAMES), { name: "LookupError" })],
      ["on its own line, cut off later", () => { const e = new Error(`kort ${root}/src/config.ts:4321:1`); void e.stack; e.message = "kort"; return e; }],
    ])("a message with false frames gives nothing of itself: %s", (_, make) => {
      expect(loggedError(make())).toMatch(/^\w+ src\/ai\/failure\.test\.ts:\d+$/);
    });

    test.each<[string, () => Error]>([
      ["its message was changed after the stack was made", () => { const e = new Error(FALSE_FRAMES); void e.stack; e.message = "kort"; return e; }],
      ["its name has the false frames", () => { const e = new Error("kort"); e.name = FALSE_FRAMES; return e; }],
      ["it has no stack", () => Object.assign(new Error("kort"), { stack: undefined })],
      ["its message is not a text", () => Object.assign(new Error("12"), { message: 12 })],
      ["a line only looks like muninn's without its folder", () => Object.assign(new Error("kort"), {
        stack: `Error: kort\n    at ${"x".repeat(root.length - 7)}src/config.ts:6:1`,
      })],
      ["no frame is a file of muninn's", () => Object.assign(new Error("kort"), {
        stack: ["Error: kort", `${root}/src/ai/no-such-file.ts:1:1`, "/elsewhere/src/config.ts:2:1", `${root}/node_modules/zod/src/index.ts:3:1`, `${root}/src/../src/config.ts:4:1`, `${root}/src/config.ts:01017012345:1`, `${root}/src/config.ts:5:1 Nordmann`].join("\n    at "),
      })],
    ])("none is given when %s", (_, make) => {
      expect(loggedError(make())).toBe("Error");
    });
  });

  test("elsewhere it is the message, or the text the caller gives, and a text is cut where it was", () => {
    process.env.MUNINN_PROFILE = "default";
    expect([loggedError(new Error("m")), loggedError("s"), loggedError(new Error("m"), "Error: m")]).toEqual(["m", "s", "Error: m"]);
    expect([loggedText("abc", 2), loggedText("abc")]).toEqual(["ab", "abc"]);
  });
});
