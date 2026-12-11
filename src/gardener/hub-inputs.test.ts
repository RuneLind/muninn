/**
 * The hub-draft adapter and hub mode in `buildDraftPrompt` (plan
 * `muninn-theme-map-hub-drafts`, P2): the drift input set equals the digest's
 * `sinceUpdate` set, the gap ranking, the 12 + 30 caps, and the weekly prompt
 * left byte-identical. Synthetic pages only.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { buildDraftPrompt, HUB_CONVENTIONS_DIGEST, WIKI_CONVENTIONS_DIGEST } from "./draft.ts";
import { driftInputRels, firstSentence, gapInputRels, HUB_LIST_MAX, HUB_READ_MAX, hubInputs, type HubInputPage } from "./hub-inputs.ts";
import { buildThemeMapDigest } from "../wiki/work-map/theme-digest.ts";

const NOW = Date.parse("2026-10-31T10:00:00Z");

function src(rel: string, created: string, tags: string[] = ["t"]): HubInputPage {
  const name = rel.split("/").pop()!.replace(/\.mdx?$/, "");
  return { relPath: rel, name, title: `Title ${name}`, type: "source", domain: "ai", tags, created, url: `https://example.com/${name}` };
}
function hub(rel: string, updated: string): HubInputPage {
  const name = rel.split("/").pop()!.replace(/\.mdx?$/, "");
  return { relPath: rel, name, title: name, type: "concept", domain: "ai", tags: [], updated };
}
const key = (r: string) => r.toLowerCase();

/** `n` sources linking concepts/H.md, `after` of them created after its update. */
function driftFixture(n: number, after: number) {
  const pages: HubInputPage[] = [hub("concepts/H.md", "2026-10-10"), hub("concepts/Other.md", "2026-10-01")];
  const outgoing = new Map<string, string[]>();
  for (let i = 0; i < n; i++) {
    const rel = `sources/s${String(i).padStart(3, "0")}.md`;
    const day = i < after ? `2026-10-${String(11 + (i % 20)).padStart(2, "0")}` : "2026-10-05";
    pages.push(src(rel, day));
    outgoing.set(key(rel), [key("concepts/H.md"), ...(i % 2 ? [key("concepts/Other.md")] : [])]);
  }
  // Out of the window: never an input.
  pages.push(src("sources/old.md", "2026-08-01"));
  outgoing.set(key("sources/old.md"), [key("concepts/H.md")]);
  // Created after the update but not linking the hub.
  pages.push(src("sources/unlinked.md", "2026-10-20"));
  return { pages, outgoing };
}

