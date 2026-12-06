import { describe, expect, test } from "bun:test";
import { listYouSteps, stepDoneEdit, stepDoneLogLine, stepRemovalViolation, youLaneRows, youListStepLines, type ProposedRemoval, type StepDoneEdit } from "./step-done.ts";
import { countedNextMovesLanes, parseBlocks } from "./markdown-ast.ts";
import { formatWebHtml } from "../web/web-format.ts";

const page = (body: string) => `---\ntitle: Fixture\n---\n\n${body}`;
const moves = (...lanes: string[]) => `<NextMoves>\n\n${lanes.join("\n\n")}\n\n</NextMoves>\n`;
const you = (body: string) => `<Lane kind="you">\n\n${body}\n\n</Lane>`;
const waiting = (body: string) => `<Lane kind="waiting" who="Someone">\n\n${body}\n\n</Lane>`;

function keyOf(text: string, stepText: string, n = 0): string {
  const steps = listYouSteps(text)!.filter((s) => s.text === stepText);
  expect(steps.length).toBeGreaterThan(n);
  return steps[n]!.key;
}

function done(text: string, stepText: string, n = 0): Extract<StepDoneEdit, { ok: true }> {
  const r = stepDoneEdit(text, keyOf(text, stepText, n));
  if (!r.ok) throw new Error(r.reason);
  return r;
}

const youItems = (text: string) =>
  countedNextMovesLanes(parseBlocks(text.split("\n").slice(4).join("\n"))).lanes.filter((l) => l.kind === "you").map((l) => l.items);

