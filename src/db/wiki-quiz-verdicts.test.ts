/**
 * The fag quiz's verdict store (migration 096, plan muninn-fag-quiz P2) on the
 * real test database: the re-save that replaces a row (D6, D9), the pick
 * constraint (D7), the export confirm that marks only the revision it
 * exported, the reads, and the retention sweep's two windows at their
 * boundaries.
 */
import { describe, expect, test } from "bun:test";
import { setupTestDb } from "../test/setup-db.ts";
import { getDb } from "./client.ts";
import {
  listWikiQuizObjections,
  listWikiQuizVerdicts,
  listWikiQuizVerdictsByAuthor,
  markWikiQuizVerdictsExported,
  saveWikiQuizVerdictAt,
  sweepWikiQuizVerdictRetention,
  upsertWikiQuizVerdict,
  type WikiQuizVerdictInput,
} from "./wiki-quiz-verdicts.ts";

setupTestDb();

const WIKI = "quiz-wiki";
const kari = { userId: "u-kari", oid: "o1", navIdent: "A111111", name: "Kari Test" };
const ola = { userId: "u-ola", oid: "o2", navIdent: "B222222", name: "Ola Test" };

const input = (over: Partial<WikiQuizVerdictInput> = {}): WikiQuizVerdictInput => ({
  wiki: WIKI,
  bankFile: "harbour.md",
  questionId: "q1",
  questionHash: "aaaaaaaaaaaaaaaa",
  verdict: "stemmer",
  pickedOption: null,
  comment: "",
  author: kari,
  ...over,
});

const age = (id: string, column: "updated_at" | "exported_at", days: number) =>
  getDb()`UPDATE wiki_quiz_verdicts SET ${getDb()(column)} = now() - make_interval(days => ${days}) WHERE id = ${id}`;

const ids = async () => (await getDb()`SELECT id FROM wiki_quiz_verdicts ORDER BY id`).map((r) => r.id as string);

