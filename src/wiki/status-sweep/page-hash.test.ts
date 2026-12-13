/**
 * The content hash and the decoded status note muninn computes for a Status
 * row's current half must equal the sweep's: the fixture pages and hashes are
 * copies of claude-skills `plan-status-sweep/scripts/fixtures/content-hash*`
 * (copy them again when the skill's rule moves).
 */
import { describe, expect, test } from "bun:test";
import path from "node:path";
import { contentHash, contentHashText, decodedStatusNote, pageText } from "./page-hash.ts";

const FIX = path.join(import.meta.dir, "..", "__fixtures__");
const expected = (await Bun.file(path.join(FIX, "content-hash.json")).json()) as { pages: { page: string; sha256: string; removedLines: number[] }[] };

describe("content hash: the sweep's fixture pages", () => {
  test("the fixture lists three pages", () => {
    expect(expected.pages.map((p) => p.page).sort()).toEqual(["content-hash-bom.mdx", "content-hash-nbsp.mdx", "content-hash-page.mdx"]);
  });
  for (const p of expected.pages) {
    test(`${p.page} hashes to the sweep's value, read as bytes or as Bun.file text`, async () => {
      const bytes = await Bun.file(path.join(FIX, p.page)).bytes();
      // readFileSync-style decode keeps a BOM; Bun.file().text() drops it. Both must agree.
      const keepBom = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
      expect(contentHash(keepBom)).toBe(p.sha256);
      expect(contentHash(await Bun.file(path.join(FIX, p.page)).text())).toBe(p.sha256);
    });
    test(`${p.page} removes exactly the listed lines`, async () => {
      const text = pageText(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await Bun.file(path.join(FIX, p.page)).bytes()));
      const lines = text.split("\n");
      const kept = new Set(contentHashText(text).split("\n"));
      const removed = lines.map((l, i) => (kept.has(l) ? null : i + 1)).filter((n): n is number => n !== null);
      expect(removed).toEqual(p.removedLines);
    });
  }
  test("a status-key edit leaves the hash; a body or other key edit moves it", async () => {
    const raw = await Bun.file(path.join(FIX, "content-hash-page.mdx")).text();
    const base = contentHash(raw);
    expect(contentHash(raw.replace(/status_date:.*\n/, "status_date: 2030-01-01\n"))).toBe(base);
    expect(contentHash(raw + "\nOne more line.\n")).not.toBe(base);
    expect(contentHash(raw.replace(/^title:.*$/m, "title: Another title"))).not.toBe(base);
    expect(contentHash(raw.replace(/\n/g, "\r\n"))).toBe(base);
  });
});

describe("decoded status note: the sweep's rule", () => {
  const page = (fm: string) => `---\ntitle: T\n${fm}\n---\n\nBody.\n`;
  test("a quoted note with an escape is decoded", () => {
    expect(decodedStatusNote(page('status_note: "TEST-601: \\"lost\\" no more"'))).toBe('TEST-601: "lost" no more');
  });
  test("a wrapped note is whole; a block note keeps its lines", () => {
    expect(decodedStatusNote(page('status_note: "app #15 merget;\n  app #15 er i prod"'))).toBe("app #15 merget; app #15 er i prod");
    expect(decodedStatusNote(page("status_note: |\n  one\n  two"))).toBe("one\ntwo\n");
  });
  test("null is empty, a number is its string, none is undefined", () => {
    expect(decodedStatusNote(page("status_note:"))).toBe("");
    expect(decodedStatusNote(page("status_note: 12"))).toBe("12");
    expect(decodedStatusNote(page("plan_status: in-flight"))).toBeUndefined();
    expect(decodedStatusNote("No frontmatter.\n")).toBeUndefined();
  });
  test("a frontmatter that is no YAML map gives the last raw line, one pair of quotes removed", () => {
    expect(decodedStatusNote(page('bad: [unclosed\nstatus_note: "first"\nstatus_note: "a \\"b\\""'))).toBe('a \\"b\\"');
  });
  test("the fixture's notes decode as the sweep's rows carry them", async () => {
    const fx = (await Bun.file(path.join(FIX, "status-sweep-output.json")).json()) as { report: { page: string; status_note?: string }[] };
    const bom = fx.report.find((r) => r.page === "plans/bom.mdx")!;
    expect(decodedStatusNote(await Bun.file(path.join(FIX, "content-hash-bom.mdx")).text())).toBe(bom.status_note!);
  });
});
