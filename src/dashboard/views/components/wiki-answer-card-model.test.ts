import { describe, expect, test } from "bun:test";
import {
  answerItemHtml,
  cardDisplayState,
  composerCanSave,
  composerHtml,
  draftChoiceFor,
  formatAnswerTime,
  isVersionConflict,
  mergeSavedAnswer,
  savedAnswerOf,
  statePillText,
  unexportedCount,
  type AnswerWire,
} from "./wiki-answer-card-model.ts";
import * as cardModel from "./wiki-answer-card-model.ts";
import { QUESTION_LABELS } from "../../../format/question-labels.ts";
import { QUESTION_ANSWER_MAX as ANSWER_BODY_MAX, QUESTION_NOT_SURE } from "../../../format/question.ts";

const en = QUESTION_LABELS.en;
const no = QUESTION_LABELS.no;

// The HTML parser drops the one newline right after `<textarea>`; happy-dom does not, so the markup is read here.
test("a draft that starts with a newline is written so the parser keeps it", () => {
  const html = (body: string) => composerHtml({ questionId: "O1", choices: [], choice: null, body, sending: false, editing: null }, en);
  expect(html("\n  first")).toContain(">\n\n  first</textarea>");
  // A leading \r is a newline to the parser too.
  expect(html("\r\nfirst")).toContain(">\n\r\nfirst</textarea>");
  expect(html("first\n")).toContain(">first\n</textarea>");
});

const answer = (over: Partial<AnswerWire> = {}): AnswerWire => ({
  answerId: "a1",
  questionId: "O1",
  version: 1,
  versionCount: 1,
  authorName: "Synne Testdal",
  choice: null,
  body: "Plain text.",
  createdAt: new Date(2026, 9, 8, 21, 32).getTime(),
  firstCreatedAt: new Date(2026, 9, 8, 21, 32).getTime(),
  exported: false,
  redacted: false,
  mine: false,
  asked: true,
  ...over,
});

describe("an answer", () => {
  test("shows author, time, asked, edited N× and the choice; the body is escaped plain text", () => {
    const html = answerItemHtml(
      answer({ body: "<b>x</b>\nline 2", choice: "B", versionCount: 3, version: 3 }),
      en,
      "en",
      false,
    );
    expect(html).toContain('<span class="q-author">Synne Testdal</span>');
    expect(html).toContain("2026-10-08 21:32");
    expect(html).toContain('<span class="q-asked q-asked-yes">asked</span>');
    expect(html).toContain("edited 2×");
    expect(html).toContain('<span class="q-pick">B</span>');
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;\nline 2");
    expect(html).not.toContain("<b>x</b>");
    expect(html).not.toContain(`class="q-edit"`);
  });
});

describe("a failed save", () => {

  test("only a 409 version_conflict is a conflict", () => {
    expect(isVersionConflict(409, { code: "version_conflict" })).toBe(true);
    expect(isVersionConflict(409, { code: "question_closed" })).toBe(false);
    expect(isVersionConflict(400, { code: "version_conflict" })).toBe(false);
  });
});

describe("fix round 1", () => {

  test("a saved answer folds into the list: a new one is appended, an edit moves the old version into the log", () => {
    const saved = { answerId: "a9", questionId: "O1", version: 1, authorName: "Y", choice: null, body: "new", createdAt: 5, exported: false, redacted: false, mine: true };
    const added = mergeSavedAnswer([answer()], saved);
    expect(added.map((a) => [a.answerId, a.versionCount, a.firstCreatedAt, a.asked])).toEqual([
      ["a1", 1, answer().firstCreatedAt, true],
      // `asked` is the server's: absent until the reload says (the lane
      // progress does not count it meanwhile), and the card shows no label.
      ["a9", 1, 5, undefined],
    ]);
    expect(answerItemHtml(added[1]!, QUESTION_LABELS.no, "no", true)).not.toContain("q-asked");
    const edited = mergeSavedAnswer([answer({ body: "old" })], { ...saved, answerId: "a1", version: 2, body: "v2" });
    expect(edited).toHaveLength(1);
    expect(edited[0]!.version).toBe(2);
    expect(edited[0]!.body).toBe("v2");
    expect(edited[0]!.versionCount).toBe(2);
    expect(edited[0]!.asked).toBe(true);
    expect(edited[0]!.earlier?.map((v) => [v.version, v.body])).toEqual([[1, "old"]]);
    // An older save never replaces a newer version already in the list.
    expect(mergeSavedAnswer([answer({ version: 3, versionCount: 3 })], { ...saved, answerId: "a1", version: 2 })[0]!.version).toBe(3);
  });

  test("answer groups: a muted chip per group after the author, labelled for assistive tech; none ⇒ no chip", () => {
    const html = answerItemHtml(answer({ authorGroups: ["fag", "utvikler"] }), en, "en", false);
    expect(html).toContain(
      '<span class="q-author">Synne Testdal</span> <span class="q-group"><span class="q-group-label">group </span>fag</span> <span class="q-group"><span class="q-group-label">group </span>utvikler</span> <span class="q-time">',
    );
    expect(answerItemHtml(answer({ authorGroups: ["fag"] }), no, "no", false)).toContain('<span class="q-group-label">gruppe </span>fag</span>');
    expect(answerItemHtml(answer(), en, "en", false)).not.toContain("q-group");
    expect(answerItemHtml(answer({ authorGroups: ["<b>"] }), en, "en", false)).toContain("&lt;b&gt;");
  });
});

