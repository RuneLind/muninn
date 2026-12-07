import { test, expect, describe, beforeEach, afterEach } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildWikiIndex } from "./store.ts";
import { lintWiki, type LintFinding } from "./lint.ts";
import { SAME_WORK_SESSION_MAX_PAGES } from "./lint-series.ts";
import { RELATED_HUB_BACKLINKS } from "./related-constants.ts";
import { testTempDir } from "../test/temp-dir.ts";

/** 8.1 `same-work-no-link`: the session signal's fan-out cut and the fix's heading. */
describe("same-work-no-link — sessions and heading", () => {
  let root: string;
  const write = (rel: string, content: string) => Bun.write(path.join(root, rel), content);
  const page = (title: string, date: string, sessions: string[], body = "Body.") =>
    ["---", `title: ${title}`, `status_date: ${date}`, `sessions: [${sessions.join(", ")}]`, "---", "", body, ""].join("\n");

  async function findings(): Promise<LintFinding[]> {
    const index = await buildWikiIndex(root);
    const { findings: all } = await lintWiki(index, { now: () => Date.parse("2026-09-20T12:00:00Z") });
    return all.filter((f) => f.check === "same-work-no-link");
  }

  beforeEach(async () => {
    root = await testTempDir(path.join(tmpdir(), "wiki-lint-same-work-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("a session on two pages pairs them", async () => {
    await write("plans/newer.mdx", page("Newer", "2026-09-10", ["claude-code:narrow"]));
    await write("plans/older.mdx", page("Older", "2026-09-01", ["claude-code:narrow"]));
    const [f, ...rest] = await findings();
    expect(rest).toHaveLength(0);
    expect(f!.detail).toContain("same session claude-code:narrow");
  });

  test("a session on more pages than the cap pairs none of them", async () => {
    for (let i = 0; i <= SAME_WORK_SESSION_MAX_PAGES; i++) {
      await write(`plans/p${i}.mdx`, page(`P${i}`, `2026-09-${String(10 + i)}`, ["claude-code:long"]));
    }
    expect(await findings()).toHaveLength(0);
  });

  test("a broad session never becomes the reason for a pair it did not find", async () => {
    // Two narrow pages share the broad session too; the narrow one must be named.
    for (let i = 0; i < SAME_WORK_SESSION_MAX_PAGES; i++) {
      await write(`archive/x${i}.mdx`, page(`X${i}`, `2026-08-0${i + 1}`, ["claude-code:long"]));
    }
    await write("plans/newer.mdx", page("Newer", "2026-09-10", ["claude-code:long", "claude-code:narrow"]));
    await write("plans/older.mdx", page("Older", "2026-09-01", ["claude-code:long", "claude-code:narrow"]));
    const all = await findings();
    expect(all).toHaveLength(1);
    expect(all[0]!.detail).toContain("same session claude-code:narrow");
  });

  test("the cap counts every page a session is on, a hub page included", async () => {
    // The hub (over RELATED_HUB_BACKLINKS backlinks) is cut from the candidates,
    // so counting candidates alone would leave this 4-page session at 3.
    const links = Array.from({ length: RELATED_HUB_BACKLINKS + 1 }, (_, i) => `[[repos/hub]]`).join(" ");
    for (let i = 0; i <= RELATED_HUB_BACKLINKS; i++) await write(`notes/n${i}.md`, `Note. ${links}`);
    await write("repos/hub.md", page("Hub", "2026-08-01", ["opencode:wide"]));
    for (let i = 0; i < SAME_WORK_SESSION_MAX_PAGES; i++) {
      await write(`plans/p${i}.mdx`, page(`P${i}`, `2026-09-1${i}`, ["opencode:wide"]));
    }
    expect(await findings()).toHaveLength(0);
  });

  test("a path holding a wikilink metacharacter is not used as the link target", async () => {
    await write("plans/newer.mdx", page("Newer", "2026-09-10", ["claude-code:narrow"]));
    await write("plans/older#2.mdx", page("Older two", "2026-09-01", ["claude-code:narrow"]));
    const [f] = await findings();
    expect((f!.fix!.edits[0] as { title: string }).title).toBe("Older two");
  });

  test("a path with a pipe falls back to the title", async () => {
    await write("plans/newer.mdx", page("Newer", "2026-09-10", ["claude-code:narrow"]));
    await write("plans/a|b.mdx", page("Pipe page", "2026-09-01", ["claude-code:narrow"]));
    const [f] = await findings();
    expect((f!.fix!.edits[0] as { title: string }).title).toBe("Pipe page");
  });

  test("when no form links back cleanly, the finding carries no fix", async () => {
    // `[[plans/issue#12]]` would resolve to plans/issue.mdx (the `#12` is read
    // as an anchor), and the title holds `#` as well.
    await write("plans/issue.mdx", page("Unrelated", "2026-08-01", []));
    await write("plans/newer.mdx", page("Newer", "2026-09-10", ["claude-code:narrow"]));
    await write("plans/issue#12.mdx", page("Issue #12", "2026-09-01", ["claude-code:narrow"]));
    const [f, ...rest] = await findings();
    expect(rest).toHaveLength(0);
    expect(f!.fix).toBeUndefined();
  });

  test("every form x every outcome: only a form that resolves back is written", async () => {
    // Path claimed by an alias, title holding `#`, stem resolving elsewhere:
    // no form links back, so no fix — never a link to another page.
    await write("archive/claimant.mdx", ["---", "title: Claimant", "aliases: [\"plans/older\"]", "---", "", "Body.", ""].join("\n"));
    await write("archive/older.mdx", page("Archived older", "2026-07-01", []));
    await write("plans/newer.mdx", page("Newer", "2026-09-10", ["claude-code:narrow"]));
    await write("plans/older.mdx", page("Older #2", "2026-09-01", ["claude-code:narrow"]));
    const [f, ...rest] = await findings();
    expect(rest).toHaveLength(0);
    expect(f!.relPath).toBe("plans/newer.mdx");
    expect(f!.fix).toBeUndefined();
  });

  test("a path another page claims as an alias falls back to the title", async () => {
    await write("archive/claimant.mdx", ["---", "title: Claimant", "aliases: [\"plans/older\"]", "---", "", "Body.", ""].join("\n"));
    await write("plans/newer.mdx", page("Newer", "2026-09-10", ["claude-code:narrow"]));
    await write("plans/older.mdx", page("Older", "2026-09-01", ["claude-code:narrow"]));
    const [f] = await findings();
    expect((f!.fix!.edits[0] as { title: string }).title).toBe("Older");
  });

  test("a wiki whose language is Norwegian gets a «Se også» heading", async () => {
    await write(".wiki-reader.json", JSON.stringify({ language: "no" }));
    await write("plans/newer.mdx", page("Newer", "2026-09-10", ["claude-code:narrow"]));
    await write("plans/older.mdx", page("Older", "2026-09-01", ["claude-code:narrow"]));
    const [f] = await findings();
    expect(f!.fix!.edits).toEqual([
      { op: "see-also", relPath: "plans/newer.mdx", title: "plans/older", heading: "Se også" },
    ]);
  });
});
