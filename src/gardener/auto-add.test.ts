/**
 * Auto-add on a temporary git wiki, through the real checks, apply and undo. The
 * rows are in memory with the rules of the SQL that keeps them, which
 * `src/db/wiki-proposals.test.ts` runs for real.
 *
 * The states a claimed row can be left in, and what the next capture does:
 *
 * | Stopped after          | On disk                      | Next capture            |
 * |------------------------|------------------------------|-------------------------|
 * | the claim              | nothing                      | every check again, add  |
 * | the hash               | nothing                      | back to the queue       |
 * | the page               | page                         | finish                  |
 * | log.md                 | + log entry                  | finish                  |
 * | index.md               | + catalog line               | finish                  |
 * | the «See also» line    | + link on the related page   | finish                  |
 * | the commit             | all, committed               | settle the row          |
 * | any, page then edited  | page nobody recorded         | back to the queue       |
 * | any, page then removed | no page                      | back to the queue       |
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { mkdir, rename, rm, unlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BotConfig } from "../bots/config.ts";
import type { WikiProposal, WikiProposalStatus } from "../db/wiki-proposals.ts";
import { openConflict, unmerged } from "../test/git-conflict.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { sha256, todayOslo } from "../utils/date-hash.ts";
import { __resetForTest as __resetCommitQueueForTest, runGit } from "../wiki/commit.ts";
import { __resetWikiWriteQueueForTest, runWikiWriteExclusive } from "../wiki/queue.ts";
import { __setReadonlyWikiRootsForTest, __setWikiReadonlyForTest } from "../wiki/readonly.ts";
import { FACTCHECK_SENTINEL_END, FACTCHECK_SENTINEL_START } from "../wiki/factcheck-context.ts";
import { takeWikiWriteLock, WIKI_LOCK_BASENAME } from "../wiki/lockfile.ts";
import { runProc } from "../utils/run-proc.ts";
import { __resetWikiCacheForTest, getWikiIndex } from "../wiki/store.ts";
import { applyDepsFor, runApproval } from "./approve.ts";
import { autoAddCaptured, pageWaitingFor, STRANDED_AFTER_MS, type AutoAddDeps } from "./auto-add.ts";
import { undoAutoAdd } from "./undo.ts";

const A = "sources/Page A.mdx";
const B = "sources/Page B.mdx";
const HOST = "concepts/Host.md";
const YT = "youtube-summaries";

let root = "";
let clock = 0;
let rows: Map<string, WikiProposal>;
const realFetch = globalThis.fetch;

const abs = (rel: string) => path.join(root, rel);
const read = (rel: string) => Bun.file(abs(rel)).text();
const exists = (rel: string) => Bun.file(abs(rel)).exists();
const write = (rel: string, text: string) => Bun.write(abs(rel), text);
const git = async (...args: string[]) => {
  const r = await runGit(root, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
const commitAll = async () => {
  await git("add", "-A");
  await git("commit", "-q", "--allow-empty", "-m", "test");
};
const dirty = () => git("status", "--porcelain", "-uall");
const FACTCHECK = `${FACTCHECK_SENTINEL_START}\n\n## Faktasjekk\n\n<Fold title="x">\n\ntext\n\n</Fold>\n\n${FACTCHECK_SENTINEL_END}\n`;
const page = (title: string, extra = "") => `---\ntype: source\ntitle: ${JSON.stringify(title)}\n${extra}---\n\n# ${title}\n\nBody.\n`;

const bot = (over: Partial<BotConfig> = {}): BotConfig =>
  ({
    name: "autobot", wikiDir: root, wikiAutoCommit: { push: false, catalogKinds: ["concept", "source"] },
    gardener: { autoApply: { collections: [YT] } }, ...over,
  }) as BotConfig;

/** A row as the capture drafter leaves it. Its id is its path. */
function draft(rel: string, over: Partial<WikiProposal> = {}): string {
  const title = path.basename(rel, ".mdx");
  rows.set(over.id ?? rel, {
    id: rel, botName: "autobot", wikiName: null, topicKey: rel, kind: "source", mode: "create", targetPath: rel, status: "draft",
    draft: page(title), baseHash: null, rationale: null, relatedPages: [], containedLinks: null, createdAt: rows.size, resolvedAt: null,
    sourceDocs: [{ collection: YT, docId: `ai/${title}.md`, title, url: `https://youtu.be/${title.replace(/\W/g, "")}` }],
    groupKey: null, lintMeta: null, ...over,
  } as WikiProposal);
  return over.id ?? rel;
}
const patch = (id: string, over: Partial<WikiProposal>) => rows.set(id, { ...rows.get(id)!, ...over });
const get = (id: string) => rows.get(id)!;

const addLinkedPageHash = async (_scope: string, rel: string, before: string, after: string) => {
  const r = rows.get(rel);
  if (!r?.autoMeta?.hashes.includes(before)) return false;
  patch(rel, { autoMeta: { ...r.autoMeta, hashes: [...r.autoMeta.hashes, after] } });
  return true;
};

function deps(over: Partial<AutoAddDeps> = {}, approval: Partial<AutoAddDeps["approval"]> = {}): AutoAddDeps {
  return {
    now: () => clock,
    getRow: async (id) => structuredClone(rows.get(id) ?? null),
    otherRows: async (_bot, id) => [...rows.values()].filter((r) => r.id !== id && (r.kind === "source" || r.status === "draft" || r.status === "approved")),
    claim: async (id, addedAt) => {
      if (get(id).status !== "draft") return null;
      patch(id, { status: "approved", autoMeta: { addedAt, hashes: [] }, autoHeld: null });
      return structuredClone(get(id));
    },
    takeStranded: async (_bot, now, before) => {
      const row = [...rows.values()].find((r) => r.status === "approved" && r.autoMeta && r.autoMeta.addedAt < before);
      if (!row) return null;
      patch(row.id, { autoMeta: { ...row.autoMeta!, addedAt: now } });
      return structuredClone(get(row.id));
    },
    hold: async (id, reason, at) => {
      if (get(id).status !== "draft") return false;
      patch(id, { autoMeta: null, autoHeld: { reason, at } });
      return true;
    },
    release: async (id, addedAt, reason, at) => {
      if (get(id).status !== "approved" || get(id).autoMeta?.addedAt !== addedAt) return false;
      patch(id, { status: "draft", autoMeta: null, autoHeld: { reason, at } });
      return true;
    },
    markApplied: async (id) => {
      if (get(id).status !== "approved") return null;
      patch(id, { status: "applied" });
      return get(id);
    },
    ...over,
    approval: {
      readFactcheckMark: async () => null,
      saveOwnPageHash: async (id, hash, addedAt) => {
        const r = get(id);
        if (r.status !== "approved" || r.autoMeta?.addedAt !== addedAt) return false;
        patch(id, { autoMeta: { ...r.autoMeta, hashes: [...r.autoMeta.hashes, hash] } });
        return true;
      },
      addLinkedPageHash,
      ...approval,
    },
  };
}

