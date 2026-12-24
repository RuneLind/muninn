/** What a captured draft may hold to be added without a review, one draft per rule. */
import { describe, expect, test } from "bun:test";
import type { WikiProposal } from "../db/wiki-proposals.ts";
import { FACTCHECK_SENTINEL_END, FACTCHECK_SENTINEL_START } from "../wiki/factcheck-context.ts";
import { ALIAS_MAX, unusualDraft } from "./auto-add-rules.ts";

const NOON = Date.parse("2026-12-20T11:00:00Z");
const FACTCHECK = `${FACTCHECK_SENTINEL_START}\n\n## Faktasjekk\n\n<Fold title="x">\n\ntext\n\n</Fold>\n\n${FACTCHECK_SENTINEL_END}\n`;
const page = (extra = "", body = "", title = "Page A") => `---\ntype: source\ntitle: ${JSON.stringify(title)}\n${extra}---\n\n# ${title}\n\nBody.\n${body}`;
const reason = (draft: string, { createdAt = NOON, checked = false } = {}) =>
  unusualDraft({ draft, targetPath: "sources/Page A.mdx", createdAt, sourceDocs: [checked ? { factcheckSha256: "a" } : {}] } as WikiProposal);

describe("an unusual draft waits for a click", () => {
  test.each([
    ["a field source pages do not have", page("status: x\n"), "Its frontmatter has a field that source pages do not have (status)"],
    ["such a field, not a plain word", page("odd key: x\n"), "Its frontmatter has a field that source pages do not have (odd key)"],
    ["a nested field", page("meta:\n  title: x\n"), "Its frontmatter has a field that source pages do not have (meta)"],
    ["frontmatter that is not YAML", page("tags: [x\n"), "Its frontmatter could not be read"],
    ["a component", page("", "\n<Meter>\n\n- a\n\n</Meter>\n"), "It uses a component that source pages do not (Meter)"],
    ["a component mid-text", page("", '\nSee <Pill tone="ok">x</Pill>.\n'), "It uses a component that source pages do not (Pill)"],
    ["a component inside one they use", page("", '\n<Callout type="note" title="T">\n\n<Fold title="x">\n\ntext\n\n</Fold>\n\n</Callout>\n'), "It uses a component that source pages do not (Fold)"],
    ["a component in a fact-check the row does not record", page("", `\n${FACTCHECK}`), "It uses a component that source pages do not (Fold)"],
    ["an earlier created date", page("created: 2020-01-01\n"), "Its created date (2020-01-01) is not the day it was drafted"],
    ["a later created date", page("created: 2026-12-21\n"), "Its created date (2026-12-21) is not the day it was drafted"],
    ["a created value that is no date", page("created: soon\n"), "Its created date (soon) is not the day it was drafted"],
    ["an alias over the limit", page(`aliases: [ok, ${"a".repeat(121)}]\n`), "One of its aliases is 121 characters long (at most 120)"],
  ])("%s", (_name, draft, want) => expect(reason(draft!)).toBe(want!));

  test("a component before or after a recorded fact-check still counts", () => {
    const fold = '\n<Fold title="x">\n\ntext\n\n</Fold>\n\n';
    expect(reason(page("", `${fold}${FACTCHECK}`), { checked: true })).toMatch(/\(Fold\)$/);
    expect(reason(page("", `\n${FACTCHECK}${fold}`), { checked: true })).toMatch(/\(Fold\)$/);
  });
});

describe("a title that holds a web address waits, one that holds a name does not", () => {
  const held = (title: string) => reason(page("", "", title)) === "Its title holds a web address";
  test.each([
    "Read https://example.org now", "Read HTTPS://EXAMPLE.ORG", "obsidian://open", "Read www.example.org", "WWW.Example.org",
    "github.com/owner/repo", "Read example.org/page", "example.co.uk/path", "docs.my-site.example.dev/a", "(example.com/x)", "see/example.com/x",
    "example.ai/x", "example.io/x", "blåbær.no/sti", "https://docs.rs/x", "www.example.sh/x",
  ])("held: %s", (title) => expect(held(title)).toBe(true));
  test.each([
    "AGENTS.md/CLAUDE.md", "agents.md/claude.md", "Node.js/Express", "node.js/express", "ASP.NET/Core", "Socket.io/Express", "Example.com/Example.org",
    "install.sh/setup.sh", "main.rs/lib.rs", "app.py/test.py", "libx.so/libx.a", "and.or/both", "v2.0/3", "Node.js, CI/CD and v2.0/3",
    "example.com", "example.com/", "example.com / x", "example.community/x", "Kåre.no/x", "example.com.md/x",
  ])("not held: %s", (title) => expect(held(title)).toBe(false));
});

describe("a normal draft does not", () => {
  test.each([
    ["every field", page("aliases: [Node.js, B]\ncreated: 2026-12-20\nupdated: 2026-12-20\ntags: [ai]\nurl: https://example.com/a\nsources: [https://example.com/a]\n")],
    ["no url, aliases or created", page()],
    ["an alias at the limit", page(`aliases: ["${"å".repeat(ALIAS_MAX)}"]\n`)],
    ["the components source pages use", page("", '\n<Callout type="note" title="T">\n\ntext\n\n</Callout>\n\nIs it so? <Verdict v="true">yes</Verdict>\n')],
    ["tags in code", page("", '\n`<Fold>` and `<Pill>x</Pill>`\n\n```\n<Fold title="x">\n\ntext\n\n</Fold>\n```\n')],
  ])("%s", (_name, draft) => expect(reason(draft)).toBeNull());

  test("the fact-check muninn appended may use any component", () => {
    expect(reason(page("", `\n${FACTCHECK}`), { checked: true })).toBeNull();
  });

  test("a page dated before midnight and saved after it", () => {
    const createdAt = Date.parse("2026-12-20T23:10:00Z"); // 00:10 in Oslo
    expect(["19", "20", "21", "22"].map((d) => reason(page(`created: 2026-12-${d}\n`), { createdAt }) === null)).toEqual([false, true, true, false]);
  });
});
