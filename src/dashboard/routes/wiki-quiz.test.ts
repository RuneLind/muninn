/**
 * `GET /api/wiki/quiz` (plan muninn-fag-quiz, P1): the bank filtered on the
 * server for the viewer, the bank's states, the read slice's scope, and the
 * listing's `quiz` flag behind the rail's «Quiz» link. Auth is off here, so
 * the viewer's groups are `WIKI_ANSWER_OWNER`'s (`viewerGroupKeys`).
 *
 * P2: the stored-objection check, the viewer's own saved verdict, and the
 * verdict POST, the export and its confirm, on an in-memory store with the
 * table's replace-on-re-save rule (the store itself is pinned on the real
 * database in `src/db/wiki-quiz-verdicts.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, test, spyOn } from "bun:test";
import { cp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import type { Config } from "../../config.ts";
import { registerWikiReadRoutes } from "./wiki-routes.ts";
import { __setWikiQuizStoreForTest, registerWikiQuizVerdictRoutes, type WikiQuizStore } from "./wiki-quiz.ts";
import { authorKeyOf } from "../../db/wiki-answers.ts";
import type { WikiQuizVerdict } from "../../db/wiki-quiz-verdicts.ts";
import { parseQuizExport } from "../../wiki/quiz/export.ts";
import { QUIZ_VERDICT_ERROR_CODES } from "../../wiki/quiz/verdict-errors.ts";
import { __resetWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import { __resetWikiCacheForTest } from "../../wiki/store.ts";
import { __setReadonlyWikiRootsForTest, __setWikiReadonlyForTest } from "../../wiki/readonly.ts";
import { parseBankFile } from "../../wiki/quiz/bank.ts";
import { loggedOn } from "../../test/logged.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { QUIZ_FIXTURE_PAGE, QUIZ_FIXTURE_PAGE_REL, quizBankFile, quizBlock } from "../../test/quiz-fixture.ts";

const provenanceCtx = {
  sessionLedger: {
    urlConfigured: false,
    baseUrl: "http://127.0.0.1:1",
    fetchSessions: async () => { throw new Error("no ledger"); },
    fetchMerges: async () => { throw new Error("no ledger"); },
  },
  knowledgeApiUrl: "http://127.0.0.1:1",
  publicUrl: null,
} as unknown as Parameters<typeof registerWikiReadRoutes>[2];

let base = "";
let ro = "";
let rw = "";
let bank = "";
let prevExtra: string | undefined;
let prevDir: string | undefined;

/** An in-memory store with the table's rules: one row per author, question and
 *  hash; a re-save replaces it (revision + 1, export cleared), and an identical
 *  one at the expected revision writes nothing but changed author fields. */
let rows: WikiQuizVerdict[] = [];
let storeFails = false;
const memoryStore: WikiQuizStore = {
  save: async (input, expectedRevision) => {
    const key = authorKeyOf(input.author);
    const old = rows.find(
      (r) => r.wiki === input.wiki && r.bankFile === input.bankFile && r.questionId === input.questionId && r.questionHash === input.questionHash && authorKeyOf(r.author) === key,
    );
    if (old && old.revision !== expectedRevision) return { stale: old };
    if (old && old.verdict === input.verdict && old.pickedOption === input.pickedOption && old.comment === input.comment) {
      // V1a: an equal row keeps its revision, updated_at and export; changed author fields are refreshed.
      const refreshed = { ...old, author: input.author };
      rows = rows.map((r) => (r === old ? refreshed : r));
      return { saved: refreshed };
    }
    const row: WikiQuizVerdict = old
      ? { ...old, ...input, revision: old.revision + 1, updatedAt: Date.now(), exportedAt: null }
      : { ...input, id: crypto.randomUUID(), revision: 1, createdAt: Date.now(), updatedAt: Date.now(), exportedAt: null };
    rows = [...rows.filter((r) => r !== old), row];
    return { saved: row };
  },
  list: async (wiki, o = {}) => rows.filter((r) => r.wiki === wiki && (!o.unexportedOnly || r.exportedAt === null)),
  listObjections: async (wiki) => {
    if (storeFails) throw new Error("db down");
    return rows.filter((r) => r.wiki === wiki && (r.verdict === "feil" || r.verdict === "bred"));
  },
  listByAuthor: async (wiki, author) => rows.filter((r) => r.wiki === wiki && authorKeyOf(r.author) === authorKeyOf(author)),
  markExported: async (wiki, marks) => {
    let n = 0;
    rows = rows.map((r) => {
      if (r.wiki !== wiki || r.exportedAt !== null || !marks.some(([id, rev]) => id === r.id && rev === r.revision)) return r;
      n++;
      return { ...r, exportedAt: Date.now() };
    });
    return n;
  },
};

function appFor(opts: {
  profile?: "default" | "nais";
  owner?: string;
  groups?: Record<string, string[]>;
  banks?: Record<string, string>;
  mirrors?: string[];
  scanner?: string;
  env?: Record<string, string>;
} = {}): Hono {
  const app = new Hono();
  const config = {
    profile: opts.profile ?? "default",
    dashboardPort: 3010,
    wikiAnswers: {
      wikis: new Set<string>(),
      owner: opts.owner ?? "Kari (A123456)",
      groups: new Map(Object.entries(opts.groups ?? {}).map(([k, v]) => [k, new Set(v)])),
      ...(opts.scanner ? { scanner: opts.scanner } : {}),
    },
    wikiQuizBanks: { byWiki: new Map(Object.entries(opts.banks ?? { rowiki: bank, rwwiki: bank })), warnings: [] },
    wikiBucketMirrors: { mirrors: (opts.mirrors ?? []).map((root) => ({ bucket: "b", prefix: "", root })) },
  } as unknown as Config;
  registerWikiReadRoutes(app, config, provenanceCtx);
  registerWikiQuizVerdictRoutes(app, config, memoryStore, { env: opts.env ?? {} });
  return app;
}

type Body = { state: string; groups?: string[]; questions?: { id: string; ov: boolean; kontroll: boolean; status: string }[]; skipped?: number };
const get = async (app: Hono, wiki: string) => {
  const res = await app.request(`/api/wiki/quiz?wiki=${wiki}`);
  return { status: res.status, body: (await res.json()) as Body };
};

