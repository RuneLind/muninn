/**
 * Issue refs through the real index build, and the facet over them.
 *
 * Two temp wikis carrying the SAME pages, one with a `trackers` block in its
 * `.wiki-reader.json` and one without. The second pins the hard rule: on a
 * wiki with no tracker, no page carries `issues` and every facet consumer
 * answers exactly the stamped `jira:` lines, as before. Synthetic keys
 * (`DEMO`) and host (`example.invalid`) — muninn is a public repo.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { __resetWikiCacheForTest, getWikiIndex, type WikiIndex } from "../store.ts";
import { jiraCounts } from "../provenance.ts";
import { toListing } from "../../dashboard/routes/wiki-routes.ts";
import {
  facetJiraKeys,
  filterPages,
  jiraChipCounts,
  jiraChipRow,
  type WikiFilters,
  type WikiListing,
} from "../core/wiki-filter.ts";
import { testTempDir } from "../../test/temp-dir.ts";

const url = (k: string) => `https://example.invalid/browse/${k}`;

const TRACKERS = {
  trackers: [
    {
      id: "jira",
      projects: ["DEMO"],
      hosts: ["example.invalid"],
      frontmatterKeys: ["issue"],
      createdMarkers: ["opprettet"],
    },
  ],
};

const PAGES: Record<string, string> = {
  // Stamped, as a list.
  "stamped.md": "---\ntitle: Stamped page\njira: [DEMO-101]\n---\n\nBody.\n",
  // Stamped, as a prose scalar: two keys on a tracker wiki, a typo today.
  "scalar.md": "---\ntitle: Scalar page\njira: DEMO-102 (kilde), epic DEMO-103\n---\n\nBody.\n",
  // Inferred only: title, tag, a created link, and a mention.
  "inferred.md":
    "---\ntitle: DEMO-104 notes\ntags: [demo-105]\n---\n\n" +
    `Opprettet: [DEMO-106](${url("DEMO-106")}). Also DEMO-107 in passing.\n`,
  // Declared and stem.
  "plans/2026-01-02-demo-108-plan.md": "---\ntype: plan\nissue: DEMO-109\n---\n\nBody.\n",
  // Mention only: carries `issues`, but the listing and the facet see nothing.
  "mention.md": "---\ntitle: Mention page\n---\n\nSee DEMO-101 elsewhere.\n",
  // No key at all.
  "plain.md": "---\ntitle: Plain page\n---\n\nNothing here. ORA-01407 is not ours.\n",
  // Bookkeeping: never inferred from.
  "index.md": "---\ntitle: DEMO-110 index\n---\n\n[DEMO-111](https://example.invalid/browse/DEMO-111)\n",
  // Link only: stays in the page's full issues, but is demoted off the listing
  // and the facet. And a link beside a tag counts, through the tag.
  "linked.md":
    "---\ntitle: Linked page\ntags: [demo-116]\n---\n\n" +
    `Epic: [DEMO-115](${url("DEMO-115")}). Also [DEMO-116](${url("DEMO-116")}).\n`,
  // A bookkeeping .html page: never inferred from.
  "sub/log.html": "<!doctype html><html><head><title>DEMO-117 log</title></head></html>",
  // An .html page with no <title>: its stem is a `stem` key, never a `title` one.
  "explainers/DEMO-118-notes.html": "<!doctype html><html><head></head><body>x</body></html>",
  // An explainer: its <title> counts, its body link never does.
  "explainer.html":
    "<!doctype html><html><head><title>DEMO-112 explained</title>" +
    '<meta name="keywords" content="demo-113, other"></head><body>' +
    `<a href="${url("DEMO-114")}">DEMO-114</a></body></html>`,
};

let tracked: WikiIndex;
let plain: WikiIndex;
const roots: string[] = [];

async function build(withTrackers: boolean): Promise<WikiIndex> {
  const root = await testTempDir(path.join(tmpdir(), "tracker-store-"));
  roots.push(root);
  for (const [rel, body] of Object.entries(PAGES)) {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), body);
  }
  if (withTrackers) await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify(TRACKERS));
  __resetWikiCacheForTest();
  return (await getWikiIndex({ root, refresh: true }))!;
}

beforeAll(async () => {
  tracked = await build(true);
  plain = await build(false);
});

afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true });
});

/** By relPath over the page list — `resolveRelPath` answers markdown pages only. */
const pageAt = (index: WikiIndex, rel: string) => index.pages.find((p) => p.relPath === rel)!;
const issuesOf = (index: WikiIndex, rel: string) =>
  Object.fromEntries((pageAt(index, rel).issues ?? []).map((r) => [r.key, r.relations]));

