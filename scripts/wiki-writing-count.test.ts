/** The count over invented wikis, one with a git history and no remote, and the writer's checks as `wiki-check.ts` prints them. */
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdir, realpath, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { testTempDir } from "../src/test/temp-dir.ts";
import { runProc } from "../src/utils/run-proc.ts";
import { runWikiCheck } from "./wiki-check.ts";
import { hasStory, runWritingCount } from "./wiki-writing-count.ts";

const card = (id: string, table = false) =>
  `<Question id="${id}" choices="A|B">\n\n**Paint ${id}?**\n\n${table ? "| What | A | B |\n|---|---|---|\n| Door | red | blue |\n\n" : ""}- **A — Keep:** x\n- **B — Change:** y\n\n</Question>\n`;
const page = (status: string, body: string) => `---\ntitle: Shed\ntype: plan\nplan_status: ${status}\n---\n\n${body}\n`;
const STORY = '<Story title="x">\n\ntext\n\n</Story>\n';
const LONG = "The shed by the gate was red for years, and nobody can say who chose it.\n".repeat(8);

let root = "";
const write = async (rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};
const git = async (...args: string[]) => {
  if (!root.includes("muninn-writing-count-")) throw new Error("not the scratch wiki");
  const r = await runProc(["git", "-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], 20_000, "git", { processGroup: true });
  if (r.exitCode !== 0) throw new Error(r.stderr);
};

beforeAll(async () => {
  root = await realpath(await testTempDir("muninn-writing-count-"));
  await write(".wiki-reader.json", "{}");
  await write("plans/old.mdx", page("in-flight", `${card("O1")}\n**How.** \`old\``));
  await write("plans/moved.mdx", page("ready", `${LONG}\n${card("O1")}\n**How.** \`old\``));
  await write("plans/done.mdx", page("shipped", card("O1")));
  await write("plans/ships.mdx", page("proposed", card("O1")));
  await write("notes/story.mdx", `# Story\n\n${STORY}`);
  await git("init", "-q");
  await git("add", ".");
  await git("commit", "-q", "-m", "first");
  await write("plans/old.mdx", page("in-flight", `${card("O1")}\n${card("O2", true)}\n**How.** \`old\`\n\n**How.** \`new\``));
  await rename(path.join(root, "plans/moved.mdx"), path.join(root, "plans/renamed.mdx"));
  await write("plans/ships.mdx", page("shipped", `${card("O1")}\n${card("O2")}`));
  await write("plans/new.mdx", page("proposed", `${card("O1")}\n**How.** \`a\`\n\n**Hvordan:** plain\n\n${STORY}`));
  await git("add", ".");
  await git("commit", "-q", "-m", "second");
}, 60_000);

describe("wiki-writing-count", () => {
  test("every page in use, and stories anywhere", async () => {
    const { code, out, err } = await runWritingCount([root]);
    expect([code, err]).toEqual([0, []]);
    expect(out).toEqual([
      "Pages marked proposed, ready or in-flight: 3",
      "Question cards with a table: 1 of 4",
      "Open question cards with a table: 1 of 4",
      "«How» parts with names from the code: 4 of 5",
      "Pages with a story: 2",
      "  notes/story.mdx",
      "  plans/new.mdx",
      "Cards without a table: 3",
      "  plans/new.mdx O1 (open)",
      "  plans/old.mdx O1 (open)",
      "  plans/renamed.mdx O1 (open)",
    ]);
  });
  test("a «How» part whose names the page explains, or that is in a fold, uses none", async () => {
    const dir = await realpath(await testTempDir("muninn-writing-count-words-"));
    await writeFile(path.join(dir, ".wiki-reader.json"), "{}");
    await writeFile(path.join(dir, "a.mdx"), page("ready", "<Glossary>\n\n- **`paint`:** colour\n\n</Glossary>\n\n**How.** `paint`\n\n**How.** `paint` and `glue`\n\n<Fold title=\"x\">\n\n**How.** `glue`\n\n</Fold>"));
    expect((await runWritingCount([dir])).out).toContain("«How» parts with names from the code: 1 of 3");
  });
  test("--since: only what is new, a renamed page is the same page, shipped since counts, no remote needed", async () => {
    const { code, out } = await runWritingCount([root, "--since", "HEAD~1"]);
    expect(code).toBe(0);
    expect(out).toEqual([
      "New since HEAD~1, on 4 pages in use or shipped since then",
      "Question cards with a table: 1 of 3",
      "Open question cards with a table: 1 of 3",
      "«How» parts with names from the code: 1 of 2",
      "Pages with a story: 1",
      "  plans/new.mdx",
      "Cards without a table: 2",
      "  plans/new.mdx O1 (open)",
      "  plans/ships.mdx O2 (open)",
    ]);
  });
  test("a wiki in a folder of its repo reads its own paths", async () => {
    const sub = path.join(root, "plans");
    const { out } = await runWritingCount([sub, "--since", "HEAD~1"]);
    expect(out[1]).toBe("Question cards with a table: 1 of 3");
  });
  test("a wrong call or commit says so", async () => {
    for (const args of [[], ["plans"], [root, "--since"], [root, "x"], [path.join(root, "nope")], [root, "--since", "nope"]]) {
      const r = await runWritingCount(args);
      expect([r.code, r.out]).toEqual([2, []]);
      expect(r.err.length).toBeGreaterThan(0);
    }
  });
  test("a story in code is none", () => {
    expect([hasStory(STORY), hasStory("```\n<Story>\n```"), hasStory("`<Story>`"), hasStory("<Storybook>"), hasStory("Text about\n\n    <Story>\n"), hasStory(`<Fold title="x">\n\n${STORY}\n\n</Fold>`)]).toEqual([true, false, false, false, false, true]);
  });
});

test("wiki-check prints the writer's checks with their severity, for a page and a folder", async () => {
  const file = path.join(root, "plans/new.mdx");
  for (const target of [file, root]) {
    const { out } = await runWikiCheck([target]);
    const found = out.map((l) => JSON.parse(l) as Record<string, unknown>).filter((f) => f.relPath === "plans/new.mdx");
    expect(found.filter((f) => ["question-no-table", "code-names"].includes(f.check as string)).map((f) => f.severity)).toEqual(["info", "info"]);
  }
});
