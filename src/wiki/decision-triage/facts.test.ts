/** Facts as of a date, against real git repos: nothing written after the moment
 *  reaches them, and a card's label cannot change a byte of them. */

import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { tmpdir } from "node:os";
import path from "node:path";
import type { WikiAnswerVersion } from "../../db/wiki-answers.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { readBaselineCards } from "./baseline.ts";
import type { WikiIndex } from "../store.ts";
import { answeredByChoice, commitView, gatherCardFacts, gatherPageFacts, liveAnswers, liveView, logEntriesNaming, readPageText, type GatherContext } from "./facts.ts";
import { parseRepoRoots, realGit, resolveRepo, type GitRun } from "./git.ts";
import { renderBatch } from "./prompt.ts";
import { MEMORY_GUARD_REASON, overRss } from "./run.ts";
import { gatherReplay, messageMoments, replayBatches, replayCounts, replayDigest, ReplayRefused, runReplay, type ReplayDeps } from "./replay.ts";
import { readBaselineLabels } from "./baseline.ts";
import { replayLogPath } from "./log.ts";
import { DECISION_TRIAGE_PROMPT_VERSION, replayKey, type CardLine, type LogLine } from "./schema.ts";
import { commitAt, git, mergeAt, pushMain, repoWithOrigin, write } from "./test-repo.ts";

const TIMED_OUT = { ok: false, stdout: "", stderr: "git grep timed out after 15000 ms", timedOut: true };
const GIT_ERROR = { ok: false, stdout: "", stderr: "fatal: bad object" };
/** Real git, except calls `when` picks. */
const failing = (when: (args: readonly string[]) => boolean, res: Awaited<ReturnType<GitRun>> = GIT_ERROR): GitRun => (cwd, args, opts) => (when(args) ? Promise.resolve(res) : realGit(cwd, args, opts));

const PAGE = (extra = "") => `---
title: Testplan
plan_status: in-flight
repos: [code, nowhere]
---
# Testplan

<NextMoves>
<Lane kind="waiting" who="Eier" since="2026-10-02">
- Svar på O1.
</Lane>
</NextMoves>

<Question id="O1" choices="A|B">
Skal \`needle_token\` og \`src/a.ts\` bort?

**Recommendation: A.** Fordi.
</Question>

<DecisionLog>
- **O1** — Åpent.
- **D1** — Vi valgte ramme. Eier, 01.10.2026.${extra}
</DecisionLog>
`;

let wiki: string;
let codeRoot: string;
let first: string;
let second: string;
let linkWiki: string;
let linkCommit: string;
const CUT = Date.parse("2026-10-05T12:00:00Z");

beforeAll(() => {
  const root = testTempDirSync(path.join(tmpdir(), "triage-facts-"));
  wiki = path.join(root, "wiki");
  codeRoot = path.join(root, "src");
  repoWithOrigin(wiki, path.join(root, "bare"), "wiki");
  write(wiki, "plans/testplan.mdx", PAGE());
  write(wiki, "notes/linker.md", "Se [[testplan]].\n");
  write(wiki, "log.md", "## [2026-10-01] plan | Testplan — [[testplan]]\n\nStart.\n");
  first = commitAt(wiki, "2026-10-01T10:00:00Z", "add the plan");
  write(wiki, "plans/testplan.mdx", PAGE("\n- **D2** — LATER DECISION. Eier, 06.10.2026."));
  write(wiki, "notes/late-linker.md", "Se [[testplan]].\n");
  write(wiki, "log.md", "## [2026-10-06] plan | LATE ENTRY — [[testplan]]\n\n## [2026-10-01] plan | Testplan — [[testplan]]\n\nStart.\n");
  second = commitAt(wiki, "2026-10-06T10:00:00Z", "later");

  const code = path.join(codeRoot, "code");
  repoWithOrigin(code, path.join(root, "bare"), "code");
  write(code, "src/a.ts", `const needle_token = 1;\n${"// x\n".repeat(3)}`);
  commitAt(code, "2026-10-03T10:00:00Z", "code before the moment");
  write(code, "src/late.ts", "const needle_token = 2;\n");
  commitAt(code, "2026-10-07T10:00:00Z", "code after the moment");
  pushMain(code);

  // A feature branch's commit dated before the cut, merged after it.
  const merged = path.join(codeRoot, "merged");
  repoWithOrigin(merged, path.join(root, "bare"), "merged");
  write(merged, "src/main.ts", "const main_token = 1;\n");
  commitAt(merged, "2026-10-03T10:00:00Z", "main before the moment");
  git(merged, "switch", "-q", "-c", "feature");
  write(merged, "src/feature.ts", "const feature_token = 1;\n");
  commitAt(merged, "2026-10-04T10:00:00Z", "feature before the moment");
  git(merged, "switch", "-q", "main");
  mergeAt(merged, "2026-10-06T10:00:00Z", "feature", "merge after the moment");
  pushMain(merged);

  linkWiki = path.join(root, "link-wiki");
  repoWithOrigin(linkWiki, path.join(root, "bare"), "link-wiki");
  write(linkWiki, "plans/teststem.mdx", "# Siden\n\nSe [[teststem]] selv.\n");
  const links: Record<string, string> = {
    "notes/wl-bare.md": "Se [[teststem]].",
    "notes/wl-path.md": "Se [[plans/teststem]].",
    "notes/wl-label.md": "Se [[plans/teststem|merkelapp]].",
    "notes/wl-heading.md": "Se [[plans/teststem#overskrift]].",
    "notes/wl-case.md": "Se [[Plans/TestStem]].",
    "notes/wl-årsak.md": "Se [[teststem]].",
    "plans/md-sibling.md": "Se [her](./teststem.mdx).",
    "archive/md-up.md": "Se [her](../plans/teststem.mdx).",
    "md-root.md": "Se [her](plans/teststem.mdx).",
    "notes/plain.md": "Se plans/teststem.mdx.",
    "notes/no-longer.md": "Se [[teststem-longer]].",
    "notes/no-longer-path.md": "Se [[plans/teststem-longer]].",
    "notes/no-other-page.md": "Se [her](./teststem.mdx).",
    "notes/no-mention.md": "Ordet teststem i prosa.",
    "notes/no-deeper.md": "Se archive/plans/teststem.mdx og plans/teststem.mdx-gammel.",
    "plans/teststem.txt": "[[teststem]]",
  };
  for (const [rel, text] of Object.entries(links)) write(linkWiki, rel, `${text}\n`);
  write(linkWiki, "log.md", "## [2026-10-01] plan | [[plans/teststem]]\n");
  // Mentions sorting ahead of the one link, more of them than the linker cap.
  for (let i = 0; i < 25; i++) write(linkWiki, `aaa/mention-${i}.md`, "Ordet crowded i prosa.\n");
  write(linkWiki, "plans/crowded.mdx", "# Trang\n");
  write(linkWiki, "zzz/late-link.md", "Se [[crowded]].\n");
  // More real links than the cap.
  write(linkWiki, "plans/popular.mdx", "# Populær\n");
  for (let i = 0; i < 25; i++) write(linkWiki, `pop/l${String(i).padStart(2, "0")}.md`, "Se [[popular]].\n");
  linkCommit = commitAt(linkWiki, "2026-10-01T10:00:00Z", "the link forms");
});

