#!/usr/bin/env bun
/**
 * Counts how much of a wiki is written so a reader can choose by looking:
 * question cards with a table that has one column per answer, «How» parts that
 * use names from the code (not a name the page's `<Glossary>` explains, and none
 * in a part inside a `<Fold>`), and pages with a `<Story>`. It reads the pages with
 * the functions the writer's checks use (`src/wiki/writing-checks.ts`).
 *
 *   bun --no-env-file scripts/wiki-writing-count.ts <absolute wiki root> [--since <commit>]
 *
 * Cards and «How» parts are counted on `.mdx` pages whose `plan_status` is
 * proposed, ready or in-flight; stories on every `.mdx` page. The pages are the
 * ones `wiki-check.ts` checks in a directory, read from the working tree.
 *
 * `--since` compares with that commit in the wiki's own git history and counts
 * only what is new: a card whose id was not on that page, a «How» part on a page
 * that did not exist, a page that had no story. A page that has shipped since
 * the commit is then counted too; one that had shipped already is not. Only
 * local git commands run, so a wiki with no remote works.
 *
 * A renamed page is the same page: git's rename detection between the commit
 * and the working tree names its old path, and it is compared with that. So a
 * move or a rename makes nothing new. A rename git does not see (the new file
 * not yet added, or most of the text rewritten) counts as a new page. A card
 * with no id is new only on a new page.
 *
 * Exit codes: 0 when it counted, 2 on a usage error, a folder that cannot be
 * read or a commit git does not know.
 */

import path from "node:path";
import { statSync } from "node:fs";
import { readerFencedLines } from "../src/format/markdown-ast.ts";
import { maskLineCodeSpans } from "../src/format/code-spans.ts";
import { runProc } from "../src/utils/run-proc.ts";
import { parseFrontmatter, readPlanStatus, stripFrontmatter } from "../src/wiki/store.ts";
import { writtenCards, writtenParts } from "../src/wiki/writing-checks.ts";
import { mdxPagesUnder } from "./wiki-check.ts";

const USAGE = "usage: bun --no-env-file scripts/wiki-writing-count.ts <absolute wiki root> [--since <commit>]";
const IN_USE: ReadonlySet<string> = new Set(["proposed", "ready", "in-flight"]);
const GIT_TIMEOUT_MS = 30_000;

export interface WritingCount {
  /** Pages the cards and «How» parts were counted on. */
  pages: number;
  cards: number;
  cardsWithTable: number;
  openCards: number;
  openCardsWithTable: number;
  /** `<relPath> <id>` per card without a table, open ones marked. */
  withoutTable: string[];
  how: number;
  howWithNames: number;
  stories: string[];
  unreadable: string[];
}

/** A `<Story>` tag that is not in code. Counted by its text: the component is not there yet. */
export function hasStory(content: string): boolean {
  if (!content.includes("<Story")) return false;
  const body = stripFrontmatter(content);
  const fenced = readerFencedLines(body);
  return body.split("\n").some((line, i) => !fenced[i] && /^\s*<Story(?=[\s>/])/.test(maskLineCodeSpans(line)));
}

const planStatus = (content: string) => readPlanStatus(parseFrontmatter(content));

/** The page as it was at the commit, or null when it did not exist. */
type PageBefore = (relPath: string) => Promise<string | null>;

async function git(root: string, args: string[]): Promise<string> {
  const { stdout, stderr, exitCode } = await runProc(["git", "--no-optional-locks", "-C", root, ...args], GIT_TIMEOUT_MS, `git ${args[0]}`, { processGroup: true, maxOutputBytes: 64 * 1024 * 1024 });
  if (exitCode !== 0) throw new Error(stderr.trim() || `git ${args[0]} exited ${exitCode}`);
  return stdout;
}

