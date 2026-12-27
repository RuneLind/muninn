/**
 * Lint check 33 — a `<Story>` the reader cannot draw. One key, `story`, page
 * text only (`checkPageText`, so `wiki-check` reports it), on any page that is
 * not culled: the reader draws a story on a `.md` page too. Every fault that
 * `readStory` (`src/format/story.ts`) gives is a warning, on its row where it
 * is about one. The reader's drawing reads the story through the same function,
 * over the same text, so for a closed `<Story>` with each tag on a line of its
 * own it shows the two tables as written exactly when this check has something
 * to say. A `<Story>` with no closing tag is text to both: tables, no drawing
 * and no finding.
 */

import { componentBlocks, parseBlocks, type ComponentName } from "../format/markdown-ast.ts";
import { readStory } from "../format/story.ts";
import { readerCellText } from "../web/web-format.ts";
import { WIKILINK_WITH_LABEL_RE, wikiLinkText } from "./decision-text.ts";
import { parkLinksThenCodeSpans } from "./park-links.ts";
import { stripFrontmatter, type WikiPageMeta } from "./store.ts";
import type { LintFinding } from "./lint.ts";

export const STORY_LINT_CHECKS = ["story"] as const;

/** Inline markdown as the text the reader prints, its `[[links]]` parked
 *  through the render as the reader parks them, then read as their text. */
export function linkedReaderText(raw: string): string {
  const texts: string[] = [];
  const parked = raw.replace(WIKILINK_WITH_LABEL_RE, (_w, t: string, l?: string) => `\x00WIKIPAGELINK${texts.push(wikiLinkText(t, l)) - 1}\x00`);
  return readerCellText(parked).replace(/\x00WIKIPAGELINK(\d+)\x00/g, (_m, i: string) => texts[Number(i)] ?? "").trim();
}

/** The `name` blocks of a page as the reader parses it, a cell's printed text,
 *  and the file's line for a block's own. */
export function componentsAsRead(rawContent: string, name: ComponentName) {
  const body = stripFrontmatter(rawContent);
  const bodyAt = rawContent.slice(0, rawContent.length - body.length).split("\n").length - 1;
  // The reader parks each wikilink before it parses, so a `|` in one splits no cell.
  const { text: parked, links } = parkLinksThenCodeSpans(body, (i) => `\x00WIKIPAGELINK${i}\x00`, null);
  return {
    blocks: componentBlocks(parseBlocks(parked), name),
    text: (raw: string) => linkedReaderText(raw.replace(/\x00WIKIPAGELINK(\d+)\x00/g, (m, i: string) => links[Number(i)] ?? m)),
    lineOf: (line: number) => bodyAt + line + 1,
  };
}

export function checkStories(page: Pick<WikiPageMeta, "relPath">, rawContent: string): LintFinding[] {
  if (!rawContent.includes("<Story")) return [];
  const { blocks, text, lineOf } = componentsAsRead(rawContent, "Story");
  return blocks.flatMap((block) => {
    const read = readStory(block.children, text);
    if (!("faults" in read)) return [];
    const title = text(block.attrs.title ?? "");
    const instead = block.children.some((b) => b.type === "table") ? ". The reader shows its tables, not a drawing" : "";
    return read.faults.map(({ message, table, row }): LintFinding => {
      // A data row stands two lines under its header.
      const at = table?.line === undefined ? block.line : table.line + (row === undefined ? 0 : row + 2);
      return {
        check: "story",
        relPath: page.relPath,
        message: `<Story${title ? ` title="${title}"` : ""}> ${message}${instead}`,
        ...(at === undefined ? {} : { line: lineOf(at) }),
      };
    });
  });
}
