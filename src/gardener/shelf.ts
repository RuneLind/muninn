/**
 * The shelf on `/wiki/gardener`: the pages muninn added with no click, for 7 days,
 * and longer while an add or an undo is not finished (plan
 * `muninn-gardener-auto-apply`, PR 4). It reads and never writes;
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
import { INDEX_FILE, LOG_FILE, isAbsent, undoRefusal, UNDO_WINDOW_MS } from "./undo.ts";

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
  /** Undo began and is not finished. Another run goes on with it, or refuses
   *  because a link has to be taken out by hand. */
  | "undo-open";

export interface ShelfPage {
  id: string;
  title: string;
  relPath: string;
  source: { collection: string; url: string } | null;
  addedAt: number;
  state: ShelfState;
  /** The page can be read now. */
  exists: boolean;
  undoBegun: boolean;
  /** Pages with a link to this one, the root index and log aside; null when the wiki could not be read. */
  linkedFrom: { title: string; relPath: string }[] | null;
  /** An `added` page only: not in the wiki's git history as it stands; null when
   *  git did not answer. */
  uncommitted: boolean | null;
  factcheck: Pick<FactcheckMark, "checkedAt" | "bad" | "warn"> | null;
}

/** What the shelf says about a row, or null when it does not show it. */
export function shelfState(row: WikiProposal, now: number, page: { text: string | null; absent: boolean }): ShelfState | null {
  const auto = row.autoMeta;
  if (!auto) return null;
  if (row.status === "approved") return now - auto.addedAt < STRANDED_AFTER_MS ? "adding" : "half-done";
  if (undoRefusal(row, now)) return null;
  const { text, absent } = page;
  const asWritten = text !== null && auto.hashes.includes(sha256(text));
  // With the page gone and `removing` set, undo itself took it (`undo.ts`).
  if (auto.undo && (asWritten || (absent && auto.undo.removing))) return "undo-open";
  // Undo refuses the rest as they are now, begun or not. A begun one that a
  // person has put right again is back as `undo-open`.
  if (now - auto.addedAt > UNDO_WINDOW_MS) return null;
  if (text === null) return absent ? "gone" : "unreadable";
  return asWritten ? "added" : "changed";
}

export async function buildShelf(
  rows: WikiProposal[],
  wikiDir: string,
  now: number,
  marks: ReadonlyMap<string, FactcheckMark>,
  getRow: (id: string) => Promise<WikiProposal | null>,
): Promise<ShelfPage[]> {
  const shown: { row: WikiProposal; state: ShelfState; exists: boolean }[] = [];
  for (const read of rows) {
    let row = read;
    const abs = path.join(wikiDir, row.targetPath);
    const text = await Bun.file(abs).text().catch(() => null);
    const page = { text, absent: text === null && (await isAbsent(abs)) };
    let state = shelfState(row, now, page);
    if (row.status === "applied" && state !== "added") {
      // An undo can have written or removed it since the row was read. It saves the
      // row first, so a row read after the page knows of it.
      const again = await getRow(row.id);
      if (!again) continue;
      row = again;
      state = shelfState(row, now, page);
    }
    if (state) shown.push({ row, state, exists: text !== null });
  }
  if (shown.length === 0) return [];

  const index = await getWikiIndex({ root: wikiDir }).catch(() => null);
  const top = await gitToplevel(wikiDir);
  const git = top ? await listWikiSubtreeDirty(top, wikiDir) : null;
  const dirty = new Set(git?.dirty);
  return shown.map(({ row, state, exists }) => {
    const doc = row.sourceDocs[0];
    const mark = doc && marks.get(`${doc.collection}/${doc.docId}`);
    return {
      id: row.id,
      title: draftTitle(row),
      relPath: row.targetPath,
      source: doc ? { collection: doc.collection, url: doc.url } : null,
      addedAt: row.autoMeta!.addedAt,
      state,
      exists,
      undoBegun: row.autoMeta!.undo !== undefined,
      linkedFrom:
        index &&
        (index.backlinks.get(normalizeRelPath(row.targetPath)) ?? []).flatMap((key) => {
          const p = index.resolveRelPath(key);
          return p && p.relPath !== INDEX_FILE && p.relPath !== LOG_FILE ? [{ title: p.title, relPath: p.relPath }] : [];
        }),
      uncommitted: state !== "added" ? false : git?.failed ? null : dirty.has(row.targetPath),
      factcheck: laterFactcheck(row, mark),
    };
  });
}
