import { describe, expect, test } from "bun:test";
import {
  linkYouTubeTimestamps,
  readerAge,
  readerFormatDuration,
  readerHeadings,
  readerIsTranscriptHeading,
  readerLede,
  readerNeighbours,
  readerOutline,
  readerPills,
  readerPlainText,
  readerReadMinutes,
  readerSimilarWhy,
  readerSourceLinkLabel,
  readerTakeaways,
  readerThumbnail,
  readerTranscriptLength,
  readerWordCount,
  readerYouTubeId,
  readerDocKey,
  readerSameStory,
  readerWikiContext,
  SAME_STORY_MAX,
  SAME_STORY_MIN_RELEVANCE,
  readerSimilarQuery,
  readerCutQuery,
  SIMILAR_QUERY_CHARS,
  SIMILAR_QUERY_MAX_ENCODED,
} from "./reader-article.ts";
import { splitTranscript } from "./transcript-split.ts";

/** A new-shape YouTube summary: italic lede, `## Key takeaways`, `##`
 *  sections, a closing 💬 Takeaway, a windowed transcript. */
const NEW_SHAPE = [
  "",
  "*A short talk arguing that AI already beats humans at every task.*",
  "",
  "## Key takeaways",
  "- 🧠 One.",
  "- 🏆 Two.",
  "",
  "## From instructions to **learned** intelligence",
  "Some prose here.",
  "### Collective learning",
  "More prose.",
  "```",
  "## not a heading",
  "```",
  "## Why `it` doesn't matter",
  "Text.",
  "",
  "## 💬 Takeaway",
  "The closer.",
  "",
  "## Transcript",
  "",
  "### [00:00:00]",
  "hello there",
  "### [00:02:00]",
  "and goodbye",
].join("\n");

/** An old-shape summary: `###` sections, no lede, no transcript. */
const OLD_SHAPE = [
  "### 🎯 Main Thesis",
  "- **Claude Code** is great.",
  "### 🏗️ The Four Zones",
  "Zones.",
  "### 💡 Key Takeaways",
  "- Keep it.",
].join("\n");

/** A frames-off capture: a flat transcript under a bare `## Transcript`. */
const FLAT = "## Summary\nWords here.\n\n## Transcript\n\nsome flat words [00:01:00] in the text\n";

describe("thumbnails, timestamps, labels, neighbours", () => {
  test("readerYouTubeId follows extractYouTubeVideoId's host rule", () => {
    expect(readerYouTubeId("https://www.youtube.com/watch?v=rmr-LdARqHE")).toBe("rmr-LdARqHE");
    expect(readerYouTubeId("https://youtu.be/rmr-LdARqHE")).toBe("rmr-LdARqHE");
    expect(readerYouTubeId("https://evilyoutube.com/watch?v=rmr-LdARqHE")).toBeNull();
    expect(readerYouTubeId("https://www.youtube.com/watch?v=bad\"id")).toBeNull();
  });
  test("readerThumbnail: YouTube by id, Vimeo by the stored url, none for text sources", () => {
    expect(readerThumbnail("youtube", "https://youtu.be/rmr-LdARqHE", null)).toBe("https://i.ytimg.com/vi/rmr-LdARqHE/mqdefault.jpg");
    expect(readerThumbnail("vimeo", "https://vimeo.com/1", "https://i.vimeocdn.com/x.jpg")).toBe("https://i.vimeocdn.com/x.jpg");
    expect(readerThumbnail("vimeo", "https://vimeo.com/1", "javascript:alert(1)")).toBeNull();
    expect(readerThumbnail("article", "https://youtu.be/rmr-LdARqHE", null)).toBeNull();
    expect(readerThumbnail("x-article", "https://x.com/a", "https://x/y.jpg")).toBeNull();
  });
});

describe("fix round 1", () => {
  const TODAY = "2026-09-29";

  test("thumbnails are https only", () => {
    expect(readerThumbnail("vimeo", "https://vimeo.com/1", "http://i.vimeocdn.com/x.jpg")).toBeNull();
  });
});

describe("Similar query", () => {

  test("an emoji straddling the cut is dropped whole, and the result encodes", () => {
    const md = "a".repeat(SIMILAR_QUERY_CHARS - 1) + "🧠 and more";
    const q = readerSimilarQuery(md);
    expect(q).toBe("a".repeat(SIMILAR_QUERY_CHARS - 1));
    expect(() => encodeURIComponent(q)).not.toThrow();
    expect(readerCutQuery("ab🧠", 3)).toBe("ab");
    expect(readerCutQuery("ab🧠", 4)).toBe("ab🧠");
  });
});