describe("stepDoneEdit", () => {
  test("a bulleted step: its line goes, the rest stays", () => {
    const text = page(moves(you("- First step.\n- Second step.\n- Third step."), waiting("- Waiting on O1.")));
    const r = done(text, "Second step.");
    expect(r.content).toBe(page(moves(you("- First step.\n- Third step."), waiting("- Waiting on O1."))));
    expect(r.removed).toEqual([{ line: 10, text: "- Second step." }]);
    expect(r.renumbered).toEqual([]);
    expect(r.laneRemoved).toBe(false);
  });

  test("a numbered first step: every later item counts down one", () => {
    const text = page(moves(you("1. One.\n2. Two.\n3. Three.")));
    const r = done(text, "One.");
    expect(r.content).toBe(page(moves(you("1. Two.\n2. Three."))));
    expect(r.renumbered).toEqual([
      { line: 10, before: "2. Two.", after: "1. Two." },
      { line: 11, before: "3. Three.", after: "2. Three." },
    ]);
    const html = parseBlocks(r.content.split("\n").slice(4).join("\n"));
    const lane = countedNextMovesLanes(html).lanes[0]!;
    const ol = lane.children.find((b) => b.type === "ol");
    expect(ol && ol.type === "ol" && ol.start).toBe(1);
  });

  test("a numbered middle step renumbers what follows; the last step renumbers nothing", () => {
    const text = page(moves(you("1. One.\n2. Two.\n3. Three.")));
    const mid = done(text, "Two.");
    expect(mid.content).toBe(page(moves(you("1. One.\n2. Three."))));
    expect(mid.renumbered).toEqual([{ line: 11, before: "3. Three.", after: "2. Three." }]);
    const last = done(text, "Three.");
    expect(last.content).toBe(page(moves(you("1. One.\n2. Two."))));
    expect(last.renumbered).toEqual([]);
  });

  test("a continuation line goes with its step", () => {
    const text = page(moves(you("- First step\n  wraps here.\n- Second step.")));
    const r = done(text, "First step\nwraps here.");
    expect(r.content).toBe(page(moves(you("- Second step."))));
    expect(r.removed.map((x) => x.text)).toEqual(["- First step", "  wraps here."]);
  });

  test("a step with a nested list is refused", () => {
    const text = page(moves(you("- Parent step.\n  - child one\n- Other.")));
    const r = stepDoneEdit(text, keyOf(text, "Parent step."));
    expect(r).toMatchObject({ ok: false, code: "nested" });
  });

  test("a <Checklist> row and a <RunChecklist> row are refused", () => {
    const text = page(moves(you("- Plain step.\n\n<Checklist>\n- [ ] Tick me.\n</Checklist>\n\n<RunChecklist>\n- [ ] Run me.\n</RunChecklist>")));
    const steps = listYouSteps(text)!;
    expect(steps.map((s) => s.text)).toEqual(["Plain step.", "Tick me.", "Run me."]);
    for (const t of ["Tick me.", "Run me."]) {
      expect(stepDoneEdit(text, keyOf(text, t))).toMatchObject({ ok: false, code: "checklist" });
    }
    expect(steps.find((s) => s.text === "Tick me.")!.row).toBeNull();
  });

  test("two identical steps: each has its own key", () => {
    const text = page(moves(you("- **Do:** the same thing.\n- Between.\n- **Do:** the same thing."), you("- **Do:** the same thing.")));
    const keys = listYouSteps(text)!.filter((s) => s.text === "**Do:** the same thing.").map((s) => s.key);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
    // The second identical step in the first lane, not the first or the other lane's.
    const r = done(text, "**Do:** the same thing.", 1);
    expect(r.content).toBe(page(moves(you("- **Do:** the same thing.\n- Between."), you("- **Do:** the same thing."))));
    const third = done(text, "**Do:** the same thing.", 2);
    expect(third.laneRemoved).toBe(true);
    expect(youItems(third.content)).toEqual([["**Do:** the same thing.", "Between.", "**Do:** the same thing."]]);
  });

  test("[x] rows before the target: the row index counts them, the delete hits the target", () => {
    const text = page(moves(you("- [x] Done already.\n- [ ]\n- [ ] Open one.\n- [ ] Open two.")));
    const steps = listYouSteps(text)!;
    expect(steps.map((s) => [s.text, s.row])).toEqual([
      ["Open one.", 2],
      ["Open two.", 3],
    ]);
    expect(youLaneRows(text)).toEqual([4]);
    const r = done(text, "Open two.");
    expect(r.content).toBe(page(moves(you("- [x] Done already.\n- [ ]\n- [ ] Open one."))));
  });

  test("the last step: the list and the lane go, the other lane stays", () => {
    const text = page(moves(you("- Only step."), waiting("- Waiting on O1.")));
    const r = done(text, "Only step.");
    expect(r.laneRemoved).toBe(true);
    expect(r.nextMovesRemoved).toBe(false);
    expect(r.content).toBe(page(moves(waiting("- Waiting on O1."))));
    expect(r.removed.map((x) => x.text)).toEqual(['<Lane kind="you">', "- Only step.", "</Lane>"]);
  });

  test("a lane that holds prose stays when its last step goes", () => {
    const text = page(moves(you("Ingen andre åpne steg.\n\n- Only step."), waiting("- W.")));
    const r = done(text, "Only step.");
    expect(r.laneRemoved).toBe(false);
    expect(r.content).toBe(page(moves(you("Ingen andre åpne steg."), waiting("- W."))));
    expect(youItems(r.content)).toEqual([[]]);
  });

  test("the last lane: <NextMoves> goes too", () => {
    const text = page(`Intro.\n\n${moves(you("- Only step."))}\nAfter.\n`);
    const r = done(text, "Only step.");
    expect(r.nextMovesRemoved).toBe(true);
    expect(r.content).toBe(page("Intro.\n\nAfter.\n"));
    expect(r.removed.map((x) => x.text)).toEqual(["<NextMoves>", '<Lane kind="you">', "- Only step.", "</Lane>", "</NextMoves>"]);
  });

  test("a page with two <NextMoves> blocks: the right block is edited", () => {
    const text = page(`${moves(you("- A step."))}\nMiddle.\n\n${moves(you("- B step."), waiting("- W."))}`);
    const r = done(text, "B step.");
    expect(r.content).toBe(page(`${moves(you("- A step."))}\nMiddle.\n\n${moves(waiting("- W."))}`));
    expect(youItems(r.content)).toEqual([["A step."]]);
  });

  test("a waiting lane has no steps to mark done, and a settled block counts nowhere", () => {
    const text = page(`${moves(waiting("- W."))}\n<Historic since="2026-01-01">\n\n${moves(you("- Old."))}\n</Historic>\n`);
    expect(listYouSteps(text)).toEqual([]);
  });

  test("an unknown key is refused", () => {
    const text = page(moves(you("- A.")));
    expect(stepDoneEdit(text, "nope")).toMatchObject({ ok: false, code: "no-step" });
    expect(stepDoneEdit(text, "")).toMatchObject({ ok: false, code: "no-step" });
  });
});

/** The numbers the page formatter shows for each top-level item of the page's numbered lists. */
function shownNumbers(text: string): number[][] {
  const body = text.startsWith("---\n") ? text.slice(text.indexOf("\n---\n") + 5) : text;
  const html = formatWebHtml(body).replace(/<ul>[\s\S]*?<\/ul>/g, "");
  return [...html.matchAll(/<ol(?: start="(\d+)")?>([\s\S]*?)<\/ol>/g)].map((m) => {
    let n = m[1] ? Number(m[1]) : 1;
    return [...m[2]!.matchAll(/<li(?: value="(\d+)")?>/g)].map((li) => {
      if (li[1]) n = Number(li[1]);
      return n++;
    });
  });
}