describe("wiki_quiz_verdicts", () => {
  test("a re-save on the same hash replaces the author's row: same id, revision + 1, export cleared", async () => {
    const first = await upsertWikiQuizVerdict(input({ comment: "first" }));
    expect(first.revision).toBe(1);
    expect(await markWikiQuizVerdictsExported(WIKI, [[first.id, 1]])).toBe(1);
    const again = await upsertWikiQuizVerdict(input({ verdict: "feil", comment: "second" }));
    expect(again.id).toBe(first.id);
    expect(again.revision).toBe(2);
    expect(again.verdict).toBe("feil");
    expect(again.comment).toBe("second");
    expect(again.exportedAt).toBeNull();
    expect((await ids()).length).toBe(1);
  });

  test("fix round 1 batch 2: a save at a revision replaces the row only while it is still that revision; else it returns the stored row", async () => {
    const first = await saveWikiQuizVerdictAt(input({ verdict: "feil", comment: "from tab B" }), 0);
    expect("saved" in first && first.saved.revision).toBe(1);
    // Tab A loaded before B's save: it expects no row, and B's feil stays.
    const stale = await saveWikiQuizVerdictAt(input({ verdict: "stemmer", comment: "from tab A" }), 0);
    expect("stale" in stale && stale.stale).toMatchObject({ verdict: "feil", comment: "from tab B", revision: 1 });
    expect("stale" in (await saveWikiQuizVerdictAt(input({ verdict: "stemmer" }), 2))).toBe(true);
    const next = await saveWikiQuizVerdictAt(input({ verdict: "bred" }), 1);
    expect("saved" in next && [next.saved.verdict, next.saved.revision]).toEqual(["bred", 2]);
    expect((await listWikiQuizVerdicts(WIKI)).map((r) => [r.verdict, r.revision])).toEqual([["bred", 2]]);
  });

  test("class check V1 (I3): a re-save equal to the stored row writes nothing: no revision bump, export and updated_at kept", async () => {
    const first = await saveWikiQuizVerdictAt(input({ verdict: "feil", comment: "the key is wrong" }), 0);
    if (!("saved" in first)) throw new Error("first save refused");
    expect(await markWikiQuizVerdictsExported(WIKI, [[first.saved.id, 1]])).toBe(1);
    await age(first.saved.id, "updated_at", 1);
    const [before] = await listWikiQuizVerdicts(WIKI);
    const again = await saveWikiQuizVerdictAt(input({ verdict: "feil", comment: "the key is wrong" }), 1);
    expect("saved" in again && [again.saved.revision, again.saved.exportedAt, again.saved.updatedAt]).toEqual([1, before!.exportedAt, before!.updatedAt]);
    // The unconditional upsert is a no-op on an equal row too.
    expect((await upsertWikiQuizVerdict(input({ verdict: "feil", comment: "the key is wrong" }))).revision).toBe(1);
    expect((await listWikiQuizVerdicts(WIKI, { unexportedOnly: true })).length).toBe(0);
    // Equal content at another revision is still stale; any changed field writes.
    expect("stale" in (await saveWikiQuizVerdictAt(input({ verdict: "feil", comment: "the key is wrong" }), 0))).toBe(true);
    const changed = await saveWikiQuizVerdictAt(input({ verdict: "feil", comment: "the key is wrong." }), 1);
    expect("saved" in changed && [changed.saved.revision, changed.saved.exportedAt]).toEqual([2, null]);
    const pick = await saveWikiQuizVerdictAt(input({ questionId: "q2", verdict: "usikker", pickedOption: 1 }), 0);
    expect("saved" in pick && pick.saved.revision).toBe(1);
    const samePick = await saveWikiQuizVerdictAt(input({ questionId: "q2", verdict: "usikker", pickedOption: 1 }), 1);
    const otherPick = await saveWikiQuizVerdictAt(input({ questionId: "q2", verdict: "usikker", pickedOption: 0 }), 1);
    expect(["saved" in samePick && samePick.saved.revision, "saved" in otherPick && otherPick.saved.revision]).toEqual([1, 2]);
  });

  test("follow-up V1a (I3): a re-save equal but for the author's identity refreshes only oid, NAV ident and name", async () => {
    const first = await saveWikiQuizVerdictAt(input({ verdict: "feil", comment: "the key is wrong" }), 0);
    if (!("saved" in first)) throw new Error("first save refused");
    expect(await markWikiQuizVerdictsExported(WIKI, [[first.saved.id, 1]])).toBe(1);
    await age(first.saved.id, "updated_at", 1);
    const [before] = await listWikiQuizVerdicts(WIKI);
    const renamed = { ...kari, oid: "o9", navIdent: "C333333", name: "Kari Renamed" };
    // At another revision: stale, and the author fields stay as they were.
    expect("stale" in (await saveWikiQuizVerdictAt(input({ verdict: "feil", comment: "the key is wrong", author: renamed }), 0))).toBe(true);
    expect((await listWikiQuizVerdicts(WIKI))[0]!.author).toEqual(kari);
    const again = await saveWikiQuizVerdictAt(input({ verdict: "feil", comment: "the key is wrong", author: renamed }), 1);
    if (!("saved" in again)) throw new Error("refresh refused");
    expect([again.saved.id, again.saved.revision, again.saved.exportedAt, again.saved.updatedAt]).toEqual([first.saved.id, 1, before!.exportedAt, before!.updatedAt]);
    expect(again.saved.author).toEqual(renamed);
    expect((await listWikiQuizVerdicts(WIKI)).map((r) => [r.author.navIdent, r.revision])).toEqual([["C333333", 1]]);
    expect((await listWikiQuizVerdicts(WIKI, { unexportedOnly: true })).length).toBe(0);
    // The unconditional upsert refreshes the same way.
    const back = await upsertWikiQuizVerdict(input({ verdict: "feil", comment: "the key is wrong" }));
    expect([back.revision, back.author, back.exportedAt]).toEqual([1, kari, before!.exportedAt]);
  });

  test("follow-up V1a (I3): each author field alone (oid, NAV ident, name) is a refresh, revision, updated_at and export kept", async () => {
    const fields = [
      ["oid", { oid: "o9" }],
      ["navIdent", { navIdent: "C333333" }],
      ["name", { name: "Kari Renamed" }],
    ] as const;
    for (const [n, [field, change]] of fields.entries()) {
      const questionId = `v1a-${field}`;
      const first = await saveWikiQuizVerdictAt(input({ questionId, verdict: "feil", comment: "c" }), 0);
      if (!("saved" in first)) throw new Error(`${field}: first save refused`);
      expect(await markWikiQuizVerdictsExported(WIKI, [[first.saved.id, 1]])).toBe(1);
      await age(first.saved.id, "updated_at", 1 + n);
      const before = (await listWikiQuizVerdicts(WIKI)).find((r) => r.questionId === questionId)!;
      const author = { ...kari, ...change };
      const again = await saveWikiQuizVerdictAt(input({ questionId, verdict: "feil", comment: "c", author }), 1);
      if (!("saved" in again)) throw new Error(`${field}: refresh refused`);
      expect([field, again.saved.author]).toEqual([field, author]);
      expect([field, again.saved.id, again.saved.revision, again.saved.updatedAt, again.saved.exportedAt]).toEqual([
        field, first.saved.id, 1, before.updatedAt, before.exportedAt,
      ]);
      const stored = (await listWikiQuizVerdicts(WIKI)).find((r) => r.questionId === questionId)!;
      expect([field, stored.author, stored.revision, stored.exportedAt]).toEqual([field, author, 1, before.exportedAt]);
    }
    expect((await listWikiQuizVerdicts(WIKI, { unexportedOnly: true })).length).toBe(0);
  });

  test("another hash, another author: rows of their own", async () => {
    await upsertWikiQuizVerdict(input());
    await upsertWikiQuizVerdict(input({ questionHash: "bbbbbbbbbbbbbbbb" }));
    await upsertWikiQuizVerdict(input({ author: ola }));
    expect((await ids()).length).toBe(3);
  });

  test("a picked option is stored only with the verdict usikker (D7)", async () => {
    const pick = await upsertWikiQuizVerdict(input({ verdict: "usikker", pickedOption: 2 }));
    expect(pick.pickedOption).toBe(2);
    // A re-save with another option replaces the author's pick on that hash (D9).
    expect((await upsertWikiQuizVerdict(input({ verdict: "usikker", pickedOption: 0 }))).pickedOption).toBe(0);
    await expect(upsertWikiQuizVerdict(input({ questionId: "q2", verdict: "stemmer", pickedOption: 1 }))).rejects.toThrow(/pick_check/);
  });

  test("the confirm marks only the revision it exported; a row re-saved since stays in the next export", async () => {
    const a = await upsertWikiQuizVerdict(input());
    const b = await upsertWikiQuizVerdict(input({ author: ola }));
    await upsertWikiQuizVerdict(input({ author: ola, verdict: "bred" })); // b is now revision 2
    expect(await markWikiQuizVerdictsExported(WIKI, [[a.id, 1], [b.id, 1]])).toBe(1);
    expect(await markWikiQuizVerdictsExported("other-wiki", [[b.id, 2]])).toBe(0);
    const left = await listWikiQuizVerdicts(WIKI, { unexportedOnly: true });
    expect(left.map((r) => [r.id, r.revision])).toEqual([[b.id, 2]]);
    expect((await listWikiQuizVerdicts(WIKI)).length).toBe(2);
  });

  test("the reads: objections are feil and bred only, exported or not; an author's own rows", async () => {
    const f = await upsertWikiQuizVerdict(input({ verdict: "feil" }));
    await upsertWikiQuizVerdict(input({ author: ola, verdict: "bred" }));
    await upsertWikiQuizVerdict(input({ questionId: "q2", verdict: "usikker" }));
    await markWikiQuizVerdictsExported(WIKI, [[f.id, 1]]);
    expect((await listWikiQuizObjections(WIKI)).map((r) => r.verdict).sort()).toEqual(["bred", "feil"]);
    expect((await listWikiQuizVerdictsByAuthor(WIKI, kari)).map((r) => r.questionId).sort()).toEqual(["q1", "q2"]);
    // With auth off the author key is the owner's name.
    await upsertWikiQuizVerdict(input({ questionId: "q3", author: { userId: null, oid: null, navIdent: "A111111", name: "Owner" } }));
    expect((await listWikiQuizVerdictsByAuthor(WIKI, { userId: null, oid: null, navIdent: null, name: "Owner" })).length).toBe(1);
  });
});

