import { test, expect, describe } from "bun:test";
import { finalizeDraft, type FinalizeDraftParams } from "./finalize-draft.ts";
import { parseFrontmatter, type WikiIndex, type WikiPageMeta } from "../wiki/store.ts";
import type { InsertWikiProposalParams, WikiProposal } from "../db/wiki-proposals.ts";
import { getLog } from "../logging.ts";

function index(titles: string[]): WikiIndex {
  const pages = titles.map((t) => ({ title: t, name: t, aliases: [], relPath: `sources/${t}.mdx`, type: "source" }) as unknown as WikiPageMeta);
  return {
    pages,
    resolve: (t: string) => pages.find((p) => p.title.toLowerCase() === t.trim().toLowerCase()),
  } as unknown as WikiIndex;
}

function params(draftText: string, over: Partial<FinalizeDraftParams> = {}): FinalizeDraftParams & { inserted: InsertWikiProposalParams[] } {
  const inserted: InsertWikiProposalParams[] = [];
  return {
    inserted,
    draftText,
    botName: "jarvis",
    topicKey: "t",
    kind: "concept",
    domain: "ai",
    mode: "create",
    targetPath: "concepts/Weekly Digest Robots.md",
    baseHash: null,
    wikiDir: "/tmp/wiki-root",
    index: index(["Sources — Tools"]),
    sourceDocs: [{ collection: "c", docId: "d", title: "D", url: "https://x.test/b" }],
    pendingCallout: true,
    rationale: null,
    related: [],
    insertProposal: async (p) => {
      inserted.push(p);
      return { id: "row-1", ...p } as unknown as WikiProposal;
    },
    log: getLog("gardener", "test"),
    ...over,
  };
}

describe("finalizeDraft — frontmatter both parsers read the same", () => {
  test("quotes `: ` titles, `@`/`#` aliases and the rebuilt sources before the insert", async () => {
    const draft = `---\ntype: concept\ntitle: Weekly Digest: Robots\naliases: [@digest, Digest #4, Plain]\ncreated: 2026-12-11\nupdated: 2026-12-11\ntags: []\nsources: [[[Sources — Tools]], [[Phantom]]]\n---\n\n# Weekly Digest\n\nLead.\n`;
    const p = params(draft);
    const out = await finalizeDraft(p);
    expect(out.outcome).toBe("inserted");
    const stored = p.inserted[0]!.draft;
    expect(stored).toContain("title: 'Weekly Digest: Robots'\n");
    expect(stored).toContain("aliases: ['@digest', 'Digest #4', Plain]\n");
    expect(stored).toContain('sources: ["[[Sources — Tools]]", https://x.test/b]\n');
    const strict = Bun.YAML.parse(stored.slice(4, stored.indexOf("\n---", 3))) as Record<string, unknown>;
    const ours = parseFrontmatter(stored);
    for (const k of ["title", "aliases", "sources"]) expect(strict[k]).toEqual(ours[k]!);
    expect(ours.sources).toEqual(["[[Sources — Tools]]", "https://x.test/b"]);
  });

  test("a shape-gate refusal returns its reason and inserts nothing", async () => {
    const p = params(`---\ntitle: No Type\n---\n\nBody`);
    const out = await finalizeDraft(p);
    expect(out).toEqual({ outcome: "refused", reason: "missing frontmatter key: type" });
    expect(p.inserted).toEqual([]);
  });

  test("pendingCallout off leaves a URL-less doc without the callout", async () => {
    const draft = `---\ntype: concept\ntitle: Plain\naliases: []\ntags: []\nsources: []\n---\n\n# Plain\n\nLead.\n`;
    const docs = [{ collection: "c", docId: "d", title: "D", url: "" }];
    const on = params(draft, { sourceDocs: docs });
    await finalizeDraft(on);
    expect(on.inserted[0]!.draft).toContain("Source pending ingestion");
    const off = params(draft, { sourceDocs: docs, pendingCallout: false });
    await finalizeDraft(off);
    expect(off.inserted[0]!.draft).not.toContain("Source pending ingestion");
  });

  test("an insert error is returned, not thrown", async () => {
    const p = params(`---\ntype: concept\ntitle: Plain\n---\n\n# Plain\n\nLead.\n`, {
      insertProposal: async () => {
        throw new Error("db down");
      },
    });
    const out = await finalizeDraft(p);
    expect(out.outcome).toBe("insert-failed");
  });
});
