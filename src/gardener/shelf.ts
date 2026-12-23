/**
 * The shelf on `/wiki/gardener`: the pages muninn added with no click in the last
 * 7 days (plan `muninn-gardener-auto-apply`, PR 4). It reads and never writes;
 * undo makes its own checks again (`undo.ts`).
 */
import path from "node:path";
import type { WikiProposal } from "../db/wiki-proposals.ts";
import { sha256 } from "../utils/date-hash.ts";
import { gitToplevel, listWikiSubtreeDirty } from "../wiki/commit.ts";
import { normalizeRelPath } from "../wiki/rel-path.ts";
import { getWikiIndex } from "../wiki/store.ts";
import { draftTitle } from "./apply.ts";
import { STRANDED_AFTER_MS } from "./auto-add.ts";
import { laterFactcheck, type FactcheckMark } from "./factcheck-carry.ts";
import { isAbsent, undoRefusal, UNDO_WINDOW_MS } from "./undo.ts";

export type ShelfState =
  /** The page is as muninn wrote it. */
  | "added"
  /** Undo refuses these three. */
  | "changed"
  | "gone"
  | "unreadable"
  /** Claimed and not settled: an add in progress, or one a stop left. */
  | "adding"
  | "half-done"
  /** Undo began and did not finish. */
  | "undo-stopped";

export interface ShelfPage {
  id: string;
  title: string;
  relPath: string;
  source: { collection: string; url: string } | null;
  addedAt: number;
  undoUntil: number;
  state: ShelfState;
  /** Pages with a link to this one; null when the wiki could not be read. */
  linkedFrom: { title: string; relPath: string }[] | null;
  /** An `added` page only: not in the wiki's git history as it stands; null when
   *  git did not answer. */
  uncommitted: boolean | null;
  factcheck: Pick<FactcheckMark, "checkedAt" | "bad" | "warn"> | null;
}

/** What the shelf says about a row, or null when it does not show it. `page` is
 *  read only for a settled row. */
export async function shelfState(
  row: WikiProposal,
  now: number,
  page: () => Promise<{ text: string | null; absent: boolean }>,
): Promise<ShelfState | null> {
  const auto = row.autoMeta;
  if (!auto) return null;
  if (row.status === "approved") return now - auto.addedAt < STRANDED_AFTER_MS ? "adding" : "half-done";
  if (undoRefusal(row, now)) return null;
  if (auto.undo) return "undo-stopped";
  const { text, absent } = await page();
  if (text === null) return absent ? "gone" : "unreadable";
  return auto.hashes.includes(sha256(text)) ? "added" : "changed";
}

export async function buildShelf(
  rows: WikiProposal[],
  wikiDir: string,
  now: number,
  marks: ReadonlyMap<string, FactcheckMark>,
): Promise<ShelfPage[]> {
  const shown: { row: WikiProposal; state: ShelfState }[] = [];
  for (const row of rows) {
    const abs = path.join(wikiDir, row.targetPath);
    const state = await shelfState(row, now, async () => {
      const text = await Bun.file(abs).text().catch(() => null);
      return { text, absent: text === null && (await isAbsent(abs)) };
    });
    if (state) shown.push({ row, state });
  }
  if (shown.length === 0) return [];

  const index = await getWikiIndex({ root: wikiDir }).catch(() => null);
  const top = await gitToplevel(wikiDir);
  const git = top ? await listWikiSubtreeDirty(top, wikiDir) : null;
  const dirty = new Set(git?.dirty);
  return shown.map(({ row, state }) => {
    const doc = row.sourceDocs[0];
    const mark = doc && marks.get(`${doc.collection}/${doc.docId}`);
    return {
      id: row.id,
      title: draftTitle(row),
      relPath: row.targetPath,
      source: doc ? { collection: doc.collection, url: doc.url } : null,
      addedAt: row.autoMeta!.addedAt,
      undoUntil: row.autoMeta!.addedAt + UNDO_WINDOW_MS,
      state,
      linkedFrom:
        index &&
        (index.backlinks.get(normalizeRelPath(row.targetPath)) ?? []).flatMap((key) => {
          const p = index.resolveRelPath(key);
          return p && p.relPath !== row.targetPath ? [{ title: p.title, relPath: p.relPath }] : [];
        }),
      uncommitted: state !== "added" ? false : git?.failed ? null : dirty.has(row.targetPath),
      factcheck: laterFactcheck(row, mark),
    };
  });
}
