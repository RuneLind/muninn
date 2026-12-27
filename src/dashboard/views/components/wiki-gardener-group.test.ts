import { test, expect, describe } from "bun:test";
import { groupAcceptCount, isLiveGroupStatus, groupStatusSummary, groupChipTone, groupDriftNote, groupKindTag, groupNumber, groupStopNote, kindMatches } from "./wiki-gardener-group.ts";
import { uncommittedNote } from "../../../wiki/core/write-answer.ts";

const UNCOMMITTED_NOTE = uncommittedNote({ uncommitted: true })!;
import { renderWikiGardenerPage } from "../wiki-gardener-page.ts";
import { themeTokenStyles } from "../shared-styles.ts";

// F35 (arch review 2026-11-16): a row a failed or restarted Accept stranded in
// `approved` is taken by both verbs, so the card must offer them and count it.
describe("which rows the group verbs take", () => {
  test("draft and approved are live; settled statuses are not", () => {
    expect(["draft", "approved", "applied", "stale", "rejected", "error"].map(isLiveGroupStatus)).toEqual([true, true, false, false, false, false]);
  });
  test("Accept all N counts every row the Accept claims, stranded ones included", () => {
    expect(groupAcceptCount(["approved", "draft", "applied"])).toBe(2);
    expect(groupAcceptCount(["approved", "approved"])).toBe(2);
    expect(groupAcceptCount(["applied", "rejected"])).toBe(0);
  });
});
