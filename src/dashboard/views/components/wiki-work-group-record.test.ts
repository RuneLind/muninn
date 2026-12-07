/**
 * The grouping record's storage form and its state table (D17,
 * `wiki-work-group-record.ts`): one case per row of the table in
 * `src/wiki/CLAUDE.md`, the sparse reader, the canonical compare, and a
 * many-tab simulation that proves no write loop.
 */

import { describe, expect, test } from "bun:test";
import {
  applyWorkGroupEdit,
  canonicalWorkGroupRecord,
  readWorkGroupRecord,
  sameWorkGroupRecord,
  serializeWorkGroupRecord,
  storageEventTouchesWorkGroup,
  workGroupKey,
  workGroupPrefsOf,
  workGroupRecordSettle,
  workGroupRecordStep,
  type WorkGroupRecord,
  type WorkGroupRecordState,
} from "./wiki-work-group-record.ts";

const rec = (r: Omit<WorkGroupRecord, "version">): WorkGroupRecord => ({ version: 1, ...r });
const AREAS = rec({ stop: "areas" });
const NO_SERIES = rec({ evidence: { series: false } });
const THREADS = rec({ stop: "threads" });
const fresh: WorkGroupRecordState = { held: null, known: null, patch: null, failed: false };

describe("the record's state table (D17)", () => {

  test("C1: a click merges the edit onto the record as read NOW and writes it; known is that read", () => {
    // This tab holds Threads; another tab has since written an unchecked series box.
    const s = { held: THREADS, known: THREADS, patch: null, failed: false };
    const r = workGroupRecordStep(s, { kind: "click", stored: NO_SERIES, edit: { stop: "areas" } });
    expect(r.write).toEqual({ value: rec({ stop: "areas", evidence: { series: false } }) });
    expect(r.state).toEqual({ held: rec({ stop: "areas", evidence: { series: false } }), known: NO_SERIES, patch: AREAS, failed: false });
    expect(workGroupRecordSettle(r.state, r.write ? r.write.value : AREAS, true)).toEqual({
      held: rec({ stop: "areas", evidence: { series: false } }),
      known: rec({ stop: "areas", evidence: { series: false } }),
      patch: null,
      failed: false,
    });
  });

  test("R3: stored ≠ known — another tab wrote and this tab missed it: adopted, never overwritten", () => {
    const s = { held: AREAS, known: AREAS, patch: null, failed: false };
    expect(workGroupRecordStep(s, { kind: "render", stored: THREADS, focused: true })).toEqual({
      state: { held: THREADS, known: THREADS, patch: null, failed: false },
      write: false,
      repaint: false,
    });
  });
});

describe("many tabs: no write loop, no lost edit", () => {
  /** One storage, N tabs. A write fires a storage event in every OTHER tab,
   *  which runs the storage row and repaints without a render step. */
  function world(n: number) {
    let stored: WorkGroupRecord | null = null;
    let writes = 0;
    const tabs: WorkGroupRecordState[] = [];
    const deliver = (from: number) => {
      tabs.forEach((s, i) => {
        if (i === from) return;
        tabs[i] = workGroupRecordStep(s, { kind: "storage", stored, booted: true }).state;
      });
    };
    const run = (i: number, t: Parameters<typeof workGroupRecordStep>[1]) => {
      const r = workGroupRecordStep(tabs[i]!, t);
      if (r.write) {
        stored = r.write.value;
        writes++;
        tabs[i] = workGroupRecordSettle(r.state, r.write.value, true);
        deliver(i);
      } else tabs[i] = r.state;
    };
    for (let i = 0; i < n; i++) tabs.push(workGroupRecordStep(fresh, { kind: "boot", stored }).state);
    return {
      tabs,
      writes: () => writes,
      stored: () => stored,
      click: (i: number, edit: Parameters<typeof applyWorkGroupEdit>[1]) => run(i, { kind: "click", stored, edit }),
      render: (i: number, focused: boolean) => run(i, { kind: "render", stored, focused }),
    };
  }

  test("two tabs' edits to different fields both survive, and renders write nothing more", () => {
    const w = world(3);
    w.click(0, { stop: "areas" });
    w.click(1, { evidence: "series", value: false });
    expect(w.stored()).toEqual(rec({ stop: "areas", evidence: { series: false } }));
    const before = w.writes();
    for (let round = 0; round < 5; round++) for (let i = 0; i < 3; i++) w.render(i, true);
    expect(w.writes()).toBe(before);
    for (const t of w.tabs) expect(sameWorkGroupRecord(t.held, w.stored())).toBe(true);
  });
});

