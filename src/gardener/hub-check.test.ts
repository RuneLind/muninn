/**
 * The hub draft's check pass, frontmatter keep and retention (plan
 * `muninn-theme-map-hub-drafts`, P2). Model calls go through the injected
 * `call` seam; no real model.
 */
import { describe, expect, test } from "bun:test";
import { parseFrontmatter } from "../wiki/store.ts";
import { normalizeFrontmatterScalars } from "./draft.ts";
import {
  buildCheckPrompt,
  checkRationale,
  h2Headings,
  hubRetentionRefusal,
  keepHubFrontmatter,
  parseCheckReply,
  runHubCheck,
  seeAlsoTargets,
} from "./hub-check.ts";
import { maskFencedCode } from "../utils/markdown-scan.ts";
import { splitFrontmatter } from "../wiki/page-text.ts";
import type { HarvestedDoc } from "./types.ts";

const SOURCES: HarvestedDoc[] = [
  { key: "wiki:w/2026-10-20/sources/a.md", collection: "wiki:w", id: "2026-10-20/sources/a.md", url: "", title: "Source A", text: "A says the sky is blue. " + "pad ".repeat(1500) },
];
const CURRENT = `---
type: concept
title: Kites
aliases: [Kite]
created: 2026-01-01
updated: 2026-05-01
tags: [flight]
sources: ["[[Old Source]]"]
---
# Kites

Kites fly.

## History
Old text.

## See also
- [[Wind]]
- [[Gone Page]]
`;
const DRAFT = `---
type: concept
title: Kites
aliases: []
created: 2026-10-31
updated: 2026-10-31
tags: [flight, new]
sources: ["[[Source A]]", "[[Old Source]]"]
---
# Kites

Kites fly.
Kites are blue.

## History
Old text.

## See also
- [[Wind]]
- [[Source A]]
`;

const reply = (page: string, json = '[{"claim":"Kites are blue","verdict":"corrected","change":"the sky is blue, not kites"}]') =>
  `${page}\n\n\`\`\`json\n${json}\n\`\`\`\n`;

describe("the check pass", () => {
  test("the prompt marks only the added lines and carries the same sources at 4,000 chars", () => {
    const p = buildCheckPrompt({ draft: DRAFT, current: CURRENT, sources: SOURCES });
    expect(p).toMatch(/\d+ \+ Kites are blue\./);
    expect(p).toMatch(/\d+ {3}Kites fly\./);
    expect(p).toContain("[… truncated for length]");
    const create = buildCheckPrompt({ draft: DRAFT, current: null, sources: SOURCES });
    expect(create).toMatch(/\d+ \+ Kites fly\./);
    expect(create).toContain("every line is new");
  });

  test("a reply with the page and a json list passes, its title pinned to the expected spelling", async () => {
    const page = DRAFT.replace("title: Kites", "title: kites").replace("Kites are blue.", "The sky is blue.");
    const out = await runHubCheck({ draft: DRAFT, current: CURRENT, sources: SOURCES, expectedTitle: "Kites", call: async () => reply(page) });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.draft).toContain("title: Kites\n");
    expect(out.draft).toContain("The sky is blue.");
    expect(out.findings).toEqual([{ claim: "Kites are blue", verdict: "corrected", change: "the sky is blue, not kites" }]);
    expect(checkRationale("Lead.", out.findings)).toBe("Lead.\nCheck pass: 1 claim checked (1 corrected).\n- [corrected] Kites are blue → the sky is blue, not kites");
  });

  test("a reply that changes the title, has no json block, or a call that throws refuses the draft", async () => {
    const renamed = await runHubCheck({ draft: DRAFT, current: CURRENT, sources: SOURCES, expectedTitle: "Kites", call: async () => reply(DRAFT.replace("title: Kites", "title: Kite Flying")) });
    expect(renamed).toEqual({ ok: false, reason: 'the check pass changed the title to "Kite Flying" (expected "Kites")' });
    const noJson = await runHubCheck({ draft: DRAFT, current: CURRENT, sources: SOURCES, expectedTitle: "Kites", call: async () => DRAFT });
    expect(noJson).toEqual({ ok: false, reason: "the check reply has no json block" });
    const threw = await runHubCheck({ draft: DRAFT, current: CURRENT, sources: SOURCES, expectedTitle: "Kites", call: async () => { throw new Error("timeout"); } });
    expect(threw).toEqual({ ok: false, reason: "the check pass failed: timeout" });
    expect(parseCheckReply(reply(DRAFT, "{}"))).toEqual({ ok: false, reason: "the check reply's json block is not a list" });
    expect(parseCheckReply(reply(DRAFT, "[oops"))).toEqual({ ok: false, reason: "the check reply's json block does not parse" });
    expect(parseCheckReply("```json\n[]\n```")).toEqual({ ok: false, reason: "the check reply has no page before its json block" });
  });

  test("a page wrapped in a markdown fence before the json block is unwrapped", () => {
    const out = parseCheckReply(`\`\`\`markdown\n${DRAFT.trim()}\n\`\`\`\n\n\`\`\`json\n[{"claim":"x","verdict":"supported","change":""}]\n\`\`\``);
    expect(out.ok && out.page.startsWith("---\ntype: concept")).toBe(true);
  });
});