/** The listing rows the client holds — through the route's own builder. */
function listing(index: WikiIndex): WikiListing[] {
  return index.pages.map((p) => toListing(index, p) as unknown as WikiListing);
}

const NO_FILTERS: WikiFilters = {
  q: "",
  domain: "",
  folder: "",
  type: "",
  tag: "",
  status: "",
  followups: "",
  waiting: "",
  project: "",
  jira: "",
};

// arch-review 2026-10 #37: one key shape. Every key the index mints must be
// one the tracker's `parseKey` takes back unchanged, or the graph's
// `issue=jira:KEY` root and the Stamp route refuse a key the index shows.
describe("every indexed issue key round-trips through parseKey", () => {
  let odd: WikiIndex;
  beforeAll(async () => {
    const root = await testTempDir(path.join(tmpdir(), "tracker-oddkeys-"));
    roots.push(root);
    await writeFile(path.join(root, ".wiki-reader.json"), JSON.stringify(TRACKERS));
    await writeFile(
      path.join(root, "odd.md"),
      "---\ntitle: DEMO-147 notes\njira: [X-1, DEMO-0145, demo-146, DEMO-123456789]\ntags: [demo-148]\n---\n\n" +
        `Opprettet: [DEMO-149](${url("DEMO-149")}). Also DEMO-150.\n`,
    );
    __resetWikiCacheForTest();
    odd = (await getWikiIndex({ root, refresh: true }))!;
  });

  test("a stamped key parseKey refuses is not an issue ref; the jira list keeps it", () => {
    const page = pageAt(odd, "odd.md");
    expect(Object.keys(issuesOf(odd, "odd.md")).sort()).toEqual(["DEMO-146", "DEMO-147", "DEMO-148", "DEMO-149", "DEMO-150"]);
    expect(page.jira).toEqual(["X-1", "DEMO-0145", "DEMO-146", "DEMO-123456789"]);
  });

  test("every key in the index's key map parses back to itself", async () => {
    const { jiraAdapter } = await import("./jira.ts");
    const keys = [...(odd.issueKeys ?? new Map()).keys()];
    expect(keys.length).toBeGreaterThan(0);
    for (const id of keys) {
      const key = id.slice(id.indexOf(":") + 1);
      expect(jiraAdapter.parseKey(key)).toBe(key);
    }
  });
});

describe("a wiki with NO trackers block keeps today's behaviour", () => {
  test("no page carries issues", () => {
    expect(plain.pages.some((p) => "issues" in p)).toBe(false);
  });

  test("the facet counts exactly the stamped, key-shaped jira values", () => {
    // What the facet counted before this change, restated: `p.jira`, shape-filtered.
    const before: Record<string, number> = {};
    for (const p of plain.pages) {
      for (const k of new Set(p.jira ?? [])) {
        if (/^[A-Z][A-Z0-9]*-[0-9]+$/.test(k)) before[k] = (before[k] ?? 0) + 1;
      }
    }
    expect(jiraCounts(plain.pages)).toEqual(before);
    expect(before).toEqual({ "DEMO-101": 1 });
    const rows = listing(plain);
    expect(filterPages(rows, { ...NO_FILTERS, jira: "DEMO-101" }).map((p) => p.relPath)).toEqual(["stamped.md"]);
    expect(jiraChipCounts(rows, before, "", "", "")).toEqual(before);
  });
});