describe("drift inputs", () => {
  test("equal the digest's sinceUpdate set for the hub, newest first", () => {
    const { pages, outgoing } = driftFixture(40, 27);
    const digest = buildThemeMapDigest({ wiki: "w", nowMs: NOW, pages, outgoing, previous: null });
    const h = digest.hubs.find((x) => x.relPath === "concepts/H.md")!;
    const rels = driftInputRels(pages, outgoing, "concepts/H.md", NOW);
    expect(rels.length).toBe(h.sinceUpdate);
    expect(h.sinceUpdate).toBe(27);
    const created = rels.map((r) => pages.find((p) => p.relPath === r)!.created!);
    expect(created).toEqual([...created].sort().reverse());
    expect(rels).not.toContain("sources/unlinked.md");
    expect(rels).not.toContain("sources/old.md");
    // The other hub, updated earlier, counts its own set the same way.
    const o = digest.hubs.find((x) => x.relPath === "concepts/Other.md")!;
    expect(driftInputRels(pages, outgoing, "concepts/Other.md", NOW).length).toBe(o.sinceUpdate);
  });

  test("a hub refreshed since the run has no inputs", () => {
    const { pages, outgoing } = driftFixture(30, 25);
    const refreshed = pages.map((p) => (p.relPath === "concepts/H.md" ? { ...p, updated: "2026-10-31" } : p));
    expect(driftInputRels(refreshed, outgoing, "concepts/H.md", NOW)).toEqual([]);
    expect(driftInputRels(pages, outgoing, "concepts/Missing.md", NOW)).toEqual([]);
  });

  test("an 83-input hub reads 12 in full and names 30, and the hub prompt carries exactly those", async () => {
    const { pages, outgoing } = driftFixture(90, 83);
    const rels = driftInputRels(pages, outgoing, "concepts/H.md", NOW);
    expect(rels.length).toBe(83);
    const reads: string[] = [];
    const inputs = await hubInputs({
      wiki: "jarvis",
      rels,
      pages,
      readText: async (r) => {
        reads.push(r);
        return `---\ntitle: x\n---\n# Heading\n\nFirst sentence of ${r}. Second one.\n\n${"word ".repeat(2000)}`;
      },
    });
    expect(inputs.read.length).toBe(HUB_READ_MAX);
    expect(inputs.listed.length).toBe(HUB_LIST_MAX);
    expect(inputs.total).toBe(83);
    // Reads stop once both caps are full.
    expect(reads.length).toBe(HUB_READ_MAX + HUB_LIST_MAX);
    expect(inputs.read[0]!.id).toBe(`${pages.find((p) => p.relPath === rels[0])!.created}/${rels[0]}`);
    expect(inputs.read[0]!.url).toMatch(/^https:\/\/example.com\//);
    expect(inputs.sourceDocs[0]).toEqual({ collection: "wiki:jarvis", docId: rels[0]!, title: inputs.read[0]!.title, url: inputs.read[0]!.url });
    expect(inputs.listed[0]).toBe(`- Title ${rels[12]!.split("/").pop()!.replace(".md", "")}: First sentence of ${rels[12]}.`);

    const prompt = buildDraftPrompt({
      cluster: { topicKey: "hub:concepts/H.md", kind: "concept", domain: "ai", label: "H", docIds: [] },
      mode: "update",
      docs: inputs.read,
      today: "2026-10-31",
      currentBody: "---\ntype: concept\ntitle: H\n---\n# H\n",
      hub: { listed: inputs.listed },
    });
    expect(prompt.match(/^### Source page \d+:/gm)?.length).toBe(12);
    // Hub mode keeps the adapter's order: the first read page is the newest input.
    expect(prompt.indexOf(`### Source page 1: ${inputs.read[0]!.title}`)).toBeGreaterThan(0);
    expect(prompt.match(/\[… truncated for length\]/g)?.length).toBe(12);
    for (const line of inputs.listed) expect(prompt).toContain(line);
    expect(prompt).toContain("SOURCE PAGES LISTED BY NAME");
  });
});

describe("gap inputs", () => {
  test("cited pages first, then sources with the cited pages' most common tag, by shared tags", () => {
    const pages: HubInputPage[] = [
      src("sources/c1.md", "2026-10-20", ["pq", "crypto"]),
      src("sources/c2.md", "2026-10-21", ["pq", "nist"]),
      src("sources/one-shared.md", "2026-10-29", ["pq"]),
      src("sources/two-shared.md", "2026-10-22", ["pq", "crypto", "x"]),
      src("sources/no-top.md", "2026-10-30", ["crypto", "nist"]),
      src("sources/old.md", "2026-07-01", ["pq", "crypto"]),
    ];
    expect(gapInputRels(pages, ["sources/c1.md", "sources/c2.md", "sources/gone.md"], NOW)).toEqual([
      "sources/c1.md",
      "sources/c2.md",
      "sources/two-shared.md",
      "sources/one-shared.md",
    ]);
  });
});

describe("hub mode in buildDraftPrompt", () => {
  test("the weekly prompt is byte-identical without hub mode", () => {
    // Hashes taken from buildDraftPrompt before hub mode existed (origin/main dcb26e60).
    const cluster = { topicKey: "agent-memory", kind: "concept" as const, domain: "ai" as const, label: "Agent Memory", docIds: [] };
    const docs = Array.from({ length: 10 }, (_, i) => ({
      key: `youtube-summaries/2026-07-${String(10 + i).padStart(2, "0")}-doc-${i}`,
      collection: "youtube-summaries",
      id: `2026-07-${String(10 + i).padStart(2, "0")}-doc-${i}`,
      url: i % 3 === 0 ? "" : `https://example.com/${i}`,
      title: `Doc ${i}`,
      text: `Body ${i} `.repeat(i === 4 ? 900 : 20) + (i === 4 ? "\n```ts\nconst x = 1;\n" + "y ".repeat(500) : ""),
    }));
    const hashes = (["create", "update"] as const).map((mode) =>
      createHash("sha256")
        .update(
          buildDraftPrompt({
            cluster,
            mode,
            docs,
            today: "2026-12-11",
            currentBody: mode === "update" ? "---\ntype: concept\ntitle: Agent Memory\n---\n# Agent Memory\nOld." : null,
            related: [{ title: "Context Windows", snippet: "About windows." }],
          }),
        )
        .digest("hex"),
    );
    expect(hashes).toEqual([
      "a915c28afda783713b6f3ace7c796dfc52a9c79fefff7e2185b8dafe38927f11",
      "af970718726230eb127e72ae9da6cf52ac2e9ec414b8e2e191a857f3539d5043",
    ]);
  });

  test("hub mode swaps the sources rule for exact-title citations and asks an update to keep its sections", () => {
    expect(HUB_CONVENTIONS_DIGEST).not.toBe(WIKI_CONVENTIONS_DIGEST);
    expect(HUB_CONVENTIONS_DIGEST).not.toContain("prefer URLs");
    expect(HUB_CONVENTIONS_DIGEST).toContain('"[[<exact title>]]"');
    const long = `---\ntype: concept\ntitle: H\n---\n${"line\n".repeat(320)}`;
    const p = buildDraftPrompt({
      cluster: { topicKey: "hub:concepts/H.md", kind: "concept", domain: "ai", label: "H", docIds: [] },
      mode: "update",
      docs: [],
      today: "2026-10-31",
      currentBody: long,
      hub: { listed: [] },
    });
    expect(p).toContain("keep EVERY existing \"##\" section");
    expect(p).toContain("add at most about 80 lines");
    expect(p).toContain("Never split the page");
    expect(p).not.toContain("SOURCE PAGES LISTED BY NAME ---");
  });

  test("firstSentence skips headings, callouts and fences and strips link syntax", () => {
    expect(firstSentence("# T\n\n> [!note] x\n```\ncode.\n```\n- A [[Page|label]] and **bold** text. More.")).toBe("A label and bold text.");
    expect(firstSentence("")).toBe("");
  });

  test("firstSentence finds code by the repo's fence scanner (fix round 1, finding 3)", () => {
    expect(firstSentence("```md\nx\n```ts\nInside code.\n```\nReal sentence.")).toBe("Real sentence.");
    expect(firstSentence("~~~\n```\nIn tilde.\n~~~\nReal sentence.")).toBe("Real sentence.");
    // An unclosed fence is no fence (CommonMark), and its opener line is no sentence.
    expect(firstSentence("```ts\nReal sentence.")).toBe("Real sentence.");
  });
});
