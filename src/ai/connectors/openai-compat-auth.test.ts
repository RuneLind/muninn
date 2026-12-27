import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createAuthorizer, withTimeLimit } from "./openai-compat-auth.ts";
import { ModelTimeoutError, OpenAiCompatHttpError } from "./openai-compat-errors.ts";
import { VertexTokenProvider, type VertexAccessToken } from "../vertex-access.ts";

const VERTEX_URL = "https://europe-north1-aiplatform.googleapis.com/v1/projects/p/locations/europe-north1/endpoints/openapi";
const LOCAL_URL = "http://localhost:11434/v1";

const previousKey = process.env.OPENAI_API_KEY;
afterEach(() => {
  if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = previousKey;
});

/** A provider whose token CHANGES on every fetch, so "did the retry use a new
 *  credential?" is answerable from the headers rather than from a spy count. */
function countingProvider() {
  let issued = 0;
  const provider = new VertexTokenProvider(async (): Promise<VertexAccessToken> => {
    issued++;
    return { token: `t${issued}`, expiresAtMs: Date.now() + 3_600_000, source: "gcloud-adc" };
  });
  return { provider, issued: () => issued };
}

describe("static-key authorizer", () => {

  test("reads the key per request, so a rotation lands on the next turn", async () => {
    const auth = createAuthorizer(LOCAL_URL, "bot");
    process.env.OPENAI_API_KEY = "sk-first";
    expect((await auth.headers()).Authorization).toBe("Bearer sk-first");
    process.env.OPENAI_API_KEY = "sk-second";
    expect((await auth.headers()).Authorization).toBe("Bearer sk-second");
  });

  test("never asks for a retry — a 401 from a static key is a wrong key", () => {
    const auth = createAuthorizer(LOCAL_URL, "bot");
    expect(auth.refreshAfterFailure(new OpenAiCompatHttpError(401, "nope"))).toBe(false);
  });
});

describe("vertex authorizer", () => {
  test("carries an ADC bearer token, cached across requests", async () => {
    const { provider, issued } = countingProvider();
    const auth = createAuthorizer(VERTEX_URL, "bot", provider);
    expect((await auth.headers()).Authorization).toBe("Bearer t1");
    expect((await auth.headers()).Authorization).toBe("Bearer t1");
    expect(issued()).toBe(1);
  });

  test("a 401 drops the cached token, so the retry carries a FRESH one", async () => {
    const { provider, issued } = countingProvider();
    const auth = createAuthorizer(VERTEX_URL, "bot", provider);
    expect((await auth.headers()).Authorization).toBe("Bearer t1");
    expect(auth.refreshAfterFailure(new OpenAiCompatHttpError(401, "UNAUTHENTICATED"))).toBe(true);
    expect((await auth.headers()).Authorization).toBe("Bearer t2");
    expect(issued()).toBe(2);
  });

  test("a 403 is NOT retried and keeps the token — the credential is valid, the identity is not entitled", async () => {
    const { provider, issued } = countingProvider();
    const auth = createAuthorizer(VERTEX_URL, "bot", provider);
    await auth.headers();
    expect(auth.refreshAfterFailure(new OpenAiCompatHttpError(403, "PERMISSION_DENIED"))).toBe(false);
    expect((await auth.headers()).Authorization).toBe("Bearer t1");
    expect(issued()).toBe(1);
  });

  test("non-HTTP failures (timeouts, transport) are not credential failures", async () => {
    const { provider } = countingProvider();
    const auth = createAuthorizer(VERTEX_URL, "bot", provider);
    expect(auth.refreshAfterFailure(new Error("request timed out after 120000ms"))).toBe(false);
    expect(auth.refreshAfterFailure(new OpenAiCompatHttpError(500, "backend error"))).toBe(false);
  });

  test("ignores OPENAI_API_KEY entirely — a static key against Vertex is a guaranteed 401", async () => {
    process.env.OPENAI_API_KEY = "sk-would-be-wrong";
    const { provider } = countingProvider();
    expect((await createAuthorizer(VERTEX_URL, "bot", provider).headers()).Authorization).toBe("Bearer t1");
  });

  test("TWO 401s on the same authorizer each get a fresh token", async () => {
    // One authorizer serves a whole turn, and a turn is many requests (the agent
    // loop). Every other case here issues at most ONE 401, which is the single
    // shape that cannot see a stale remembered generation: with one, the second
    // and third refusals compare as superseded, `invalidate` does nothing, and
    // the retry re-sends the token that was just refused — with the suite green.
    const { provider, issued } = countingProvider();
    const auth = createAuthorizer(VERTEX_URL, "bot", provider);
    const unauthorized = () => new OpenAiCompatHttpError(401, "UNAUTHENTICATED");
    const sent: (string | undefined)[] = [];

    for (let attempt = 0; attempt < 3; attempt++) {
      sent.push((await auth.headers()).Authorization);
      expect(auth.refreshAfterFailure(unauthorized())).toBe(true);
    }
    sent.push((await auth.headers()).Authorization);

    expect(sent).toEqual(["Bearer t1", "Bearer t2", "Bearer t3", "Bearer t4"]);
    expect(issued()).toBe(4);
  });

  test("a 401 before any request was authorized is not ours to retry", async () => {
    // Nothing was sent through this authorizer, so there is no token of ours to
    // report as refused — and invalidating on someone else's behalf would throw
    // away a perfectly good cached token.
    const { provider, issued } = countingProvider();
    const auth = createAuthorizer(VERTEX_URL, "bot", provider);
    expect(auth.refreshAfterFailure(new OpenAiCompatHttpError(401, "UNAUTHENTICATED"))).toBe(false);
    expect(issued()).toBe(0);
    expect((await auth.headers()).Authorization).toBe("Bearer t1");
  });

  test("refuses a `global` endpoint at construction, before any request", () => {
    const { provider, issued } = countingProvider();
    expect(() => createAuthorizer(
      "https://europe-north1-aiplatform.googleapis.com/v1/projects/p/locations/global/endpoints/openapi",
      "bot", provider,
    )).toThrow(/global/);
    expect(issued()).toBe(0);
  });
});

test("a limit that has passed already is an error at once, however long the token takes", async () => {
  const slow = { headers: () => new Promise<never>(() => {}), refreshAfterFailure: () => false };
  const failed = await withTimeLimit(slow, AbortSignal.abort(), 50).headers().then(() => null, (e: unknown) => e);
  expect(failed).toEqual(new ModelTimeoutError(50));
});

test("a token fetch that fails before the limit fails at once, and leaves no listener on the limit", async () => {
  const stop = new AbortController().signal;
  const added = spyOn(stop, "addEventListener");
  const removed = spyOn(stop, "removeEventListener");
  const failing = { headers: () => Promise.reject(new Error("no login")), refreshAfterFailure: () => false };
  const failed = await Promise.race([withTimeLimit(failing, stop, 50).headers().catch((e: Error) => e.message), Bun.sleep(500)]);
  expect(failed).toBe("no login");
  const ok = { headers: async () => ({ a: "b" }), refreshAfterFailure: () => false };
  expect(await withTimeLimit(ok, stop, 50).headers()).toEqual({ a: "b" });
  await Bun.sleep(0);
  expect(added).toHaveBeenCalledTimes(2);
  expect(removed.mock.calls.map((c) => c[1])).toEqual(added.mock.calls.map((c) => c[1]));
});