const version = (over: Partial<WikiAnswerVersion>): WikiAnswerVersion => ({
  answerId: "a1",
  version: 1,
  wiki: "w",
  relPath: "plans/testplan.mdx",
  questionId: "O1",
  author: { userId: null, oid: null, navIdent: null, name: "Eier" },
  choice: "A",
  body: "",
  questionHash: "h",
  createdAt: CUT - 3_600_000,
  exportedAt: null,
  redactedAt: null,
  ...over,
});

function ctx(answers: WikiAnswerVersion[] = [], git: GitRun = realGit): GatherContext {
  const roots = parseRepoRoots(codeRoot);
  return {
    git,
    repo: (name) => resolveRepo(name, roots, realGit, { fetch: false }),
    answers,
    owner: "Eier (X123456)",
    groups: new Map(),
  };
}

async function asOf(commit: string, cutMs: number, answers: WikiAnswerVersion[] = [], git: GitRun = realGit) {
  const view = commitView(wiki, commit, cutMs, realGit);
  const read = readPageText("plans/testplan.mdx", (await view.readPage("plans/testplan.mdx"))!);
  const gathered = await gatherCardFacts({ wiki: "w", relPath: read.relPath, id: "O1", answeredAt: new Date(cutMs).toISOString(), commit }, read, view, ctx(answers, git));
  return { gathered, page: await gatherPageFacts(read, view) };
}

