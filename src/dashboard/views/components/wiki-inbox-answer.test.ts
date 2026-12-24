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
    expect(answerOutcome(reply(0, null, true))).toEqual({ kind: "unknown", timedOut: true });
    expect(answerOutcome(reply(500, { error: "boom" }))).toEqual({ kind: "failed", error: "boom" });
    expect(answerOutcome(reply(409, { error: "question O1 is closed", code: "question_closed" }))).toEqual({ kind: "failed", error: "question O1 is closed" });
  });

  test("a reply that is not muninn's own says nothing about the page: unknown", () => {
    for (const r of [reply(0, null), reply(502, null), reply(502, {}), reply(503, { error: "" }), reply(400, null), reply(200, null), reply(201, "<html>"), reply(200, [])]) {
      expect(answerOutcome(r)).toEqual({ kind: "unknown", timedOut: false });
    }
  });
});

describe("runDefaultBatch", () => {
  async function run(replies: AnswerReply[], noted: (id: string, sent: AnswerPost[]) => boolean = () => false) {
    const sent: AnswerPost[] = [];
    const steps: number[] = [];
    const results = await runDefaultBatch("w", cards, async (p) => (sent.push(p), replies[sent.length - 1]!), (r) => steps.push(r.length), (c) => noted(c.id, sent));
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

  test("a card with an unsent note is left alone, also when the note came while the run was going", async () => {
    const { sent, results } = await run([reply(201), reply(201), reply(201)], (id, so) => id === "O3" && so.length === 2);
    expect(sent.map((p) => p.questionId)).toEqual(["O1", "O2", "O4"]);
    expect(results.map((r) => r.text)).toEqual(["O1: answered A", "O2: answered A", "O3: not sent, it has a note you have not sent", "O4: answered A"]);
  });

  test("a lost reply, a timeout or a 403 stops the run: the rest are not sent", async () => {
    for (const stop of [reply(0, null), reply(502, null), reply(0, null, true), reply(403, { error: "read-only", readonly: true })]) {
      const { sent, results } = await run([reply(201), stop, reply(201), reply(201)]);
      expect(sent).toHaveLength(2);
      expect(results.map((r) => r.kind)).toEqual(["answered", stop.status === 403 ? "failed" : "unknown", "not-sent", "not-sent"]);
      if (stop.status !== 403) expect(results[1]!.text).toBe(stop.timedOut ? "O2: no answer within 30 s, it may have been saved" : "O2: the reply was lost, it may or may not have been saved");
      expect(results[2]!.text).toBe("O3: not sent");
    }
  });

  test("onStep sees each result as it lands", async () => {
    const { steps } = await run([reply(201), reply(201), reply(201), reply(201)]);
    expect(steps).toEqual([1, 2, 3, 4, 4]);
  });
});