describe("arch-10 D: answer staleness and one live answer", () => {
  const redactOff = { can: false, confirming: false, working: false };
  test("alreadyAnsweredOf reads only a 409 already_answered with an id and version", () => {
    const of = cardModel.alreadyAnsweredOf;
    expect(of(409, { code: "already_answered", answerId: "a9", version: 3 })).toEqual({ answerId: "a9", version: 3 });
    expect(of(409, { code: "version_conflict", answerId: "a9", version: 3 })).toBeNull();
    expect(of(200, { code: "already_answered", answerId: "a9", version: 3 })).toBeNull();
    expect(of(409, { code: "already_answered" })).toBeNull();
    expect(of(409, null)).toBeNull();
  });
});

describe("arch-10 D fix round 1", () => {
  test("carryFieldsFor names the swept answer and its token, and nothing without a token", () => {
    const of = (cardModel as unknown as {
      carryFieldsFor: (from: string | null, tokens: ReadonlyMap<string, string>) => Record<string, string>;
    }).carryFieldsFor;
    const tokens = new Map([["a1", "t1"]]);
    expect(of("a1", tokens)).toEqual({ carriedFrom: "a1", carryToken: "t1" });
    expect(of("a2", tokens)).toEqual({});
    expect(of(null, tokens)).toEqual({});
  });
  test("rememberCarryTokens keeps a gone answer's token and adds the new ones", () => {
    const remember = (cardModel as unknown as {
      rememberCarryTokens: (into: Map<string, string>, answers: readonly AnswerWire[]) => void;
    }).rememberCarryTokens;
    const tokens = new Map([["gone", "tg"]]);
    remember(tokens, [answer({ answerId: "a1", carryToken: "t1" } as Partial<AnswerWire>), answer({ answerId: "a2" })]);
    expect([...tokens.entries()].sort()).toEqual([["a1", "t1"], ["gone", "tg"]]);
  });
  test("rememberCarryTokens drops the token of an answer a load lists as redacted", () => {
    const remember = (cardModel as unknown as {
      rememberCarryTokens: (into: Map<string, string>, answers: readonly AnswerWire[]) => void;
    }).rememberCarryTokens;
    const tokens = new Map([["r1", "tr"], ["gone", "tg"]]);
    remember(tokens, [answer({ answerId: "r1", redacted: true } as Partial<AnswerWire>)]);
    expect([...tokens.entries()]).toEqual([["gone", "tg"]]);
  });
});


test("a save that fails for a reason the card has no sentence for", () => {
  const said = (status: number, payload: unknown, L = no, thrown = "") => cardModel.saveErrorOf(status, payload, L, thrown);
  const again = "Svaret ble ikke lagret. Teksten din er beholdt. Prøv å lagre igjen om litt, eller si fra til den som drifter wikien.";
  const out = "Svaret ble ikke lagret fordi du er logget ut. Kopier teksten din før du laster siden på nytt for å logge inn.";
  expect(said(500, { error: "answer not saved", code: "store_failed" })).toEqual({ text: again, why: "HTTP 500: answer not saved" });
  expect(said(502, null)).toEqual({ text: again, why: "HTTP 502" });
  expect(said(0, null, no, "Failed to fetch")).toEqual({ text: again, why: "Failed to fetch" });
  expect(said(401, { error: "unauthorized" })).toEqual({ text: out, why: "HTTP 401: unauthorized" });
  expect(said(401, null)).toEqual({ text: out, why: "HTTP 401" });
  // A reason the card has a sentence for needs no hover.
  expect(said(429, { error: "zq", code: "rate_limited" })).toEqual({ text: no.composer.rateLimited });
  // English names the reason in its text, as before.
  expect([said(500, { error: "zq" }, en), said(401, null, en), said(0, null, en, "Failed to fetch")]).toEqual([
    { text: "The answer was not saved: zq" }, { text: "The answer was not saved: HTTP 401" }, { text: "The answer was not saved" },
  ]);
});