describe("facts as of a date", () => {
  test("the page, its log, its links and its code stop at the moment", async () => {
    const { gathered, page } = await asOf(first, CUT);
    const text = JSON.stringify({ gathered, page });
    expect(text).not.toContain("LATER DECISION");
    expect(text).not.toContain("LATE ENTRY");
    expect(text).not.toContain("late-linker");
    expect(text).not.toContain("src/late.ts");
    expect(text).not.toContain("code after the moment");
    expect(page.decisionLog.map((d) => d.id)).toEqual(["O1", "D1"]);
    expect(page.linkedFrom.map((l) => l.relPath)).toEqual(["notes/linker.md"]);
    expect(page.linkedFrom[0]!.date).toBe("2026-10-01");
    expect(page.logEntries).toHaveLength(1);
    expect(page.status).toBe("in-flight");
  });

  test("the card carries its facts: body, choices, recommendation, owner, lane, added commit, code", async () => {
    const { gathered } = await asOf(first, CUT);
    const c = gathered.card;
    expect(c.choices).toEqual(["A", "B"]);
    expect(c.recommendation).toBe("A");
    expect(c.owner).toBe("Eier");
    expect(c.ownerAsked).toBe(true);
    expect(c.waitingLanes).toEqual([{ who: "Eier", role: null, since: "2026-10-02" }]);
    expect(c.addedCommit).toMatchObject({ sha: first, subject: "add the plan" });
    const code = c.repos.find((r) => r.repo === "code")!;
    expect(code.ref).toBe("origin/main");
    expect(code.tipDate).toStartWith("2026-10-03");
    expect(code.subjectsSinceCard!.join("\n")).toContain("code before the moment");
    const needle = code.code!.find((x) => x.token === "needle_token")!;
    expect(needle.grep).toHaveLength(1);
    expect(code.code!.find((x) => x.token === "src/a.ts")!.pathLastChanged).toContain("code before the moment");
    expect(c.repos.find((r) => r.repo === "nowhere")).toEqual({ repo: "nowhere", found: false, notFoundBecause: "no such folder under the roots" });
    expect(gathered.codeFacts).toBe(true);
  });

  test("a later commit read later does see the later text", async () => {
    const { page } = await asOf(second, Date.parse("2026-10-08T00:00:00Z"));
    expect(page.decisionLog.map((d) => d.id)).toContain("D2");
    expect(page.linkedFrom.map((l) => l.relPath)).toContain("notes/late-linker.md");
  });

  test("a card naming no token gets commit subjects only", async () => {
    const view = commitView(wiki, first, CUT, realGit);
    const read = readPageText("plans/testplan.mdx", PAGE().replace("`needle_token` og `src/a.ts`", "det"));
    const { card } = await gatherCardFacts({ wiki: "w", relPath: read.relPath, id: "O1", answeredAt: null, commit: first }, read, view, ctx());
    const code = card.repos.find((r) => r.repo === "code")!;
    expect(code.code).toEqual([]);
    expect(code.subjectsSinceCard!.length).toBeGreaterThan(0);
  });
});

describe("the page slot's moment", () => {
  test("a commit's page facts say when that commit was made", async () => {
    const { page } = await asOf(first, CUT);
    expect(page.asOf).toBe("2026-10-01T10:00:00.000Z");
  });
});

describe("the ref's tip then follows the branch, not a merged-in feature", () => {
  const mergedPage = `---\ntitle: T\nrepos: [merged]\n---\n# T\n\n<Question id="O1" choices="A|B">\nSkal \`feature_token\` bort?\n</Question>\n`;
  const read = async (cutMs: number) => {
    const view = commitView(wiki, first, cutMs, realGit);
    const page = readPageText("plans/testplan.mdx", mergedPage);
    const { card } = await gatherCardFacts({ wiki: "w", relPath: page.relPath, id: "O1", answeredAt: new Date(cutMs).toISOString(), commit: first }, page, view, ctx());
    return card.repos[0]!;
  };

  test("a feature commit dated before the cut and merged after it is not there yet", async () => {
    const repo = await read(CUT);
    expect(repo.tipDate).toStartWith("2026-10-03");
    expect(repo.code).toEqual([]);
    expect(repo.subjectsSinceCard!.map((s) => s.replace(/^\S+ \S+ /, ""))).toEqual(["main before the moment"]);
  });

  test("after the merge, the feature's file and its own subject are there", async () => {
    const repo = await read(Date.parse("2026-10-07T00:00:00Z"));
    expect(repo.tipDate).toStartWith("2026-10-06");
    expect(repo.code!.map((c) => c.token)).toEqual(["feature_token"]);
    expect(repo.subjectsSinceCard!.map((s) => s.replace(/^\S+ \S+ /, ""))).toEqual(["merge after the moment", "feature before the moment", "main before the moment"]);
  });
});