beforeEach(async () => {
  base = await testTempDir(path.join(tmpdir(), "muninn-quiz-route-"));
  ro = path.join(base, "ro");
  rw = path.join(base, "rw");
  bank = path.join(base, "quiz");
  for (const root of [ro, rw]) {
    await mkdir(path.join(root, "concepts"), { recursive: true });
    await writeFile(path.join(root, QUIZ_FIXTURE_PAGE_REL), QUIZ_FIXTURE_PAGE);
  }
  await mkdir(bank, { recursive: true });
  const hash = parseBankFile("h.md", quizBankFile([quizBlock({ id: "x" })])).questions[0]!.hash;
  await writeFile(
    path.join(bank, "harbour.md"),
    quizBankFile([
      quizBlock({ id: "confirmed", confirmedHash: hash }),
      quizBlock({ id: "draft" }),
      quizBlock({ id: "decide", fagDecides: true }),
      quizBlock({ id: "dev", audience: "utvikler" }),
      "```quiz\nid: broken\n```",
    ]),
  );
  prevExtra = process.env.WIKI_EXTRA;
  prevDir = process.env.WIKI_DIR;
  process.env.WIKI_EXTRA = `rwwiki=${rw},rowiki=${ro},nobank=${ro}`;
  delete process.env.WIKI_DIR;
  __setWikiReadonlyForTest(false);
  __setReadonlyWikiRootsForTest([ro]);
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
  rows = [];
  storeFails = false;
  __setWikiQuizStoreForTest(memoryStore);
});

afterEach(async () => {
  __setWikiQuizStoreForTest();
  __setReadonlyWikiRootsForTest();
  __setWikiReadonlyForTest();
  if (prevExtra === undefined) delete process.env.WIKI_EXTRA;
  else process.env.WIKI_EXTRA = prevExtra;
  if (prevDir === undefined) delete process.env.WIKI_DIR;
  else process.env.WIKI_DIR = prevDir;
  __resetWikiRegistryForTest();
  __resetWikiCacheForTest();
  await rm(base, { recursive: true, force: true });
});

describe("GET /api/wiki/quiz", () => {
  test("a viewer in no answer group gets only the questions Øv may show", async () => {
    const { status, body } = await get(appFor({ groups: { fag: ["B999999"] } }), "rowiki");
    expect(status).toBe(200);
    expect(body.state).toBe("ok");
    expect(body.groups).toEqual([]);
    expect(body.questions!.map((q) => [q.id, q.ov, q.kontroll])).toEqual([["confirmed", true, false]]);
    // Only a group member learns that the bank holds blocks it could not read.
    expect("skipped" in body).toBe(false);
  });

  test("a fag member gets every question in Kontroll (D12) plus the Øv set", async () => {
    const { body } = await get(appFor({ groups: { fag: ["A123456"] } }), "rowiki");
    expect(body.groups).toEqual(["fag"]);
    expect(body.skipped).toBe(1);
    expect(body.questions!.map((q) => [q.id, q.status, q.ov, q.kontroll])).toEqual([
      ["confirmed", "confirmed", true, true],
      ["draft", "draft", false, true],
      ["decide", "fag-decides", false, true],
      ["dev", "draft", false, true],
    ]);
  });

  test("an utvikler member gets every question too, fag's included (D12)", async () => {
    const { body } = await get(appFor({ groups: { utvikler: ["A123456"] } }), "rowiki");
    expect(body.questions!.map((q) => [q.id, q.kontroll])).toEqual([
      ["confirmed", true], ["draft", true], ["decide", true], ["dev", true],
    ]);
  });

  test("no bank configured, an unknown wiki", async () => {
    expect((await get(appFor(), "nobank")).body).toEqual({ state: "none", wiki: "nobank" } as unknown as Body);
    expect((await get(appFor(), "nosuch")).status).toBe(404);
  });

  test("a missing bank directory: loading while the wiki has no pages, an empty bank once it has (the mirror prunes an emptied .quiz/)", async () => {
    await rm(bank, { recursive: true, force: true });
    const withPages = await get(appFor({ groups: { fag: ["A123456"] } }), "rowiki");
    expect(withPages.body).toMatchObject({ state: "ok", questions: [] });
    await rm(path.join(ro, "concepts"), { recursive: true, force: true });
    __resetWikiCacheForTest();
    expect((await get(appFor(), "rowiki")).body.state).toBe("loading");
  });

  test("nais: only a read-only root is served", async () => {
    expect((await get(appFor({ profile: "nais" }), "rwwiki")).status).toBe(404);
    expect((await get(appFor({ profile: "nais" }), "rowiki")).body.state).toBe("ok");
    expect((await get(appFor({ profile: "default" }), "rwwiki")).body.state).toBe("ok");
  });

  test("the listing's quiz flag: only on a wiki with a bank, and no path in it", async () => {
    const app = appFor();
    const withBank = (await (await app.request("/api/wiki/pages?wiki=rowiki")).json()) as Record<string, unknown>;
    expect(withBank.quiz).toBe(true);
    expect(JSON.stringify(withBank)).not.toContain(bank);
    const without = (await (await app.request("/api/wiki/pages?wiki=nobank")).json()) as Record<string, unknown>;
    expect("quiz" in without).toBe(false);
  });

  test("D4: a bank at or under any registered wiki root is refused, also through another spelling", async () => {
    for (const inside of [path.join(await realpath(ro), "bank"), path.join(rw, "bank"), ro, path.join(ro, "concepts", ".quiz")]) {
      if (inside !== ro) await cp(bank, inside, { recursive: true });
      const { status, body } = await get(appFor({ banks: { rowiki: inside }, groups: { fag: ["A123456"] } }), "rowiki");
      expect(status).toBe(200);
      expect(body.state).toBe("error");
      expect((body as { error?: string }).error).toContain("inside a wiki root");
      expect(JSON.stringify(body)).not.toContain(inside);
      expect("questions" in body).toBe(false);
    }
  });

  test("D4: a bank beside the root, or in a dot-folder directly below a bucket-mirror root, is served", async () => {
    const dotted = path.join(ro, ".quiz");
    await cp(bank, dotted, { recursive: true });
    // A plain root's `.quiz` is inside a git-tracked wiki: refused.
    expect((await get(appFor({ banks: { rowiki: dotted } }), "rowiki")).body).toMatchObject({ state: "error", error: expect.stringContaining("inside a wiki root") });
    const res = await get(appFor({ banks: { rowiki: dotted }, mirrors: [ro] }), "rowiki");
    expect(res.body.state).toBe("ok");
    expect(res.body.questions!.map((q) => q.id)).toEqual(["confirmed"]);
    expect((await get(appFor({ banks: { rowiki: bank } }), "rowiki")).body.state).toBe("ok");
  });
});

/** The bank's questions as the GET sends them to a fag member. */
async function memberQuestions(app: Hono) {
  return (await get(app, "rowiki")).body.questions as unknown as { id: string; file: string; hash: string; status: string; ov: boolean; mine?: Record<string, unknown>; mineEarlier?: boolean }[];
}

const seed = (over: Partial<WikiQuizVerdict> & { questionId: string; questionHash: string; navIdent: string | null }) => {
  const { navIdent, ...rest } = over;
  rows.push({
    id: crypto.randomUUID(),
    revision: 1,
    wiki: "rowiki",
    bankFile: "harbour.md",
    verdict: "feil",
    pickedOption: null,
    comment: "",
    author: { userId: `u-${navIdent}`, oid: null, navIdent, name: `Person ${navIdent}` },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    exportedAt: null,
    ...rest,
  });
};