describe("stepDoneEdit: a numbered list reads on without a gap (finding 1)", () => {
  const loose = page(moves(you("1. A.\n\n2. B.\n\n3. C.")));

  test("a list numbered 1. 1. 1. stays as written", () => {
    expect(done(page(moves(you("1. A.\n1. B.\n1. C."))), "B.").content).toBe(page(moves(you("1. A.\n1. C."))));
    const r = done(page(moves(you("1. A.\n\n1. B.\n\n1. C."))), "A.");
    expect(r.content).toBe(page(moves(you("1. B.\n\n1. C."))));
    expect(r.renumbered).toEqual([]);
  });

  test("marker width and indentation are kept", () => {
    const wide = done(page(moves(you("9. A.\n10. B.\n11. C."))), "A.");
    expect(wide.content).toBe(page(moves(you("9.  B.\n10. C."))));
    expect(shownNumbers(wide.content)).toEqual([[9, 10]]);
    const indented = done(page(moves(you("  1. A.\n  2. B.\n  3. C."))), "A.");
    expect(indented.content).toBe(page(moves(you("  1. B.\n  2. C."))));
  });

  test("a list whose render would not read on is refused", () => {
    // Tight 1. 3. 7. renders 1, 2, 3; counting each later item down gives 2. 6., which renders 2, 3.
    const text = page(moves(you("1. A.\n3. B.\n7. C.")));
    expect(stepDoneEdit(text, keyOf(text, "A."))).toMatchObject({ ok: false, code: "unplaceable" });
  });
});

describe("a key names a step of one page's bytes", () => {
  /** Done on every editable step in turn: on the page each Done leaves, no key of the old page names a step. */
  function assertOldKeysRefused(text: string): number {
    const before = listYouSteps(text)!;
    expect(new Set(before.map((s) => s.key)).size).toBe(before.length);
    let edits = 0;
    for (const s of before) {
      if (s.refusal) continue;
      const r = stepDoneEdit(text, s.key);
      if (!r.ok) throw new Error(r.reason);
      edits++;
      for (const old of before) expect(stepDoneEdit(r.content, old.key)).toMatchObject({ ok: false, code: "no-step" });
      // The page left has keys of its own, and each still names its step.
      const after = listYouSteps(r.content)!;
      expect(after.map((x) => x.text)).toEqual(before.filter((x) => x !== s).map((x) => x.text));
      expect(new Set(after.map((x) => x.key)).size).toBe(after.length);
    }
    return edits;
  }

  test("numbered twins: an old key removes nothing on the page a Done left", () => {
    const text = page(moves(you("1. Same.\n2. Other.\n3. Same.\n4. Other two.\n5. Same.")));
    expect(assertOldKeysRefused(text)).toBe(5);
  });

  test("bulleted twins, and twins across two lanes", () => {
    expect(assertOldKeysRefused(page(moves(you("- Same.\n- Between.\n- Same."), waiting("- W."), you("- Same.\n- Last."))))).toBe(5);
  });

  test("a mixed page: bullets, a refused step and two numbered lists", () => {
    const text = page(moves(you("- A.\n- B.\n  - nested\n\nProse.\n\n1. C.\n2. D.\n3. E."), you("5. F.\n\n6. G.\n\n7. H.")));
    expect(assertOldKeysRefused(text)).toBe(7);
  });

  test("the same steps on a page that differs elsewhere have other keys", () => {
    const a = page(moves(you("- A.\n- B.")));
    const b = `${a}\nA line below.\n`;
    const [ka, kb] = [listYouSteps(a)!.map((s) => s.key), listYouSteps(b)!.map((s) => s.key)];
    expect(ka.filter((k) => kb.includes(k))).toEqual([]);
    for (const k of ka) expect(stepDoneEdit(b, k)).toMatchObject({ ok: false, code: "no-step" });
    // The frontmatter is part of the page too.
    const c = a.replace("title: Fixture", "title: Other");
    for (const k of ka) expect(stepDoneEdit(c, k)).toMatchObject({ ok: false, code: "no-step" });
  });
});