const undo = (id: string) =>
  undoAutoAdd(id, {
    apply: applyDepsFor(root, false),
    getRow: async (i) => structuredClone(get(i)),
    saveUndo: async (i, u) => (patch(i, { autoMeta: { ...get(i).autoMeta!, undo: structuredClone(u) } }), true),
    finishUndo: async (i, finishedAt) => (patch(i, { status: "rejected", autoMeta: { ...get(i).autoMeta!, undo: { ...get(i).autoMeta!.undo!, finishedAt } } }), true),
    addLinkedPageHash,
    reindex: () => {},
    sleep: async () => {},
  });

/** Every file but `log.md`. */
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for await (const f of new Bun.Glob("**/*").scan({ cwd: root })) if (f !== "log.md") out[f] = await read(f);
  return out;
}
const logged = async (title: string) => (await read("log.md")).split(`] create | ${title}\n- via wiki-gardener, added without review`).length - 1;

/** The draft is back in, or never left, the queue: unmarked, with a reason. */
function expectHeld(id: string, reason: RegExp | string) {
  expect(get(id)).toMatchObject({ status: "draft", autoHeld: { at: clock } });
  expect(get(id).autoMeta ?? null).toBeNull();
  expect(get(id).autoHeld!.reason).toMatch(reason);
}

beforeEach(async () => {
  rows = new Map();
  clock = Date.now();
  globalThis.fetch = (async () => new Response("{}")) as unknown as typeof fetch; // the apply's reindex
  root = await testTempDir(path.join(tmpdir(), "auto-add-"));
  await runGit(root, ["init", "-q", "-b", "main"]);
  await git("config", "user.email", "t@example.com");
  await git("config", "user.name", "T");
  await git("config", "commit.gpgsign", "false");
  await write("index.md", "# Index\n\n## Sources\n\n- [[Other]] — a page\n");
  await write("log.md", "# Activity Log\n\n## [2026-01-01] ingest | Other\n- x\n");
  await write("sources/Other.mdx", page("Other", "aliases: [\"The Alias\"]\n"));
  await write(HOST, "---\ntitle: Host\n---\n\n# Host\n\nText.\n");
  await commitAll();
  __resetWikiCacheForTest();
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  __setReadonlyWikiRootsForTest();
  __setWikiReadonlyForTest();
  __resetWikiCacheForTest();
  __resetCommitQueueForTest();
  __resetWikiWriteQueueForTest();
  await rm(root, { recursive: true, force: true });
});

describe("a captured page goes in", () => {
  test("page, catalog line, «See also» and log entry in one commit that says so, and undo takes it out", async () => {
    const before = await snapshot();
    draft(A, { relatedPages: [{ title: "Host" }] });
    expect(await autoAddCaptured(bot(), A, deps())).toEqual({ outcome: "added", path: A });
    expect(get(A)).toMatchObject({ status: "applied", autoMeta: { addedAt: clock } });
    expect(get(A).autoMeta!.hashes).toHaveLength(1);
    expect(await read("index.md")).toContain("- [[Page A]]");
    expect(await read(HOST)).toContain("- [[Page A]]");
    expect(await logged("Page A")).toBe(1);
    expect(await dirty()).toBe("");
    expect(await git("log", "-1", "--format=%s")).toBe(`[source-drafter] add without review: ${A}`);

    expect(await undo(A)).toMatchObject({ outcome: "undone" });
    expect(await snapshot()).toEqual(before);
  });

  test("with the key absent nothing is touched, a half-done row included", async () => {
    draft(A);
    draft(B, { status: "approved", autoMeta: { addedAt: 1, hashes: [] } });
    const was = structuredClone([...rows]);
    const none = new Proxy({} as AutoAddDeps, { get: (_t, key) => { throw new Error(`read ${String(key)}`); } });
    expect(await autoAddCaptured(bot({ gardener: {} }), A, none)).toEqual({ outcome: "off" });
    expect(await autoAddCaptured(bot({ gardener: undefined }), A, none)).toEqual({ outcome: "off" });
    expect([...rows]).toEqual(was);
    expect(await exists(A)).toBe(false);
  });

  test("a row someone took first is left as they set it, whenever they took it", async () => {
    for (const status of ["approved", "rejected", "applied"] as WikiProposalStatus[]) {
      draft(A, { status });
      expect(await autoAddCaptured(bot(), A, deps())).toEqual({ outcome: "taken" });
      expect(get(A).status).toBe(status);
    }
    draft(A);
    const claim = async () => (patch(A, { status: "rejected" }), null);
    expect(await autoAddCaptured(bot(), A, deps({ claim }))).toEqual({ outcome: "taken" });
    expect(get(A)).toMatchObject({ status: "rejected" });
    expect(get(A).autoHeld).toBeUndefined();
    expect(await exists(A)).toBe(false);
  });
});

