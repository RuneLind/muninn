import { test, expect, describe } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  normalizeUrl,
  extractUrls,
  docIdFromUrl,
  computeIngestBacklog,
  collectWikiRefs,
  type ListedDoc,
  type WikiRefs,
} from "./ingest-backlog.ts";
import { testTempDir } from "../test/temp-dir.ts";

/** Build a WikiRefs from bare url + id-token lists (tests only). */
function refs(urls: string[] = [], idTokens: string[] = []): WikiRefs {
  return { urls: new Set(urls), idTokens: new Set(idTokens) };
}

describe("normalizeUrl — each rule pinned", () => {

  test("strips a YouTube &t=NNNs timestamp param, keeping the video id", () => {
    expect(normalizeUrl("https://www.youtube.com/watch?v=ID&t=45s")).toBe(
      "https://www.youtube.com/watch?v=ID",
    );
    expect(normalizeUrl("https://www.youtube.com/watch?v=ID&t=90")).toBe(
      "https://www.youtube.com/watch?v=ID",
    );
  });

  test("strips a ?si= share param (youtu.be / x share links)", () => {
    expect(normalizeUrl("https://youtu.be/ID?si=abcDEF123")).toBe("https://youtu.be/ID");
    expect(normalizeUrl("https://x.com/user/status/1?si=xyz")).toBe(
      "https://x.com/user/status/1",
    );
  });
});

describe("extractUrls — regex sweep over body + frontmatter", () => {
  test("finds urls in prose and trims the wrapping punctuation/brackets", () => {
    const text = [
      "See (https://youtu.be/ONE?t=10s) and also https://youtu.be/TWO.",
      "A markdown [link](https://example.com/three/) here.",
      'And a quoted "https://example.com/four" too.',
    ].join("\n");
    const urls = extractUrls(text);
    expect(urls).toContain("https://youtu.be/ONE");
    expect(urls).toContain("https://youtu.be/TWO");
    expect(urls).toContain("https://example.com/three");
    expect(urls).toContain("https://example.com/four");
  });
});

describe("docIdFromUrl — platform-native id extraction", () => {
  test("YouTube watch?v=<11>", () => {
    expect(docIdFromUrl("https://www.youtube.com/watch?v=deFvnmibzow")).toBe("deFvnmibzow");
    expect(docIdFromUrl("https://www.youtube.com/watch?v=deFvnmibzow&t=30s")).toBe("deFvnmibzow");
  });

  test("X/Twitter /status/<15-20 digits>", () => {
    expect(docIdFromUrl("https://x.com/user/status/1839283746152839471")).toBe("1839283746152839471");
    expect(docIdFromUrl("https://twitter.com/user/status/1839283746152839471")).toBe(
      "1839283746152839471",
    );
  });
});

function doc(collection: string, id: string, url?: string, date?: string): ListedDoc {
  return { collection, id, ...(url ? { url } : {}), ...(date ? { date } : {}) };
}

