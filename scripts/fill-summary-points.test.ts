import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { tmpdir } from "node:os";
import path from "node:path";
import { KnowledgeApiError } from "../src/ai/knowledge-api-client.ts";
import { EmbedRouteMissing, WrongEmbedModel, type Embed } from "../src/summaries/compare/embed-client.ts";
import { testTempDirSync } from "../src/test/temp-dir.ts";
import { TEST_DATABASE_URL } from "../src/test/test-db-url.ts";
import { readAll } from "./fill-summary-points.ts";

const LIMITS = { documentMs: 30, waitMs: 300, pauseMs: 1 };
const late = () => new KnowledgeApiError("Knowledge API unreachable", 503, undefined, undefined, "late");

let errors: string[];
let silence: { mockRestore(): void }[];
beforeEach(() => {
  errors = [];
  silence = [
    spyOn(console, "error").mockImplementation((line: string) => void errors.push(line)),
    spyOn(console, "log").mockImplementation(() => {}),
  ];
});
afterEach(() => silence.forEach((s) => s.mockRestore()));

/** Reads `ids`, failing at «slow» as told. `calls` is what huginn was asked, in order. */
async function run(
  slow: (signal: AbortSignal) => Promise<unknown>,
  answer: (signal?: AbortSignal) => Promise<void> = async () => {},
  { ids = ["a", "slow", "b"], limits = LIMITS } = {},
) {
  const calls: string[] = [];
  const embed: Embed = async (texts, signal) => {
    calls.push("small call");
    await answer(signal);
    return texts.map(() => new Float32Array());
  };
  const read = async ({ docId }: { docId: string }, signal: AbortSignal) => {
    calls.push(docId);
    if (docId === "slow") await slow(signal);
  };
  const docs = ids.map((docId) => ({ collection: "c", docId }));
  const { done, failed, untried } = await readAll(docs, read, embed, limits);
  return { calls, done, failed, untried };
}

/** Never answers; over when `signal` is, with the error a fetch gives then, which says nothing of a limit. */
const untilAborted = (signal?: AbortSignal) =>
  new Promise<never>((_, reject) => signal!.addEventListener("abort", () => reject(new KnowledgeApiError("Knowledge API unreachable", 503))));

describe("readAll", () => {
  for (const [name, slow] of [
    ["a call past its own limit", () => Promise.reject(late())],
    ["a document past the script's limit", untilAborted],
  ] as const) {
    test(`${name}: the next one waits until huginn answers, and is read`, async () => {
      let refused = 2;
      const r = await run(slow, async () => {
        if (refused-- > 0) throw late();
      }, { ids: ["a", "slow", "b", "c"] });
      expect(r).toEqual({ calls: ["a", "slow", "small call", "small call", "small call", "b", "c"], done: 3, failed: ["c/slow"], untried: 0 });
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/^c\/slow: huginn was too slow/);
    });
  }

  test("a huginn that stays silent ends it, and says so", async () => {
    const r = await run(() => Promise.reject(late()), untilAborted);
    expect(r).toEqual({ calls: ["a", "slow", "small call"], done: 1, failed: ["c/slow"], untried: 1 });
    expect(errors[1]).toMatch(/^stopped: .* within 0.3 s, last: no answer$/);
  });

  test("nothing waits after the last document", async () => {
    const r = await run(() => Promise.reject(late()), undefined, { ids: ["a", "slow"] });
    expect(r).toEqual({ calls: ["a", "slow"], done: 1, failed: ["c/slow"], untried: 0 });
  });

  for (const [name, err] of [
    ["a 503", new KnowledgeApiError("API returned 503", 502, 503)],
    ["a refused connection", new KnowledgeApiError("Knowledge API unreachable", 503)],
  ] as const) {
    test(`${name} while it waits: asked again after a pause, and named when the time is up`, async () => {
      // Over the network, as it were: without a pause the clock would otherwise never get its turn.
      const refuse = () => Bun.sleep(1).then(() => Promise.reject(err));
      const r = await run(() => Promise.reject(late()), refuse, { limits: { ...LIMITS, waitMs: 1000, pauseMs: 300 } });
      expect(r).toMatchObject({ done: 1, failed: ["c/slow"], untried: 1 });
      const asked = r.calls.length - 2;
      expect(asked).toBeGreaterThan(1);
      expect(asked).toBeLessThan(5);
      expect(errors[1]).toMatch(new RegExp(`^stopped: .*, last: ${err.message}$`));
    });
  }

  for (const err of [
    new EmbedRouteMissing("no route"),
    new WrongEmbedModel("another model"),
    new KnowledgeApiError("API returned 422", 502, 422),
    new Error("another shape"),
  ]) {
    test(`«${err.message}» while it waits ends it at once`, async () => {
      const r = await run(() => Promise.reject(late()), () => Promise.reject(err));
      expect(r).toEqual({ calls: ["a", "slow", "small call"], done: 1, failed: ["c/slow"], untried: 1 });
      expect(errors[1]).toBe(`stopped: ${err.message}`);
    });
  }

  test("another failure is told as it is, and nothing waits", async () => {
    const r = await run(() => Promise.reject(new Error("broken file")));
    expect(r).toEqual({ calls: ["a", "slow", "b"], done: 2, failed: ["c/slow"], untried: 0 });
    expect(errors).toEqual(["c/slow: broken file"]);
  });

  for (const err of [new EmbedRouteMissing("no route"), new WrongEmbedModel("another model")]) {
    test(`«${err.message}» ends it at once`, async () => {
      const r = await run(() => Promise.reject(err));
      expect(r).toEqual({ calls: ["a", "slow"], done: 1, failed: ["c/slow"], untried: 1 });
      expect(errors).toEqual(["c/slow: " + err.message]);
    });
  }
});

