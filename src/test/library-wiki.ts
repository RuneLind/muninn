/**
 * An invented library's wiki, a bot that reads it, and answers whose claims
 * get every kind of mark from `startSourceModel`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ShownMark } from "../answer-sources/shown.ts";
import type { AnswerRule } from "./fake-source-model.ts";

export const LIBRARY = "library";
/** As `toolCalls[].name` has it. */
export const LIBRARY_TOOL = "library_read";

const PAGES: Record<string, string> = {
  "concepts/Loans.md": `---
title: Loans at the library
---
# Loans

You may keep a book for **three weeks**.

- A film is lent for one week.

## Late fees

| Thing | Fee |
|---|---|
| Book | 5 kr |
| Film | 10 kr |
`,
  "concepts/Rooms.md": "# Rooms\n\nA room is free for two hours.\n\nYou book it at the desk.\n",
};

/** Writes the wiki to `root/library` and the bot to `root/bots/<bot>`. */
export function writeLibrary(root: string, bot: string): { wiki: string; bots: string; botDir: string } {
  const wiki = path.join(root, LIBRARY);
  const bots = path.join(root, "bots");
  const botDir = path.join(bots, bot);
  mkdirSync(path.join(wiki, "concepts"), { recursive: true });
  mkdirSync(botDir, { recursive: true });
  for (const [relPath, text] of Object.entries(PAGES)) writeFileSync(path.join(wiki, relPath), text);
  writeFileSync(path.join(botDir, "CLAUDE.md"), "You work at a library.\n");
  writeFileSync(path.join(botDir, ".mcp.json"), JSON.stringify({
    mcpServers: { library: { command: "bun", args: [path.join(import.meta.dirname, "wiki-tool-server.ts"), wiki] } },
  }));
  return { wiki, bots, botDir };
}

export const pageLink = (page: string) => `[${page}](/wiki?wiki=${LIBRARY}&relPath=concepts%2F${page}.md)`;

/** Claims in this order: opens, full, full with the same source, half, red, none, full. */
export const LOANS: AnswerRule = {
  question: "How long may I keep things?",
  read: ["concepts/Loans.md"],
  answer: `These are the rules for what you borrow.

- You may keep a book for three weeks, says ${pageLink("Loans")}.
- Three weeks is the limit for a book.
- A film is lent for one week, and you can ask for more time.

### Fees

| When | Then |
|---|---|
| Late | You pay |

> A late book costs 50 kr a day.

You can pay by card at the desk.

1. A late film costs 10 kr.`,
  claims: [
    { claim: "These are the rules", fit: "opens" },
    { claim: "keep a book", piece: "three weeks", fit: "same" },
    { claim: "Three weeks is", piece: "three weeks", fit: "same" },
    { claim: "A film is lent", piece: "one week", fit: "part", not: ["ask for more time"] },
    { claim: "50 kr", piece: "Book", fit: "other" },
    { claim: "pay by card", fit: "none" },
    { claim: "A late film", piece: "Film", fit: "same" },
  ],
};
/** What the chat page is told of {@link LOANS}. */
export const LOANS_MARKS: ShownMark[] = [
  { mark: "opens" }, { mark: "full", no: 1 }, { mark: "full", no: 1 }, { mark: "half", no: 2 }, { mark: "red" }, { mark: "none" }, { mark: "full", no: 3 },
];

export const ROOMS: AnswerRule = {
  question: "And the rooms?",
  read: ["concepts/Rooms.md"],
  answer: `A room is free for three hours, see ${pageLink("Rooms")}.\n\nYou book a room at the desk.`,
  claims: [
    { claim: "A room is free", piece: "two hours", fit: "other" },
    { claim: "at the desk", piece: "at the desk", fit: "same" },
  ],
};
export const ROOMS_MARKS: ShownMark[] = [{ mark: "red" }, { mark: "full", no: 1 }];