const post = async (app: Hono, body: Record<string, unknown>) => {
  const res = await app.request("/api/wiki/quiz/verdict", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("GET /api/wiki/quiz: stored fag objections (P2, D8)", () => {
  const FAG = { fag: ["A123456", "C333333"], utvikler: ["D444444"] };

  test("a fag member's stored feil or bred on the current hash hides the question from Øv", async () => {
    const app = appFor({ groups: FAG });
    const confirmed = (await memberQuestions(app)).find((q) => q.id === "confirmed")!;
    for (const verdict of ["feil", "bred"] as const) {
      rows = [];
      seed({ questionId: "confirmed", questionHash: confirmed.hash, navIdent: "C333333", verdict });
      const outsider = await get(appFor({ groups: { fag: ["C333333"] } }), "rowiki");
      expect(outsider.body.questions, verdict).toEqual([]);
      const member = (await memberQuestions(app)).find((q) => q.id === "confirmed")!;
      expect([member.status, member.ov], verdict).toEqual(["objection", false]);
    }
  });

  test("not an objection: a stemmer or usikker, a feil on an older hash, a feil from outside the fag group", async () => {
    const app = appFor({ groups: FAG });
    const confirmed = (await memberQuestions(app)).find((q) => q.id === "confirmed")!;
    seed({ questionId: "confirmed", questionHash: confirmed.hash, navIdent: "C333333", verdict: "stemmer" });
    seed({ questionId: "confirmed", questionHash: confirmed.hash, navIdent: "C333333", verdict: "usikker" });
    seed({ questionId: "confirmed", questionHash: "0000000000000000", navIdent: "C333333" });
    seed({ questionId: "confirmed", questionHash: confirmed.hash, navIdent: "D444444" });
    seed({ questionId: "confirmed", questionHash: confirmed.hash, navIdent: null });
    const outsider = await get(appFor({ groups: { fag: ["C333333"] } }), "rowiki");
    expect(outsider.body.questions!.map((q) => q.id)).toEqual(["confirmed"]);
  });

  test("when the stored verdicts cannot be read, the GET fails rather than show Øv unchecked", async () => {
    storeFails = true;
    const { status, body } = await get(appFor(), "rowiki");
    expect(status).toBe(500);
    expect(body.state).toBe("error");
  });

  test("a member sees their own saved verdict on the current hash, and that an earlier version had one", async () => {
    const app = appFor({ groups: FAG });
    const qs = await memberQuestions(app);
    const draft = qs.find((q) => q.id === "draft")!;
    expect((await post(app, { wiki: "rowiki", file: draft.file, id: "draft", hash: draft.hash, verdict: "bred", comment: "only ferries" })).status).toBe(200);
    // The owner (auth off) wrote it under the owner's name; an older-hash row of theirs too.
    rows.push({ ...rows[0]!, id: crypto.randomUUID(), questionId: "decide", questionHash: "0000000000000000" });
    const again = await memberQuestions(app);
    expect(again.find((q) => q.id === "draft")!.mine).toMatchObject({ verdict: "bred", option: null, comment: "only ferries" });
    expect(again.find((q) => q.id === "decide")!.mineEarlier).toBe(true);
    expect(again.find((q) => q.id === "confirmed")!.mine).toBeUndefined();
    // A viewer in no group gets no `mine`.
    expect(JSON.stringify((await get(appFor({ groups: { fag: ["C333333"] } }), "rowiki")).body)).not.toContain("only ferries");
  });
});

describe("GET /api/wiki/quiz: what the others said (D13)", () => {
  // The viewer is the owner (auth off), "Kari (A123456)": a fag member.
  const GROUPS = { fag: ["A123456", "C333333"], utvikler: ["D444444"] };
  type Others = { counts: { verdict: string; option: number | null; fag: number; other: number }[]; comments: { name: string; groups: string[]; verdict: string; option: number | null; comment: string }[] };
  const othersOf = async (app: Hono, id: string) =>
    ((await get(app, "rowiki")).body.questions as unknown as { id: string; others?: Others }[]).find((q) => q.id === id)?.others;

  test("a viewer in no answer group gets no others field at all, also on an Øv question others judged", async () => {
    const app = appFor({ groups: GROUPS });
    const confirmed = (await memberQuestions(app)).find((q) => q.id === "confirmed")!;
    seed({ questionId: "confirmed", questionHash: confirmed.hash, navIdent: "C333333", verdict: "stemmer", comment: "agreed by Kari Test" });
    const outsider = await get(appFor({ groups: { fag: ["C333333"] } }), "rowiki");
    expect(outsider.body.questions!.map((q) => q.id)).toEqual(["confirmed"]);
    expect(outsider.body.questions!.some((q) => "others" in q)).toBe(false);
    expect(JSON.stringify(outsider.body)).not.toContain("agreed by Kari Test");
  });

  test("only rows on the current hash count; the viewer's own row is left out; fag and the rest counted apart", async () => {
    const app = appFor({ groups: GROUPS });
    const draft = (await memberQuestions(app)).find((q) => q.id === "draft")!;
    // The viewer's own row (the owner's name key) is shown as `mine`, never in `others`.
    expect((await post(app, { wiki: "rowiki", file: draft.file, id: "draft", hash: draft.hash, verdict: "feil", comment: "my own words" })).status).toBe(200);
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "C333333", verdict: "stemmer", comment: "fine by fag", updatedAt: 1000 });
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "D444444", verdict: "stemmer", comment: "dev agrees", updatedAt: 3000 });
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "E555555", verdict: "bred", comment: "", updatedAt: 2000 });
    seed({ questionId: "draft", questionHash: "0000000000000000", navIdent: "C333333", verdict: "feil", comment: "older version" });
    const others = (await othersOf(app, "draft"))!;
    expect(others.counts).toEqual([
      { verdict: "stemmer", option: null, fag: 1, other: 1 },
      { verdict: "bred", option: null, fag: 0, other: 1 },
    ]);
    // Newest first; the empty comment is counted above but not listed; a member in no group says so by an empty list.
    expect(others.comments.map((c) => [c.name, c.groups, c.verdict, c.comment])).toEqual([
      ["Person D444444", ["utvikler"], "stemmer", "dev agrees"],
      ["Person C333333", ["fag"], "stemmer", "fine by fag"],
    ]);
    expect(JSON.stringify(others)).not.toContain("my own words");
    expect(JSON.stringify(others)).not.toContain("older version");
    // A question nobody else judged carries no others.
    expect(await othersOf(app, "dev")).toBeUndefined();
  });

  test("an author in no group now: counted as other, listed with no groups", async () => {
    const app = appFor({ groups: GROUPS });
    const draft = (await memberQuestions(app)).find((q) => q.id === "draft")!;
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "E555555", verdict: "feil", comment: "left the team" });
    const others = (await othersOf(app, "draft"))!;
    expect(others.counts).toEqual([{ verdict: "feil", option: null, fag: 0, other: 1 }]);
    expect(others.comments.map((c) => c.groups)).toEqual([[]]);
  });

  test("a «fag must decide» question is counted per picked option", async () => {
    const app = appFor({ groups: GROUPS });
    const decide = (await memberQuestions(app)).find((q) => q.id === "decide")!;
    seed({ questionId: "decide", questionHash: decide.hash, navIdent: "C333333", verdict: "usikker", pickedOption: 2 });
    seed({ questionId: "decide", questionHash: decide.hash, navIdent: "D444444", verdict: "usikker", pickedOption: 0 });
    seed({ questionId: "decide", questionHash: decide.hash, navIdent: "F666666", verdict: "usikker", pickedOption: 2 });
    expect((await othersOf(app, "decide"))!.counts).toEqual([
      { verdict: "usikker", option: 0, fag: 0, other: 1 },
      { verdict: "usikker", option: 2, fag: 1, other: 1 },
    ]);
  });

  test("info only: an utvikler member's feil neither blocks Øv nor changes the status (D8 unchanged)", async () => {
    const app = appFor({ groups: GROUPS });
    const confirmed = (await memberQuestions(app)).find((q) => q.id === "confirmed")!;
    seed({ questionId: "confirmed", questionHash: confirmed.hash, navIdent: "D444444", verdict: "feil", comment: "dev doubts" });
    const q = (await memberQuestions(app)).find((x) => x.id === "confirmed")!;
    expect([q.status, q.ov]).toEqual(["confirmed", true]);
    expect((await othersOf(app, "confirmed"))!.counts).toEqual([{ verdict: "feil", option: null, fag: 0, other: 1 }]);
  });

  test("when the others' rows cannot be read, the GET still answers, without others", async () => {
    const app = appFor({ groups: GROUPS });
    const draft = (await memberQuestions(app)).find((q) => q.id === "draft")!;
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "C333333", verdict: "stemmer" });
    const list = memoryStore.list;
    memoryStore.list = async () => { throw new Error("db down"); };
    try {
      const { status, body } = await get(app, "rowiki");
      expect(status).toBe(200);
      expect(body.questions!.some((q) => "others" in q)).toBe(false);
    } finally {
      memoryStore.list = list;
    }
  });
});