// The check the edit's result must pass (fix round 1 batch 5). No page is known
// that makes the edit itself fail it, so each refusal is driven with a result
// some other, wrong edit would propose.
describe("the postcondition", () => {
  const WAIT = waiting("- Waiting on O1.");
  const text = page(moves(you("1. First step.\n2. Second step.\n3. Third step."), WAIT));
  const NOT_THE_STEP = "the page would not read back as the step removed";
  const proposal = (over: Partial<ProposedRemoval> = {}, from = text, stepText = "Second step.") => {
    const r = done(from, stepText);
    return stepRemovalViolation(from, keyOf(from, stepText), { content: r.content, laneRemoved: r.laneRemoved, renumbered: r.renumbered, ...over });
  };

  test("holds for the edit's own result: a middle step, a last step with its lane, a bulleted step", () => {
    expect(proposal()).toBeNull();
    const one = page(moves(you("1. Only step."), WAIT));
    expect(done(one, "Only step.").laneRemoved).toBe(true);
    expect(proposal({}, one, "Only step.")).toBeNull();
    expect(proposal({}, page(moves(you("- First step.\n- Second step."), WAIT)))).toBeNull();
  });

  test("the step still on the page", () => {
    expect(proposal({ content: text })).toBe(NOT_THE_STEP);
  });

  test("a second step gone with it", () => {
    expect(proposal({ content: page(moves(you("1. First step."), WAIT)) })).toBe(NOT_THE_STEP);
  });

  test("the wrong step gone", () => {
    expect(proposal({ content: page(moves(you("1. Second step.\n2. Third step."), WAIT)) })).toBe(NOT_THE_STEP);
  });

  test("a step left in the lane reworded, or another lane's row", () => {
    const good = done(text, "Second step.").content;
    expect(proposal({ content: good.replace("Third step.", "Third stop.") })).toBe(NOT_THE_STEP);
    expect(proposal({ content: good.replace("Waiting on O1.", "Waiting on O2.") })).toBe(NOT_THE_STEP);
    expect(proposal({ content: good.replace('who="Someone"', 'who="Another"') })).toBe(NOT_THE_STEP);
  });

  test("the lane gone while steps are left in it", () => {
    expect(proposal({ laneRemoved: true })).toBe("the lane would go with steps still in it");
    expect(proposal({ laneRemoved: true, content: page(moves(WAIT)) })).toBe("the lane would go with steps still in it");
  });

  test("a last step's lane said gone but still on the page, or gone with another lane", () => {
    const one = page(moves(you("1. Only step."), WAIT));
    expect(proposal({ content: page(moves(you(""), WAIT)) }, one, "Only step.")).toBe(NOT_THE_STEP);
    expect(proposal({ content: page("Nothing left.\n") }, one, "Only step.")).toBe(NOT_THE_STEP);
  });

  test("a renumbered line that changes more than its number", () => {
    expect(proposal({ renumbered: [{ before: "3. Third step.", after: "2. Third stop." }] })).toBe("a renumbered line would change more than its number");
    expect(proposal({ renumbered: [{ before: "3. Third step.", after: "2) Third step." }] })).toBe("a renumbered line would change more than its number");
    expect(proposal({ renumbered: [{ before: "3. Third step.", after: "2. Third step." }] })).toBeNull();
  });

  test("numbers left as they were, where the reader shows them: the list no longer reads 1, 2", () => {
    const SEQUENCE = "the numbered list would not render as one sequence";
    // The first step gone and the list left starting at 2.
    expect(proposal({ content: page(moves(you("2. Second step.\n3. Third step."), WAIT)) }, text, "First step.")).toBe(SEQUENCE);
    // After a blank line the reader shows an item's own number.
    const loose = page(moves(you("1. First step.\n\n2. Second step.\n\n3. Third step."), WAIT));
    expect(proposal({}, loose)).toBeNull();
    expect(proposal({ content: page(moves(you("1. First step.\n\n3. Third step."), WAIT)) }, loose)).toBe(SEQUENCE);
    // A tight list counts on from its first number whatever the later markers say, so this one passes.
    expect(proposal({ content: page(moves(you("1. First step.\n3. Third step."), WAIT)) })).toBeNull();
  });

  test("the edit refuses what the check refuses, and writes what it passes", () => {
    const key = keyOf(text, "Second step.");
    expect(stepDoneEdit(text, key, () => "the check said no")).toEqual({ ok: false, code: "unplaceable", reason: "the check said no: edit the step on the page" });
    expect(stepDoneEdit(text, key, () => null)).toEqual(stepDoneEdit(text, key));
    // And it hands the check its own result.
    let seen: ProposedRemoval | null = null;
    const r = stepDoneEdit(text, key, (_p, _s, proposed) => ((seen = proposed), null));
    if (!r.ok) throw new Error(r.reason);
    expect(seen as ProposedRemoval | null).toEqual({ content: r.content, laneRemoved: false, renumbered: r.renumbered });
  });
});
