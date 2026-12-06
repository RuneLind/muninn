import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { execFileSync } from "node:child_process";
import { rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { WikiPageMeta } from "./store.ts";
import { buildWikiIndex } from "./store.ts";
import { lintWiki, LINT_CHECKS, type LintFinding } from "./lint.ts";
import {
  CASE_ROWS_MIN,
  DRAFT_LANE_MAX_DAYS,
  DRIFT_LINT_CHECKS,
  LONG_PAGE_LINES,
  LOOSE_SQL_MIN,
  checkDrift,
  driftContext,
  isCaseRow,
  isLiveReportPage,
  isReadQueryFence,
  isReportPage,
  pageLineCount,
  type DriftContext,
} from "./lint-drift.ts";
import { testTempDir } from "../test/temp-dir.ts";

const TODAY = "2026-10-01";
const CTX: DriftContext = { today: TODAY };

/** A page as the index would hand it; only the fields the checks read. */
function page(relPath: string, extra: Partial<WikiPageMeta> = {}): WikiPageMeta {
  return { relPath, name: path.posix.basename(relPath).replace(/\.mdx?$/, ""), title: relPath, type: "plan", ...extra } as WikiPageMeta;
}

function run(relPath: string, content: string, extra: Partial<WikiPageMeta> = {}, ctx: DriftContext = CTX): LintFinding[] {
  return checkDrift(page(relPath, extra), content, ctx);
}

function only(findings: LintFinding[], check: string): LintFinding[] {
  return findings.filter((f) => f.check === check);
}

const sql = (body: string) => ["```sql", body, "```", ""].join("\n");

describe("lintWiki — drift checks over a real git repo", () => {
  let root: string;
  const NOW = Date.parse("2026-10-01T12:00:00Z");

  function git(args: string[], iso?: string): void {
    execFileSync("git", ["-C", root, ...args], {
      stdio: "ignore",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.invalid",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.invalid",
        ...(iso ? { GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso } : {}),
      },
    });
  }
  const write = (rel: string, body: string) => Bun.write(path.join(root, rel), body);
  const commit = (iso: string) => {
    git(["add", "-A"]);
    git(["commit", "-q", "-m", `at ${iso}`], iso);
  };
  const plan = (status: string, date: string, body: string, extra = "") =>
    `---\ntitle: P\nplan_status: ${status}\nstatus_date: ${date}\n${extra}---\n\n${body}\n`;

  beforeEach(async () => {
    root = await testTempDir(path.join(tmpdir(), "wiki-drift-git-"));
    await mkdir(path.join(root, "plans"), { recursive: true });
    git(["init", "-q"]);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function drift(): Promise<LintFinding[]> {
    const index = await buildWikiIndex(root);
    const { findings } = await lintWiki(index, { now: () => NOW });
    return findings.filter((f) => (DRIFT_LINT_CHECKS as readonly string[]).includes(f.check));
  }

  test("a wiki that is not a git repo still lints: no throw, the checks run", async () => {
    await rm(path.join(root, ".git"), { recursive: true, force: true });
    await write("plans/a.md", plan("in-flight", "2026-09-10", sql("SELECT 1") + sql("SELECT 2")));
    const f = await drift();
    expect(f.map((x) => x.check)).toEqual(["loose-sql"]);
  });
});
