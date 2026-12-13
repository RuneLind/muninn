/**
 * `GET /api/wiki/quiz` (plan muninn-fag-quiz, P1): the bank filtered on the
 * server for the viewer, the bank's states, the read slice's scope, and the
 * listing's `quiz` flag behind the rail's «Quiz» link. Auth is off here, so
 * the viewer's groups are `WIKI_ANSWER_OWNER`'s (`viewerGroupKeys`).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import type { Config } from "../../config.ts";
import { registerWikiReadRoutes } from "./wiki-routes.ts";
import { __resetWikiRegistryForTest } from "../../wiki/registry-memo.ts";
import { __resetWikiCacheForTest } from "../../wiki/store.ts";
import { __setReadonlyWikiRootsForTest, __setWikiReadonlyForTest } from "../../wiki/readonly.ts";
import { parseBankFile } from "../../wiki/quiz/bank.ts";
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

function appFor(opts: { profile?: "default" | "nais"; owner?: string; groups?: Record<string, string[]>; banks?: Record<string, string>; mirrors?: string[] } = {}): Hono {
  const app = new Hono();
  const config = {
    profile: opts.profile ?? "default",
    dashboardPort: 3010,
    wikiAnswers: {
      wikis: new Set<string>(),
      owner: opts.owner ?? "Kari (A123456)",
      groups: new Map(Object.entries(opts.groups ?? {}).map(([k, v]) => [k, new Set(v)])),
    },
    wikiQuizBanks: { byWiki: new Map(Object.entries(opts.banks ?? { rowiki: bank, rwwiki: bank })), warnings: [] },
    wikiBucketMirrors: { mirrors: (opts.mirrors ?? []).map((root) => ({ bucket: "b", prefix: "", root })) },
  } as unknown as Config;
  registerWikiReadRoutes(app, config, provenanceCtx);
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
});

afterEach(async () => {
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

  test("a fag member gets the fag Kontroll set plus the Øv set", async () => {
    const { body } = await get(appFor({ groups: { fag: ["A123456"] } }), "rowiki");
    expect(body.groups).toEqual(["fag"]);
    expect(body.skipped).toBe(1);
    expect(body.questions!.map((q) => [q.id, q.status, q.ov, q.kontroll])).toEqual([
      ["confirmed", "confirmed", true, true],
      ["draft", "draft", false, true],
      ["decide", "fag-decides", false, true],
    ]);
  });

  test("an utvikler member gets the utvikler set plus Øv", async () => {
    const { body } = await get(appFor({ groups: { utvikler: ["A123456"] } }), "rowiki");
    expect(body.questions!.map((q) => q.id)).toEqual(["confirmed", "dev"]);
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
