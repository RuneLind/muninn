import { test, expect, describe } from "bun:test";
import {
  normalizeDestinationUrl,
  isDestinationUrl,
  isPdfUrl,
  destinationGroupKey,
} from "./destination-url.ts";

describe("normalizeDestinationUrl", () => {
  test("KEEPS the identifying query — two YouTube videos never collapse", () => {
    // The whole reason this isn't `normalizeArticleUrl` (which strips the query and
    // would make every watch?v=… one key).
    const a = normalizeDestinationUrl("https://www.youtube.com/watch?v=AAAAAAAAAAA");
    const b = normalizeDestinationUrl("https://www.youtube.com/watch?v=BBBBBBBBBBB");
    expect(a).toBe("https://youtube.com/watch?v=AAAAAAAAAAA");
    expect(b).toBe("https://youtube.com/watch?v=BBBBBBBBBBB");
    expect(a).not.toBe(b);
  });

  test("every YouTube URL shape canonicalizes onto ONE key per video", () => {
    const key = "https://youtube.com/watch?v=AAAAAAAAAAA";
    expect(normalizeDestinationUrl("https://youtu.be/AAAAAAAAAAA?si=Xy_1")).toBe(key);
    expect(normalizeDestinationUrl("https://www.youtube.com/watch?v=AAAAAAAAAAA&t=42")).toBe(key);
    expect(normalizeDestinationUrl("https://m.youtube.com/shorts/AAAAAAAAAAA")).toBe(key);
    // Host-gated: a non-YouTube URL carrying `?v=<11 chars>` is untouched.
    expect(normalizeDestinationUrl("https://ex.test/p?v=AAAAAAAAAAA")).toBe(
      "https://ex.test/p?v=AAAAAAAAAAA",
    );
  });

  test("KEEPS a hash ROUTE (SPA) when the path is empty — that's the whole address", () => {
    expect(normalizeDestinationUrl("https://site.example/#/post/123")).toBe(
      "https://site.example#/post/123",
    );
    // Two routes on the same host stay distinct…
    expect(normalizeDestinationUrl("https://site.example/#/post/123")).not.toBe(
      normalizeDestinationUrl("https://site.example/#/post/456"),
    );
    // …but a plain anchor on a real path is still dropped.
    expect(normalizeDestinationUrl("https://site.example/blog/x#/nope")).toBe(
      "https://site.example/blog/x",
    );
    expect(normalizeDestinationUrl("https://site.example/#section-2")).toBe("https://site.example");
  });

  test("returns null for unparseable or non-http(s) input", () => {
    expect(normalizeDestinationUrl("not a url")).toBeNull();
    expect(normalizeDestinationUrl("ftp://ex.test/file")).toBeNull();
    expect(normalizeDestinationUrl("")).toBeNull();
  });
});

describe("isDestinationUrl / isPdfUrl", () => {
  test("x.com / twitter.com / t.co are never external destinations", () => {
    expect(isDestinationUrl("https://x.com/a/status/1")).toBe(false);
    expect(isDestinationUrl("https://mobile.twitter.com/a")).toBe(false);
    expect(isDestinationUrl("https://t.co/abc")).toBe(false);
    expect(isDestinationUrl("https://example.com/p")).toBe(true);
    expect(isDestinationUrl("mailto:a@b.test")).toBe(false);
  });
});

describe("destinationGroupKey", () => {

  test("null (⇒ tweet-URL keying) for no link, a self-link, a PDF, or garbage", () => {
    expect(destinationGroupKey([])).toBeNull();
    expect(destinationGroupKey(["https://x.com/a/status/1"])).toBeNull();
    expect(destinationGroupKey(["https://arxiv.org/pdf/2401.00001v1.pdf"])).toBeNull();
    expect(destinationGroupKey(["https://arxiv.org/pdf/2401.00001v1"])).toBeNull();
    expect(destinationGroupKey(["javascript:alert(1)"])).toBeNull();
  });
});
