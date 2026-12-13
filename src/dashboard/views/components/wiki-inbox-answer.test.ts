import { describe, expect, test } from "bun:test";
import { answerOutcome, postInboxAnswer, runDefaultBatch, type AnswerPost, type AnswerReply, type BatchCard } from "./wiki-inbox-answer.ts";

const cards: BatchCard[] = ["O1", "O2", "O3", "O4"].map((id) => ({ relPath: "plans/a.mdx", id, recommendation: "A", questionHash: `h-${id}` }));
const reply = (status: number, data: unknown = {}, timedOut = false): AnswerReply => ({ status, data, timedOut });

describe("postInboxAnswer", () => {
  test("sends the card's body and hash, and reads the reply", async () => {
    const seen: { url: string; body: unknown }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    }) as never;
    const r = await postInboxAnswer({ wiki: "w", relPath: "plans/a.mdx", questionId: "O1", choice: "A", body: "", questionHash: "h" }, { fetchFn });
    expect(r).toEqual({ status: 201, data: { ok: true }, timedOut: false });
    expect(seen).toEqual([{ url: "/api/wiki/answers", body: { wiki: "w", relPath: "plans/a.mdx", questionId: "O1", choice: "A", body: "", questionHash: "h" } }]);
  });

  test("past the bound it says timed out; a network failure does not", async () => {
    const hang = ((_u: string, init: RequestInit) =>
      new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as never;
    expect(await postInboxAnswer({ wiki: "w", relPath: "p", questionId: "O1", choice: "A", body: "" }, { fetchFn: hang, timeoutMs: 5 })).toEqual({ status: 0, data: null, timedOut: true });
    const down = (async () => {
      throw new Error("down");
    }) as never;
    expect(await postInboxAnswer({ wiki: "w", relPath: "p", questionId: "O1", choice: "A", body: "" }, { fetchFn: down })).toEqual({ status: 0, data: null, timedOut: false });
  });
});

describe("answerOutcome", () => {
  test("each reply's kind", () => {
    expect(answerOutcome(reply(201))).toEqual({ kind: "answered" });
    expect(answerOutcome(reply(409, { code: "question_changed" }))).toEqual({ kind: "reworded" });
    expect(answerOutcome(reply(0, null, true))).toEqual({ kind: "unknown" });
    expect(answerOutcome(reply(0, null))).toEqual({ kind: "failed", error: "the server did not answer" });
    expect(answerOutcome(reply(500, { error: "boom" }))).toEqual({ kind: "failed", error: "boom" });
    expect(answerOutcome(reply(400, null))).toEqual({ kind: "failed", error: "HTTP 400" });
  });
});

describe("runDefaultBatch", () => {
  async function run(replies: AnswerReply[]) {
    const sent: AnswerPost[] = [];
    const steps: number[] = [];
    const results = await runDefaultBatch("w", cards, async (p) => (sent.push(p), replies[sent.length - 1]!), (r) => steps.push(r.length));
    return { sent, steps, results };
  }

  test("sends each recommended choice in order, with its hash and no note", async () => {
    const { sent, results } = await run([reply(201), reply(201), reply(201), reply(201)]);
    expect(sent.map((p) => [p.questionId, p.choice, p.questionHash, p.body])).toEqual([
      ["O1", "A", "h-O1", ""],
      ["O2", "A", "h-O2", ""],
      ["O3", "A", "h-O3", ""],
      ["O4", "A", "h-O4", ""],
    ]);
    expect(results.map((r) => r.kind)).toEqual(["answered", "answered", "answered", "answered"]);
  });

  test("a card's own failure is its alone: the run goes on and each result names its card", async () => {
    const { sent, results } = await run([reply(201), reply(409, { code: "question_changed" }), reply(500, { error: "boom" }), reply(201)]);
    expect(sent).toHaveLength(4);
    expect(results.map((r) => r.text)).toEqual([
      "O1: answered A",
      "O2: not answered, the wording changed after the inbox loaded",
      "O3: not answered, boom",
      "O4: answered A",
    ]);
  });

  test("no answer, a timeout or a 403 stops the run: the rest are not sent", async () => {
    for (const stop of [reply(0, null), reply(0, null, true), reply(403, { error: "read-only", readonly: true })]) {
      const { sent, results } = await run([reply(201), stop, reply(201), reply(201)]);
      expect(sent).toHaveLength(2);
      expect(results.map((r) => r.kind)).toEqual(["answered", stop.timedOut ? "unknown" : "failed", "not-sent", "not-sent"]);
      expect(results[2]!.text).toBe("O3: not sent");
    }
  });

  test("onStep sees each result as it lands", async () => {
    const { steps } = await run([reply(201), reply(201), reply(201), reply(201)]);
    expect(steps).toEqual([1, 2, 3, 4, 4]);
  });
});
