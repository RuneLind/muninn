/**
 * The grouping record's boundary rows (PR 4 of plan
 * `muninn-wiki-work-thread-grouping`, D17): splits and kept-apart anchors are
 * LIST OPERATIONS in a tab's patch, laid on the list as read at each write, so
 * two tabs never lose each other's entries; the anchor rows (A1–A3: a
 * re-anchor with and without focus, a split that takes a kept-apart anchor,
 * two anchors on one thread) and Reset. The table is in `src/wiki/CLAUDE.md`.
 */

import { describe, expect, test } from "bun:test";
import {
  applyWorkGroupEdit,
  mergeWorkGroupPatch,
  patchWorkGroupEdit,
  readWorkGroupRecord,
  serializeWorkGroupRecord,
  workGroupAddRefused,
  workGroupPrefsOf,
  workGroupRecordSettle,
  workGroupRecordStep,
  type WorkGroupEdit,
  type WorkGroupRecord,
  type WorkGroupRecordState,
} from "./wiki-work-group-record.ts";

const rec = (r: Omit<WorkGroupRecord, "version">): WorkGroupRecord => ({ version: 1, ...r });
const fresh: WorkGroupRecordState = { held: null, known: null, patch: null, failed: false };
const SX = { id: "sx", page: "plans/x.md" };
const SY = { id: "sy", page: "plans/y.md" };

function store(initial: WorkGroupRecord | null = null) {
  const s = { v: initial ? serializeWorkGroupRecord(initial) : (null as string | null), readable: true, writable: true, writes: 0 };
  return {
    s,
    read: (): WorkGroupRecord | null | undefined => (s.readable ? readWorkGroupRecord(s.v) : undefined),
    write: (r: WorkGroupRecord): boolean => {
      if (!s.writable) return false;
      s.v = serializeWorkGroupRecord(r);
      s.writes++;
      return true;
    },
    stored: () => readWorkGroupRecord(s.v),
  };
}

function tab(st: ReturnType<typeof store>) {
  let state = workGroupRecordStep(fresh, { kind: "boot", stored: st.read() }).state;
  const run = (t: Parameters<typeof workGroupRecordStep>[1]) => {
    const r = workGroupRecordStep(state, t);
    state = r.write ? workGroupRecordSettle(r.state, r.write.value, st.write(r.write.value)) : r.state;
    return r;
  };
  return {
    state: () => state,
    shown: () => workGroupPrefsOf(state.held),
    click: (edit: WorkGroupEdit) => run({ kind: "click", stored: st.read(), edit }),
    render: (focused = true, reanchor?: [string, string][]) => run({ kind: "render", stored: st.read(), focused, ...(reanchor ? { reanchor } : {}) }),
    event: () => run({ kind: "storage", stored: st.read(), booted: true }),
  };
}

describe("two tabs (D17 with lists)", () => {
  test("T1: two tabs add different splits, one never having heard of the other's write: both stay", () => {
    const st = store();
    const a = tab(st);
    const b = tab(st);
    a.click({ split: SX });
    // B missed the storage event: its click reads the stored record, which
    // differs from what it knew, so its edit lands on THAT list.
    b.click({ split: SY });
    expect(workGroupPrefsOf(st.stored()).splits).toEqual([SX, SY]);
    b.event();
    a.event();
    expect(a.shown().splits).toEqual(b.shown().splits);
  });

  test("T2: one tab returns a split while another adds one: the return removes only its own", () => {
    const st = store(rec({ splits: [SX] }));
    const a = tab(st);
    const b = tab(st);
    a.click({ unsplit: SX });
    b.click({ split: SY });
    expect(workGroupPrefsOf(st.stored()).splits).toEqual([SY]);
  });
});