describe("a tab's unpersisted edits (fix round 1: refused writes, first-readable storage)", () => {
  /** One storage that can refuse reads or writes, shared by tabs that do
   *  their own IO the way the reader does (`stepWorkGroup`). */
  function store(initial: WorkGroupRecord | null = null) {
    const s = { v: initial ? serializeWorkGroupRecord(initial) : (null as string | null), readable: true, writable: true };
    return {
      s,
      read: (): WorkGroupRecord | null | undefined => (s.readable ? readWorkGroupRecord(s.v) : undefined),
      write: (r: WorkGroupRecord): boolean => {
        if (!s.writable) return false;
        s.v = serializeWorkGroupRecord(r);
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
      click: (edit: Parameters<typeof applyWorkGroupEdit>[1]) => run({ kind: "click", stored: st.read(), edit }),
      render: (focused = true) => run({ kind: "render", stored: st.read(), focused }),
      event: () => run({ kind: "storage", stored: st.read(), booted: true }),
    };
  }

  test("C2 then C2: a second refused edit keeps the first (finding 1)", () => {
    const st = store();
    st.s.writable = false;
    const a = tab(st);
    a.click({ evidence: "series", value: false });
    a.render(true);
    a.click({ evidence: "related", value: false });
    a.render(true);
    expect(a.shown().evidence).toEqual({ series: false, related: false, issue: true });
    expect(a.state().failed).toBe(true);
  });

  test("C2 then C1: the written edit carries the earlier refused one (finding 1)", () => {
    const st = store();
    st.s.writable = false;
    const a = tab(st);
    a.click({ evidence: "series", value: false });
    st.s.writable = true;
    a.click({ stop: "areas" });
    expect(st.stored()).toEqual(rec({ stop: "areas", evidence: { series: false } }));
    expect(a.state().failed).toBe(false);
  });

  test("R2 then R6: a choice made while unreadable is merged onto the stored record, not written whole (finding 2)", () => {
    const st = store(NO_SERIES);
    st.s.readable = false;
    st.s.writable = false;
    const a = tab(st);
    a.click({ stop: "areas" });
    st.s.readable = true;
    st.s.writable = true;
    a.render(true);
    // R2 shows the other tab's field at once, with this tab's choice on top.
    expect(a.shown()).toMatchObject({ stop: "areas", evidence: { series: false } });
    a.render(true);
    expect(st.stored()).toEqual(rec({ stop: "areas", evidence: { series: false } }));
    expect(a.state().failed).toBe(false);
  });

  test("C1 after another tab's newer record: the patch goes (R3's rule), the new edit is merged onto that record", () => {
    const st = store();
    st.s.writable = false;
    const a = tab(st);
    a.click({ evidence: "series", value: false });
    // Another tab writes; this tab's event is not delivered before the click.
    st.s.v = serializeWorkGroupRecord(THREADS);
    st.s.writable = true;
    a.click({ evidence: "issue", value: false });
    expect(st.stored()).toEqual(rec({ stop: "threads", evidence: { issue: false } }));
  });
});

describe("a mixed-build pair of tabs: a write keeps what this build does not understand (fix round 1, finding 1)", () => {
  const click = (raw: string, edit: Parameters<typeof applyWorkGroupEdit>[1]) => {
    const stored = readWorkGroupRecord(raw);
    const booted = workGroupRecordStep(fresh, { kind: "boot", stored }).state;
    return workGroupRecordStep(booted, { kind: "click", stored: readWorkGroupRecord(raw), edit });
  };

  test("an evidence click keeps unknown fields, unknown evidence keys and every stored split and anchor verbatim", () => {
    const later = {
      version: 1,
      stop: "sessions",
      evidence: { series: false, project: false },
      splits: [{ id: "a", page: "x/y.md", label: "L" }, { id: "bad id", page: "z.md" }, { id: "a", page: "x/y.md" }],
      keptApart: ["a.md", "A.md"],
      groups: [["a", "b"]],
    };
    const r = click(JSON.stringify(later), { evidence: "issue", value: false });
    expect(r.write).not.toBe(false);
    const written = JSON.parse(serializeWorkGroupRecord((r.write as { value: WorkGroupRecord }).value));
    expect(written).toEqual({ ...later, evidence: { series: false, project: false, issue: false } });
    // This build still reads only what it understands from it.
    expect(workGroupPrefsOf(readWorkGroupRecord(JSON.stringify(written)))).toEqual({
      stop: "sessions",
      evidence: { series: false, related: true, issue: false },
      splits: [{ id: "a", page: "x/y.md" }],
      keptApart: ["a.md"],
    });
  });

  test("a record of another version is never written over: the click stays in this tab, D1 plus the edit", () => {
    const v2 = JSON.stringify({ version: 2, stop: "areas", newThing: 1 });
    expect(workGroupPrefsOf(readWorkGroupRecord(v2))).toEqual(workGroupPrefsOf(null));
    const r = click(v2, { evidence: "series", value: false });
    expect(r.write).toBe(false);
    expect(r.state.failed).toBe(true);
    expect(workGroupPrefsOf(r.state.held)).toEqual({ ...workGroupPrefsOf(null), evidence: { series: false, related: true, issue: true } });
    // A focused render later still does not write it (R6 is the retry path).
    const later = workGroupRecordStep(r.state, { kind: "render", stored: readWorkGroupRecord(v2), focused: true });
    expect(later.write).toBe(false);
    expect(workGroupPrefsOf(later.state.held).evidence.series).toBe(false);
    // Another tab's write of this version is adopted, and then clicks write again.
    const adopted = workGroupRecordStep(later.state, { kind: "storage", stored: rec({ stop: "threads" }), booted: true }).state;
    const next = workGroupRecordStep(adopted, { kind: "click", stored: rec({ stop: "threads" }), edit: { stop: "areas" } });
    expect(next.write).toEqual({ value: rec({ stop: "areas" }) });
  });
});

describe("fix round 2: the note clears once storage holds the record; malformed versions; pinned branches", () => {
  function store(initial: WorkGroupRecord | string | null = null) {
    const s = { v: typeof initial === "string" ? initial : initial ? serializeWorkGroupRecord(initial) : (null as string | null), readable: true, writable: true };
    return {
      s,
      read: (): WorkGroupRecord | null | undefined => (s.readable ? readWorkGroupRecord(s.v) : undefined),
      write: (r: WorkGroupRecord): boolean => {
        if (!s.writable) return false;
        s.v = serializeWorkGroupRecord(r);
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
      click: (edit: Parameters<typeof applyWorkGroupEdit>[1]) => run({ kind: "click", stored: st.read(), edit }),
      render: (focused = true) => run({ kind: "render", stored: st.read(), focused }),
      event: () => run({ kind: "storage", stored: st.read(), booted: true }),
    };
  }

  test("evidence merges box by box: a click keeps a box another tab unchecked (pins M8, round 1 batch 1)", () => {
    const st = store();
    const a = tab(st);
    const b = tab(st);
    a.click({ evidence: "series", value: false });
    b.click({ evidence: "related", value: false });
    expect(st.stored()).toEqual(rec({ evidence: { series: false, related: false } }));
  });
});
