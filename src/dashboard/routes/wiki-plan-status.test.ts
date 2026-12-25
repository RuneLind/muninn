/**
 * The Status tab's routes over a temp wiki (never a real wiki repo): the list
 * with a stored sweep built from the copied fixture's rows (made-up keys), and
 * the two writes with a stale hash, the readonly refusals and the committer
 * cases, whose git answers are stubbed but for one. No test reaches GitHub or Jira.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Config } from "../../config.ts";
import { testTempDir } from "../../test/temp-dir.ts";
import { sha256 } from "../../utils/date-hash.ts";
import { openConflict } from "../../test/git-conflict.ts";
import { runGit, type CommitWikiResult } from "../../wiki/commit.ts";
import { __setWikiReadonlyForTest } from "../../wiki/readonly.ts";
import type { WikiRegistryEntry } from "../../wiki/registry.ts";
import { contentHash } from "../../wiki/status-sweep/page-hash.ts";
import type { StatusListBody } from "../../wiki/status-sweep/status-row.ts";
import { getWikiIndex } from "../../wiki/store.ts";
import { realPlanStatusDeps, registerWikiPlanStatusRoutes, type PlanStatusDeps } from "./wiki-plan-status.ts";

const FIXTURE = path.resolve(import.meta.dir, "../../wiki/__fixtures__/status-sweep-output.json");
/** 2026-12-12 12:00 UTC: today is 2026-12-12 in Oslo. */
const NOW = Date.parse("2026-12-12T12:00:00Z");

afterEach(() => __setWikiReadonlyForTest());

const LINE_SAYS = ["---", "title: Line says", "plan_status: blocked", "status_date: 2026-12-01", "owns: [TEST-501]", "---", "", "# Line says", "", "app #13 er åpen.", ""].join("\n");
const TWO_KEYS = ["---", "title: Two own keys", "plan_status: in-flight", "status_date: 2026-12-01", "status_note: app #11 merget", "owns: [TEST-101, TEST-102]", "---", "", "Body.", ""].join("\n");
const UNSWEPT = ["---", "title: Opened after the sweep", "plan_status: proposed", "status_date: 2026-12-10", "---", "", "Body.", ""].join("\n");
const SHIPPED = ["---", "title: Done already", "plan_status: shipped", "status_date: 2026-11-01", "---", "", "Body.", ""].join("\n");

interface Commits {
  warning: string | null;
  blocker: string | null;
  gitBlock: string | null;
  commitResult: CommitWikiResult;
  calls: { root: string; paths: string[]; message: string }[];
}

