/**
 * The generic provider's own surface. The cache, refresh-margin, single-flight
 * and invalidate rules are pinned through the Vertex names in
 * `src/ai/vertex-access.test.ts`, which run this same class.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createAdcTokenFetcher, GcpCredentialError, GcpTokenProvider, type GcpAccessToken } from "./access-token.ts";
import { VertexTokenProvider } from "../ai/vertex-access.ts";

describe("GcpTokenProvider", () => {
  test("caches one token across callers; Vertex's provider is the same class", async () => {
    let calls = 0;
    const p = new GcpTokenProvider(async (): Promise<GcpAccessToken> => {
      calls++;
      return { token: `t${calls}`, expiresAtMs: 10_000_000, source: "metadata-server" };
    }, "GCS");
    const [a, b] = await Promise.all([p.acquire(1_000), p.acquire(1_000)]);
    expect(a.token).toBe("t1");
    expect(b.token).toBe("t1");
    expect(calls).toBe(1);
    expect(new VertexTokenProvider(async () => ({ token: "v", expiresAtMs: 1, source: "gcloud-adc" })))
      .toBeInstanceOf(GcpTokenProvider);
  });
});

describe("createAdcTokenFetcher", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  test("reads the metadata server first", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes("metadata.google.internal")) throw new Error(`unexpected ${url}`);
      return Response.json({ access_token: "md", expires_in: 3600 });
    }) as typeof fetch;
    const t = await createAdcTokenFetcher("GCS")();
    expect(t.token).toBe("md");
    expect(t.source).toBe("metadata-server");
  });

  describe("a metadata server that fails", () => {
    const profile = process.env.MUNINN_PROFILE;
    // Never the real `gcloud`: on a developer's machine it answers with a live token.
    const spawn = spyOn(Bun, "spawn");
    beforeEach(() => void spawn.mockImplementation(() => { throw new Error("gcloud is not on PATH"); }));
    afterAll(() => spawn.mockRestore());
    afterEach(() => {
      if (profile === undefined) delete process.env.MUNINN_PROFILE;
      else process.env.MUNINN_PROFILE = profile;
    });
    /** Fails `failures` times, then answers; counts the calls. */
    const failing = (failures: number) => {
      const seen = { calls: 0 };
      globalThis.fetch = (async () => {
        if (++seen.calls <= failures) throw new DOMException("The operation timed out.", "TimeoutError");
        return Response.json({ access_token: "md", expires_in: 3600 });
      }) as unknown as typeof fetch;
      return seen;
    };

    test("on a pod it is asked once more, and that answer is used", async () => {
      process.env.MUNINN_PROFILE = "nais";
      const seen = failing(1);
      expect((await createAdcTokenFetcher("GCS")()).token).toBe("md");
      expect(seen.calls).toBe(2);
    });

    test("two misses on a pod, or one elsewhere, are a credential error with the setup hint", async () => {
      for (const [value, calls] of [["nais", 2], ["default", 1]] as const) {
        process.env.MUNINN_PROFILE = value;
        const seen = failing(9);
        const err = await createAdcTokenFetcher("GCS")().then(() => null, (e: Error) => e);
        expect(err instanceof GcpCredentialError).toBe(true);
        expect(err?.message).toContain("Install the Google Cloud SDK");
        expect(seen.calls).toBe(calls);
      }
    });

    test("a pod waits three seconds for an answer, a laptop 700 ms", async () => {
      const limits: number[] = [];
      const timeout = AbortSignal.timeout;
      AbortSignal.timeout = (ms) => {
        limits.push(ms);
        return timeout.call(AbortSignal, ms);
      };
      try {
        for (const value of ["nais", "default"]) {
          process.env.MUNINN_PROFILE = value;
          failing(0);
          await createAdcTokenFetcher("GCS")();
        }
      } finally {
        AbortSignal.timeout = timeout;
      }
      expect(limits).toEqual([3_000, 700]);
    });
  });
});