describe("the whole script, as a dry run", () => {
  const TEXT = "- A point that is long enough to be compared with the older ones.";

  /** Three documents, of which `missing` cannot be served. `rss` is the memory the script sees in use. */
  async function script(missing: string[], rss: number) {
    const dir = testTempDirSync(path.join(tmpdir(), "fill-summary-points-"));
    const preload = path.join(dir, "memory.ts");
    await Bun.write(preload, `process.memoryUsage = (() => ({ rss: ${rss} })) as never;`);
    await using huginn = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const { pathname } = new URL(req.url);
        const id = pathname.split("/").pop()!;
        if (id === "documents") {
          const ids = pathname.includes("/x-articles/") ? ["one.md", "two.md", "three.md"] : [];
          return Response.json({ documents: ids.map((id) => ({ id })) });
        }
        if (missing.includes(id)) return new Response("", { status: 404 });
        return new Response(TEXT, { headers: { "content-type": "text/markdown" } });
      },
    });
    // Not the checkout as cwd: a developer's .env would be read there.
    const child = Bun.spawn([process.execPath, "--preload", preload, path.join(import.meta.dir, "fill-summary-points.ts"), "--dry-run"], {
      cwd: dir,
      env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, KNOWLEDGE_API_URL: huginn.url.origin },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { out, err, code };
  }

  test("all read: exit 0, and nothing to run again", async () => {
    const r = await script([], 1e8);
    expect(r.out).toContain("Would read 3 summaries with 3 points, 0 failed, 0 never tried");
    expect(r.out).not.toContain("again");
    expect(r.code).toBe(0);
  }, 30_000);

  test("one failed: it is named, and exit 1", async () => {
    const r = await script(["two.md"], 1e8);
    expect(r.out).toContain("2 summaries with 2 points, 1 failed, 0 never tried");
    expect(r.out).toEndWith("Run it again. Failed:\n  x-articles/two.md\n");
    expect(r.code).toBe(1);
  }, 30_000);

  test("stopped on memory: none failed, all three never tried, and exit 1", async () => {
    const r = await script([], 4e9);
    expect(r.err).toContain("stopped before x-articles/one.md: 4.0 GB of memory in use");
    expect(r.out).toContain("0 failed, 3 never tried");
    expect(r.out).toEndWith("Run it again.\n");
    expect(r.code).toBe(1);
  }, 30_000);
});