describe("POST /api/wiki/quiz/verdict (P2, D6–D8)", () => {
  const FAG = { fag: ["A123456"] };
  const target = async (app: Hono, id: string) => (await memberQuestions(app)).find((q) => q.id === id)!;

  test("a viewer in no answer group is refused on the server", async () => {
    const app = appFor({ groups: FAG });
    const q = await target(app, "draft");
    const res = await post(appFor({ groups: { fag: ["B999999"] } }), { wiki: "rowiki", file: q.file, id: "draft", hash: q.hash, verdict: "stemmer" });
    expect([res.status, res.body.code]).toEqual([403, "not_in_group"]);
    expect(rows).toEqual([]);
  });

  test("an utvikler member judges a fag question (D12); the row is stored and never confirms or blocks it (D8)", async () => {
    const q = await target(appFor({ groups: FAG }), "draft");
    // Its own ident: an author's groups are read from the map at read time.
    const dev = appFor({ groups: { fag: ["A123456"], utvikler: ["D444444"] }, owner: "Dev (D444444)" });
    const res = await post(dev, { wiki: "rowiki", file: q.file, id: "draft", hash: q.hash, verdict: "feil" });
    expect(res.status).toBe(200);
    expect(rows.map((r) => r.verdict)).toEqual(["feil"]);
    // A fag viewer's Kontroll still shows it as unconfirmed, not objected.
    expect((await memberQuestions(appFor({ groups: FAG }))).find((x) => x.id === "draft")!.status).toBe("draft");
  });

  test("an ordinary question: a verdict and no option; a re-save replaces it", async () => {
    const app = appFor({ groups: FAG });
    const q = await target(app, "draft");
    const base = { wiki: "rowiki", file: q.file, id: "draft", hash: q.hash };
    expect((await post(app, { ...base })).body.code).toBe("bad_verdict");
    expect((await post(app, { ...base, verdict: "maybe" })).body.code).toBe("bad_verdict");
    expect((await post(app, { ...base, verdict: "stemmer", option: 1 })).body.code).toBe("bad_option");
    const first = await post(app, { ...base, verdict: "stemmer" });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ verdict: "stemmer", option: null, revision: 1 });
    const second = await post(app, { ...base, verdict: "feil", comment: "  ", expectedRevision: 1 });
    expect(second.body).toMatchObject({ id: first.body.id, verdict: "feil", revision: 2, comment: "" });
    expect(rows.length).toBe(1);
    expect(rows[0]!.pickedOption).toBeNull();
  });

  test("a «fag must decide» question: a pick, stored as usikker; a verdict is refused", async () => {
    const app = appFor({ groups: FAG });
    const q = await target(app, "decide");
    const base = { wiki: "rowiki", file: q.file, id: "decide", hash: q.hash };
    expect((await post(app, { ...base, verdict: "feil", option: 1 })).body.code).toBe("bad_verdict");
    expect((await post(app, { ...base })).body.code).toBe("bad_option");
    expect((await post(app, { ...base, option: 3 })).body.code).toBe("bad_option");
    expect((await post(app, { ...base, option: 1, comment: "the circular says so" })).body).toMatchObject({ verdict: "usikker", option: 1 });
    // Another option replaces the pick on this hash (D9).
    expect((await post(app, { ...base, option: 2, expectedRevision: 1 })).body).toMatchObject({ option: 2, revision: 2 });
    expect(rows.map((r) => [r.verdict, r.pickedOption])).toEqual([["usikker", 2]]);
  });

  test("P8b (D17): a «fag must decide» question takes «usikker» with no pick; a pick replaces it and it replaces a pick", async () => {
    const app = appFor({ groups: FAG });
    const q = await target(app, "decide");
    const base = { wiki: "rowiki", file: q.file, id: "decide", hash: q.hash };
    // Neither a pick nor «usikker»: still refused, and a verdict other than usikker with no pick too.
    expect((await post(app, { ...base, option: null })).body.code).toBe("bad_option");
    expect((await post(app, { ...base, verdict: "stemmer" })).body.code).toBe("bad_verdict");
    expect((await post(app, { ...base, verdict: "feil", option: null })).body.code).toBe("bad_verdict");
    expect(rows).toEqual([]);
    const unsure = await post(app, { ...base, verdict: "usikker", comment: "depends on the posting" });
    expect(unsure.status).toBe(200);
    expect(unsure.body).toMatchObject({ verdict: "usikker", option: null, revision: 1, comment: "depends on the posting" });
    expect(rows.map((r) => [r.verdict, r.pickedOption])).toEqual([["usikker", null]]);
    // The same row takes a pick, from the revision the tab saw, and gives it up again.
    expect((await post(app, { ...base, verdict: "usikker", option: 0, expectedRevision: 1 })).body).toMatchObject({ verdict: "usikker", option: 0, revision: 2 });
    expect((await post(app, { ...base, verdict: "usikker", option: null, expectedRevision: 2 })).body).toMatchObject({ option: null, revision: 3 });
    expect(rows.map((r) => [r.verdict, r.pickedOption])).toEqual([["usikker", null]]);
    // A tab that saw no row is a 409 stale with the stored no-pick row, never an overwrite (#988).
    const stale = await post(app, { ...base, option: 1 });
    const current = stale.body.current as { option: unknown; verdict: unknown } | null;
    expect([stale.status, stale.body.code, current?.option, current?.verdict]).toEqual([409, "stale", null, "usikker"]);
    // The GET's `mine` carries the no-pick row as it is stored.
    expect((await target(app, "decide")).mine).toMatchObject({ verdict: "usikker", option: null, revision: 3 });
  });

  test("the hash: a changed question is a 409; the comparison ignores case", async () => {
    const app = appFor({ groups: FAG });
    const q = await target(app, "draft");
    const base = { wiki: "rowiki", file: q.file, id: "draft", verdict: "stemmer" };
    expect((await post(app, { ...base, hash: "0000000000000000" })).body.code).toBe("question_changed");
    expect((await post(app, { ...base, hash: q.hash.toUpperCase() })).status).toBe(200);
    expect(rows[0]!.questionHash).toBe(q.hash);
  });

  test("fix round 1 batch 2: a save names the revision it saw; a second save on that revision is a 409 stale with the stored row", async () => {
    const app = appFor({ groups: FAG });
    const q = await target(app, "draft");
    const base = { wiki: "rowiki", file: q.file, id: "draft", hash: q.hash };
    // Tab B and tab A both loaded with no row; B saves first.
    const b = await post(app, { ...base, verdict: "feil", comment: "wrong key", expectedRevision: 0 });
    expect([b.status, b.body.revision]).toEqual([200, 1]);
    const a = await post(app, { ...base, verdict: "stemmer", comment: "fine", expectedRevision: 0 });
    expect([a.status, a.body.code]).toEqual([409, "stale"]);
    expect(a.body.current).toMatchObject({ verdict: "feil", option: null, comment: "wrong key", revision: 1 });
    expect(rows.map((r) => [r.verdict, r.revision])).toEqual([["feil", 1]]);
    // Absent is a first save too: it does not overwrite a stored row.
    expect((await post(app, { ...base, verdict: "stemmer" })).body.code).toBe("stale");
    // Saved against the revision it now holds, the save goes through.
    expect((await post(app, { ...base, verdict: "bred", expectedRevision: 1 })).body).toMatchObject({ verdict: "bred", revision: 2 });
    expect((await post(app, { ...base, verdict: "bred", expectedRevision: -1 })).body.code).toBe("bad_revision");
    // The GET's `mine` carries the revision the next save names.
    expect((await target(app, "draft")).mine).toMatchObject({ verdict: "bred", revision: 2 });
    // The hash 409 stays its own code.
    expect((await post(app, { ...base, hash: "0000000000000000", verdict: "feil", expectedRevision: 2 })).body.code).toBe("question_changed");
  });

  test("unknown question, file, wiki or bank", async () => {
    const app = appFor({ groups: FAG });
    const q = await target(app, "draft");
    expect((await post(app, { wiki: "rowiki", file: q.file, id: "nope", hash: q.hash, verdict: "stemmer" })).body.code).toBe("unknown_question");
    expect((await post(app, { wiki: "rowiki", file: "other.md", id: "draft", hash: q.hash, verdict: "stemmer" })).body.code).toBe("unknown_question");
    expect((await post(app, { wiki: "nobank", file: q.file, id: "draft", hash: q.hash, verdict: "stemmer" })).body.code).toBe("no_quiz");
    expect((await post(app, { wiki: "nosuch", file: q.file, id: "draft", hash: q.hash, verdict: "stemmer" })).status).toBe(404);
    expect((await post(app, { wiki: "rowiki", verdict: "stemmer" })).status).toBe(400);
  });

  test("nais with no scanner: a comment is refused, a verdict alone is stored", async () => {
    const app = appFor({ profile: "nais", groups: FAG });
    const q = await target(app, "draft");
    const base = { wiki: "rowiki", file: q.file, id: "draft", hash: q.hash, verdict: "feil" };
    const refused = await post(app, { ...base, comment: "the key is wrong" });
    // Class check S4: its own code, which tells the view this instance never stores comment text.
    expect([refused.status, refused.body.code]).toEqual([503, "comments_not_stored"]);
    expect(rows).toEqual([]);
    expect((await post(app, base)).status).toBe(200);
  });

  test.each(["default", "nais"] as const)("on %s, the log of a verdict that was not saved has its comment only off the shared instance", async (profile) => {
    const app = appFor({ groups: FAG });
    const q = await target(app, "draft");
    const save = spyOn(memoryStore, "save").mockImplementation(async (row) => { throw new RangeError(`Failing row contains (${row.comment})`); });
    try {
      const log = await loggedOn(profile, async () => expect((await post(app, { wiki: "rowiki", file: q.file, id: "draft", hash: q.hash, verdict: "feil", comment: "Kari Zeppelin owes tax" })).status).toBe(500));
      expect(log).toContain(profile === "nais" ? "quiz verdict write failed for rowiki: RangeError src/dashboard/routes/wiki-quiz.test.ts:" : "Failing row contains (Kari Zeppelin owes tax)");
      expect(log.includes("Zeppelin")).toBe(profile === "default");
    } finally {
      save.mockRestore();
    }
  });

  test("class check S5: a configured scanner that fails is scanner_unavailable, never comments_not_stored", async () => {
    const scanner = path.join(base, "throwing-scanner.ts");
    await writeFile(scanner, 'export function scanAnswer(_t: string): never { throw new Error("scanner down"); }\n');
    for (const profile of ["nais", "default"] as const) {
      const app = appFor({ profile, groups: FAG, scanner });
      const q = await target(app, "draft");
      const res = await post(app, { wiki: "rowiki", file: q.file, id: "draft", hash: q.hash, verdict: "feil", comment: "the key is wrong" });
      expect([profile, res.status, res.body.code]).toEqual([profile, 503, "scanner_unavailable"]);
    }
    expect(rows).toEqual([]);
  });

  test("class check V1 (I3): a re-save equal to the stored row answers 200 with that row, unwritten, its export kept", async () => {
    const app = appFor({ groups: FAG });
    const q = await target(app, "draft");
    const at = { wiki: "rowiki", file: q.file, id: "draft", hash: q.hash, verdict: "feil", comment: "the key is wrong" };
    const first = await post(app, { ...at, expectedRevision: 0 });
    rows = rows.map((r) => ({ ...r, exportedAt: 1 }));
    const again = await post(app, { ...at, expectedRevision: 1 });
    expect([again.status, again.body.revision, again.body.verdict, again.body.comment, again.body.savedAt]).toEqual([200, 1, "feil", "the key is wrong", first.body.savedAt]);
    expect(rows.map((r) => [r.revision, r.exportedAt])).toEqual([[1, 1]]);
  });

  test("the scanner runs on the comment before it is stored", async () => {
    const scanner = path.join(base, "scanner.ts");
    await writeFile(scanner, 'export function scanAnswer(t: string) { return t.includes("12345678901") ? [{ reason: "an ident" }] : []; }\n');
    const app = appFor({ groups: FAG, scanner });
    const q = await target(app, "draft");
    const at = { wiki: "rowiki", file: q.file, id: "draft", hash: q.hash, verdict: "feil" };
    const res = await post(app, { ...at, comment: "see 12345678901" });
    expect([res.status, res.body.code]).toEqual([422, "scanner_refused"]);
    expect(rows).toEqual([]);
    expect((await post(app, { ...at, comment: "see the rule" })).status).toBe(200);
  });

  test("a role user's rate: twice the bank's question count per 10 minutes", async () => {
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("identity" as never, { userId: "u-1", oid: "o", navIdent: "A123456", displayName: "Kari" } as never);
      c.set("role" as never, "user" as never);
      await next();
    });
    const sub = appFor({ groups: FAG });
    app.route("/", sub);
    const q = await target(sub, "draft");
    // The bank holds 4 readable questions: 8 saves pass, the 9th is refused.
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) {
      statuses.push((await post(app, { wiki: "rowiki", file: q.file, id: "draft", hash: q.hash, verdict: i % 2 ? "feil" : "stemmer", expectedRevision: i })).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 429]);
  });

  test("fix round 1 batch 3: on nais with no scanner, a refused comment takes no rate slot", async () => {
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("identity" as never, { userId: "u-1", oid: "o", navIdent: "A123456", displayName: "Kari" } as never);
      c.set("role" as never, "user" as never);
      await next();
    });
    const sub = appFor({ profile: "nais", groups: FAG });
    app.route("/", sub);
    const q = await target(sub, "draft");
    const at = { wiki: "rowiki", file: q.file, id: "draft", hash: q.hash };
    // 8 slots: each save is a refused comment, then the client's retry without it.
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) {
      const verdict = i % 2 ? "feil" : "stemmer";
      statuses.push((await post(app, { ...at, verdict, comment: "why", expectedRevision: i })).status);
      statuses.push((await post(app, { ...at, verdict, expectedRevision: i })).status);
    }
    expect(statuses).toEqual(Array.from({ length: 8 }, () => [503, 200]).flat());
  });
  test("fix round 1 batch 5: the shared code list is exactly the codes the verdict POST answers", async () => {
    // The handler's own codes, read from its source; the two middleware codes, from a request each.
    const src = await Bun.file(new URL("./wiki-quiz.ts", import.meta.url)).text();
    const start = src.indexOf("app.post(WIKI_QUIZ_VERDICT_PATH");
    const end = src.indexOf("app.get(WIKI_QUIZ_EXPORT_PATH", start);
    expect([start > 0, end > start]).toEqual([true, true]);
    const handler = src.slice(start, end);
    const codes = new Set([...handler.matchAll(/err\(c, \d+, "([a-z_]+)"|code: "([a-z_]+)"/g)].map((m) => m[1] ?? m[2]!));
    const app = appFor({ groups: FAG });
    const notJson = await app.request("/api/wiki/quiz/verdict", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    const tooBig = await app.request("/api/wiki/quiz/verdict", { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(200 * 1024) });
    for (const res of [notJson, tooBig]) codes.add(((await res.json()) as { code: string }).code);
    expect(codes.size).toBeGreaterThan(15);
    expect([...QUIZ_VERDICT_ERROR_CODES].sort() as string[]).toEqual([...codes].sort());
  });
});

