/**
 * What the Your work card says and offers when the reply to a write is lost, from
 * the click to the real routes and the test database: one answer, a batch, a close
 * and a plan's status. Pages and cards are made up. The words' whole table is in
 * `wiki-inbox-answer.test.ts`; the rows here are the ones a real save decides.
 *
 * Isolation (load-bearing, pinned by `src/test/mock-isolation.test.ts`): the
 * harness installs happy-dom's globals over Bun's own for the life of the process,
 * so this runs in a `bun test` link of its own.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getDb } from "../../../db/client.ts";
import { listWikiAnswerHistory } from "../../../db/wiki-answers.ts";
import { __resetWikiCacheForTest } from "../../../wiki/store.ts";
import { act, answerElsewhere, calls, card, cards, h, INBOX, inbox, json, lose, msg, never, note, open, pick, PLAN, posts, q, reads, REL, root, row, settle, shortWaits, STATUS, stored, type, unsent, until, WIKI } from "./inbox-card-harness.ts";

const respondBox = () => card().querySelector("#wikiRsBatchBox")?.textContent ?? "";
const tab = (name: string) => card().querySelector<HTMLElement>(`#wikiWorkTab-${name}`)!.click();
const said = (id: string) => row(id)!.querySelector<HTMLElement>(".wiki-wi-msg")!;
/** The words above the lanes, for a card with no row. */
const noRow = () => [...card().querySelectorAll<HTMLElement>("#wikiWorkInbox > .wiki-wi-msg")].map((m) => m.textContent).join("|");
async function sendBatch(): Promise<void> {
  tab("respond");
  await until("the batch is offered", () => !!card().querySelector('[data-rs-batch="open"]'));
  card().querySelector<HTMLElement>('[data-rs-batch="open"]')!.click();
  card().querySelector<HTMLElement>('[data-rs-batch="send"]')!.click();
}
/** The card the batch sent first, and the only one it did when that reply was lost. */
const batchFirst = async () => (await listWikiAnswerHistory(WIKI))[0]!.questionId!;

