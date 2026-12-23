/**
 * What a captured draft may hold to be added without a review: what the source
 * pages in the wiki hold already. Anything else waits for a person, unchanged.
 * Pure. The wiki-side checks are `auto-add.ts`'s `holdReason`.
 */
import type { WikiProposal } from "../db/wiki-proposals.ts";
import { todayOslo } from "../utils/date-hash.ts";
import { findLiveSentinelBlocks } from "../wiki/factcheck-context.ts";
import { componentsInPage } from "../wiki/lint-components.ts";
import { splitFrontmatter } from "../wiki/page-text.ts";
import { parseFrontmatter } from "../wiki/store.ts";
import { draftTitle } from "./apply.ts";

const FIELDS = new Set(["type", "title", "aliases", "created", "updated", "tags", "url", "sources"]);
const COMPONENTS = new Set(["Callout", "Verdict"]);
/** The longest of 3,960 aliases on 1,133 live source pages is 109 (2026-12-23). */
export const ALIAS_MAX = 120;
/** `scheme://`, `www.` or `host.tld/path`. A bare `Node.js` is a name. */
const WEB_ADDRESS = /[a-z][a-z\d+.-]*:\/\/|\bwww\.|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\/\S/i;
/** A model reply that took this long over midnight is still dated the day before. */
const DRAFTING_MS = 60 * 60 * 1000;

/** What in the draft is unusual for a source page, for a person to read, or null. */
export function unusualDraft(row: WikiProposal): string | null {
  const fields = parseFrontmatter(row.draft);
  let yaml: unknown;
  try {
    yaml = Bun.YAML.parse(splitFrontmatter(row.draft).frontmatter ?? "");
  } catch {
    return "Its frontmatter could not be read";
  }
  const field = yaml && typeof yaml === "object" ? Object.keys(yaml).find((k) => !FIELDS.has(k)) : undefined;
  if (field !== undefined) return `Its frontmatter has a field that source pages do not have (${short(field)})`;

  const { created } = fields;
  if (created !== undefined && created !== todayOslo(row.createdAt) && created !== todayOslo(row.createdAt - DRAFTING_MS)) {
    return `Its created date (${short(String(created))}) is not the day it was drafted`;
  }
  if (WEB_ADDRESS.test(draftTitle(row))) return "Its title holds a web address";
  const longest = Math.max(0, ...[fields.aliases ?? []].flat().map((a) => [...a].length));
  if (longest > ALIAS_MAX) return `One of its aliases is ${longest} characters long (at most ${ALIAS_MAX})`;

  const component = componentsInPage(withoutCarriedCheck(row)).find((c) => !COMPONENTS.has(c));
  return component === undefined ? null : `It uses a component that source pages do not (${component})`;
}

/** The draft without the fact-check muninn appended to it, which is the last block. */
function withoutCarriedCheck(row: WikiProposal): string {
  const block = row.sourceDocs[0]?.factcheckSha256 ? findLiveSentinelBlocks(row.draft).at(-1) : undefined;
  return block ? row.draft.slice(0, block.start) + row.draft.slice(block.end) : row.draft;
}

const short = (text: string) => (text.length > 40 ? `${text.slice(0, 40)}…` : text);