describe("the quiz export and its confirm (P2, D8, D9)", () => {
  const FAG = { fag: ["A123456", "C333333", "E555555"], utvikler: ["D444444"] };

  test("admin only", async () => {
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("role" as never, "user" as never);
      await next();
    });
    app.route("/", appFor({ groups: FAG }));
    expect((await app.request("/api/wiki/quiz/export?wiki=rowiki")).status).toBe(403);
    const confirm = await app.request("/api/wiki/quiz/export/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wiki: "rowiki", rows: [[crypto.randomUUID(), 1]] }) });
    expect(confirm.status).toBe(403);
  });

  test("the header names the instance; rows are grouped by file and question with their ids; D8 and D9 counted on the current hash", async () => {
    // The nais profile, as the pod: only a read-only root (rowiki is one) is served.
    const app = appFor({ profile: "nais", groups: FAG, env: { NAIS_APP_NAME: "quiz-app", NAIS_CLUSTER_NAME: "test-gcp" } });
    const qs = await memberQuestions(app);
    const draft = qs.find((q) => q.id === "draft")!;
    const decide = qs.find((q) => q.id === "decide")!;
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "C333333", verdict: "stemmer" });
    seed({ questionId: "draft", questionHash: "0000000000000000", navIdent: "E555555", verdict: "feil", comment: "older text" });
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "D444444", verdict: "feil" });
    seed({ questionId: "decide", questionHash: decide.hash, navIdent: "C333333", verdict: "usikker", pickedOption: 1 });
    seed({ questionId: "decide", questionHash: decide.hash, navIdent: "E555555", verdict: "usikker", pickedOption: 1 });
    const res = await app.request("/api/wiki/quiz/export?wiki=rowiki");
    const body = (await res.json()) as { block: string; rows: [string, number][]; count: number };
    expect(body.count).toBe(5);
    expect(body.block).toContain("NAIS_APP_NAME=quiz-app; NAIS_CLUSTER_NAME=test-gcp");
    expect(body.block).toContain("A pod export");
    expect(body.block).toContain("profile nais");
    expect(body.block).toContain(`### draft — hash ${draft.hash} — MEETS D8 (stemmer 1, objections 0)`);
    expect(body.block).toContain("on an older version (0000000000000000)");
    expect(body.block).toContain(`row ${rows[0]!.id} r1: stemmer by Person C333333 (fag)`);
    const exp = parseQuizExport(body.block);
    expect(exp.instance).toEqual({ profile: "nais", naisAppName: "quiz-app", naisClusterName: "test-gcp" });
    expect(exp.questions.map((q) => [q.id, q.meetsD8, q.stemmer, q.objections])).toEqual([
      ["draft", true, 1, 0],
      ["decide", false, 0, 0],
    ]);
    expect(exp.questions[1]!.picks).toEqual([{ option: 1, letter: "B", text: "The short-stay fee", authors: 2 }]);
    expect(exp.confirmRows).toEqual(body.rows);
    // The JSON reply saved as is parses too.
    expect(parseQuizExport(JSON.stringify(body)).wiki).toBe("rowiki");
  });

  test("P8b (D17): a «fag must decide» row with no pick is exported as usikker and counts for nothing in D9", async () => {
    const app = appFor({ profile: "nais", groups: FAG, env: { NAIS_APP_NAME: "quiz-app", NAIS_CLUSTER_NAME: "test-gcp" } });
    const decide = (await memberQuestions(app)).find((q) => q.id === "decide")!;
    seed({ questionId: "decide", questionHash: decide.hash, navIdent: "C333333", verdict: "usikker", pickedOption: 1 });
    seed({ questionId: "decide", questionHash: decide.hash, navIdent: "E555555", verdict: "usikker", pickedOption: null, comment: "unsure" });
    const body = (await (await app.request("/api/wiki/quiz/export?wiki=rowiki")).json()) as { block: string; count: number };
    // Both rows go out (and are confirmed with the export), but only the pick is counted.
    expect(body.count).toBe(2);
    expect(body.block).toContain(`row ${rows[1]!.id} r1: usikker by Person E555555`);
    const exp = parseQuizExport(body.block);
    expect(exp.questions[0]!.picks).toEqual([{ option: 1, letter: "B", text: "The short-stay fee", authors: 1 }]);
    // Only no-pick rows: no picks at all, so quiz-confirm has nothing to count.
    rows = rows.filter((r) => r.pickedOption === null);
    const only = parseQuizExport(((await (await app.request("/api/wiki/quiz/export?wiki=rowiki")).json()) as { block: string }).block);
    expect(only.questions[0]!.picks).toEqual([]);
  });

  test("a laptop export says it is not from the pod; an objection stored from an earlier export blocks D8", async () => {
    const app = appFor({ groups: FAG });
    const draft = (await memberQuestions(app)).find((q) => q.id === "draft")!;
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "C333333", verdict: "stemmer" });
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "E555555", verdict: "bred", exportedAt: Date.now() - 1000 });
    const body = (await (await app.request("/api/wiki/quiz/export?wiki=rowiki")).json()) as { block: string; count: number };
    expect(body.count).toBe(1);
    expect(body.block).toContain("NAIS_APP_NAME=(unset); NAIS_CLUSTER_NAME=(unset)");
    expect(body.block).toContain("Not a pod export");
    const exp = parseQuizExport(body.block);
    expect(exp.questions[0]).toMatchObject({ id: "draft", meetsD8: false, storedObjections: 1, storedObjectionVerdict: "bred" });
    expect(body.block).toContain("1 stored earlier (bred)");
    // A second stored objection, a feil: the export carries feil, which wins (D8).
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "A123456", verdict: "feil", exportedAt: Date.now() - 1000 });
    const again = parseQuizExport(((await (await app.request("/api/wiki/quiz/export?wiki=rowiki")).json()) as { block: string }).block);
    expect(again.questions[0]).toMatchObject({ storedObjections: 2, storedObjectionVerdict: "feil" });
  });

  test("the confirm marks the listed revisions; a row re-saved since stays for the next export", async () => {
    const app = appFor({ groups: FAG });
    const draft = (await memberQuestions(app)).find((q) => q.id === "draft")!;
    const at = { wiki: "rowiki", file: draft.file, id: "draft", hash: draft.hash };
    await post(app, { ...at, verdict: "stemmer" });
    const exported = (await (await app.request("/api/wiki/quiz/export?wiki=rowiki")).json()) as { rows: [string, number][] };
    await post(app, { ...at, verdict: "feil", expectedRevision: 1 });
    const confirm = async (body: unknown) =>
      app.request("/api/wiki/quiz/export/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await (await confirm({ wiki: "rowiki", rows: exported.rows })).json()) as unknown).toEqual({ marked: 0 });
    const next = (await (await app.request("/api/wiki/quiz/export?wiki=rowiki")).json()) as { rows: [string, number][] };
    expect(next.rows.map(([, r]) => r)).toEqual([2]);
    expect((await (await confirm({ wiki: "rowiki", rows: next.rows })).json()) as unknown).toEqual({ marked: 1 });
    expect(((await (await app.request("/api/wiki/quiz/export?wiki=rowiki")).json()) as { count: number }).count).toBe(0);
    expect((await confirm({ wiki: "rowiki", rows: [["not-a-uuid", 1]] })).status).toBe(400);
    expect((await confirm({ wiki: "nobank", rows: next.rows })).status).toBe(404);
  });
});