describe("a reply that is lost", () => {
  const LOST: [string, () => Response][] = [
    ["a 502 page from the proxy", () => new Response("<html>Bad gateway</html>", { status: 502 })],
    ["a 200 that is not JSON", () => new Response("<html>Sign in</html>", { status: 200 })],
    ["a dropped connection", () => { throw new TypeError("Failed to fetch"); }],
  ];
  for (const [what, reply] of LOST) {
    test(`${what} after the save: unknown, and the next read shows the answer`, async () => {
      let hold!: () => void;
      const held = new Promise<void>((r) => (hold = r));
      h.onReply = async (url, method, res) => {
        if (method === "POST") return reply();
        if (url.startsWith("/api/wiki/decision-inbox")) await held;
        return res;
      };
      await open("O3");
      type("O3", "Kept.");
      act("O3", "take").click();
      await until("O3 says something", () => msg("O3") !== "");
      expect(msg("O3")).toContain("may or may not have been saved");
      expect(msg("O3")).not.toContain("Couldn’t save");
      expect(note("O3").value).toBe("Kept.");
      hold();
      await until("the next read settles O3", () => msg("O3") === "Your answer to O3 was saved.");
      expect(await stored("O3")).toEqual([["A", "Kept."]]);
    });
  }

  test("nothing was saved: the second read that shows none says so and keeps the note", () => shortWaits(async () => {
    h.onSend = (_url, method) => (method === "POST" ? new Response("", { status: 503 }) : null);
    await open("O4");
    type("O4", "Still mine.");
    act("O4", "take").click();
    await until("O4 is settled", () => msg("O4").startsWith("The inbox shows no answer from you on O4"));
    expect(note("O4").value).toBe("Still mine.");
    expect(await stored("O4")).toEqual([]);
    expect(reads(INBOX)).toBe(2);
  }));

  test("muninn restarts during the save: the read is tried again until it answers", () =>
    shortWaits(async () => {
      let down = 3;
      lose(INBOX, () => down-- > 0);
      await open("O4");
      act("O4", "take").click();
      await until("O4 is settled", () => msg("O4") === "Your answer to O4 was saved.");
      expect(down).toBe(-1);
    }));

  test("a note that was saved as sent is dropped, so the card offers an empty field when the answer is gone", async () => {
    lose(INBOX, () => false);
    for (const [id, typed, sent] of [["O3", "Kept.", "Kept."], ["P1", "My own mix: Spade\nAnd a rake.", "And a rake."]] as const) {
      await open(id);
      type(id, typed);
      act(id, "take").click();
      await until(`${id} is settled`, () => msg(id) === `Your answer to ${id} was saved.`);
      expect((await stored(id)).map((v) => v[1])).toEqual([sent]);
      expect(unsent(id)).toBeNull();
    }
    await getDb()`DELETE FROM wiki_answers`;
    inbox.reloadInbox();
    await until("the fields are back", () => !!row("O3")?.closest('[data-wi-lane="default"]') && !!row("P1")?.closest('[data-wi-lane="default"]'));
    for (const id of ["O3", "P1"]) {
      await open(id);
      expect(note(id).value).toBe("");
    }
  });

  test("text typed after the reply was lost is not dropped with the note that was saved", async () => {
    let hold!: () => void;
    const held = new Promise<void>((r) => (hold = r));
    h.onReply = async (url, method, res) => {
      if (method === "POST") return new Response("", { status: 502 });
      if (url.startsWith(INBOX)) await held;
      return res;
    };
    await open("O1");
    type("O1", "Kept.");
    act("O1", "take").click();
    await until("O1 says something", () => msg("O1") !== "");
    type("O1", "Kept. And a second thought.");
    hold();
    await until("O1 is settled", () => msg("O1") === "Your answer to O1 was saved.");
    expect(await stored("O1")).toEqual([["A", "Kept."]]);
    expect(unsent("O1")).toBe("Kept. And a second thought.");
    expect(row("O1")!.querySelector(".wiki-wi-unsent")!.textContent).toContain("This text has not been saved.");
  });

  for (const [what, other, says, left] of [
    // The same text is stored, so it is not shown as unsaved.
    ["another choice with the same text", { choice: "B", body: "Only for now." }, "B", null],
    ["the same choice with another text", { choice: "A", body: "From the other tab." }, "A, with another text", "Only for now."],
    ["a text", { choice: null, body: "Neither." }, "a text", "Only for now."],
  ] as const) {
    test(`the card already had ${what} from the reader and the refusal was lost: not «saved», and a text that is not stored stays`, async () => {
      const res = await answerElsewhere("O5", other.choice, other.body);
      expect(res.status).toBe(201);
      let refused = 0;
      h.onReply = (_url, method, r) => {
        if (method !== "POST") return r;
        refused = r.status;
        return new Response("", { status: 502 });
      };
      await open("O5");
      type("O5", "Only for now.");
      act("O5", "take").click();
      await until("O5 is settled", () => msg("O5").startsWith(`O5 holds a different answer from you (${says}) than the one you sent`));
      expect(refused).toBe(409);
      expect(said("O5").className).toContain("warn");
      expect(said("O5").querySelector("a")?.getAttribute("data-relpath")).toBe(REL);
      expect(unsent("O5")).toBe(left);
      expect(await stored("O5")).toEqual([[other.choice, other.body]]);
    });
  }

  test("a note typed while the batch runs holds its card back, and stays", async () => {
    let give!: () => void;
    const held = new Promise<void>((r) => (give = r));
    h.onReply = async (_url, method, res) => (method === "POST" && (await held), res);
    await sendBatch();
    await until("the first is sent", () => posts("/api/wiki/answers") === 1);
    card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
    await open("O4");
    type("O4", "Not this one.");
    card().querySelector<HTMLElement>("#wikiWorkTab-respond")!.click();
    give();
    await until("the batch ends", () => respondBox().includes("6 answered, 0 not answered, 1 not sent."));
    expect(respondBox()).toContain("O4: not sent, it has a note you have not sent");
    expect(await stored("O4")).toEqual([]);
    await settle();
    card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
    expect(note("O4").value).toBe("Not this one.");
  });

  test("a lost reply in the batch: read again until a read answers, and the box and the row say what was saved", () =>
    shortWaits(async () => {
      let down = 3;
      lose(INBOX, () => down-- > 0);
      await sendBatch();
      await until("the batch stops", () => /1 unknown/.test(respondBox()));
      const first = (await listWikiAnswerHistory(WIKI)).map((v) => v.questionId!)[0]!;
      await until("the box settles", () => respondBox().includes(`Your answer to ${first} was saved.`));
      expect(respondBox()).toContain("1 answered, 0 not answered, 6 not sent.");
      expect(respondBox()).not.toContain("may or may not");
      expect(down).toBe(-1);
      expect(posts("/api/wiki/answers")).toBe(1);
      card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
      expect(msg(first)).toBe(`Your answer to ${first} was saved.`);
    }));

  test("a lost reply in the batch, the tab left before it came: still read again until it settles", () =>
    shortWaits(async () => {
      let down = 2;
      lose(INBOX, () => down-- > 0);
      await sendBatch();
      card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
      await until("a row settles", () => /Your answer to \w+ was saved\./.test(card().textContent ?? ""));
      expect(down).toBe(-1);
    }));

  test("a lost reply in the batch, the card gone from the page before it came: read for at once, and settled when the card is back", async () => {
    let lost!: () => void;
    const held = new Promise<void>((r) => (lost = r));
    h.onReply = async (_url, method, res) => {
      if (method !== "POST") return res;
      await held;
      return new Response("", { status: 502 });
    };
    await sendBatch();
    await until("the first is sent", () => posts("/api/wiki/answers") === 1);
    calls.length = 0;
    h.mapGone = true;
    cards.refreshWorkCardFromListing();
    lost();
    await until("it is read for", () => reads(INBOX) === 1);
    h.mapGone = false;
    cards.refreshWorkCardFromListing();
    const first = (await listWikiAnswerHistory(WIKI)).map((v) => v.questionId!)[0]!;
    card().querySelector<HTMLElement>("#wikiWorkTab-overview")?.click();
    await until("the row settles", () => msg(first) === `Your answer to ${first} was saved.`);
  });

  test("no read answers: the row and the batch say so and name the control, and that control settles both", () =>
    shortWaits(async () => {
      let down = true;
      lose(INBOX, () => down);
      calls.length = 0;
      await sendBatch();
      await until("the box gives up", () => respondBox().includes("could not be read"));
      expect(reads(INBOX)).toBe(6);
      const first = (await listWikiAnswerHistory(WIKI)).map((v) => v.questionId!)[0]!;
      const said = `The reply was lost and the inbox could not be read: whether your answer to ${first} was saved is not known. ↻ on the Respond tab reads it again.`;
      expect(respondBox()).toContain(said);
      expect(respondBox()).toContain("1 unknown (may have been saved)");
      card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
      expect(msg(first)).toBe(said);
      down = false;
      card().querySelector<HTMLElement>("#wikiWorkTab-respond")!.click();
      card().querySelector<HTMLElement>("#wikiRespondReload")!.click();
      await until("the box settles", () => respondBox().includes(`Your answer to ${first} was saved.`));
      card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
      expect(msg(first)).toBe(`Your answer to ${first} was saved.`);
    }));

  test("muninn's own refusal reads as before: not saved, with its words", async () => {
    h.onSend = (_url, method) => (method === "POST" ? json({ error: "WIKI_ANSWER_OWNER is not set", code: "owner_unset" }, 503) : null);
    await open("O5");
    act("O5", "take").click();
    await until("O5 is refused", () => msg("O5") !== "");
    expect(msg("O5")).toBe("Couldn’t save the answer: WIKI_ANSWER_OWNER is not set.");
  });

  test("the Status tab: unknown, then the rows are read again and the row can be written", async () => {
    const statusRow = () => card().querySelector<HTMLElement>(`[data-st-still="${PLAN}"]`)?.closest("li") ?? null;
    card().querySelector<HTMLElement>("#wikiWorkTab-status")!.click();
    await until("the plan's row", () => !!statusRow());
    let hold!: () => void;
    const held = new Promise<void>((r) => (hold = r));
    h.onReply = async (url, method, res) => {
      if (method === "POST") return json({ message: "Bad gateway" }, 502);
      if (url.startsWith("/api/wiki/status?")) await held;
      return res;
    };
    const before = await readFile(path.join(root, PLAN), "utf8");
    calls.length = 0;
    statusRow()!.querySelector<HTMLElement>("[data-st-still]")!.click();
    await until("the row says unknown", () => /may or may not have been saved/.test(statusRow()?.textContent ?? ""));
    expect(statusRow()!.textContent).not.toContain("Not saved");
    expect(statusRow()!.querySelector<HTMLButtonElement>("[data-st-still]")!.disabled).toBe(true);
    expect(await readFile(path.join(root, PLAN), "utf8")).not.toBe(before);
    await until("the status is read again", () => calls.some((c) => c.startsWith("GET /api/wiki/status?")));
    hold();
    await until("the row can be written", () => statusRow()!.querySelector<HTMLButtonElement>("[data-st-still]")!.disabled === false);
    const saved = /status_date: (\S+)/.exec(await readFile(path.join(root, PLAN), "utf8"))![1];
    expect(statusRow()!.textContent).toContain(`Read again: the page says in-flight, status date ${saved}.`);
    // The same for a dropped connection.
    h.onReply = (_url, method, res) => {
      if (method === "POST") throw new TypeError("Failed to fetch");
      return res;
    };
    statusRow()!.querySelector<HTMLElement>("[data-st-still]")!.click();
    await until("the row says unknown again", () => /may or may not have been saved/.test(statusRow()?.textContent ?? ""));
    card().querySelector<HTMLElement>("#wikiWorkTab-overview")!.click();
  });
});

