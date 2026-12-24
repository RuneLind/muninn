import { describe, expect, test } from "bun:test";
import { answerOutcome, lostText, postInboxAnswer, readLost, runDefaultBatch, type AnswerPost, type AnswerReply, type BatchCard, type LostWrite, type SentAnswer } from "./wiki-inbox-answer.ts";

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

describe("a write whose reply was lost", () => {
  const sent = (choice: string | null, body = "", o: Partial<SentAnswer> = {}): SentAnswer => ({ choice, body, note: body, ...o });
  const lost = (tries: SentAnswer[] | null, o: Partial<LostWrite> = {}): LostWrite => ({ id: "O1", relPath: "p", tries, refused: "", none: 0, said: null, ...o });
  const held = (choice: string | null, body = "") => ({ answer: { choice, body }, form: false });
  const none = { form: true };
  const A = [sent("A", "Kept.")];
  const saved = "Your answer to O1 was saved.";
  const differs = (which: string) => `O1 holds a different answer from you (${which}) than the one you sent: change it on the page.`;

  /** [what, the write, the card as the read shows it, the letter picked now, the last read, [kind, words, a link to the page]] */
  const READS: [string, LostWrite, Parameters<typeof readLost>[1], string, boolean, [string, string, boolean] | null][] = [
    ["saved", lost(A), held("A", "Kept."), "", false, ["answered", saved, false]],
    ["saved, its letter still picked", lost([sent("A", "", { picked: "A" })]), held("A"), "A", false, ["answered", saved, false]],
    ["a text of white space is stored as none", lost([sent("A", " \n")]), held("A"), "", false, ["answered", saved, false]],
    ["the first try was saved, the second had more text", lost([...A, sent("A", "Kept. More.")]), held("A", "Kept."), "", false, ["answered", saved, false]],
    ["the second try was saved", lost([...A, sent("B")]), held("B"), "", false, ["answered", saved, false]],
    ["saved, another letter picked since", lost([sent("A", "", { picked: "A" })]), held("A"), "B", false, ["answered", "Your answer to O1 was saved (A). B was not: change it on the page.", true]],
    ["saved, then another letter sent and refused", lost([sent("A"), sent("B", "", { picked: "B" })]), held("A"), "B", false, ["answered", "Your answer to O1 was saved (A). B was not: change it on the page.", true]],
    ["the picked letter was saved, then the recommendation sent", lost([sent("B", "", { picked: "B" }), sent("A", "", { picked: "B" })]), held("B"), "B", false, ["answered", "Your answer to O1 was saved (B). A was not: change it on the page.", true]],
    ["the recommendation taken over a picked letter", lost([sent("A", "", { picked: "B" })]), held("A"), "B", false, ["answered", saved, false]],
    ["a text was saved, a letter picked since", lost([sent(null, "Neither.")]), held(null, "Neither."), "not-sure", false, ["answered", "Your answer to O1 was saved (a text). Not sure was not: change it on the page.", true]],
    ["another letter is stored", lost(A), held("B", "Kept."), "", false, ["already", differs("B"), true]],
    ["the same letter with another text", lost(A), held("A", "Other."), "", false, ["already", differs("A, with another text"), true]],
    ["a text is stored", lost(A), held(null, "Neither."), "", false, ["already", differs("a text"), true]],
    ["none yet: a slow save can still land", lost(A), none, "", false, null],
    ["none in the second good read", lost(A, { none: 1 }), none, "", false, ["failed", "The inbox shows no answer from you on O1: answer again.", false]],
    ["none in the last read there is", lost(A), none, "", true, ["failed", "The inbox shows no answer from you on O1: answer again.", false]],
    ["none, and the row has no form", lost(A, { none: 1 }), { form: false }, "", false, ["failed", "The inbox shows no answer from you on O1: answer it on the page.", true]],
    ["none, and muninn refused the newest try", lost(A, { none: 1, refused: "Couldn’t save the answer: x." }), none, "", false, ["failed", "Couldn’t save the answer: x. The inbox shows no answer from you on O1: answer again.", false]],
    ["the card is gone", lost(A), null, "B", false, ["unknown", "O1 has left the inbox: its page shows whether your answer was saved.", true]],
    ["a close, the card gone", lost(null), null, "", false, ["unknown", "O1 has left the inbox: its page shows whether it was closed.", true]],
    ["a close, still open", lost(null), none, "", false, null],
    ["a close, still open in the second read", lost(null, { none: 1 }), none, "", false, ["failed", "O1 is still open on the page: close it again.", false]],
    ["a close, still open where it can no longer be closed", lost(null, { none: 1 }), { form: false }, "", false, ["failed", "O1 is still open on the page, and the inbox no longer offers to close it.", true]],
    // An answer from the reader does not say whether the close was written.
    ["a close on a card the reader has answered", lost(null, { none: 1 }), { ...held("A"), form: true }, "", false, ["failed", "O1 is still open on the page: close it again.", false]],
  ];
  test.each(READS)("a good read: %s", (_what, l, card, picked, last, want) => {
    const got = readLost(l, card, picked, last);
    expect(got && [got.kind, got.text, got.page]).toEqual(want as never);
  });

  test("before a read settles it: what is unknown, and what reads it", () => {
    const answer = "your answer to O1 may or may not have been saved. Reading the inbox again…";
    const reload = "↻ on the Respond tab reads it again.";
    expect(lostText(lost(A), false)).toBe(`The reply was lost: ${answer}`);
    expect(lostText(lost(A, { refused: "Couldn’t save the answer: x." }), false)).toBe(`Couldn’t save the answer: x. The reply to an earlier try was lost: ${answer}`);
    expect(lostText(lost(null), false)).toBe("The reply was lost: O1 may or may not have been closed. Reading the inbox again…");
    expect(lostText(lost(A), true)).toBe(`The reply was lost and the inbox could not be read: whether your answer to O1 was saved is not known. ${reload}`);
    expect(lostText(lost(null, { refused: "Couldn’t close: x." }), true)).toBe(`Couldn’t close: x. The reply to an earlier try was lost and the inbox could not be read: whether O1 was closed is not known. ${reload}`);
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
