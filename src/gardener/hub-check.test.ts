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
  hubRetentionRefusal,
  keepHubFrontmatter,
  parseCheckReply,
  runHubCheck,
} from "./hub-check.ts";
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
    const out = parseCheckReply(`\`\`\`markdown\n${DRAFT.trim()}\n\`\`\`\n\n\`\`\`json\n[]\n\`\`\``);
    expect(out.ok && out.page.startsWith("---\ntype: concept")).toBe(true);
  });
});

describe("frontmatter keep", () => {
  test("restores the current fence, takes the draft's updated:, and unions in its new sources after the old", () => {
    const kept = keepHubFrontmatter(CURRENT, DRAFT);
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

  test("a bare [[…]] item from the draft is quoted by the finalize normalizer, block lists grow in place, and no sources key gets one", () => {
    const bare = DRAFT.replace('sources: ["[[Source A]]", "[[Old Source]]"]', "sources: [[[Source: A]]]");
    const kept = keepHubFrontmatter(CURRENT, bare);
    const fixed = normalizeFrontmatterScalars(kept, { relinkPending: true }).draft;
    expect(parseFrontmatter(fixed).sources).toEqual(["[[Old Source]]", "[[Source: A]]"]);
    expect(Bun.YAML.parse(fixed.split("---")[1]!) as Record<string, unknown>).toMatchObject({ sources: ["[[Old Source]]", "[[Source: A]]"] });

    const block = CURRENT.replace('sources: ["[[Old Source]]"]', 'sources:\n  - "[[Old Source]]"');
    const grown = keepHubFrontmatter(block, DRAFT);
    expect(Bun.YAML.parse(grown.split("---")[1]!) as Record<string, unknown>).toMatchObject({ sources: ["[[Old Source]]", "[[Source A]]"] });
    const none = CURRENT.replace('sources: ["[[Old Source]]"]\n', "");
    expect(parseFrontmatter(keepHubFrontmatter(none, DRAFT)).sources).toEqual(["[[Source A]]", "[[Old Source]]"]);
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