describe("a search that failed is not a search that found nothing", () => {
  const codeRepo = (g: Awaited<ReturnType<typeof asOf>>["gathered"]) => g.card.repos.find((r) => r.repo === "code")!;

  test("a grep that timed out marks its token", async () => {
    const { gathered } = await asOf(first, CUT, [], failing((a) => a[0] === "grep" && a.includes("needle_token"), TIMED_OUT));
    const entry = codeRepo(gathered).code!.find((c) => c.token === "needle_token");
    expect(entry).toEqual({ token: "needle_token", grep: [], searchFailed: "timed out" });
    expect(codeRepo(gathered).code!.find((c) => c.token === "src/a.ts")!.searchFailed).toBeUndefined();
  });

  test("a grep git could not run marks its token apart from a timeout", async () => {
    const { gathered } = await asOf(first, CUT, [], failing((a) => a[0] === "grep" && a.includes("needle_token")));
    expect(codeRepo(gathered).code!.find((c) => c.token === "needle_token")).toEqual({ token: "needle_token", grep: [], searchFailed: "git error" });
  });

  test("git's own no-match is exit 1 with nothing on stderr, and marks nothing", async () => {
    const dir = path.join(codeRoot, "code");
    const none = await realGit(dir, ["grep", "-I", "-n", "-F", "-e", "no_such_token_anywhere", "HEAD", "--"]);
    expect(none).toEqual({ ok: false, stdout: "", exitCode: 1 });
    const { gathered } = await asOf(first, CUT, [], failing((a) => a[0] === "grep" && a.includes("needle_token"), none));
    expect(codeRepo(gathered).code!.some((c) => c.token === "needle_token")).toBe(false);
  });

  test("a failed path read marks the token and keeps its lines", async () => {
    const { gathered } = await asOf(first, CUT, [], failing((a) => a[0] === "log" && a[a.length - 1] === "src/a.ts"));
    const entry = codeRepo(gathered).code!.find((c) => c.token === "src/a.ts")!;
    expect(entry.searchFailed).toBe("git error");
    expect(entry.pathLastChanged).toBeUndefined();
  });

  test("a token no path can be fails no search: a URL or a climb out of the repo is only grepped", async () => {
    const root = testTempDirSync(path.join(tmpdir(), "triage-urltoken-"));
    git(root, "init", "-q");
    write(root, "p.mdx", `---\ntitle: T\nrepos: [code]\n---\n\n<Question id="O1" choices="A|B">\nSkal \`/admin/run\` og \`../utenfor.ts\` bort?\n</Question>\n`);
    const sha = commitAt(root, "2026-10-01T10:00:00Z", "the card");
    const view = commitView(root, sha, CUT, realGit);
    const read = readPageText("p.mdx", (await view.readPage("p.mdx"))!);
    const { card } = await gatherCardFacts({ wiki: "w", relPath: "p.mdx", id: "O1", answeredAt: new Date(CUT).toISOString(), commit: sha }, read, view, ctx());
    expect(card.repos[0]!.found).toBe(true);
    expect(card.repos[0]!.code).toEqual([]);
  });

  test("a failed search is no code fact", async () => {
    const { gathered } = await asOf(first, CUT, [], failing((a) => a[0] === "grep" || (a[0] === "log" && a[a.length - 1] === "src/a.ts")));
    expect(codeRepo(gathered).code!.every((c) => c.searchFailed === "git error")).toBe(true);
    expect(gathered.codeFacts).toBe(false);
  });

  test("a failed read of the tip then marks the repo, not «none at that time»", async () => {
    const { gathered } = await asOf(first, CUT, [], failing((a) => a[0] === "rev-list"));
    const repo = codeRepo(gathered);
    expect(repo.searchFailed).toBe("git error");
    expect(repo.tipDate).not.toBe("none at that time");
    expect(repo.subjectsSinceCard).toBeUndefined();
    expect(repo.code).toBeUndefined();
  });

  test("a failed read of the tip's date marks the repo and keeps the search going", async () => {
    const { gathered } = await asOf(first, CUT, [], failing((a) => a[0] === "log" && a.includes("--format=%cI") && !a.includes("--follow")));
    const repo = codeRepo(gathered);
    expect(repo.searchFailed).toBe("git error");
    expect(repo.tipDate).toBeUndefined();
    expect(repo.code!.length).toBeGreaterThan(0);
  });

  test("no commit by then stays «none at that time», with no mark", async () => {
    const { gathered } = await asOf(first, CUT, [], failing((a) => a[0] === "rev-list", { ok: true, stdout: "" }));
    const repo = codeRepo(gathered);
    expect(repo.tipDate).toBe("none at that time");
    expect(repo.searchFailed).toBeUndefined();
  });

  test("a failed read of the subjects marks the repo and leaves them absent", async () => {
    const { gathered } = await asOf(first, CUT, [], failing((a) => a[0] === "log" && a.some((x) => x.startsWith("--since="))));
    const repo = codeRepo(gathered);
    expect(repo.searchFailed).toBe("git error");
    expect(repo.subjectsSinceCard).toBeUndefined();
    expect(repo.code!.length).toBeGreaterThan(0);
  });

  test("a failed history read of the card reads «lookup failed», not uncommitted", async () => {
    const { gathered } = await asOf(first, CUT, [], failing((a) => a.includes("--follow")));
    expect(gathered.card.addedCommit).toBe("lookup failed");
    expect(codeRepo(gathered).subjectsSinceCard).toBeUndefined();
  });

  test("no commit holding the card stays «none», with an empty subject list", async () => {
    const { gathered } = await asOf(first, CUT, [], failing((a) => a.includes("--follow"), { ok: true, stdout: "" }));
    expect(gathered.card.addedCommit).toBe("none");
    expect(codeRepo(gathered).subjectsSinceCard).toEqual([]);
  });

  describe("on the page", () => {
    const pageAt = async (viewGit: GitRun, root = wiki, commit = first) => {
      const view = commitView(root, commit, CUT, viewGit);
      const read = readPageText("plans/testplan.mdx", PAGE());
      return gatherPageFacts(read, view);
    };
    const LOG_READ = (a: readonly string[]) => a[0] === "show" && a[1] === `${first}:./log.md`;
    const LINKER_GREP = (a: readonly string[]) => a[2] === "grep";

    test("a linker search that timed out marks linkedFrom, and leaves the log alone", async () => {
      const page = await pageAt(failing(LINKER_GREP, TIMED_OUT));
      expect(page.linkedFrom).toEqual([]);
      expect(page.searchFailed).toEqual({ linkedFrom: "timed out" });
      expect(page.logEntries).toHaveLength(1);
    });

    test("a linker search killed with nothing on stderr marks linkedFrom", async () => {
      const page = await pageAt(failing(LINKER_GREP, { ok: false, stdout: "", exitCode: 137 }));
      expect(page.searchFailed).toEqual({ linkedFrom: "git error" });
    });

    test("no linker found is exit 1, and marks nothing", async () => {
      const page = await pageAt(failing(LINKER_GREP, { ok: false, stdout: "", exitCode: 1 }));
      expect(page.linkedFrom).toEqual([]);
      expect(page.searchFailed).toBeUndefined();
    });

    test("a linker file that could not be read marks linkedFrom and keeps what was read", async () => {
      const page = await pageAt(failing((a) => a[0] === "show" && a[1] === `${second}:./notes/late-linker.md`, TIMED_OUT), wiki, second);
      expect(page.searchFailed).toEqual({ linkedFrom: "timed out" });
      expect(page.linkedFrom.map((l) => l.relPath)).toEqual(["notes/linker.md"]);
    });

    test("a linker's date that could not be read marks linkedFrom and keeps the row undated", async () => {
      const page = await pageAt(failing((a) => a[0] === "log" && a.includes("--format=%cs"), TIMED_OUT));
      expect(page.searchFailed).toEqual({ linkedFrom: "timed out" });
      expect(page.linkedFrom).toEqual([{ relPath: "notes/linker.md", date: null }]);
    });

    test("a log read that timed out marks logEntries, and leaves the linkers alone", async () => {
      const page = await pageAt(failing(LOG_READ, TIMED_OUT));
      expect(page.logEntries).toEqual([]);
      expect(page.searchFailed).toEqual({ logEntries: "timed out" });
      expect(page.linkedFrom).toHaveLength(1);
    });

    test("a log read that git refused marks logEntries with fixed words, never its stderr", async () => {
      const page = await pageAt(failing(LOG_READ, { ok: false, stdout: "", stderr: "fatal: /some/path: bad object", exitCode: 128 }));
      expect(page.searchFailed).toEqual({ logEntries: "git error" });
      expect(JSON.stringify(page)).not.toContain("/some/path");
    });

    test("no log.md in the commit is an empty list with no mark, on disk since or not", async () => {
      const root = testTempDirSync(path.join(tmpdir(), "triage-nolog-"));
      git(root, "init", "-q");
      write(root, "plans/testplan.mdx", PAGE());
      const sha = commitAt(root, "2026-10-01T10:00:00Z", "no log");
      for (const onDisk of [false, true]) {
        if (onDisk) write(root, "log.md", "## [2026-10-01] plan | [[testplan]]\n");
        const page = await pageAt(realGit, root, sha);
        expect(page.logEntries).toEqual([]);
        expect(page.searchFailed).toBeUndefined();
      }
    });

    test("nothing failed: the page facts hold no mark at all", async () => {
      expect("searchFailed" in (await pageAt(realGit))).toBe(false);
    });
  });

  describe("on the repo", () => {
    const TODAYS_TIP = "2026-10-07";

    test("a grep killed with nothing on stderr marks its token: only exit 1 is no match", async () => {
      const { gathered } = await asOf(first, CUT, [], failing((a) => a[0] === "grep" && a.includes("needle_token"), { ok: false, stdout: "", exitCode: 137 }));
      expect(codeRepo(gathered).code!.find((c) => c.token === "needle_token")).toEqual({ token: "needle_token", grep: [], searchFailed: "git error" });
    });

    test("a failed read of the tip then never carries today's tip, whichever read failed", async () => {
      for (const when of [(a: readonly string[]) => a[0] === "rev-list", (a: readonly string[]) => a[0] === "log" && a.includes("--format=%cI") && !a.includes("--follow")]) {
        const { gathered } = await asOf(first, CUT, [], failing(when));
        expect(codeRepo(gathered).searchFailed).toBe("git error");
        expect(JSON.stringify(codeRepo(gathered))).not.toContain(TODAYS_TIP);
      }
    });

    test("tonight's failed tip read reaches the card as a mark with no date", async () => {
      const view = { ...commitView(wiki, first, CUT, realGit), commit: null, cutMs: null };
      const read = readPageText("plans/testplan.mdx", PAGE());
      const failed: GatherContext = { ...ctx(), repo: (name) => resolveRepo(name, parseRepoRoots(codeRoot), failing((a) => a[0] === "log" && a.includes("--format=%cI") && !a.includes("--follow"), TIMED_OUT), { fetch: false }) };
      const { card } = await gatherCardFacts({ wiki: "w", relPath: read.relPath, id: "O1", answeredAt: null, commit: null }, read, view, failed);
      const repo = card.repos.find((r) => r.repo === "code")!;
      expect(repo.searchFailed).toBe("timed out");
      expect("tipDate" in repo).toBe(false);
      expect(repo.code!.length).toBeGreaterThan(0);
    });

    test("today's failed tip read says nothing about a past moment's own read", async () => {
      const failed: GatherContext = { ...ctx(), repo: (name) => resolveRepo(name, parseRepoRoots(codeRoot), failing((a) => a[0] === "log", TIMED_OUT), { fetch: false }) };
      const view = commitView(wiki, first, CUT, realGit);
      const read = readPageText("plans/testplan.mdx", PAGE());
      const { card } = await gatherCardFacts({ wiki: "w", relPath: read.relPath, id: "O1", answeredAt: new Date(CUT).toISOString(), commit: first }, read, view, failed);
      const repo = card.repos.find((r) => r.repo === "code")!;
      expect(repo.tipDate).toStartWith("2026-10-03");
      expect(repo.searchFailed).toBeUndefined();
    });
  });

  test("adding an attribute to the tag later does not move the commit that added the card", async () => {
    const root = testTempDirSync(path.join(tmpdir(), "triage-added-"));
    git(root, "init", "-q");
    const card = (tag: string) => `---\ntitle: T\n---\n\n${tag}\nSkal vi?\n</Question>\n`;
    write(root, "p.mdx", card(`<Question id="O1" choices="A|B">`));
    const added = commitAt(root, "2026-10-01T10:00:00Z", "the card");
    write(root, "p.mdx", card(`<Question id="O1" to="Eier" choices="A|B">`));
    const edited = commitAt(root, "2026-10-02T10:00:00Z", "the addressee");
    const view = commitView(root, edited, CUT, realGit);
    const read = readPageText("p.mdx", (await view.readPage("p.mdx"))!);
    const { card: facts } = await gatherCardFacts({ wiki: "w", relPath: "p.mdx", id: "O1", answeredAt: new Date(CUT).toISOString(), commit: edited }, read, view, ctx());
    expect(facts.addedCommit).toMatchObject({ sha: added, subject: "the card" });
  });
});