/** Reads pages at `commit`, a renamed one at its old path. */
export async function pagesAt(root: string, commit: string): Promise<PageBefore> {
  const sha = (await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${commit}^{commit}`]).catch(() => "")).trim();
  if (!sha) throw new Error(`git knows no commit ${commit} in ${root}`);
  const existed = new Set((await git(root, ["ls-tree", "-r", "-z", "--name-only", sha])).split("\0").filter(Boolean));
  const oldPath = new Map<string, string>();
  const renames = (await git(root, ["diff", "--relative", "-M", "--diff-filter=R", "--name-status", "-z", sha, "--"])).split("\0");
  for (let i = 0; i + 2 < renames.length; i += 3) oldPath.set(renames[i + 2]!, renames[i + 1]!);
  return async (relPath) => {
    const was = oldPath.get(relPath) ?? relPath;
    return existed.has(was) ? git(root, ["show", `${sha}:./${was}`]) : null;
  };
}

export async function countWriting(root: string, before: PageBefore | null = null): Promise<WritingCount> {
  const out: WritingCount = { pages: 0, cards: 0, cardsWithTable: 0, openCards: 0, openCardsWithTable: 0, withoutTable: [], how: 0, howWithNames: 0, stories: [], unreadable: [] };
  for (const relPath of await mdxPagesUnder(root, root)) {
    let content: string;
    try {
      content = await Bun.file(path.join(root, relPath)).text();
    } catch {
      out.unreadable.push(relPath);
      continue;
    }
    const status = planStatus(content);
    const inUse = status !== undefined && IN_USE.has(status);
    const story = hasStory(content);
    if (!inUse && !story && !(before && status === "shipped")) continue;
    const old = before ? await before(relPath) : null;
    if (story && !(old !== null && hasStory(old))) out.stories.push(relPath);
    // Shipped pages count only when they shipped after the commit.
    const shippedSince = before !== null && status === "shipped" && (old === null || planStatus(old) !== "shipped");
    if (!inUse && !shippedSince) continue;
    out.pages += 1;
    const oldIds = new Set(old === null ? [] : writtenCards(old).map((c) => c.question.id));
    for (const card of writtenCards(content)) {
      const { id } = card.question;
      if (old !== null && (id === null || oldIds.has(id))) continue;
      out.cards += 1;
      if (card.open) out.openCards += 1;
      if (card.hasTable) {
        out.cardsWithTable += 1;
        if (card.open) out.openCardsWithTable += 1;
      } else out.withoutTable.push(`${relPath} ${id ?? "(no id)"}${card.open ? " (open)" : ""}`);
    }
    if (old !== null) continue;
    for (const part of writtenParts(content)) {
      if (part.part !== "How") continue;
      out.how += 1;
      if (part.names.length > 0) out.howWithNames += 1;
    }
  }
  return out;
}

export function report(c: WritingCount, since: string | null): string[] {
  const list = (items: readonly string[]) => items.map((i) => `  ${i}`);
  return [
    since === null ? `Pages marked proposed, ready or in-flight: ${c.pages}` : `New since ${since}, on ${c.pages} pages in use or shipped since then`,
    `Question cards with a table: ${c.cardsWithTable} of ${c.cards}`,
    `Open question cards with a table: ${c.openCardsWithTable} of ${c.openCards}`,
    `«How» parts with names from the code: ${c.howWithNames} of ${c.how}`,
    `Pages with a story: ${c.stories.length}`,
    ...list(c.stories),
    `Cards without a table: ${c.withoutTable.length}`,
    ...list(c.withoutTable),
  ];
}

export async function runWritingCount(args: readonly string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const usage = (why?: string) => ({ code: 2, out: [], err: [...(why ? [`wiki-writing-count: ${why}`] : []), USAGE] });
  const [root, flag, since, ...rest] = args;
  if (!root || rest.length > 0 || (flag !== undefined && (flag !== "--since" || !since))) return usage();
  if (!path.isAbsolute(root)) return usage(`the wiki root must be absolute: ${root}`);
  try {
    if (!statSync(root).isDirectory()) return usage(`not a folder: ${root}`);
    const count = await countWriting(root, since ? await pagesAt(root, since) : null);
    return { code: 0, out: report(count, since ?? null), err: count.unreadable.map((p) => `wiki-writing-count: cannot read ${p}`) };
  } catch (e) {
    return { code: 2, out: [], err: [`wiki-writing-count: ${e instanceof Error ? e.message : String(e)}`] };
  }
}

if (import.meta.main) {
  const { code, out, err } = await runWritingCount(process.argv.slice(2));
  for (const line of out) process.stdout.write(`${line}\n`);
  for (const line of err) process.stderr.write(`${line}\n`);
  process.exit(code);
}
