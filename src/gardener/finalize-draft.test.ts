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

/** A logger that records its warn lines (`{name}` placeholders filled in). */
function recordingLog(): { log: FinalizeDraftParams["log"]; warns: string[] } {
  const warns: string[] = [];
  const fill = (msg: string, props?: Record<string, unknown>) =>
    msg.replace(/\{(\w+)\}/g, (_, k: string) => String(props?.[k] ?? ""));
  const log = {
    warn: (msg: string, props?: Record<string, unknown>) => void warns.push(fill(msg, props)),
    info: () => {},
    error: () => {},
    debug: () => {},
  } as unknown as FinalizeDraftParams["log"];
  return { log, warns };
}

/** The stored frontmatter: each of title/aliases/sources agrees under both
 *  parsers, or a warn line names it as one they read differently. */
function expectStoredSettled(stored: string, warns: string[]) {
  const block = stored.slice(4, stored.indexOf("\n---", 3));
  let strict: Record<string, unknown> | undefined;
  try {
    strict = Bun.YAML.parse(block) as Record<string, unknown>;
  } catch {
    strict = undefined;
  }
  const ours = parseFrontmatter(stored);
  for (const key of ["title", "aliases", "sources"] as const) {
    const agrees = strict !== undefined && JSON.stringify(strict[key] ?? null) === JSON.stringify(ours[key] ?? null);
    if (!agrees) expect(warns.some((w) => w.includes("reads differently") && w.includes(`${key}: `))).toBe(true);
  }
}

describe("finalizeDraft — frontmatter written after the first normalizer pass (fix round 1)", () => {
  const page = (sources: string) =>
    `---\ntype: concept\ntitle: Plain\naliases: []\ntags: []\nsources: ${sources}\n---\n\n# Plain\n\nLead.\n`;

  test("the multi-link scalar `sources: [[A]], [[B]]` with a null index is relinked as on main", async () => {
    for (const [raw, targets] of [
      ["[[A]], [[B]]", "A, B"],
      ["[[A|x]], [[B|y]]", "A, B"],
      ["[[A]], [[B]], [[C]]", "A, B, C"],
    ] as const) {
      const { log, warns } = recordingLog();
      const p = params(page(raw), { index: null, log, sourceDocs: [{ collection: "c", docId: "d", title: "D", url: "https://u.test/1" }] });
      await finalizeDraft(p);
      expect(warns).toContain(`Gardener draft for t: replaced unresolved source link(s) with URLs: ${targets}`);
      expect(p.inserted[0]!.draft).toContain("sources: [https://u.test/1]\n");
    }
  });

  test("an appended source URL holding `[]` and `,` is stored so both parsers read it", async () => {
    const url = "https://ex.com/p?ids[]=1,2";
    const { log, warns } = recordingLog();
    const p = params(page("[[[Missing]]]"), { log, sourceDocs: [{ collection: "c", docId: "d", title: "D", url }] });
    await finalizeDraft(p);
    const stored = p.inserted[0]!.draft;
    expect(parseFrontmatter(stored).sources).toEqual([url]);
    expectStoredSettled(stored, warns);
  });

  test("a URL literal the relink step keeps raw on a rebuild is quoted by the pass before the insert", async () => {
    const { log, warns } = recordingLog();
    const p = params(page("[[A]], https://ex.test/a#x: y, [[B]]"), { index: null, log });
    await finalizeDraft(p);
    const stored = p.inserted[0]!.draft;
    expect(parseFrontmatter(stored).sources).toEqual(["https://ex.test/a#x: y", "https://x.test/b"]);
    const strict = Bun.YAML.parse(stored.slice(4, stored.indexOf("\n---", 3))) as Record<string, unknown>;
    expect(strict.sources).toEqual(["https://ex.test/a#x: y", "https://x.test/b"]);
    expectStoredSettled(stored, warns);
  });

  test("a resolved link no quoting can hold never swallows the items after it, and is logged", async () => {
    const { log, warns } = recordingLog();
    const p = params(page(`[https://k.test/a, [[Rune's "x"]], [[Z]]]`), { log, index: index([`Rune's "x"`]) });
    await finalizeDraft(p);
    const stored = p.inserted[0]!.draft;
    const sources = parseFrontmatter(stored).sources as string[];
    expect(sources).toContain("https://k.test/a");
    expect(sources).toContain("https://x.test/b");
    expectStoredSettled(stored, warns);
  });
});

describe("finalizeDraft — the normalizer's warn line carries botName and topic (fix round 1 batch 2)", () => {
  test("a cannot-quote value is logged with the proposal's botName and topic, on both passes", async () => {
    const props: Record<string, unknown>[] = [];
    const log = {
      warn: (msg: string, p?: Record<string, unknown>) => void (msg.includes("reads differently") && props.push(p ?? {})),
      info: () => {},
      error: () => {},
      debug: () => {},
    } as unknown as FinalizeDraftParams["log"];
    const draft = `---\ntype: concept\ntitle: Plain\naliases: [Doe's Law, Other]\ntags: []\nsources: []\n---\n\n# Plain\n\nLead.\n`;
    await finalizeDraft(params(draft, { log, botName: "jarvis", topicKey: "topic-42" }));
    expect(props.length).toBe(2);
    for (const p of props) {
      expect(p.botName).toBe("jarvis");
      expect(p.topic).toBe("topic-42");
    }
  });
});