describe("the dates a past moment reads", () => {
  test("a linker's date comes from the commit read, not from where the branch went after", async () => {
    const root = testTempDirSync(path.join(tmpdir(), "triage-linkdate-"));
    git(root, "init", "-q");
    write(root, "plans/testplan.mdx", PAGE());
    write(root, "notes/linker.md", "Se [[testplan]].\n");
    const before = commitAt(root, "2026-10-01T10:00:00Z", "the link");
    write(root, "notes/linker.md", "Se [[testplan]], igjen.\n");
    commitAt(root, "2026-10-06T10:00:00Z", "edited after the moment");
    const { rows } = await commitView(root, before, CUT, realGit).linkers("plans/testplan.mdx");
    expect(rows).toEqual([{ relPath: "notes/linker.md", date: "2026-10-01" }]);
  });

  test("a commit's moment is when it was committed, not when it was authored", async () => {
    const root = testTempDirSync(path.join(tmpdir(), "triage-madeat-"));
    git(root, "init", "-q");
    write(root, "a.md", "x\n");
    const sha = commitAt(root, "2026-10-04T10:00:00Z", "rebased", "2026-09-20T10:00:00Z");
    expect(await commitView(root, sha, CUT, realGit).madeAt()).toBe("2026-10-04T10:00:00.000Z");
  });
});