describe("GET /api/wiki/quiz/overview (P8, D15)", () => {
  // The viewer is the owner (auth off), "Kari (A123456)": a fag member.
  const GROUPS = { fag: ["A123456", "C333333", "E555555"], utvikler: ["D444444"] };
  type Row = { person: number; verdict: string; option: number | null; comment: string; current: boolean };
  type Q = { id: string; next: string; status: string; stemmer: number; objections: number; storedObjections: number; picks: { option: number; authors: number }[]; disagreement: string | null; options: string[]; rows: Row[] };
  type P = { name: string; groups: string[]; you: boolean; judged: number; lastActive: number; verdicts: Record<string, number>; picks: number };
  type Overview = { state: string; total?: number; questions?: Q[]; people?: P[]; code?: string };
  const overview = async (app: Hono, wiki = "rowiki") => {
    const res = await app.request(`/api/wiki/quiz/overview?wiki=${wiki}`);
    return { status: res.status, body: (await res.json()) as Overview };
  };
  const q = (o: Overview, id: string) => o.questions!.find((x) => x.id === id)!;

  test("a viewer in no answer group is refused on the server, and sees no name", async () => {
    const app = appFor({ groups: { fag: ["C333333"] } });
    seed({ questionId: "draft", questionHash: "0000000000000000", navIdent: "C333333", verdict: "stemmer", comment: "agreed" });
    const { status, body } = await overview(app);
    expect(status).toBe(403);
    expect(body.code).toBe("not_in_group");
    expect(JSON.stringify(body)).not.toContain("Person C333333");
  });

  test("no bank, an unknown wiki", async () => {
    const app = appFor({ groups: GROUPS, banks: { rowiki: bank } });
    expect((await overview(app, "nobank")).body.state).toBe("none");
    expect((await overview(app, "nosuch")).status).toBe(404);
  });

  test("every row with the author's name and groups, comment or not; older hashes marked; no NAV ident sent", async () => {
    const app = appFor({ groups: GROUPS });
    const draft = (await memberQuestions(app)).find((x) => x.id === "draft")!;
    expect((await post(app, { wiki: "rowiki", file: draft.file, id: "draft", hash: draft.hash, verdict: "stemmer" })).status).toBe(200);
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "D444444", verdict: "feil", comment: "", updatedAt: 5000 });
    seed({ questionId: "draft", questionHash: "0000000000000000", navIdent: "C333333", verdict: "bred", comment: "older words", updatedAt: 4000 });
    const { status, body } = await overview(app);
    expect(status).toBe(200);
    expect(body.total).toBe(4);
    // fag first, then by name; the viewer is marked.
    expect(body.people!.map((p) => [p.name, p.groups, p.you])).toEqual([
      ["Kari", ["fag"], true],
      ["Person C333333", ["fag"], false],
      ["Person D444444", ["utvikler"], false],
    ]);
    const d = q(body, "draft");
    const named = d.rows.map((r) => [body.people![r.person]!.name, r.verdict, r.current, r.comment]);
    expect(named).toContainEqual(["Person D444444", "feil", true, ""]);
    expect(named).toContainEqual(["Person C333333", "bred", false, "older words"]);
    expect(named).toContainEqual(["Kari", "stemmer", true, ""]);
    // The fag stemmer against an utvikler feil: advice; the older bred does not count.
    expect(d.disagreement).toBe("advice");
    // Names only: the fixture's names hold the ident, its user ids are `u-<ident>`.
    for (const field of ["navIdent", "userId", "oid", "u-C333333", "u-D444444"]) expect(JSON.stringify(body)).not.toContain(field);
  });

  test("the status is the next export's: D8 on unexported rows, an exported objection still blocks, the bank's confirmation stays", async () => {
    const app = appFor({ groups: GROUPS });
    const qs = await memberQuestions(app);
    const draft = qs.find((x) => x.id === "draft")!;
    const confirmed = qs.find((x) => x.id === "confirmed")!;
    expect(q((await overview(app)).body, "draft").next).toBe("waiting");
    expect(q((await overview(app)).body, "confirmed").next).toBe("confirmed");
    // An utvikler stemmer is advice: still waiting (D8).
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "D444444", verdict: "stemmer" });
    expect(q((await overview(app)).body, "draft").next).toBe("waiting");
    seed({ questionId: "draft", questionHash: draft.hash, navIdent: "C333333", verdict: "stemmer" });
    expect(q((await overview(app)).body, "draft")).toMatchObject({ next: "ready", stemmer: 1, objections: 0 });
    // A stemmer already exported does not count again; an exported fag objection still blocks.
    rows = rows.map((r) => ({ ...r, exportedAt: Date.now() }));
    expect(q((await overview(app)).body, "draft").next).toBe("waiting");
    seed({ questionId: "confirmed", questionHash: confirmed.hash, navIdent: "E555555", verdict: "feil", exportedAt: Date.now() });
    const after = (await overview(app)).body;
    expect(q(after, "confirmed")).toMatchObject({ next: "objection", status: "objection", storedObjections: 1, objections: 0 });
    // The utvikler question: who confirms it is not ruled (D3).
    expect(q(after, "dev").next).toBe("unruled");
  });

  test("a «fag must decide» question: D9 per option, fag only; split, one pick, key ready", async () => {
    const app = appFor({ groups: GROUPS });
    const decide = (await memberQuestions(app)).find((x) => x.id === "decide")!;
    const at = (over: Partial<WikiQuizVerdict> & { navIdent: string }) => seed({ questionId: "decide", questionHash: decide.hash, verdict: "usikker", ...over });
    expect(q((await overview(app)).body, "decide").next).toBe("no-pick");
    at({ navIdent: "D444444", pickedOption: 0 });
    expect(q((await overview(app)).body, "decide").next).toBe("no-pick");
    at({ navIdent: "C333333", pickedOption: 1 });
    expect(q((await overview(app)).body, "decide")).toMatchObject({ next: "one-pick", picks: [{ option: 1, authors: 1 }], disagreement: "advice" });
    at({ navIdent: "E555555", pickedOption: 1 });
    const ready = q((await overview(app)).body, "decide");
    expect(ready).toMatchObject({ next: "key-ready", picks: [{ option: 1, authors: 2 }] });
    expect(ready.options.length).toBeGreaterThan(1);
    at({ navIdent: "A123456", pickedOption: 2, author: { userId: null, oid: null, navIdent: "A123456", name: "Kari (A123456)" } });
    expect(q((await overview(app)).body, "decide")).toMatchObject({ next: "split", disagreement: "fag" });
  });

  test("per person: judged on the current hash, verdict counts, picks apart, last active; no score field", async () => {
    const app = appFor({ groups: GROUPS });
    const qs = await memberQuestions(app);
    const hashOf = (id: string) => qs.find((x) => x.id === id)!.hash;
    seed({ questionId: "draft", questionHash: hashOf("draft"), navIdent: "C333333", verdict: "stemmer", updatedAt: 1000 });
    seed({ questionId: "confirmed", questionHash: hashOf("confirmed"), navIdent: "C333333", verdict: "bred", updatedAt: 2000 });
    seed({ questionId: "decide", questionHash: hashOf("decide"), navIdent: "C333333", verdict: "usikker", pickedOption: 0, updatedAt: 3000 });
    seed({ questionId: "dev", questionHash: "0000000000000000", navIdent: "C333333", verdict: "feil", updatedAt: 9000 });
    // A row on a question no longer in the bank is left out.
    seed({ questionId: "gone", questionHash: "1111111111111111", navIdent: "C333333", verdict: "feil", updatedAt: 99999 });
    const p = (await overview(app)).body.people!.find((x) => x.name === "Person C333333")!;
    expect(p).toEqual({ name: "Person C333333", groups: ["fag"], you: false, judged: 3, lastActive: 9000, verdicts: { stemmer: 1, feil: 0, bred: 1, usikker: 0 }, picks: 1 });
  });

  test("nais: in the read slice for role user, and only a read-only root is served", async () => {
    const app = appFor({ profile: "nais", groups: GROUPS });
    expect((await overview(app, "rowiki")).status).toBe(200);
    expect((await overview(app, "rwwiki")).status).toBe(404);
  });

  test("when the rows cannot be read, the overview fails, never a partial table", async () => {
    const app = appFor({ groups: GROUPS });
    const list = memoryStore.list;
    memoryStore.list = async () => { throw new Error("db down"); };
    try {
      const { status, body } = await overview(app);
      expect(status).toBe(500);
      expect(body.state).toBe("error");
    } finally {
      memoryStore.list = list;
    }
  });
});