async function setup(opts: { jira?: boolean; prodClaim?: string[]; lineBehind?: string[]; result?: unknown; commits?: Partial<Commits> } = {}) {
  const root = path.resolve(await testTempDir(path.join(tmpdir(), "plan-status-route-")));
  await mkdir(path.join(root, "plans"), { recursive: true });
  await writeFile(path.join(root, "plans/line-says.mdx"), LINE_SAYS);
  await writeFile(path.join(root, "plans/two-own-keys.mdx"), TWO_KEYS);
  await writeFile(path.join(root, "plans/unswept.mdx"), UNSWEPT);
  await writeFile(path.join(root, "plans/shipped.mdx"), SHIPPED);
  if (opts.jira) await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify({ trackers: [{ id: "jira", projects: ["TEST"] }] }));
  const fx = JSON.parse(await readFile(FIXTURE, "utf8")) as { meta: Record<string, unknown>; report: Record<string, unknown>[] };
  // two-own-keys' one PR carries both keys here, so it counts for TEST-102 too (two own keys: by title).
  for (const p of (fx.report.find((r) => r.page === "plans/two-own-keys.mdx")!.prs as Record<string, unknown>[])) p.title = "TEST-101/TEST-102: both parts";
  const pick = (page: string, text: string) => ({ ...fx.report.find((r) => r.page === page)!, contentHash: contentHash(text) });
  const result = opts.result !== undefined ? opts.result : { ...fx, report: [pick("plans/line-says.mdx", LINE_SAYS), pick("plans/two-own-keys.mdx", TWO_KEYS)] };
  const commits: Commits = { warning: null, blocker: null, gitBlock: null, commitResult: { committed: true } as CommitWikiResult, calls: [], ...opts.commits };
  const registry = [{ name: "kode", root, source: "extra" } as WikiRegistryEntry];
  const deps: PlanStatusDeps = {
    now: () => NOW,
    registry: () => registry,
    index: (r) => getWikiIndex({ root: r }),
    sweepResult: async () => result,
    sweepState: async () => null,
    prodClaimWikis: () => opts.prodClaim ?? [],
    lineBehindWikis: () => opts.lineBehind ?? ["kode"],
    readFile: async (abs) => {
      try {
        return await Bun.file(abs).text();
      } catch {
        return null;
      }
    },
    isReadonlyRoot: () => false,
    committer: {
      warning: async () => commits.warning,
      blocker: async () => commits.blocker,
      gitBlock: async () => commits.gitBlock,
      commit: async (r, paths, message) => {
        commits.calls.push({ root: r, paths, message });
        return commits.commitResult;
      },
    },
    lockWaitMs: 50,
  };
  const app = new Hono();
  registerWikiPlanStatusRoutes(app, {} as Config, () => deps);
  const list = async (q = "wiki=kode") => {
    const res = await app.request(`/api/wiki/status?${q}`);
    return { status: res.status, body: (await res.json()) as StatusListBody & { error?: string } };
  };
  const post = async (body: Record<string, unknown>, opt: { json?: boolean; q?: string } = {}) => {
    const res = await app.request(`/api/wiki/plan-status?${opt.q ?? "wiki=kode"}`, {
      method: "POST",
      headers: opt.json === false ? {} : { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const page = (rel: string) => readFile(path.join(root, rel), "utf8");
  return { root, deps, list, post, page, commits };
}

describe("GET /api/wiki/status", () => {
  test("400 without a wiki, 404 for an unknown one", async () => {
    const s = await setup();
    expect((await s.list("")).status).toBe(400);
    expect((await s.list("wiki=nope")).status).toBe(404);
  });

  test("one row per open plan by the index, verdict rows first, «not swept yet» last; shipped is not listed", async () => {
    const s = await setup({ jira: true });
    const { status, body } = await s.list();
    expect(status).toBe(200);
    expect(body.rows.map((r) => r.relPath)).toEqual(["plans/line-says.mdx", "plans/two-own-keys.mdx", "plans/unswept.mdx"]);
    expect(body.sweptAt).toBe("2026-12-12 05:00");
    expect(body.jiraOn).toBe(true);
    const [line, two, unswept] = body.rows;
    expect(line!.verdicts.map((v) => v.id)).toEqual(["line-behind", "jira-behind", "facts-moved"]);
    expect(line!.fileHash).toBe(sha256(LINE_SAYS));
    expect(two!.verdicts.map((v) => v.id)).toEqual(["jira-behind", "facts-moved"]);
    expect(two!.prs.map((p) => [p.id, p.mergedDay, p.release])).toEqual([["example/app#11", "2026-12-03", "26.338.1"]]);
    expect(two!.jira.map((j) => [j.key, j.status, j.changedDay])).toEqual([["TEST-101", "Ferdig", "2026-11-20"], ["TEST-102", "Under utvikling", "2026-11-25"]]);
    expect(two!.jiraComment).toContain("TEST-102: merget siden saken sist ble endret (25.11.2026)");
    expect(unswept).toMatchObject({ swept: false, verdicts: [], unknown: [], planStatus: "proposed" });
  });

  test("Jira verdicts are on only for a wiki that declares a Jira project", async () => {
    const s = await setup();
    const { body } = await s.list();
    expect(body.jiraOn).toBe(false);
    const two = body.rows.find((r) => r.relPath === "plans/two-own-keys.mdx")!;
    expect(two.verdicts.map((v) => v.id)).toEqual(["facts-moved"]);
    expect(two.jira).toEqual([]);
    expect(two.jiraComment).toBeNull();
  });

  test("prod claim: opted in by name, case-insensitive", async () => {
    expect((await (await setup()).list()).body.prodClaimOn).toBe(false);
    expect((await (await setup({ prodClaim: ["KODE"] })).list()).body.prodClaimOn).toBe(true);
  });

  test("A line is behind: shown only on a wiki named in STATUS_LINE_BEHIND_WIKIS (case-insensitive); off, the row shows nothing for it", async () => {
    const off = (await (await setup({ jira: true, lineBehind: [] })).list()).body;
    const line = off.rows.find((r) => r.relPath === "plans/line-says.mdx")!;
    expect(line.verdicts.map((v) => v.id)).toEqual(["jira-behind", "facts-moved"]);
    expect(line.unknown.map((v) => v.id)).not.toContain("line-behind");
    expect(off.lineBehindOn).toBe(false);
    const on = (await (await setup({ jira: true, lineBehind: ["KODE"] })).list()).body;
    expect(on.rows.find((r) => r.relPath === "plans/line-says.mdx")!.verdicts.map((v) => v.id)).toContain("line-behind");
    expect(on.lineBehindOn).toBe(true);
  });

  test("a status_date written as a timestamp is read as its Oslo day", async () => {
    const s = await setup();
    await writeFile(path.join(s.root, "plans/stamp.mdx"), ["---", "title: Stamp", "plan_status: in-flight", "status_date: \"2026-12-01T23:30:00Z\" # by hand", "---", "", "Body.", ""].join("\n"));
    const row = (await s.list()).body.rows.find((r) => r.relPath === "plans/stamp.mdx");
    expect(row?.statusDate).toBe("2026-12-02");
  });

  test("no stored sweep: every open plan reads «not swept yet»", async () => {
    const s = await setup({ result: null });
    const { body } = await s.list();
    expect(body.sweptAt).toBeNull();
    expect(body.rows.every((r) => !r.swept && r.verdicts.length === 0)).toBe(true);
  });
});

describe("POST /api/wiki/plan-status", () => {
  test("still-right sets status_date to today: the row loses «Facts moved» and keeps «A line is behind»", async () => {
    const s = await setup({ jira: true });
    const res = await s.post({ relPath: "plans/line-says.mdx", action: "still-right", baseHash: sha256(LINE_SAYS) });
    expect(res.status).toBe(200);
    const after = await s.page("plans/line-says.mdx");
    expect(after).toBe(LINE_SAYS.replace("status_date: 2026-12-01", "status_date: 2026-12-12"));
    expect(res.body).toEqual({ relPath: "plans/line-says.mdx", written: true, hash: sha256(after), planStatus: "blocked", statusDate: "2026-12-12" });
    const line = (await s.list()).body.rows.find((r) => r.relPath === "plans/line-says.mdx")!;
    expect(line.verdicts.map((v) => v.id)).toEqual(["line-behind", "jira-behind"]);
    expect(line.pageChanged).toBe(false);
  });

  test("«A line is behind» gives the line of the page as swept, before and after Still right", async () => {
    const noDate = ["---", "title: No date", "plan_status: blocked", "owns: [TEST-501]", "---", "", "# No date", "", "app #13 er åpen.", ""].join("\n");
    const fx = JSON.parse(await readFile(FIXTURE, "utf8")) as { meta: Record<string, unknown>; report: Record<string, unknown>[] };
    const base = fx.report.find((r) => r.page === "plans/line-says.mdx")!;
    // The sweep writes `status_date: ""` for a page without one; the flag's line is the page's as swept.
    const swept = { ...base, page: "plans/no-date.mdx", status_date: "", contentHash: contentHash(noDate), flags: [{ kind: "line-says", text: "unread", line: 9, key: null, pr: "example/app#13", says: "open" }] };
    const s = await setup({ result: { ...fx, report: [swept] } });
    await writeFile(path.join(s.root, "plans/no-date.mdx"), noDate);
    const reason = async () => (await s.list()).body.rows.find((r) => r.relPath === "plans/no-date.mdx")!.verdicts.find((v) => v.id === "line-behind")?.reason;
    expect(await reason()).toStartWith("L9 of the page as swept says app#13 is «open»");
    const res = await s.post({ relPath: "plans/no-date.mdx", action: "still-right", baseHash: sha256(noDate) });
    expect(res.status).toBe(200);
    expect(await reason()).toStartWith("L9 of the page as swept says app#13 is «open»");
  });

  test("an empty status_date line the sweep read as \"\": the number is still the swept page's", async () => {
    const empty = ["---", "title: Empty date", "plan_status: blocked", "status_date:", "owns: [TEST-501]", "---", "", "# Empty date", "", "app #13 er åpen.", "app #13 again.", ""].join("\n");
    const fx = JSON.parse(await readFile(FIXTURE, "utf8")) as { meta: Record<string, unknown>; report: Record<string, unknown>[] };
    const base = fx.report.find((r) => r.page === "plans/line-says.mdx")!;
    const swept = { ...base, page: "plans/empty-date.mdx", status_date: "", contentHash: contentHash(empty), flags: [{ kind: "line-says", text: "unread", line: 10, key: null, pr: "example/app#13", says: "open" }] };
    const s = await setup({ result: { ...fx, report: [swept] } });
    await writeFile(path.join(s.root, "plans/empty-date.mdx"), empty);
    const row = (await s.list()).body.rows.find((r) => r.relPath === "plans/empty-date.mdx")!;
    expect(row.verdicts.find((v) => v.id === "line-behind")?.reason).toStartWith("L10 of the page as swept says app#13 is «open»");
  });

  test("a status_note: \"\" line added to a page swept with no note: the hash and values hold, the body moved, the number stays the swept page's", async () => {
    const swept0 = ["---", "title: Note", "plan_status: blocked", "status_date: 2026-12-01", "owns: [TEST-501]", "---", "", "# Note", "", "app #13 er åpen.", ""];
    const now = [...swept0.slice(0, 4), 'status_note: ""', ...swept0.slice(4)].join("\n");
    const fx = JSON.parse(await readFile(FIXTURE, "utf8")) as { meta: Record<string, unknown>; report: Record<string, unknown>[] };
    const base = fx.report.find((r) => r.page === "plans/line-says.mdx")!;
    const swept = { ...base, page: "plans/note.mdx", plan_status: "blocked", status_date: "2026-12-01", status_note: "", contentHash: contentHash(swept0.join("\n")), flags: [{ kind: "line-says", text: "unread", line: 10, key: null, pr: "example/app#13", says: "open" }] };
    expect(contentHash(now)).toBe(swept.contentHash);
    const s = await setup({ result: { ...fx, report: [swept] } });
    await writeFile(path.join(s.root, "plans/note.mdx"), now);
    const row = (await s.list()).body.rows.find((r) => r.relPath === "plans/note.mdx")!;
    // The flagged line is L11 now; L10 is the swept page's.
    expect(row.verdicts.find((v) => v.id === "line-behind")?.reason).toStartWith("L10 of the page as swept says app#13 is «open»");
  });

  test("set-status sets plan_status and status_date; the closed plan leaves the list", async () => {
    const s = await setup({ jira: true });
    const res = await s.post({ relPath: "plans/two-own-keys.mdx", action: "set-status", status: "shipped", baseHash: sha256(TWO_KEYS) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ written: true, planStatus: "shipped", statusDate: "2026-12-12" });
    expect(await s.page("plans/two-own-keys.mdx")).toContain("plan_status: shipped\nstatus_date: 2026-12-12\n");
    expect((await s.list()).body.rows.map((r) => r.relPath)).not.toContain("plans/two-own-keys.mdx");
  });

  test("409 when the page changed since the row was drawn; nothing written", async () => {
    const s = await setup();
    const res = await s.post({ relPath: "plans/line-says.mdx", action: "still-right", baseHash: sha256("an older page") });
    expect(res.status).toBe(409);
    expect(res.body.stale).toBe(true);
    expect(await s.page("plans/line-says.mdx")).toBe(LINE_SAYS);
  });

  test("415 non-JSON; 403 a readonly instance; 403 {readonly} a readonly root; nothing written", async () => {
    const s = await setup();
    const ok = { relPath: "plans/line-says.mdx", action: "still-right", baseHash: sha256(LINE_SAYS) };
    expect((await s.post(ok, { json: false })).status).toBe(415);
    __setWikiReadonlyForTest(true);
    const inst = await s.post(ok);
    expect(inst.status).toBe(403);
    expect(inst.body.readonly).toBe(true);
    __setWikiReadonlyForTest();
    s.deps.isReadonlyRoot = () => true;
    const root = await s.post(ok);
    expect(root.status).toBe(403);
    expect(root.body.readonly).toBe(true);
    expect(await s.page("plans/line-says.mdx")).toBe(LINE_SAYS);
  });

  test("400 for a bad action, status or missing field; 404 an unknown wiki or page", async () => {
    const s = await setup();
    const h = sha256(LINE_SAYS);
    expect((await s.post({ relPath: "plans/line-says.mdx", action: "close", baseHash: h })).status).toBe(400);
    expect((await s.post({ relPath: "plans/line-says.mdx", action: "set-status", status: "done", baseHash: h })).status).toBe(400);
    expect((await s.post({ relPath: "plans/line-says.mdx", action: "still-right" })).status).toBe(400);
    expect((await s.post({ relPath: "plans/line-says.mdx", action: "still-right", baseHash: h }, { q: "" })).status).toBe(400);
    expect((await s.post({ relPath: "plans/line-says.mdx", action: "still-right", baseHash: h }, { q: "wiki=nope" })).status).toBe(404);
    expect((await s.post({ relPath: "plans/nope.mdx", action: "still-right", baseHash: h })).status).toBe(404);
  });

  test("422 for a page the Status list would not show (a concept page, a shipped plan); nothing written", async () => {
    const s = await setup();
    const concept = ["---", "title: A concept", "type: concept", "---", "", "Body.", ""].join("\n");
    await mkdir(path.join(s.root, "concepts"), { recursive: true });
    await writeFile(path.join(s.root, "concepts/topic.md"), concept);
    const onConcept = await s.post({ relPath: "concepts/topic.md", action: "set-status", status: "shipped", baseHash: sha256(concept) });
    expect(onConcept.status).toBe(422);
    expect(await s.page("concepts/topic.md")).toBe(concept);
    const onShipped = await s.post({ relPath: "plans/shipped.mdx", action: "still-right", baseHash: sha256(SHIPPED) });
    expect(onShipped.status).toBe(422);
    expect(await s.page("plans/shipped.mdx")).toBe(SHIPPED);
  });

  test("a leading BOM survives both writes, and the returned hash is the next write's baseHash", async () => {
    const s = await setup();
    const abs = path.join(s.root, "plans/bom.mdx");
    await writeFile(abs, "﻿" + LINE_SAYS);
    const first = await s.post({ relPath: "plans/bom.mdx", action: "still-right", baseHash: sha256(LINE_SAYS) });
    expect(first.status).toBe(200);
    expect(await readFile(abs, "utf8")).toBe("﻿" + LINE_SAYS.replace("status_date: 2026-12-01", "status_date: 2026-12-12"));
    expect(first.body.hash).toBe(sha256(await Bun.file(abs).text()));
    const second = await s.post({ relPath: "plans/bom.mdx", action: "set-status", status: "in-flight", baseHash: first.body.hash });
    expect(second.status).toBe(200);
    expect(await readFile(abs, "utf8")).toStartWith("﻿---\n");
    expect(await readFile(abs, "utf8")).toContain("plan_status: in-flight\n");
  });

  test("the same status again is a noop that leaves status_date", async () => {
    const s = await setup();
    const res = await s.post({ relPath: "plans/line-says.mdx", action: "set-status", status: "blocked", baseHash: sha256(LINE_SAYS) });
    expect(res.body).toMatchObject({ written: false, hash: sha256(LINE_SAYS), statusDate: "2026-12-01" });
  });

  // A noop answers with the page as it stands, so its statusDate is rule D's reading, not the value as written.
  test("a noop's statusDate is the page's status_date read by rule D", async () => {
    const s = await setup();
    for (const [written, want] of [["2026-12-01T23:30:00Z", "2026-12-02"], ['"2026-12-01 # x"', null], ["'\"2026-12-01\"'", null], ['"0050-01-01"', "0050-01-01"]] as const) {
      const text = LINE_SAYS.replace("status_date: 2026-12-01", `status_date: ${written}`);
      await writeFile(path.join(s.root, "plans/line-says.mdx"), text);
      const res = await s.post({ relPath: "plans/line-says.mdx", action: "set-status", status: "blocked", baseHash: sha256(text) });
      expect({ case: written, ...res.body }).toMatchObject({ case: written, written: false, statusDate: want });
    }
  });
});

describe("POST /api/wiki/plan-status: who commits, the series editor's rule", () => {
  const ok = { relPath: "plans/line-says.mdx", action: "still-right", baseHash: sha256(LINE_SAYS) };

  test("a committer covers the wiki: the route neither commits nor warns", async () => {
    const s = await setup();
    const res = await s.post(ok);
    expect(s.commits.calls).toEqual([]);
    expect(res.body.warning).toBeUndefined();
    expect(res.body.committed).toBeUndefined();
  });

  test("no committer, the wiki is its own repo with no remote: the route commits the page, never pushes", async () => {
    const s = await setup({ commits: { warning: "no committer", blocker: null } });
    const res = await s.post(ok);
    expect(s.commits.calls).toEqual([{ root: s.root, paths: ["plans/line-says.mdx"], message: "[status] still-right: plans/line-says.mdx" }]);
    expect(res.body.committed).toBe(true);
    expect(res.body.warning).toBeUndefined();
  });

  test("no committer and a remote: no commit, the 200 carries the warning", async () => {
    const s = await setup({ commits: { warning: "no committer", blocker: "the repo has a remote" } });
    const res = await s.post(ok);
    expect(res.status).toBe(200);
    expect(s.commits.calls).toEqual([]);
    expect(res.body.warning).toBe("Saved, not committed (the repo has a remote): no sync loop or sweeper commits this wiki, so commit it by hand.");
  });

  test("no committer and the self-commit fails: the 200 carries the warning", async () => {
    const s = await setup({ commits: { warning: "no committer", blocker: null, commitResult: { committed: false, reason: "error" } as CommitWikiResult } });
    const res = await s.post(ok);
    expect(s.commits.calls).toHaveLength(1);
    expect(res.body.committed).toBeUndefined();
    expect(res.body.warning).toBe("Saved, not committed (error): no sync loop or sweeper commits this wiki, so commit it by hand.");
  });

  test("the self-commit refused while git waits for a person: the warning says for what, not «by hand»", async () => {
    const s = await setup({ commits: { warning: "no committer", blocker: null, commitResult: { committed: false, reason: "git-operation", detail: "unmerged paths (log.md)" } as CommitWikiResult } });
    expect((await s.post(ok)).body.warning).toBe(
      "The change is saved but not committed. The wiki's git repository waits for a person: unmerged paths (log.md). Commit the change once that is done.",
    );
  });

  test("a wiki this route never commits, while git waits for a person: the warning says for what, not «by hand»", async () => {
    const waits = "The wiki's git repository waits for a person: unmerged paths (log.md)";
    const s = await setup({ commits: { warning: "no committer", blocker: "the repo has a remote", gitBlock: waits } });
    const res = await s.post(ok);
    expect(res.body).toMatchObject({ written: true, warning: `The change is saved but not committed. ${waits}. Commit the change once that is done.` });
    expect(s.commits.calls).toEqual([]);
    // Someone commits the wiki later: nothing to tell.
    const covered = await setup({ commits: { gitBlock: waits } });
    expect((await covered.post(ok)).body.warning).toBeUndefined();
  });

  test("the route's own git question, with a real conflict in the wiki's repository", async () => {
    const s = await setup({ commits: { warning: "no committer", blocker: "the repo has a remote" } });
    s.deps.committer.gitBlock = realPlanStatusDeps({} as Config).committer.gitBlock;
    for (const args of [["init", "-q", "-b", "main"], ["config", "user.email", "t@example.invalid"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"], ["add", "-A"], ["commit", "-qm", "seed"]]) await runGit(s.root, args);
    await openConflict(s.root, "plans/shipped.mdx", "stash pop");
    expect((await s.post(ok)).body).toMatchObject({
      written: true,
      warning: "The change is saved but not committed. The wiki's git repository waits for a person: unmerged paths (plans/shipped.mdx). Commit the change once that is done.",
    });
  });

  test("the self-commit skipped on another branch: the warning says so, not the code", async () => {
    const s = await setup({ commits: { warning: "no committer", blocker: null, commitResult: { committed: false, reason: "not-default-branch" } } });
    expect((await s.post(ok)).body.warning).toBe(
      "The change is saved but not committed. The wiki's git repository is not on its default branch, and muninn commits only there. Commit the change once that branch is checked out again.",
    );
  });

  test("the self-commit finds nothing to commit: no `committed`, no warning", async () => {
    const s = await setup({ commits: { warning: "no committer", blocker: null, commitResult: { committed: false, reason: "nothing-to-commit" } as CommitWikiResult } });
    const res = await s.post(ok);
    expect(res.status).toBe(200);
    expect(s.commits.calls).toHaveLength(1);
    expect(res.body.committed).toBeUndefined();
    expect(res.body.warning).toBeUndefined();
  });

  test("a noop commits nothing and warns of nothing", async () => {
    const s = await setup({ commits: { warning: "no committer", blocker: "the repo has a remote", gitBlock: "The wiki's git repository waits for a person: x" } });
    const res = await s.post({ ...ok, action: "set-status", status: "blocked" });
    expect(res.body.written).toBe(false);
    expect(res.body.warning).toBeUndefined();
    expect(s.commits.calls).toEqual([]);
  });
});