describe("a pull-merge's wrong side of the first parent", () => {
  test("a commit on main before the cut drops out: stale, and nothing past the cut comes in", async () => {
    const root = testTempDirSync(path.join(tmpdir(), "triage-foxtrot-"));
    const dir = path.join(root, "src", "foxtrot");
    repoWithOrigin(dir, path.join(root, "bare"), "foxtrot");
    write(dir, "base.ts", "base\n");
    commitAt(dir, "2026-10-01T10:00:00Z", "base");
    git(dir, "switch", "-q", "-c", "local");
    write(dir, "local.ts", "local\n");
    commitAt(dir, "2026-10-02T10:00:00Z", "local work");
    git(dir, "switch", "-q", "main");
    write(dir, "landed.ts", "const landed_token = 1;\n");
    commitAt(dir, "2026-10-03T10:00:00Z", "landed on main before the moment");
    // The pull: main becomes the merge's second parent.
    git(dir, "switch", "-q", "local");
    mergeAt(dir, "2026-10-06T10:00:00Z", "main", "pull after the moment");
    git(dir, "push", "-q", "origin", "HEAD:refs/heads/main");
    git(dir, "fetch", "-q", "origin", "main:refs/remotes/origin/main");

    const view = commitView(wiki, first, CUT, realGit);
    const read = readPageText("plans/testplan.mdx", `---\ntitle: T\nrepos: [foxtrot]\n---\n# T\n\n<Question id="O1" choices="A|B">\nSkal \`landed_token\` bort?\n</Question>\n`);
    const { card } = await gatherCardFacts({ wiki: "w", relPath: read.relPath, id: "O1", answeredAt: new Date(CUT).toISOString(), commit: first }, read, view, { ...ctx(), repo: (name) => resolveRepo(name, parseRepoRoots(path.join(root, "src")), realGit, { fetch: false }) });
    const repo = card.repos[0]!;
    expect(repo.tipDate).toStartWith("2026-10-02");
    expect(repo.code).toEqual([]);
    const text = JSON.stringify(repo);
    expect(text).not.toContain("landed on main");
    expect(text).not.toContain("pull after the moment");
  });
});