describe("a hold keeps the draft in the queue, with a reason", () => {
  const url = "https://youtu.be/PageA";
  const doc = { collection: YT, docId: "ai/Page A.md", title: "x", url };
  const earlier = (over: Partial<WikiProposal> = {}) => void draft("sources/Earlier.mdx", { status: "rejected", sourceDocs: [doc], ...over });

  type Hold = [name: string, reason: RegExp, arrange: () => unknown, over?: Partial<WikiProposal>];
  test.each(([
    ["a page under life/", /^Only new pages under sources\//, () => {}, { targetPath: "life/sources/Page A.mdx" }],
    ["an update", /^Only new pages under sources\//, () => {}, { mode: "update" }],
    ["another kind of page", /^Only new pages under sources\//, () => {}, { kind: "concept" }],
    ["a collection that is not listed", /^Captures from tiktok-summaries are not/, () => {}, { sourceDocs: [{ ...doc, collection: "tiktok-summaries" }] }],
    ["a row with no source", /^Captures from an unknown source are not/, () => {}, { sourceDocs: [] }],
    ...(["draft", "approved", "applied", "rejected", "stale", "error"] as WikiProposalStatus[]).map(
      (status): Hold => [`an earlier ${status} draft of the URL`, new RegExp(`earlier draft from the same source \\(sources/Earlier.mdx, ${status}\\)`), () => earlier({ status, sourceDocs: [{ ...doc, collection: "x-articles", docId: "other" }] })],
    ),
    ["the same URL written another way", /earlier draft/, () => earlier({ sourceDocs: [{ ...doc, docId: "other", url: "http://youtu.be/PageA/" }] })],
    ["an earlier draft of the document, with no URL", /earlier draft/, () => earlier({ sourceDocs: [{ ...doc, url: "" }] }), { sourceDocs: [{ ...doc, url: "" }] }],
    ["another draft for the page, whatever its case", /^Another draft for the same page/, () => draft("sources/page a.mdx", { kind: "concept", sourceDocs: [] })],
    ["a title undo cannot find again", /could not be undone/, () => {}, { draft: page("Page A #1") }],
    ["a title with a pipe", /could not be undone/, () => {}, { draft: page("Page | A") }],
    ["a title with a bracket", /could not be undone/, () => {}, { draft: page("Page [A]") }],
    ["a title with a backslash", /could not be undone/, () => {}, { draft: page("Page \\ A") }],
    ["another page's title", /^sources\/Other\.mdx already uses the name/, () => {}, { draft: page("other") }],
    ["another page's alias", /^sources\/Other\.mdx already uses the name/, () => {}, { draft: page("the alias") }],
    ["another page's title, when only the new file name is the same", /^concepts\/X\.md already uses/, () => write("concepts/X.md", page("Page A")), { draft: page("Page: A") }],
    ["a name taken since the wiki was last read", /^concepts\/X\.md already uses/, async () => { await getWikiIndex({ root }); await write("concepts/X.md", page("Page A")); }],
    ["another page's file name", /^concepts\/Page A\.mdx already uses the name/, () => write("concepts/Page A.mdx", page("Something else"))],
    ["another page's title in the other Unicode form", /^concepts\/Cafe\.md already uses/, () => write("concepts/Cafe.md", page("Caf\u00e9 Notes")), { draft: page("Cafe\u0301 Notes") }],
    ["a page that is there already", /^sources\/Page A\.mdx already uses the name/, () => write(A, page("Page A"))],
    ["a page the new one would hide", /already uses the name/, () => write("concepts/Page A.md", page("Page A"))],
    ["an unusual draft (every kind: `auto-add-rules.test.ts`)", /^Its frontmatter has a field that source pages do not have \(status\)$/, () => {}, { draft: page("Page A", "status: x\n") }],
    ...([
      ["its title", "[[page a]]", {}],
      ["its title, with words of its own", "[[Page A|that one]]", {}],
      ["its alias", "[[Later Name]]", { draft: page("Page A", "aliases: [Later Name]\n") }],
      ["its path", "[[sources/Page A]]", {}],
      ["its file", "[x](../sources/Page%20A.mdx)", {}],
      ["the title when the file name differs", "[[Page: A]]", { draft: page("Page: A") }],
      ["the file name when the title differs", "[[Page A]]", { draft: page("Page: A") }],
    ] as [string, string, Partial<WikiProposal>][]).map(
      ([name, link, over]): Hold => [`a link that waits for ${name}`, /^concepts\/Host\.md already links to a page with this name, which did not exist until now$/, async () => write(HOST, `${await read(HOST)}\nSee ${link}.\n`), over],
    ),
    ["a link in its path, spelled another way", /^concepts\/Host\.md already links/, async () => write(HOST, `${await read(HOST)}\nSee [[./sources//Page A.mdx#part]].\n`)],
    ["a link on a page that another one hides", /^concepts\/Host\.mdx already links/, () => write("concepts/Host.mdx", "# Hidden\n\n[[Page A]]\n")],
    ["a link in index.md that waits for its title", /^index\.md already links/, async () => write("index.md", `${await read("index.md")}- [[Page A]]\n`)],
    ["a read-only wiki", /read-only/i, () => __setReadonlyWikiRootsForTest([root])],
  ] as Hold[]).map(([name, reason, arrange, over]) => ({ name, reason, arrange, over })))("$name", async ({ reason, arrange, over }) => {
    await arrange();
    draft(A, over);
    const files = await snapshot();
    const claim = async () => { throw new Error("claimed"); };
    expect(await autoAddCaptured(bot(), A, deps({ claim }))).toMatchObject({ outcome: "held" });
    expectHeld(A, reason);
    expect(await snapshot()).toEqual(files);
  });

  test.each([
    ["https://x.com/karpathy/status/2001234567890123456", "https://x.com/karpathy/status/2001234567890123456?s=20"],
    ["https://x.com/karpathy/status/2001234567890123456", "https://x.com/i/status/2001234567890123456"],
    ["https://x.com/karpathy/article/2001234567890123456", "https://twitter.com/i/article/2001234567890123456"],
    ["https://www.youtube.com/watch?v=abcdefghijk", "https://youtu.be/abcdefghijk?t=5"],
    ["https://www.youtube.com/live/abcdefghijk?si=x", "https://www.youtube.com/watch?v=abcdefghijk"],
    ["https://youtu.be/abcdefghijk", "https://www.youtube-nocookie.com/embed/abcdefghijk"],
    ["https://blog.example.com/p", "https://blog.example.com/p?utm_source=x"],
    ["https://www.Example.com/p/", "http://example.com/p#part"],
    ["https://not a host/p", "https://not a host/p/"],
  ])("a page that was undone waits when %s comes back as %s", async (first, again) => {
    draft(A, { sourceDocs: [{ ...doc, docId: "ai/Page A.md", url: first }] });
    expect(await autoAddCaptured(bot(), A, deps())).toMatchObject({ outcome: "added" });
    expect(await undo(A)).toMatchObject({ outcome: "undone" });
    draft(B, { sourceDocs: [{ ...doc, docId: "health/Page B.md", url: again }] });
    await autoAddCaptured(bot(), B, deps());
    expectHeld(B, /earlier draft from the same source/);
  });

  test("two videos and two articles on one site are not one source", async () => {
    earlier({ sourceDocs: [{ ...doc, docId: "1", url: "https://www.youtube.com/watch?v=abcdefghijk" }] });
    draft("sources/Other article.mdx", { status: "applied", sourceDocs: [{ ...doc, docId: "2", url: "https://blog.example.com/a" }] });
    draft(A, { sourceDocs: [{ ...doc, url: "https://www.youtube.com/watch?v=abcdefghijK" }] });
    draft(B, { sourceDocs: [{ ...doc, docId: "3", url: "https://blog.example.com/b" }] });
    expect(await autoAddCaptured(bot(), A, deps())).toMatchObject({ outcome: "added" });
    expect(await autoAddCaptured(bot(), B, deps())).toMatchObject({ outcome: "added" });
  });

  test("two documents with no URL are not one source, and a synthesis over the document is no earlier draft", async () => {
    earlier({ sourceDocs: [{ ...doc, docId: "ai/Else.md", url: "" }] });
    draft("concepts/Topic.md", { kind: "concept", sourceDocs: [doc] });
    draft(A, { sourceDocs: [{ ...doc, url: "" }] });
    expect(await autoAddCaptured(bot(), A, deps())).toMatchObject({ outcome: "added" });
  });

  test("the same id in another collection is another document, and a settled row does not claim its path", async () => {
    earlier({ status: "applied", targetPath: A, sourceDocs: [{ ...doc, collection: "x-articles", url: "https://x.com/1" }] });
    draft(A, { id: "new" });
    expect(await autoAddCaptured(bot(), "new", deps())).toMatchObject({ outcome: "added" });
  });

  test("a normal draft goes in: every usual key, Callout, Verdict, code about components, a recorded fact-check, a long alias, no url", async () => {
    const today = todayOslo(Date.now());
    const doc = { collection: YT, docId: "ai/Page A.md", title: "x", url: "", factcheckSha256: "a".repeat(64) };
    const text =
      page("Page A", `aliases: ["${"å".repeat(120)}", Node.js]\ncreated: ${today}\nupdated: ${today}\ntags: [ai]\nsources: [https://example.com/a]\n`) +
      '\n<Callout type="note" title="T">\n\ntext\n\n</Callout>\n\nIs it so? <Verdict v="true">yes</Verdict>\n\n`<Fold>`\n\n```\n<Fold title="x">\n```\n\n' + FACTCHECK;
    draft(A, { draft: text, sourceDocs: [doc], createdAt: Date.now() });
    await write(HOST, `${await read(HOST)}\n\`[[Page A]]\`\n\n\`\`\`\n[[Page A]]\n\`\`\`\n`);
    await commitAll();
    expect(await autoAddCaptured(bot(), A, deps())).toEqual({ outcome: "added", path: A });
    expect(await read(A)).toContain(text.trimEnd());
  });

  test("a link in the root log.md holds nothing, one in another log.md does", async () => {
    await write("log.md", `${await read("log.md")}\n[[Page A]]\n`);
    draft(A);
    expect(await autoAddCaptured(bot(), A, deps())).toMatchObject({ outcome: "added" });
    await write("concepts/log.md", "[[Page B]]\n");
    draft(B);
    await autoAddCaptured(bot(), B, deps());
    expectHeld(B, /^concepts\/log\.md already links/);
  });

  test("a link counts exactly when the wiki's index would lead it to the new page", async () => {
    const links: [string, string, boolean][] = [
      ...["[[sources/Page A]]", "[[SOURCES/page a.MDX]]", "[[./sources/Page A]]", "[[sources//Page A.mdx]]", "[[sources/./Page A#x|y]]", "[[concepts/../sources/Page A]]", "[[Page A|the `code` one]]", "[the `code` one](../sources/Page%20A.mdx)"].map((l): [string, string, boolean] => [HOST, l, true]),
      ...["[[../sources/Page A]]", "[[/sources/Page A]]", "[[sources/Page%20A]]", "[[sources/Page A.md]]", "[[sources/Page A.mdx?q]]", "[[Page A.mdx]]", "[[./Page A]]"].map((l): [string, string, boolean] => [HOST, l, false]),
      ...["../sources/Page%20A.mdx", "./../sources//Page%20A.mdx#x", '../sources/page%20a.MDX "t"'].map((l): [string, string, boolean] => [HOST, `[x](${l})`, true]),
      ...["/sources/Page%20A.mdx", "sources/Page%20A.mdx", "../sources/Page%20A.mdx?q=1", "../sources/Page%20A"].map((l): [string, string, boolean] => [HOST, `[x](${l})`, false]),
      ["sources/Other.mdx", "[x](Page%20A.mdx)", true],
      ["index.md", "[x](./sources/Page%20A.mdx)", true],
    ];
    draft(A);
    const [found, leads]: [unknown[], unknown[]] = [[], []];
    for (const [on, link] of links) {
      const was = await read(on);
      await write(on, `${was}\nSee ${link}.\n`);
      found.push([on, link, (await pageWaitingFor(get(A), root, (await getWikiIndex({ root, refresh: true }))!)) === on]);
      await write(A, get(A).draft);
      leads.push([on, link, (await getWikiIndex({ root, refresh: true }))!.backlinks.get(A.toLowerCase())?.includes(on.toLowerCase()) ?? false]);
      await unlink(abs(A));
      await write(on, was);
    }
    expect(leads).toEqual(links);
    expect(found).toEqual(links);
  });

  test("a fact-check the draft does not carry, or that cannot be read", async () => {
    const mark = { checkedAt: 2, bad: 1, warn: 0, answerSha256: "a".repeat(64) };
    draft(A);
    await autoAddCaptured(bot(), A, deps({}, { readFactcheckMark: async () => mark }));
    expectHeld(A, /fact-check/);
    await autoAddCaptured(bot(), A, deps({}, { readFactcheckMark: async () => { throw new Error("down"); } }));
    expectHeld(A, /Could not read/);
  });

  test("a wiki that cannot be read", async () => {
    draft(A);
    await autoAddCaptured(bot({ wikiDir: path.join(root, "missing") }), A, deps());
    expectHeld(A, "The wiki could not be read");
  });
});

describe("a related page with changes nobody has committed", () => {
  const add = (rel = A) => {
    draft(rel, { relatedPages: [{ title: "Host" }, { title: "Other" }] });
    return autoAddCaptured(bot(), rel, deps());
  };

  test.each([
    ["an edit", async () => write(HOST, (await read(HOST)).replace("Text.", "Half a sent"))],
    ["a staged edit", async () => { await write(HOST, (await read(HOST)).replace("Text.", "Half a sent")); await git("add", HOST); }],
    ["a new page", async () => { await git("rm", "-q", "--cached", HOST); await git("commit", "-q", "-m", "x"); }],
    ["muninn's line and an edit", async () => write(HOST, `${(await read(HOST)).replace("Text.", "Half a sent")}\n## See also\n- [[Other]]\n`)],
  ])("%s: the new page goes in without that page's link, and the change stays as it was", async (_name, change) => {
    await change();
    const [text, status] = [await read(HOST), await dirty()];
    expect(await add()).toMatchObject({ outcome: "added" });
    expect(await read(HOST)).toBe(text);
    expect(await dirty()).toBe(status);
    expect(await read("sources/Other.mdx")).toContain("- [[Page A]]");
    expect(await undo(A)).toMatchObject({ outcome: "undone" });
  });

  test("a line someone saves while git is asked is still there: that page gets no link", async () => {
    const text = await read(HOST);
    const spawn = Bun.spawn as (...a: unknown[]) => unknown;
    const spy = spyOn(Bun, "spawn").mockImplementation(((...a: unknown[]) => {
      const args = a[0] as string[];
      if (args.includes("status") && args.at(-1)!.endsWith(HOST)) appendFileSync(abs(HOST), "theirs\n");
      return spawn(...a);
    }) as typeof Bun.spawn);
    try {
      expect(await add()).toMatchObject({ outcome: "added" });
    } finally {
      spy.mockRestore();
    }
    expect(await read(HOST)).toBe(`${text}theirs\n`);
    expect(await dirty()).toBe(`M ${HOST}`);
  });

  test("only lines muninn added: the link goes in, and all of them are committed", async () => {
    await write(HOST, `${await read(HOST)}\n## See also\n- [[Other]]\n- [[Elsewhere]]\n`);
    expect(await add()).toMatchObject({ outcome: "added" });
    expect(await read(HOST)).toContain("- [[Elsewhere]]\n- [[Page A]]\n");
    expect(await dirty()).toBe("");
  });

  test("a click on Approve still links and commits it", async () => {
    await write(HOST, (await read(HOST)).replace("Text.", "Half a sent"));
    draft(A, { relatedPages: [{ title: "Host" }] });
    const claim = async (id: string) => (patch(id, { status: "approved" }), structuredClone(get(id)));
    const { readFactcheckMark } = deps().approval;
    expect(await runApproval(get(A), { claim, readFactcheckMark, addLinkedPageHash, saveOwnPageHash: async () => true, getBots: () => [bot()] })).toMatchObject({ outcome: "applied" });
    expect(await read(HOST)).toContain("- [[Page A]]");
    expect(await dirty()).toBe("");
  });
});

describe("while the wiki's git waits for a person", () => {
  let origin = "";
  const pushing = () => bot({ wikiAutoCommit: { push: true, catalogKinds: ["concept", "source"] } });
  const originHead = async () => (await runGit(origin, ["rev-parse", "main"])).stdout;
  const MARK = "<".repeat(7);
  const markersInOrigin = async () => (await runGit(origin, ["show", "main:index.md"])).stdout.split(MARK).length - 1;

  beforeEach(async () => {
    origin = `${root}-origin.git`;
    await runGit(root, ["init", "-q", "--bare", "-b", "main", origin]);
    await git("remote", "add", "origin", origin);
    await git("push", "-q", "-u", "origin", "main");
  });
  afterEach(() => rm(origin, { recursive: true, force: true }));

  test("nothing is written, committed or pushed, and the draft is held", async () => {
    await openConflict(root, "index.md", "stash pop");
    const before = [await snapshot(), await read("log.md"), await unmerged(root), await git("rev-parse", "HEAD"), await originHead()];
    draft(A, { relatedPages: [{ title: "Host" }] });

    expect(await autoAddCaptured(pushing(), A, deps())).toMatchObject({ outcome: "held" });

    expectHeld(A, /^The wiki's git repository waits for a person: unmerged paths \(index\.md\)/);
    expect([await snapshot(), await read("log.md"), await unmerged(root), await git("rev-parse", "HEAD"), await originHead()]).toEqual(before);
    expect(await markersInOrigin()).toBe(0);
  });

  test("the held draft goes in with a click when the conflict is over", async () => {
    await openConflict(root, "index.md", "merge");
    draft(A);
    await autoAddCaptured(pushing(), A, deps());
    await git("merge", "--abort");
    const { claim, approval } = deps();
    // The approve route claims without `addedAt`.
    const approved = await runApproval(get(A), { ...approval, claim: async (id) => (await claim(id, clock), patch(id, { autoMeta: null }), structuredClone(get(id))), saveOwnPageHash: async () => true, getBots: () => [bot()] });
    expect(approved).toMatchObject({ outcome: "applied", commit: { committed: true } });
  });

  test("a half-done page is left for the capture after the conflict is over", async () => {
    draft(A);
    let stopped!: () => void;
    const reached = new Promise<void>((r) => (stopped = r));
    void autoAddCaptured(bot(), A, deps({ markApplied: () => (stopped(), new Promise(() => {})) }));
    await reached;
    clock += STRANDED_AFTER_MS + 1;
    await openConflict(root, "index.md", "merge");

    expect(await autoAddCaptured(bot(), null, deps())).toEqual({ outcome: "off" });
    expect(get(A).status).toBe("approved");
    expect(get(A).autoMeta!.hashes).toEqual([sha256(await read(A))]);
    expect(await unmerged(root)).not.toBe("");

    await git("merge", "--abort");
    clock += STRANDED_AFTER_MS + 1;
    await autoAddCaptured(bot(), null, deps());
    expect(get(A).status).toBe("applied");
  });
});

describe("an apply that refuses gives the draft back, with a reason", () => {
  /** `then` happens between the checks and the apply. */
  const claimThen = (then: () => unknown): Partial<AutoAddDeps> => {
    const { claim } = deps();
    return { claim: async (id, at) => { const row = await claim(id, at); await then(); return row; } };
  };

  test.each<[string, RegExp, () => Partial<AutoAddDeps>]>([
    ["a page landed at the path", /^Another page stands at/, () => claimThen(() => write(A, "# Mine\n"))],
    ["a page that would hide it landed", /already owns the page name/, () => claimThen(async () => { await write("concepts/Page A.md", page("Page A")); __resetWikiCacheForTest(); })],
    ["the wiki became read-only", /read-only/i, () => claimThen(() => __setReadonlyWikiRootsForTest([root]))],
    ["the page cannot be written", /^write failed/, () => claimThen(async () => { await rename(abs("sources"), abs("was")); await write("sources", "a file"); })],
  ])("%s", async (_name, reason, over) => {
    draft(A);
    expect(await autoAddCaptured(bot(), A, deps(over()))).toMatchObject({ outcome: "held" });
    expectHeld(A, reason);
    expect(await dirty()).not.toContain("log.md");
  });

  test("the page's hash cannot be saved, so nothing is written", async () => {
    draft(A);
    await autoAddCaptured(bot(), A, deps({}, { saveOwnPageHash: async () => { throw new Error("db down"); } }));
    expectHeld(A, /hash could not be recorded: db down/);
    expect(await dirty()).toBe("");
  });

  test("the page's hash is saved for this claim, not for one another run has taken over", async () => {
    draft(A);
    const saved: unknown[] = [];
    await autoAddCaptured(bot(), A, deps({}, { saveOwnPageHash: async (...args) => (saved.push(args), false) }));
    expect(saved).toEqual([[A, sha256(get(A).draft), clock]]);
  });

  test("a row another run settled first is not reported as added by this one", async () => {
    draft(A);
    expect(await autoAddCaptured(bot(), A, deps({ markApplied: async () => null }))).toEqual({ outcome: "taken" });
  });

  test("a claim another run has renewed is not given back by the first", async () => {
    draft(A);
    const saveOwnPageHash = async () => (patch(A, { autoMeta: { addedAt: clock + 1, hashes: [] } }), false);
    expect(await autoAddCaptured(bot(), A, deps({}, { saveOwnPageHash }))).toEqual({ outcome: "taken" });
    expect(get(A)).toMatchObject({ status: "approved", autoMeta: { addedAt: clock + 1 } });
  });
});

describe("a run that was stopped", () => {
  const never = new Promise<never>(() => {});
  /** The files an add writes, in order. */
  const WRITES = [A, "log.md", "index.md", HOST];

  /** Start adding A and stop for good at one step, as a restart would. */
  async function stopAt(step: string, id = A, over: Partial<WikiProposal> = {}): Promise<void> {
    draft(id, { relatedPages: [{ title: "Host" }], ...over });
    let stopped!: () => void;
    const reached = new Promise<void>((r) => (stopped = r));
    const stop = () => (stopped(), never);
    const real = Bun.write;
    const spy = spyOn(Bun, "write").mockImplementation(((dest: string, text: string) => (dest === abs(step) ? stop() : real(dest, text))) as typeof Bun.write);
    void autoAddCaptured(bot(), id, deps(step === "row" ? { markApplied: stop } : {}, step === "hash" ? { saveOwnPageHash: stop } : {}));
    await reached;
    spy.mockRestore();
    __resetWikiWriteQueueForTest(); // the process is gone, and its queue with it
    __resetCommitQueueForTest();
    __resetWikiCacheForTest();
    if (await exists(WIKI_LOCK_BASENAME)) await utimes(abs(WIKI_LOCK_BASENAME), 0, 0); // it was left long ago
    expect(get(id).status).toBe("approved");
  }
  const later = () => void (clock += STRANDED_AFTER_MS + 1);
  /** The next capture. Its page links from A, so it would change A if it went first. */
  const captureB = () => {
    draft(B, { relatedPages: [{ title: "Page A" }] });
    return autoAddCaptured(bot(), B, deps());
  };

  test("the stops below are every write an add makes", async () => {
    const seen: string[] = [];
    const real = Bun.write;
    const spy = spyOn(Bun, "write").mockImplementation(((dest: string, text: string) => (seen.push(path.relative(root, dest)), real(dest, text))) as typeof Bun.write);
    draft(A, { relatedPages: [{ title: "Host" }] });
    await autoAddCaptured(bot(), A, deps());
    spy.mockRestore();
    expect(seen).toEqual(WRITES);
  });

  test.each(["hash", ...WRITES.slice(1), "commit", "row"])("stopped before %s: the next capture finishes it, and both can be undone", async (step) => {
    const before = await snapshot();
    await stopAt(step === "commit" ? "row" : step);
    if (step === "commit") await git("reset", "-q", "HEAD~1");
    later();
    expect(await captureB()).toEqual({ outcome: "added", path: B });
    expect(get(A)).toMatchObject({ status: "applied", autoMeta: { addedAt: clock } });
    expect(await logged("Page A")).toBe(1);
    expect(await read("index.md")).toContain("- [[Page A]]");
    expect(await read(HOST)).toContain("- [[Page A]]");
    expect(await dirty()).toBe("");
    expect(await undo(A)).toMatchObject({ outcome: "undone" });
    expect(await undo(B)).toMatchObject({ outcome: "undone" });
    expect(await snapshot()).toEqual(before);
  });

  test("what yesterday's run left is committed and not logged twice, also when the new capture is held", async () => {
    await stopAt("row");
    await git("reset", "-q", "HEAD~1");
    await write("log.md", (await read("log.md")).replace(/## \[[\d-]+\] create/, "## [2026-01-02] create"));
    later();
    draft("life/sources/Film.mdx");
    expect(await autoAddCaptured(bot(), "life/sources/Film.mdx", deps())).toMatchObject({ outcome: "held" });
    expect(get(A).status).toBe("applied");
    expect(await logged("Page A")).toBe(1);
    expect(await dirty()).toBe("");
  });

  test("stopped before the page was written, it waits for a click, and so does the page someone moved or deleted", async () => {
    await stopAt(A);
    later();
    expect(await captureB()).toMatchObject({ outcome: "added" });
    expectHeld(A, /is not there now\. It was never written, or someone has moved or deleted it/);
    expect(await exists(A)).toBe(false);

    // Each round has its own: a page removed by hand leaves links that hold the next one.
    const thirds = ["sources/Page C.mdx", "sources/Page D.mdx"];
    for (const away of [() => unlink(abs(A)), async () => { await mkdir(abs("concepts"), { recursive: true }); await rename(abs(A), abs("concepts/Page A.mdx")); }]) {
      const third = thirds.shift()!;
      rows.clear();
      await stopAt("log.md");
      await away();
      later();
      draft(third);
      await autoAddCaptured(bot(), third, deps());
      expectHeld(A, /is not there now/);
      expect(await exists(A)).toBe(false);
    }
  });

  test("a page changed since goes back to the queue as it stands", async () => {
    await stopAt("log.md");
    await write(A, page("Page A") + "\nMy note.\n");
    later();
    await captureB();
    expectHeld(A, /this one was changed before muninn had finished/);
    expect(await read(A)).toContain("My note.");
  });

  test("a capture that made no draft finishes it too", async () => {
    await stopAt("log.md");
    later();
    expect(await autoAddCaptured(bot(), null, deps())).toEqual({ outcome: "off" });
    expect(get(A).status).toBe("applied");
    expect(await logged("Page A")).toBe(1);
    expect(await dirty()).toBe("");
  });

  test("a «See also» line another apply adds while this one waits its turn is still muninn's", async () => {
    await stopAt("log.md");
    later();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let waiting!: () => void;
    const taken = new Promise<void>((r) => (waiting = r));
    const { takeStranded } = deps();
    const other = runWikiWriteExclusive(root, async () => {
      await held;
      const before = await read(A);
      const after = `${before}\n## See also\n\n- [[Other]]\n`;
      await addLinkedPageHash("autobot", A, sha256(before), sha256(after));
      await write(A, after);
    });
    const finishing = autoAddCaptured(bot(), null, deps({ takeStranded: async (...a) => { const row = await takeStranded(...a); waiting(); return row; } }));
    await taken;
    await Bun.sleep(20); // it is in the queue behind the other one
    release();
    await Promise.all([other, finishing]);
    expect(get(A).status).toBe("applied");
    expect(await read(A)).toContain("- [[Other]]");
  });

  test("two half-done pages that share index.md and a related page are both committed, and both can be undone", async () => {
    const before = await snapshot();
    await stopAt("row");
    await stopAt("row", B);
    await git("reset", "-q", "HEAD~2");
    later();
    await autoAddCaptured(bot(), null, deps());
    expect([get(A).status, get(B).status]).toEqual(["applied", "applied"]);
    expect(await dirty()).toBe("");
    expect(await undo(A)).toMatchObject({ outcome: "undone" });
    expect(await undo(B)).toMatchObject({ outcome: "undone" });
    expect(await snapshot()).toEqual(before);
  });

  test.each([
    ["no newline at the end", "# Host\n\nText."],
    ["blank lines at the end", "# Host\n\nText.\n\n\n"],
    ["Windows line ends", "# Host\r\n\r\nText.\r\n"],
    ["an empty See also section", "# Host\n\n## See also\n"],
  ])("a related page with %s is committed too", async (_name, text) => {
    await write(HOST, `---\ntitle: Host\n---\n\n${text}`);
    await commitAll();
    await stopAt("row");
    await git("reset", "-q", "HEAD~1");
    later();
    await autoAddCaptured(bot(), null, deps());
    expect(await read(HOST)).toContain("- [[Page A]]");
    expect(await dirty()).toBe("");
  });

  test("a person's Approve on a half-done row whose page is gone writes the page", async () => {
    await stopAt("log.md");
    await unlink(abs(A));
    const { saveOwnPageHash } = deps().approval;
    const approved = await runApproval(get(A), {
      claim: async () => null, getBots: () => [bot()], readFactcheckMark: async () => null, addLinkedPageHash,
      saveOwnPageHash: (id, hash) => saveOwnPageHash(id, hash, get(id).autoMeta!.addedAt),
    });
    expect(approved).toMatchObject({ claimed: true, outcome: "applied" });
    expect(await read(A)).toBe(get(A).draft);
  });

  test("a page removed while this one waits its turn is not written again", async () => {
    await stopAt("log.md");
    later();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const other = runWikiWriteExclusive(root, () => held.then(() => unlink(abs(A))));
    const finishing = autoAddCaptured(bot(), null, deps());
    await Bun.sleep(200);
    release();
    await Promise.all([other, finishing]);
    expectHeld(A, /is not there now/);
    expect(await exists(A)).toBe(false);
  });

  test("index.md is left alone in a wiki that does not list source pages there", async () => {
    await stopAt("log.md");
    await write("index.md", `${await read("index.md")}\nHalf a thought\n`);
    later();
    await autoAddCaptured(bot({ wikiAutoCommit: { push: false } }), null, deps());
    expect(get(A).status).toBe("applied");
    expect(await dirty()).toBe("M index.md");
  });

  test("a row another run takes over while this one waits is left to that run", async () => {
    await stopAt("log.md");
    later();
    const { takeStranded } = deps();
    let taken = false;
    const takeOver = async (...a: Parameters<typeof takeStranded>) => {
      if (taken) return null;
      const row = await takeStranded(...a);
      const text = `${await read(A)}\n## See also\n\n- [[Other]]\n`;
      await write(A, text);
      patch(A, { autoMeta: { addedAt: clock + 1, hashes: [...get(A).autoMeta!.hashes, sha256(text)] } });
      taken = true;
      return row;
    };
    await autoAddCaptured(bot(), null, deps({ takeStranded: takeOver }));
    expect(get(A)).toMatchObject({ status: "approved", autoMeta: { addedAt: clock + 1 } });
  });

  test("edits made after the commit are left to the person who made them", async () => {
    await stopAt("row");
    await write("index.md", `${await read("index.md")}\nHalf a thought\n`);
    await write(HOST, `${await read(HOST)}\nHalf a thought\n`);
    later();
    await autoAddCaptured(bot(), null, deps());
    expect(get(A).status).toBe("applied");
    expect((await dirty()).split("\n").map((l) => l.trim().replace(/^M +/, "")).sort()).toEqual([HOST, "index.md"]);
    expect(await git("show", "HEAD:index.md")).not.toContain("Half a thought");
  });

  test("its own line on a related page someone has edited since is left, uncommitted, to that person", async () => {
    await stopAt("row");
    await git("reset", "-q", "HEAD~1");
    await write(HOST, (await read(HOST)).replace("Text.", "Half a sent"));
    later();
    await autoAddCaptured(bot(), null, deps());
    expect(get(A).status).toBe("applied");
    expect(await dirty()).toBe(`M ${HOST}`);
    expect(await read(HOST)).toContain("- [[Page A]]");
  });

  test("a page another apply added a «See also» line to is still muninn's", async () => {
    await stopAt("log.md");
    // B goes in while A is too young to be taken over.
    expect(await captureB()).toMatchObject({ outcome: "added" });
    expect(await read(A)).toContain("- [[Page B]]");
    later();
    draft("sources/Page C.mdx");
    await autoAddCaptured(bot(), "sources/Page C.mdx", deps());
    expect(get(A).status).toBe("applied");
    expect(await read(A)).toContain("- [[Page B]]");
    expect(await undo(A)).toMatchObject({ outcome: "undone" });
  });

  test("a row that wrote nothing meets every check again", async () => {
    await stopAt("hash");
    await write("concepts/Late.md", page("Page A"));
    later();
    await captureB();
    expectHeld(A, /^concepts\/Late\.md already uses the name/);
    expect(await exists(A)).toBe(false);
  });

  test("a claim under 10 minutes old, and a person's click however old, are left alone", async () => {
    await stopAt("log.md");
    clock += STRANDED_AFTER_MS;
    draft("sources/Clicked.mdx", { status: "approved" });
    const was = structuredClone(get(A));
    await captureB();
    expect(get(A).status).toBe("approved");
    expect(get(A).autoMeta!.addedAt).toBe(was.autoMeta!.addedAt);
    expect(get("sources/Clicked.mdx")).toMatchObject({ status: "approved" });
    expect(await exists("sources/Clicked.mdx")).toBe(false);
  });

  test.each([
    ["undone", async () => expect(await undo(A)).toMatchObject({ outcome: "undone" })],
    ["removed by hand", async () => { await git("revert", "--no-edit", "HEAD"); await write("log.md", await git("show", "HEAD~1:log.md")); await commitAll(); }],
  ] as [string, () => Promise<void>][])("the log entry of an earlier page with the same title, %s since, does not count as this one's", async (_name, remove) => {
    draft(A, { id: "earlier" });
    await autoAddCaptured(bot(), "earlier", deps());
    rows.set(A, get("earlier")); // `undo` finds a row by its path
    await remove();
    rows.clear();
    __resetWikiCacheForTest();
    await stopAt("log.md", A, { sourceDocs: [{ collection: YT, docId: "ai/Another.md", title: "Page A", url: "https://youtu.be/another-one" }] });
    later();
    await autoAddCaptured(bot(), null, deps());
    expect(get(A).status).toBe("applied");
    expect(await logged("Page A")).toBe(2);
    expect(await read("log.md")).toContain(`added without review from ${YT}/ai/Another.md\n`);
  });

  test("a failure to finish the old page does not stop the new one", async () => {
    draft(B);
    const takeStranded = async () => { throw new Error("db down"); };
    expect(await autoAddCaptured(bot(), B, deps({ takeStranded }))).toEqual({ outcome: "added", path: B });
  });
});

describe("another process works on the same wiki", () => {
  test("an add and an undo wait for the wiki's lock file", async () => {
    draft(A);
    for (const run of [() => autoAddCaptured(bot(), A, deps()), () => undo(A)]) {
      const lock = await takeWikiWriteLock(root, { op: "test" });
      if (!lock.ok) throw new Error(lock.reason);
      const before = await exists(A);
      const running = run();
      await Bun.sleep(300);
      expect(await exists(A)).toBe(before);
      lock.lock!.release();
      await running;
      expect(await exists(A)).toBe(!before);
    }
  });

  test.each([".git/index.lock", ".git/refs/heads/main.lock"])("a commit waits for the other's git to give up %s", async (gitLock) => {
    draft(A);
    await write(gitLock, "");
    const adding = autoAddCaptured(bot(), A, deps());
    while (!(await read("log.md")).includes("Page A")) await Bun.sleep(20);
    await Bun.sleep(400);
    await unlink(abs(gitLock));
    expect(await adding).toMatchObject({ outcome: "added" });
    expect(await dirty()).toBe("");
  });

  test("two processes adding at once lose no log entry, catalog line, link or commit", async () => {
    const script = path.join(root, "..", `${path.basename(root)}-add.ts`);
    await Bun.write(script, `
      globalThis.fetch = async () => new Response("{}");
      const { autoAddCaptured } = await import(${JSON.stringify(path.join(import.meta.dir, "auto-add.ts"))});
      const [root, name] = process.argv.slice(2);
      const bot = { name: "autobot", wikiDir: root, wikiAutoCommit: { push: false, catalogKinds: ["source"] }, gardener: { autoApply: { collections: ["${YT}"] } } };
      for (let i = 1; i <= 5; i++) {
        const title = name + " " + i;
        let row = { id: title, botName: "autobot", wikiName: null, topicKey: title, kind: "source", mode: "create", status: "draft", targetPath: "sources/" + title + ".mdx",
          draft: "---\\ntype: source\\ntitle: " + title + "\\n---\\n\\n# " + title + "\\n\\nBody.\\n", baseHash: null, relatedPages: [{ title: "Host" }],
          sourceDocs: [{ collection: "${YT}", docId: title, title, url: "https://example.com/" + encodeURIComponent(title) }] };
        const r = await autoAddCaptured(bot, title, {
          now: Date.now, getRow: async () => row, otherRows: async () => [], takeStranded: async () => null, hold: async () => true, release: async () => true,
          claim: async (_id, addedAt) => (row = { ...row, status: "approved", autoMeta: { addedAt, hashes: [] } }),
          markApplied: async () => row,
          approval: { readFactcheckMark: async () => null, saveOwnPageHash: async () => true, addLinkedPageHash: async () => false },
        });
        if (r.outcome !== "added") { console.error(JSON.stringify(r)); process.exit(1); }
      }
    `);
    try {
      const run = (name: string) => runProc(["bun", "--no-env-file", script, root, name], 60_000, "auto-add test", { processGroup: true });
      const done = await Promise.all([run("Left"), run("Right")]);
      expect(done.map((r) => [r.exitCode, r.stderr])).toEqual([[0, ""], [0, ""]]);
    } finally {
      await unlink(script);
    }
    const titles = ["Left", "Right"].flatMap((n) => [1, 2, 3, 4, 5].map((i) => `${n} ${i}`));
    const [index, host] = [await read("index.md"), await read(HOST)];
    expect(titles.filter((t) => !index.includes(`- [[${t}]]`))).toEqual([]);
    expect(titles.filter((t) => !host.includes(`- [[${t}]]`))).toEqual([]);
    expect(await Promise.all(titles.map(logged))).toEqual(titles.map(() => 1));
    expect(await dirty()).toBe("");
  }, 70_000);
});