describe("frontmatter keep", () => {
  test("restores the current fence, takes the draft's updated:, and unions in its new sources after the old", () => {
    const kept = keep(CURRENT, DRAFT, "2026-10-31")!;
    const fm = parseFrontmatter(kept);
    expect(fm.aliases).toEqual(["Kite"]);
    expect(fm.created).toBe("2026-01-01");
    expect(fm.updated).toBe("2026-10-31");
    expect(fm.tags).toEqual(["flight"]);
    expect(fm.sources).toEqual(["[[Old Source]]", "[[Source A]]"]);
    expect(kept).toContain("Kites are blue.");
    // The unioned line already agrees under both parsers: the normalizer leaves it be.
    expect(normalizeFrontmatterScalars(kept).draft).toBe(kept);
  });

  test("a bare [[…]] item from the draft is quoted, a block list is kept and grows, and no sources key gets one", () => {
    const bare = DRAFT.replace('sources: ["[[Source A]]", "[[Old Source]]"]', "sources: [[[Source: A]]]");
    const kept = keep(CURRENT, bare)!;
    const fixed = normalizeFrontmatterScalars(kept, { relinkPending: true }).draft;
    expect(parseFrontmatter(fixed).sources).toEqual(["[[Old Source]]", "[[Source: A]]"]);
    expect(Bun.YAML.parse(fixed.split("---")[1]!) as Record<string, unknown>).toMatchObject({ sources: ["[[Old Source]]", "[[Source: A]]"] });

    const block = CURRENT.replace('sources: ["[[Old Source]]"]', 'sources:\n  - "[[Old Source]]"');
    const grown = keep(block, DRAFT)!;
    expect(Bun.YAML.parse(grown.split("---")[1]!) as Record<string, unknown>).toMatchObject({ sources: ["[[Old Source]]", "[[Source A]]"] });
    const none = CURRENT.replace('sources: ["[[Old Source]]"]\n', "");
    expect(parseFrontmatter(keep(none, DRAFT)!).sources).toEqual(["[[Source A]]", "[[Old Source]]"]);
  });
});

describe("retention", () => {
  const pages: Record<string, string> = { wind: "concepts/Wind.md", "source a": "sources/a.md" };
  const resolve = (t: string) => (pages[t.toLowerCase()] ? { relPath: pages[t.toLowerCase()]! } : undefined);

  test("passes a draft that keeps every heading and every resolving See also link, an unresolved one excused", () => {
    expect(hubRetentionRefusal(CURRENT, DRAFT, resolve)).toBeNull();
  });

  test("refuses a draft missing a See also link that resolves", () => {
    const dropped = DRAFT.replace("- [[Wind]]\n", "");
    expect(hubRetentionRefusal(CURRENT, dropped, resolve)).toBe("the draft drops See also link [[Wind]]");
    // The link moved out of See also into the body: still dropped from See also.
    expect(hubRetentionRefusal(CURRENT, dropped.replace("Old text.", "Old text, see [[Wind]]."), resolve)).toBe("the draft drops See also link [[Wind]]");
  });

  test("refuses a draft that drops a ## heading; a heading inside code does not count", () => {
    expect(hubRetentionRefusal(CURRENT, DRAFT.replace("## History\n", ""), resolve)).toBe('the draft drops the heading "## History"');
    const fenced = CURRENT.replace("Kites fly.", "```\n## Not a heading\n```");
    expect(hubRetentionRefusal(fenced, DRAFT, resolve)).toBeNull();
  });
});

// ── Fix round 1 (PR #977 review): the check reply's findings block, and a
// frontmatter keep that reads every `sources:` form and writes one both parsers agree on.

/** keepHubFrontmatter's text, or null for a refusal (shape-tolerant, so the red run reads behaviour). */
function keep(current: string, draft: string, today = "2026-12-11"): string | null {
  const r = (keepHubFrontmatter as unknown as (c: string, d: string, t: string) => unknown)(current, draft, today);
  if (typeof r === "string") return r;
  const o = r as { ok: boolean; text?: string };
  return o.ok ? o.text! : null;
}
const fence = (text: string) => text.split("\n---")[0]!.replace(/^---\n/, "");
/** The `sources:` both parsers read; fails the test when they disagree or YAML throws. */
function agreedSources(text: string): unknown {
  const y = (Bun.YAML.parse(fence(text)) as Record<string, unknown>).sources;
  expect(parseFrontmatter(text).sources).toEqual(y as string[]);
  return y;
}