describe("facts under a gc", () => {
  /** Unreachable packed blobs: past 16,384 packed objects git's auto abbreviation is 8. */
  const packMany = (dir: string) => {
    const stream = Array.from({ length: 16_400 }, (_, i) => `blob\ndata ${String(i).length}\n${i}\n`).join("");
    const res = Bun.spawnSync(["git", "fast-import", "--quiet"], { cwd: dir, stdin: Buffer.from(stream), env: { PATH: process.env.PATH ?? "", HOME: dir } });
    if (res.exitCode !== 0) throw new Error(res.stderr.toString());
  };
  const abbrev = async (dir: string) => (await realGit(dir, ["log", "-1", "--format=%h", "HEAD"])).stdout.trim().length;

  test("a real gc that moves git's auto abbreviation leaves the facts and the digest byte-identical", async () => {
    const root = testTempDirSync(path.join(tmpdir(), "triage-gc-"));
    const wikiDir = path.join(root, "wiki");
    const rootsDir = path.join(root, "src");
    const codeDir = path.join(rootsDir, "gc-code");
    git(root, "init", "-q", wikiDir);
    const rel = "plans/gc.mdx";
    write(wikiDir, rel, `---\ntitle: T\nrepos: [gc-code]\n---\n# T\n\n<Question id="O1" choices="A|B">\nSkal \`gc_token\` og \`src/gc.ts\` bort?\n</Question>\n`);
    write(wikiDir, "notes/l.md", "Se [[gc]].\n");
    write(wikiDir, "log.md", "## [2026-10-01] plan | [[gc]]\n");
    const sha = commitAt(wikiDir, "2026-10-01T10:00:00Z", "the card");
    repoWithOrigin(codeDir, path.join(root, "bare"), "gc-code");
    write(codeDir, "src/gc.ts", "const gc_token = 1;\n");
    commitAt(codeDir, "2026-10-02T10:00:00Z", "the code");
    pushMain(codeDir);
    for (const dir of [wikiDir, codeDir]) packMany(dir);

    const gather = async () => {
      const out: string[] = [];
      const lines: string[] = [];
      const base = commitView(wikiDir, sha, CUT, realGit);
      const read = readPageText(rel, (await base.readPage(rel))!);
      const gatherCtx: GatherContext = { ...ctx(), repo: (name) => resolveRepo(name, parseRepoRoots(rootsDir), realGit, { fetch: false }) };
      for (const [view, ref] of [
        [base, { wiki: "w", relPath: rel, id: "O1", answeredAt: new Date(CUT).toISOString(), commit: sha }],
        [{ ...base, commit: null, cutMs: null }, { wiki: "w", relPath: rel, id: "O1", answeredAt: null, commit: null }],
      ] as const) {
        const gathered = await gatherCardFacts(ref, read, view, gatherCtx);
        const page = await gatherPageFacts(read, view);
        const repo = gathered.card.repos[0]!;
        lines.push(...repo.subjectsSinceCard!, repo.code!.find((c) => c.token === "src/gc.ts")!.pathLastChanged!);
        out.push(JSON.stringify({ gathered, page }), replayDigest({ gathered, page }));
      }
      return { out, lines };
    };

    const before = await gather();
    expect(await abbrev(codeDir)).toBe(8);
    expect(await abbrev(wikiDir)).toBe(8);
    for (const dir of [wikiDir, codeDir]) git(dir, "gc", "-q", "--prune=now");
    expect(await abbrev(codeDir)).toBe(7);
    expect(await abbrev(wikiDir)).toBe(7);
    const after = await gather();

    expect(after.out).toEqual(before.out);
    expect(before.lines.length).toBeGreaterThan(0);
    for (const line of before.lines) expect(line).toMatch(/^[0-9a-f]{10} 2026-10-02 the code$/);
  }, 30_000);
});

describe("answers as facts", () => {
  test("every author's latest live answer; redacted rows skipped", () => {
    const rows = [
      version({ answerId: "a1", version: 1, body: "old", createdAt: 1000 }),
      version({ answerId: "a1", version: 2, body: "new", createdAt: 2000 }),
      version({ answerId: "a2", author: { userId: "u2", oid: null, navIdent: null, name: "Fag" }, createdAt: 1500 }),
      version({ answerId: "a3", author: { userId: "u3", oid: null, navIdent: null, name: "Gone" }, createdAt: 1600, redactedAt: 1700, choice: null }),
      version({ answerId: "a9", questionId: "O2", createdAt: 1000 }),
    ];
    const out = liveAnswers(rows, "plans/testplan.mdx", "O1", "h", null);
    expect(out.map((a) => [a.author, a.body])).toEqual([["Fag", ""], ["Eier", "new"]]);
  });

  test("as of a moment: later versions do not exist, and the replayed answer is left out whole", () => {
    const rows = [
      version({ answerId: "early", author: { userId: "u2", oid: null, navIdent: null, name: "Fag" }, createdAt: CUT - 86_400_000 }),
      version({ answerId: "scored", choice: "not-sure", createdAt: CUT - 7 * 60_000 }),
      version({ answerId: "scored", version: 2, choice: "B", createdAt: CUT }),
      version({ answerId: "after", author: { userId: "u3", oid: null, navIdent: null, name: "Sen" }, createdAt: CUT + 60_000 }),
    ];
    expect(liveAnswers(rows, "plans/testplan.mdx", "O1", "h", CUT).map((a) => a.author)).toEqual(["Fag"]);
  });

  test("the ANSWERED test: a choice other than not sure, on unchanged wording", () => {
    const of = (over: Partial<WikiAnswerVersion>) => liveAnswers([version(over)], "plans/testplan.mdx", "O1", "h", null);
    expect(answeredByChoice(of({ choice: "A" }))).toBe(true);
    expect(answeredByChoice(of({ choice: "not-sure" }))).toBe(false);
    expect(answeredByChoice(of({ choice: null, body: "tekst" }))).toBe(false);
    expect(answeredByChoice(of({ choice: "A", questionHash: "other" }))).toBe(false);
    expect(answeredByChoice(of({ choice: "A", redactedAt: 5 }))).toBe(false);
    expect(answeredByChoice([])).toBe(false);
  });
});