describe("sweepWikiQuizVerdictRetention", () => {
  test("exported rows go after the exported window, unexported after the unexported one, each at its boundary", async () => {
    const oldExport = await upsertWikiQuizVerdict(input({ questionId: "e31" }));
    const newExport = await upsertWikiQuizVerdict(input({ questionId: "e29" }));
    const oldSave = await upsertWikiQuizVerdict(input({ questionId: "u91" }));
    const newSave = await upsertWikiQuizVerdict(input({ questionId: "u89" }));
    await markWikiQuizVerdictsExported(WIKI, [[oldExport.id, 1], [newExport.id, 1]]);
    await age(oldExport.id, "exported_at", 31);
    await age(newExport.id, "exported_at", 29);
    // An exported row's own save age does not matter.
    await age(newExport.id, "updated_at", 400);
    await age(oldSave.id, "updated_at", 91);
    await age(newSave.id, "updated_at", 89);
    expect(await sweepWikiQuizVerdictRetention({ exportedDays: 30, unexportedDays: 90 })).toEqual({ exported: 1, unexported: 1 });
    expect(await ids()).toEqual([newExport.id, newSave.id].sort());
  });

  test("a window left unset deletes nothing under its rule", async () => {
    const a = await upsertWikiQuizVerdict(input({ questionId: "a" }));
    const b = await upsertWikiQuizVerdict(input({ questionId: "b" }));
    await markWikiQuizVerdictsExported(WIKI, [[a.id, 1]]);
    await age(a.id, "exported_at", 400);
    await age(b.id, "updated_at", 400);
    expect(await sweepWikiQuizVerdictRetention({ exportedDays: null, unexportedDays: null })).toEqual({ exported: 0, unexported: 0 });
    expect(await sweepWikiQuizVerdictRetention({ exportedDays: 30, unexportedDays: null })).toEqual({ exported: 1, unexported: 0 });
    expect(await ids()).toEqual([b.id]);
  });

  test("a re-save of an old exported row makes it fresh again: the sweep keeps it", async () => {
    const a = await upsertWikiQuizVerdict(input());
    await markWikiQuizVerdictsExported(WIKI, [[a.id, 1]]);
    await age(a.id, "exported_at", 40);
    await age(a.id, "updated_at", 100);
    await upsertWikiQuizVerdict(input({ verdict: "feil" }));
    expect(await sweepWikiQuizVerdictRetention({ exportedDays: 30, unexportedDays: 90 })).toEqual({ exported: 0, unexported: 0 });
    expect(await ids()).toEqual([a.id]);
  });
});