describe("the check reply's findings block (fix round 1)", () => {
  const SHAPE = DRAFT.replace("## See also", '## Shape\nA reply looks like:\n\n```json\n[{"name":"search","args":{}}]\n```\n\nThe tool runs once.\n\n## See also');

  test("a page holding its own json fence, with no findings block after it, is refused", () => {
    const out = parseCheckReply(SHAPE);
    expect(out.ok).toBe(false);
  });

  test("the findings block counts only when it ends the reply; the page keeps its own json fence whole", () => {
    const out = parseCheckReply(reply(SHAPE));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.page).toContain("The tool runs once.");
    expect(out.page).toContain("- [[Source A]]");
    expect(out.findings).toHaveLength(1);
    expect(parseCheckReply(`${reply(DRAFT)}\nThat is all.`).ok).toBe(false);
  });

  test("findings that are not {claim, verdict, change} objects, or an empty list, refuse", () => {
    expect(parseCheckReply(reply(DRAFT, '[{"name":"search","args":{}}]')).ok).toBe(false);
    expect(parseCheckReply(reply(DRAFT, '[{"claim":"x","verdict":"supported","change":""}, "loose"]')).ok).toBe(false);
    expect(parseCheckReply(reply(DRAFT, "[]")).ok).toBe(false);
  });
});

describe("frontmatter keep reads every sources form (fix round 1)", () => {
  const COMMA = "Multi-Agent Coding Workspaces Comparison (Rex, Herdr, T3 Code, Orca)";

  test("a new comma-holding title is one quoted item under both parsers", () => {
    const kept = keep(CURRENT, DRAFT.replace('sources: ["[[Source A]]", "[[Old Source]]"]', `sources: [[[${COMMA}]], "[[Source A]]"]`));
    expect(kept).not.toBeNull();
    expect(agreedSources(kept!)).toEqual(["[[Old Source]]", `[[${COMMA}]]`, "[[Source A]]"]);
    expect(kept!).toContain(`"[[${COMMA}]]"`);
  });

  test("a column-0 block list and a multi-line flow list keep every item once, read the same by both parsers", () => {
    for (const form of ['sources:\n- "[[Old Source]]"\n- "[[Older]]"', 'sources: [\n  "[[Old Source]]",\n  "[[Older]]"\n  ]']) {
      const kept = keep(CURRENT.replace('sources: ["[[Old Source]]"]', form), DRAFT);
      expect(kept).not.toBeNull();
      expect(agreedSources(kept!)).toEqual(["[[Old Source]]", "[[Older]]", "[[Source A]]"]);
    }
  });

  test("the scalar wikilink form and a plain literal survive unchanged in meaning", () => {
    const scalar = keep(CURRENT.replace('sources: ["[[Old Source]]"]', "sources: [[Gone]]"), DRAFT);
    expect(agreedSources(scalar!)).toEqual(["[[Gone]]", "[[Source A]]", "[[Old Source]]"]);
    const literal = keep(CURRENT.replace('sources: ["[[Old Source]]"]', 'sources: ["[[Old Source]]", Claude Code + NotebookLM = CHEAT CODE]'), DRAFT);
    expect(agreedSources(literal!)).toEqual(["[[Old Source]]", "Claude Code + NotebookLM = CHEAT CODE", "[[Source A]]"]);
  });

  test("updated: is today whether or not the draft carries one", () => {
    const noUpdated = DRAFT.replace("updated: 2026-10-31\n", "");
    expect(parseFrontmatter(keep(CURRENT, noUpdated)!).updated).toBe("2026-12-11");
    expect(parseFrontmatter(keep(CURRENT, DRAFT)!).updated).toBe("2026-12-11");
  });
});

describe("retention reads prose by the repo's fence scanner (fix round 1, finding 3)", () => {
  const F = "```";
  const PAGES: Record<string, string> = {
    "info-string fence inside a fence": `---\ntitle: T\n---\n# T\n\n## Real\n\n${F}md\nx\n${F}ts\n## Inside code\n${F}\n\n## After\n`,
    "tilde fence holding a backtick line": `# T\n\n~~~\n${F}\n## In tilde\n~~~\n\n## Real\n`,
    "a longer backtick fence around a shorter one": `# T\n\n${F}\`\n${F}\n## Nested\n${F}\n${F}\`\n\n## Real\n`,
    "an unclosed fence stays text": `# T\n\n## One\n\n${F}\n## Two\n`,
    "a four-space indented fence is not a fence": `# T\n\n    ${F}\n## Shown\n    ${F}\n`,
  };
  const maskedH2 = (page: string) =>
    maskFencedCode(splitFrontmatter(page).body)
      .split("\n")
      .flatMap((l) => {
        const m = /^##\s+(.+?)\s*#*\s*$/.exec(l);
        return m ? [m[1]!] : [];
      });

  for (const [name, page] of Object.entries(PAGES)) {
    test(`h2Headings matches maskFencedCode: ${name}`, () => {
      expect(h2Headings(page)).toEqual(maskedH2(page));
    });
  }

  test("a draft that rewrites a code block holding a ## line is not refused for it", () => {
    const current = PAGES["info-string fence inside a fence"]!;
    const draft = current.replace("## Inside code", "## Rewritten in code");
    expect(hubRetentionRefusal(current, draft, () => undefined)).toBeNull();
  });

  test("a See also link inside an info-string block is not a See also target", () => {
    const page = `# T\n\n## See also\n\n- [[A]]\n${F}md\nx\n${F}ts\n- [[In code]]\n${F}\n- [[B]]\n`;
    expect(seeAlsoTargets(page)).toEqual(["A", "B"]);
  });
});