test("log entries: the newest naming the page, by wikilink or path, others left out", () => {
  const log = "## [2026-10-01] a | one [[p]]\n\n## [2026-10-03] a | other\n\n## [2026-10-02] a | two plans/p.mdx\n";
  expect(logEntriesNaming(log, "plans/p.mdx").map((e) => e.slice(0, 15))).toEqual(["## [2026-10-02]", "## [2026-10-01]"]);
  expect(logEntriesNaming(null, "plans/p.mdx")).toEqual([]);
});

describe("what names a page in log.md", () => {
  const named = (line: string, relPath = "plans/teststem.mdx") => logEntriesNaming(`## [2026-10-01] a | ${line}\n`, relPath).length === 1;
  test("a path wikilink with an extension", () => expect(named("[[plans/teststem.mdx]]")).toBe(true));
  test("the plain path in backticks", () => expect(named("endret `plans/teststem.mdx`")).toBe(true));

  test("never a longer stem as a wikilink", () => expect(named("[[teststem-longer]]")).toBe(false));
  test("never a longer stem as a path wikilink", () => expect(named("[[plans/teststem-longer]]")).toBe(false));
  test("never the same stem in another folder by path", () => expect(named("[[archive/teststem]]")).toBe(false));
  test("never a longer path ending in the page's", () => expect(named("endret archive/plans/teststem.mdx")).toBe(false));
  test("never a longer file name starting with the page's", () => expect(named("endret plans/teststem.mdx-gammel")).toBe(false));
  test("never the stem in prose", () => expect(named("teststem i prosa")).toBe(false));
  test("never a dot-slash link from the root to a page elsewhere", () => expect(named("[her](./teststem.mdx)")).toBe(false));
  test("never the path with another extension after it", () => expect(named("![bilde](plans/teststem.mdx.png)")).toBe(false));

  test("the cap keeps the eight newest, newest first, whichever way the log runs", () => {
    const days = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"];
    const up = days.map((d) => `## [2026-10-${d}] a | [[plans/teststem]]`).join("\n\n");
    const down = [...days].reverse().map((d) => `## [2026-10-${d}] a | [[plans/teststem]]`).join("\n\n");
    const expected = ["10", "09", "08", "07", "06", "05", "04", "03"];
    expect(logEntriesNaming(up, "plans/teststem.mdx").map((e) => e.slice(12, 14))).toEqual(expected);
    expect(logEntriesNaming(down, "plans/teststem.mdx").map((e) => e.slice(12, 14))).toEqual(expected);
  });
});

describe("what links a page tonight", () => {
  const index = (backlinks: string[]) => ({ root: "/w", backlinks: new Map([["plans/p.mdx", backlinks]]), resolveRelPath: () => undefined }) as unknown as WikiIndex;

  test("log.md is not a linker, as at a commit: its entries reach the card as logEntries", async () => {
    const view = liveView(index(["log.md", "notes/a.md"]), async () => null);
    expect((await view.linkers("plans/p.mdx")).rows.map((l) => l.relPath)).toEqual(["notes/a.md"]);
  });

  test("a today's view names no moment", async () => {
    expect(await liveView(index([]), async () => null).madeAt()).toBeNull();
  });
});

describe("what links a page at a commit", () => {
  const linkers = async (relPath: string) => (await commitView(linkWiki, linkCommit, CUT, realGit).linkers(relPath)).rows.map((l) => l.relPath);

  test("every link form, and nothing else", async () => {
    expect((await linkers("plans/teststem.mdx")).sort()).toEqual([
      "archive/md-up.md",
      "md-root.md",
      "notes/plain.md",
      "notes/wl-bare.md",
      "notes/wl-case.md",
      "notes/wl-heading.md",
      "notes/wl-label.md",
      "notes/wl-path.md",
      "notes/wl-årsak.md",
      "plans/md-sibling.md",
    ]);
  });

  test("more mentions than the cap do not crowd out the link behind them", async () => {
    expect(await linkers("plans/crowded.mdx")).toEqual(["zzz/late-link.md"]);
  });

  test("real links stop at the cap", async () => {
    const hits = await linkers("plans/popular.mdx");
    expect(hits).toHaveLength(20);
    expect(hits[0]).toBe("pop/l00.md");
  });
});