describe("computeIngestBacklog — credit rules + partition math", () => {
  test("URL-referenced-wins: a doc only cited by url in a wiki page is ingested, not queued", () => {
    const listed = { "youtube-summaries": [doc("youtube-summaries", "a", "https://youtu.be/a")] };
    const wikiRefs = refs(["https://youtu.be/a"]);
    const res = computeIngestBacklog(listed, wikiRefs, new Set(), new Set());
    const c = res.byCollection[0]!;
    expect(c.ingested).toBe(1);
    expect(c.queued).toBe(0);
    expect(c.queuedDocs).toHaveLength(0);
  });

  test("consumed-wins: a consumed doc whose url is NOT in the wiki still counts ingested", () => {
    const listed = { "youtube-summaries": [doc("youtube-summaries", "b", "https://youtu.be/b")] };
    const res = computeIngestBacklog(
      listed,
      refs(), // url not referenced anywhere
      new Set(["youtube-summaries/b"]), // but consumed by an applied proposal
      new Set(),
    );
    const c = res.byCollection[0]!;
    expect(c.ingested).toBe(1);
    expect(c.queued).toBe(0);
  });

  test("pending (draft/approved) doc counts ingested", () => {
    const listed = { "x-articles": [doc("x-articles", "p", "https://x.com/p")] };
    const res = computeIngestBacklog(listed, refs(), new Set(), new Set(["x-articles/p"]));
    expect(res.byCollection[0]!.queued).toBe(0);
    expect(res.byCollection[0]!.ingested).toBe(1);
  });

  test("a doc that is neither consumed, pending, nor url-referenced is queued", () => {
    const listed = { "anthropic-summaries": [doc("anthropic-summaries", "q", "https://a/q", "2026-07-01")] };
    const res = computeIngestBacklog(listed, refs(), new Set(), new Set());
    const c = res.byCollection[0]!;
    expect(c.queued).toBe(1);
    expect(c.ingested).toBe(0);
    expect(c.queuedDocs[0]).toEqual({
      collection: "anthropic-summaries",
      id: "q",
      url: "https://a/q",
      date: "2026-07-01",
    });
  });

  test("id-referenced-wins: a backticked bare id credits a listed YouTube doc", () => {
    // The manual-ingest convention cites videos as backticked ids, not full URLs.
    // A wiki page body containing `deFvnmibzow` must credit this listed doc.
    const listed = {
      "youtube-summaries": [
        doc("youtube-summaries", "vid1", "https://www.youtube.com/watch?v=deFvnmibzow"),
      ],
    };
    const wikiRefs = refs([], ["deFvnmibzow"]);
    const res = computeIngestBacklog(listed, wikiRefs, new Set(), new Set());
    const c = res.byCollection[0]!;
    expect(c.ingested).toBe(1);
    expect(c.queued).toBe(0);
  });

  test("no-URL doc is unaffected by id tokens (still queued)", () => {
    const listed = { "anthropic-summaries": [doc("anthropic-summaries", "noUrl")] };
    const wikiRefs = refs([], ["deFvnmibzow", "123456789012345678"]);
    const res = computeIngestBacklog(listed, wikiRefs, new Set(), new Set());
    expect(res.byCollection[0]!.queued).toBe(1);
    expect(res.byCollection[0]!.ingested).toBe(0);
  });

  test("preserves collection insertion order in byCollection", () => {
    const listed: Record<string, ListedDoc[]> = {
      "youtube-summaries": [],
      "x-articles": [],
      "anthropic-summaries": [],
      "tiktok-summaries": [],
    };
    const res = computeIngestBacklog(listed, refs(), new Set(), new Set());
    expect(res.byCollection.map((c) => c.collection)).toEqual([
      "youtube-summaries",
      "x-articles",
      "anthropic-summaries",
      "tiktok-summaries",
    ]);
  });
});

describe("collectWikiRefs — sweeps .md AND .mdx pages", () => {
  test("a native .mdx source page's url: + body URLs credit their docs", async () => {
    const root = await testTempDir(path.join(tmpdir(), "wikirefs-"));
    try {
      // A .md page (existing behavior) and a .mdx source page (the new glob).
      await Bun.write(
        path.join(root, "concepts", "RAG.md"),
        "---\ntype: concept\n---\n\nSee https://example.com/a\n",
      );
      await Bun.write(
        path.join(root, "sources", "Some Video.mdx"),
        "---\ntype: source\nurl: https://youtu.be/deFvnmibzow\n---\n\n# Some Video\n\nRef `deFvnmibzow`\n",
      );
      const refsOut = await collectWikiRefs(root);
      // .md still swept.
      expect(refsOut.urls.has("https://example.com/a")).toBe(true);
      // .mdx frontmatter url swept + its YouTube id derived into idTokens.
      expect(refsOut.urls.has("https://youtu.be/deFvnmibzow")).toBe(true);
      expect(refsOut.idTokens.has("deFvnmibzow")).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