/** O2's answer is saved with «Kept.», its reply lost, and no read answers until the test says so. */
async function savedAndUnread(): Promise<{ readsWork: () => void }> {
  let down = true;
  lose(INBOX, () => down);
  await open("O2");
  type("O2", "Kept.");
  act("O2", "take").click();
  await until("the reads are used up", () => msg("O2").includes("could not be read"));
  expect(await stored("O2")).toEqual([["A", "Kept."]]);
  return { readsWork: () => void (down = false) };
}

describe("the reader tries again after a lost reply that was saved", () => {
  const AGAIN: [string, string, () => Response | null, string][] = [
    ["409: the page has an answer", "Kept.", () => null, "This card already has your answer. The reply to an earlier try was lost"],
    ["muninn's own 503", "Kept.", () => json({ error: "the answer could not be stored", code: "store_failed" }, 503), "Couldn’t save the answer: the answer could not be stored. The reply to an earlier try was lost"],
    ["a second lost reply", "Kept.", () => new Response("", { status: 502 }), "The reply was lost"],
    ["409 with more text", "Kept. And more.", () => null, "This card already has your answer. The reply to an earlier try was lost"],
  ];
  for (const [what, text, second, first] of AGAIN) {
    test(`${what}: the row says the first answer was saved, and calls no stored text unsaved`, () =>
      shortWaits(async () => {
        const { readsWork } = await savedAndUnread();
        type("O2", text);
        h.onReply = null;
        const readsDown = h.onSend!;
        h.onSend = (url, method) => (method === "POST" ? second() : readsDown(url, method));
        calls.length = 0;
        act("O2", "take").click();
        await until("the second reply", () => msg("O2").includes("Reading the inbox again"));
        expect(msg("O2")).toStartWith(first);
        expect(msg("O2")).toEndWith("your answer to O2 may or may not have been saved. Reading the inbox again…");
        await until("six new reads", () => msg("O2").includes("could not be read"));
        expect(reads(INBOX)).toBe(6);
        readsWork();
        inbox.reloadInbox();
        await until("the row settles", () => msg("O2") === "Your answer to O2 was saved.");
        expect(unsent("O2")).toBe(text === "Kept." ? null : text);
        expect(await stored("O2")).toEqual([["A", "Kept."]]);
      }));
  }

  test("a read that comes while the second try is sent settles nothing: that try's own reply is still to come", () =>
    shortWaits(async () => {
      const { readsWork } = await savedAndUnread();
      let refuse!: () => void;
      const held = new Promise<void>((r) => (refuse = r));
      h.onReply = async (_url, method, res) => (method === "POST" ? (await held, res) : res);
      act("O2", "take").click();
      readsWork();
      inbox.reloadInbox();
      await until("the read is shown", () => row("O2")?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
      expect(msg("O2")).not.toContain("was saved");
      refuse();
      await until("the row settles", () => msg("O2") === "Your answer to O2 was saved.");
    }));

  test("the letter picked after it is named as not saved, with the way to the page", () =>
    shortWaits(async () => {
      const { readsWork } = await savedAndUnread();
      pick("O2", "B").click();
      readsWork();
      inbox.reloadInbox();
      await until("the row settles", () => msg("O2").startsWith("Your answer to O2 was saved (A). B was not: change it on the page."));
      expect(said("O2").className).toContain("warn");
      expect(said("O2").querySelector("a")?.getAttribute("data-relpath")).toBe(REL);
    }));

  test("the batch box settles on the first answer after the row's second try was refused", () =>
    shortWaits(async () => {
      let down = true;
      lose(INBOX, () => down);
      await sendBatch();
      await until("the box gives up", () => respondBox().includes("could not be read"));
      const first = await batchFirst();
      tab("overview");
      await open(first);
      h.onReply = null;
      down = false;
      act(first, "take").click();
      await until("the row settles", () => msg(first) === `Your answer to ${first} was saved.`);
      tab("respond");
      expect(respondBox()).toContain(`Your answer to ${first} was saved.`);
      expect(respondBox()).toContain("1 answered, 0 not answered, 6 not sent.");
    }));

  test("the batch box says so when the row's second try is the one that was saved", () =>
    shortWaits(async () => {
      h.onSend = (url, method) => (method === "POST" || url.startsWith(INBOX) ? new Response("", { status: 502 }) : null);
      await sendBatch();
      await until("the box gives up", () => respondBox().includes("could not be read"));
      const first = /whether your answer to (\w+) was saved/.exec(respondBox())![1]!;
      h.onSend = null;
      tab("overview");
      await open(first);
      act(first, "take").click();
      await until("the row is answered", () => msg(first) === `Answered ${first}.`);
      tab("respond");
      expect(respondBox()).toContain(`You have answered ${first} since.`);
      expect(respondBox()).toContain("1 answered, 0 not answered, 6 not sent.");
    }));
});

test("the same text saved from another tab is not called unsaved; another text is", async () => {
  for (const [id, body, left] of [["O6", "Same text.", null], ["O5", "Another text.", "Same text."]] as const) {
    await open(id);
    type(id, "Same text.");
    expect((await answerElsewhere(id, "A", body)).status).toBe(201);
    inbox.reloadInbox();
    await until("the row is answered", () => row(id)?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
    expect(unsent(id)).toBe(left);
  }
});

describe("an end is always reached, and said", () => {
  test("a save that never answers ends as a lost reply", () =>
    shortWaits(async () => {
      h.onReply = (_url, method, res, signal) => (method === "POST" ? never(signal) : res);
      await open("O1");
      h.bound = 40;
      act("O1", "take").click();
      h.bound = null;
      await until("the row settles", () => msg("O1") === "Your answer to O1 was saved.");
    }));

  test("reads that never answer are used up as failed ones are", () =>
    shortWaits(async () => {
      lose(INBOX, () => false);
      h.onSend = (url, method, signal) => (method === "GET" && url.startsWith(INBOX) ? never(signal) : null);
      await open("O1");
      h.onReply = (_url, method, res) => (method === "POST" ? ((h.bound = 5), new Response("", { status: 502 })) : res);
      act("O1", "take").click();
      await until("the row gives up", () => msg("O1").includes("could not be read"));
    }));

  test("six reads that answer 404: the row, its note and its words stay", () =>
    shortWaits(async () => {
      const no = () => json({ error: "no decision inbox here" }, 404);
      h.onSend = (url, method) => (method === "POST" ? new Response("", { status: 502 }) : url.startsWith(INBOX) ? no() : null);
      await open("O3");
      type("O3", "Kept.");
      calls.length = 0;
      act("O3", "take").click();
      await until("the reads are used up", () => msg("O3").includes("could not be read"));
      expect(reads(INBOX)).toBe(6);
      expect(note("O3").value).toBe("Kept.");
    }));

  test("no list when the batch's reply is lost: Overview says it without one", () =>
    shortWaits(async () => {
      let lost!: () => void;
      const held = new Promise<void>((r) => (lost = r));
      const no = () => json({ error: "no decision inbox here" }, 404);
      h.onSend = (url, method) => (method === "GET" && url.startsWith(INBOX) ? no() : null);
      h.onReply = async (_url, method, res) => (method === "POST" ? (await held, new Response("", { status: 502 })) : res);
      await sendBatch();
      await until("the first is sent", () => posts("/api/wiki/answers") === 1);
      inbox.reloadInbox();
      tab("overview");
      await until("the list is gone", () => !row("O1"));
      expect(document.getElementById("wikiWorkInbox")).toBeNull();
      lost();
      await until("it is said", () => noRow().includes("may or may not have been saved"));
      await until("the end is said", () => noRow().includes("could not be read"));
    }));

  test("a save that lands after the first good read is found by the next one", () =>
    shortWaits(async () => {
      h.onSend = (_url, method) => (method === "POST" ? new Response("", { status: 502 }) : null);
      let seen = 0;
      h.onReply = async (url, _method, res) => {
        if (url.startsWith(INBOX) && ++seen === 1) expect((await answerElsewhere("O4", "A", "")).status).toBe(201);
        return res;
      };
      await open("O4");
      act("O4", "take").click();
      await until("the row settles", () => msg("O4") === "Your answer to O4 was saved.");
      expect(seen).toBe(2);
    }));

  test("one that lands after «answer again» is found by any later read", () =>
    shortWaits(async () => {
      h.onSend = (_url, method) => (method === "POST" ? new Response("", { status: 502 }) : null);
      await open("O4");
      act("O4", "take").click();
      await until("none is shown", () => msg("O4") === "The inbox shows no answer from you on O4: answer again.");
      await answerElsewhere("O4", "A", "");
      inbox.reloadInbox();
      await until("the row says so", () => msg("O4") === "Your answer to O4 was saved.");
    }));

  test("a timer from an older read sends nothing after a newer read", async () => {
    const real = globalThis.setTimeout;
    const waits: (() => void)[] = [];
    globalThis.setTimeout = ((fn: () => void, ms?: number) => (ms === 5_000 ? waits.push(fn) : real(fn, ms))) as never;
    try {
      h.onSend = (url, method) => (method === "POST" || url.startsWith(INBOX) ? new Response("", { status: 502 }) : null);
      await open("O1");
      act("O1", "take").click();
      await until("a timer waits", () => waits.length === 1);
      inbox.reloadInbox();
      await until("a second one", () => waits.length === 2);
      calls.length = 0;
      waits[0]!();
      expect(reads(INBOX)).toBe(0);
      waits[1]!();
      expect(reads(INBOX)).toBe(1);
    } finally {
      globalThis.setTimeout = real;
    }
  });

  test("a batch with no lost reply reads the inbox once at its end", async () => {
    await sendBatch();
    await until("the batch ends", () => respondBox().includes("7 answered, 0 not answered, 0 not sent."));
    await settle();
    expect(reads(INBOX)).toBe(1);
  });
});

describe("a close whose reply is lost", () => {
  const CLOSE_REL = "plans/close.mdx";
  const file = () => path.join(root, CLOSE_REL);
  const git = (...a: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" });
  const closeRow = () => card().querySelector<HTMLElement>(`[data-wi-key="${CLOSE_REL}#C1"]`);
  const words = () => closeRow()?.querySelector(".wiki-wi-msg")?.textContent ?? "";
  const press = (name: string) => closeRow()!.querySelector<HTMLButtonElement>(`[data-wi-act="${name}"]`)!.click();
  /** The preview shows the lines, then the close is sent. */
  async function close(closeBound: number | null = null): Promise<void> {
    if (!closeRow()!.querySelector('[data-wi-act="preview"]')) closeRow()!.querySelector<HTMLElement>(".wiki-wi-row")!.click();
    press("preview");
    await until("the lines show", () => !!closeRow()!.querySelector('[data-wi-act="close"]'));
    h.bound = closeBound;
    press("close");
    h.bound = null;
  }
  beforeAll(async () => {
    await Bun.write(file(), `---\ntitle: To close\n---\n\n${q("C1", "**Which way for C1?**\n\n**Recommendation:** A")}\n<DecisionLog id="d">\n\n</DecisionLog>\n`);
    git("add", ".");
    git("commit", "-qm", "pages");
    __resetWikiCacheForTest();
  });
  afterAll(async () => {
    await Bun.file(file()).delete();
    __resetWikiCacheForTest();
  });
  async function answered(): Promise<void> {
    expect((await answerElsewhere("C1", "A", "", CLOSE_REL)).status).toBe(201);
    inbox.reloadInbox();
    await until("C1 can be closed", () => closeRow()?.closest("[data-wi-lane]")?.getAttribute("data-wi-lane") === "close");
  }

  test("no answer and not closed: still open from the second read on, and «Close…» then closes it, that reply lost too", () =>
    shortWaits(async () => {
      await answered();
      // The preview is the first request to this address, the close the second.
      const closing = (url: string, method: string) => method === "POST" && url.endsWith("/close") && posts(url) === 2;
      h.onSend = (url, method, signal) => (closing(url, method) ? never(signal) : null);
      calls.length = 0;
      await close(5);
      await until("it is unknown", () => words().includes("C1 may or may not have been closed. Reading the inbox again…"));
      await until("it is still open", () => words() === "C1 is still open on the page: close it again.");
      h.onSend = null;
      h.onReply = (url, method, res) => (closing(url, method) ? new Response("", { status: 502 }) : res);
      calls.length = 0;
      await close();
      await until("the row is gone", () => !closeRow() && noRow() !== "");
      expect(noRow()).toStartWith("C1 has left the inbox: its page shows whether it was closed.");
      expect(card().querySelector("#wikiWorkInbox > .wiki-wi-msg a")?.getAttribute("data-relpath")).toBe(CLOSE_REL);
      expect(card().textContent).not.toContain("Closed C1");
      expect(await readFile(file(), "utf8")).toContain("**D1** — Answer A on card C1");
    }));
});

describe("the Status tab after a lost reply, while muninn restarts", () => {
  const statusRow = () => card().querySelector<HTMLElement>(`[data-st-row="${PLAN}"]`)!;
  async function write(down: () => boolean): Promise<void> {
    card().querySelector<HTMLElement>("#wikiWorkTab-status")!.click();
    await until("the row can be written", () => statusRow()?.querySelector<HTMLButtonElement>("[data-st-still]")?.disabled === false);
    lose(STATUS, down);
    calls.length = 0;
    statusRow().querySelector<HTMLElement>("[data-st-still]")!.click();
    await until("the row says unknown", () => /may or may not have been saved/.test(statusRow().textContent ?? ""));
  }
  const settled = () => /Read again: the page says in-flight/.test(statusRow().textContent ?? "");

  test("the pages are read again until a read answers", () =>
    shortWaits(async () => {
      let down = 3;
      await write(() => down-- > 0);
      await until("the row settles", settled);
      expect(reads(STATUS)).toBe(4);
    }));

  test("no read answers: the row says so and names ↻, and ↻ settles it", () =>
    shortWaits(async () => {
      let down = true;
      await write(() => down);
      await until("the row gives up", () => /could not be read/.test(statusRow().textContent ?? ""));
      expect(reads(STATUS)).toBe(6);
      expect(statusRow().textContent).toContain("The reply was lost and the pages could not be read: whether this one was saved is not known. ↻ reads them again.");
      expect(statusRow().textContent).not.toContain("Reading the pages again");
      down = false;
      card().querySelector<HTMLElement>("#wikiStatusReload")!.click();
      await until("the row settles", settled);
    }));

  test("a closing Set status that was saved: the plan has left the list, and the tab says so", () =>
    shortWaits(async () => {
      tab("status");
      await until("the row can be written", () => statusRow()?.querySelector<HTMLButtonElement>("[data-st-still]")?.disabled === false);
      const before = await readFile(path.join(root, PLAN), "utf8");
      lose(STATUS, () => false);
      const set = statusRow().querySelector<HTMLSelectElement>("[data-st-set]")!;
      set.value = "shipped";
      set.dispatchEvent(new Event("change", { bubbles: true }));
      await until("the row is gone", () => !statusRow());
      const left = card().querySelector<HTMLElement>(".wiki-st-stale");
      expect(left?.textContent).toBe("The reply was lost, and An open plan has left this list: its page shows the status it has now.");
      expect(left?.querySelector("a")?.getAttribute("href")).toContain(encodeURIComponent(PLAN));
      // Back on the list, as after an edit by hand: the line goes.
      await Bun.write(path.join(root, PLAN), before);
      h.onReply = null;
      card().querySelector<HTMLElement>("#wikiStatusReload")!.click();
      await until("the row is back", () => !!statusRow());
      expect(card().querySelectorAll(".wiki-st-stale").length).toBe(0);
    }));
});
