/**
 * `--run` of the run over the rest (`earlier-rest-run.ts`) with a stub for the
 * model: what refuses before the call, the saved answer and its replay, and
 * the script itself with a saved answer. No test calls a model. Pages and
 * efforts are invented.
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { effort, FILES, fresh, garden, indexOf, MAP, mapOf, NOW, page, PAGES, type Garden, type Page } from "../../test/rest-garden.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import type { WikiIndex } from "../store.ts";
import { applyPreviewFile } from "./write.ts";
import { readPreview, type EarlierPreview } from "./earlier-preview.ts";
import { REST_PROMPT_MAX, REST_SYSTEM_PROMPT } from "./earlier-rest.ts";
import { gatherRest, parseSavedRest, runRest, type HeldBy, type RestRunDeps } from "./earlier-rest-run.ts";
import type { ModelRequest } from "./run.ts";

/** Page ids by path order: c d e a b f. */
const ANSWER = { efforts: [{ id: "moss", name: "Moss", oneLine: "Grew." }], pages: [{ id: "p4", effort: "moss" }, { id: "p5", effort: "moss" }, { id: "p1", effort: "shed" }, { id: "p2", effort: null }] };
const heldBy: HeldBy = ({ map, list }) => new Map([...map.efforts, ...list.entries].flatMap((e) => e.pages.map((p) => [p.id.toLowerCase(), { id: e.id }])));

function setup(g: Garden, over: Partial<RestRunDeps> = {}, opts: { reply?: string; pages?: readonly Page[]; now?: number } = {}) {
  const calls: ModelRequest[] = [];
  const answerDir = testTempDirSync(path.join(tmpdir(), "rest-answers-"));
  const deps: RestRunDeps = {
    config: { workMapWikis: ["garden"], workMapModel: "m", schedulerEnabled: true, profile: "default" },
    registry: () => [{ name: "garden", root: g.root, source: "extra" } as never],
    isReadonly: () => false,
    isReadonlyRoot: () => false,
    now: () => opts.now ?? NOW,
    inputs: {
      urlConfigured: true,
      ledger: async () => ({ ok: true, memo: {} as never }),
      sessions: async () => ({ memo: null, timedOut: false }),
      rebuildIndex: async () => ({ ...indexOf(opts.pages ?? PAGES), workedCoverage: { matched: 1, total: 1, returned: 1, asOfMs: NOW } }) as unknown as WikiIndex,
    },
    heldBy,
    model: async (req) => (calls.push(req), { text: opts.reply ?? JSON.stringify(ANSWER), model: "real-m", costUsd: 1.25 }),
    answerDir,
    ...over,
  };
  return { deps, calls, answerDir, run: (o?: Parameters<typeof runRest>[2]) => runRest("garden", deps, o) };
}
const brief = (p: EarlierPreview) => p.entries.map((e) => [e.id, e.pages.map((x) => x.id), e.from]);

describe("a run", () => {
  test("one call with the prompt and the instructions; the answer is saved with the ids it was shown, and written as the preview", async () => {
    const g = await garden();
    const before = [g.file(FILES.list), g.file(FILES.map)];
    const s = setup(g);
    const out = await s.run();
    if (!out.ok) throw new Error(out.reason);
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]).toMatchObject({ wiki: "garden", model: "m", systemPrompt: REST_SYSTEM_PROMPT });
    // The file is read for a page with no description.
    expect(s.calls[0]!.prompt).toContain('p4 "T a" | plan');
    expect(s.calls[0]!.prompt).toContain("excerpt: About a.");
    expect(parseSavedRest(readFileSync(out.answerFile, "utf8"))).toEqual({
      wiki: "garden", at: NOW, model: "real-m", costUsd: 1.25, text: JSON.stringify(ANSWER),
      shown: { pages: { p1: "archive/c.md", p2: "archive/d.md", p3: "blogs/e.html", p4: "plans/a.md", p5: "plans/b.md", p6: "plans/f.md" }, efforts: ["shed", "dam", "pond"] },
    });
    const read = await readPreview(g.root);
    if (read.kind !== "ok") throw new Error("no preview");
    expect(read.preview).toMatchObject({ runAtMs: NOW, model: "real-m", costUsd: 1.25 });
    expect(brief(read.preview)).toEqual([["moss", ["plans/a.md", "plans/b.md"], [["plans/b.md", "plans/a.md"]]], ["shed", ["archive/c.md"], [["archive/c.md", "plans/rake.md"]]]]);
    expect(out.left).toMatchObject({ none: ["archive/d.md"], unanswered: ["blogs/e.html", "plans/f.md"] });
    expect([g.file(FILES.list), g.file(FILES.map)]).toEqual(before);
  });

  test("an answer that does not parse is saved, its file is named, and there is no preview", async () => {
    const g = await garden();
    for (const reply of ["Sorry, I cannot.", '{"efforts": [], "pages": []}', JSON.stringify(ANSWER).slice(0, -20)]) {
      const s = setup(g, {}, { reply });
      const out = await s.run();
      if (out.ok) throw new Error("took it");
      expect(out.reason).toContain("the answer");
      expect(parseSavedRest(readFileSync(out.answerFile!, "utf8")).text).toBe(reply);
      expect(g.file(FILES.preview)).toBeNull();
    }
  });

  test("the answer is on disk before it is read: a preview that cannot be written still leaves it", async () => {
    const g = await garden();
    const s = setup(g, {}, {});
    // A preview that appears while the model answers is not written over.
    const model = s.deps.model;
    s.deps.model = async (req) => (await g.preview(fresh("reed", ["plans/a.md", "plans/b.md"])), model(req));
    const out = await s.run();
    expect(out).toMatchObject({ ok: false, reason: expect.stringContaining("exists already") });
    expect(existsSync((out as { answerFile: string }).answerFile)).toBe(true);
    expect(g.file(FILES.preview)).toContain('"reed"');
  });

  test("an answer that cannot be saved is given back in the reason, for it was paid", async () => {
    const g = await garden();
    const s = setup(g);
    const model = s.deps.model;
    s.deps.model = async (req) => (chmodSync(s.answerDir, 0o500), model(req));
    const out = await s.run();
    chmodSync(s.answerDir, 0o700);
    if (out.ok) throw new Error("saved");
    expect(out.reason).toContain("could not be saved");
    expect(out.reason).toContain(JSON.stringify(JSON.stringify(ANSWER)));
    expect(g.file(FILES.preview)).toBeNull();
  });

  test("a model call that throws leaves nothing", async () => {
    const g = await garden();
    const s = setup(g, { model: async () => Promise.reject(new Error("timed out")) });
    await expect(s.run()).rejects.toThrow("timed out");
    expect([g.file(FILES.preview), readdirSync(s.answerDir)]).toEqual([null, []]);
  });

  test("an answer that gives no effort a page writes no preview", async () => {
    const g = await garden();
    const out = await setup(g, {}, { reply: '{"efforts": [], "pages": [{"id": "p1", "effort": null}]}' }).run();
    expect(out).toMatchObject({ ok: true, written: false });
    expect(g.file(FILES.preview)).toBeNull();
  });
});

describe("what refuses before the model is called", () => {
  const refused = async (g: Garden, why: string, over: Partial<RestRunDeps> = {}, opts: Parameters<typeof setup>[2] = {}) => {
    const s = setup(g, over, opts);
    expect(await s.run()).toMatchObject({ ok: false, reason: expect.stringContaining(why) });
    expect([why, s.calls.length, readdirSync(s.answerDir).length]).toEqual([why, 0, 0]);
  };

  test("this instance: a read-only root, a read-only instance, a wiki WORK_MAP_WIKIS does not list, the pod", async () => {
    const g = await garden();
    const config = { workMapWikis: ["garden"], workMapModel: "m", schedulerEnabled: true, profile: "default" as const };
    await refused(g, "readonly root", { isReadonlyRoot: () => true });
    await refused(g, "wiki-readonly", { isReadonly: () => true });
    await refused(g, "WORK_MAP_WIKIS does not list garden", { config: { ...config, workMapWikis: [] } });
    await refused(g, "nais", { config: { ...config, profile: "nais" } });
    expect(g.file(FILES.preview)).toBeNull();
  });

  test("the wiki: no mark, no work map, no page to ask about, and a preview that exists, broken too", async () => {
    await refused(await garden({ placed: false }), "no mark");
    const noMap = await garden();
    noMap.put(FILES.map, "{");
    await refused(noMap, "not a readable work map");
    await refused(await garden(), "no page to ask about", {}, { pages: PAGES.slice(0, 6) });
    const g = await garden();
    g.put(FILES.preview, "{ edited");
    await refused(g, "exists and may have been edited");
    expect(g.file(FILES.preview)).toBe("{ edited");
    const s = setup(g);
    expect(await s.run({ replace: true })).toMatchObject({ ok: true, written: true });
  });

  test("the inputs: no worked times, by any of the three ways, and a prompt over the limit", async () => {
    const g = await garden();
    const { inputs } = setup(g).deps;
    await refused(g, "no worked times", { inputs: { ...inputs, urlConfigured: false } });
    await refused(g, "no worked times", { inputs: { ...inputs, ledger: async () => ({ ok: false, reason: "cold" }) } });
    await refused(g, "no worked times", { inputs: { ...inputs, rebuildIndex: async () => indexOf(PAGES) as unknown as WikiIndex } });
    await refused(g, "could not be built", { inputs: { ...inputs, rebuildIndex: async () => null } });
    const many = Array.from({ length: 1200 }, (_, i) => page(`plans/n${i}.md`, { description: "d".repeat(200) }));
    await refused(g, `over the limit of ${REST_PROMPT_MAX}`, {}, { pages: many });
  });

  test("the limit counts the instructions too", async () => {
    const g = await garden();
    const size = async (n: number) => {
      const s = setup(g, {}, { pages: [...PAGES, page("plans/wide.md", { gitCreatedMs: undefined, links: [`${"x".repeat(n)}.md`] })] });
      s.deps.heldBy = (w) => new Map([...heldBy(w), [`${"x".repeat(n)}.md`, { id: "y".repeat(n) }]]);
      const out = await s.run({ replace: true });
      return { out, calls: s.calls };
    };
    const small = await size(1000);
    const left = REST_PROMPT_MAX - REST_SYSTEM_PROMPT.length - small.calls[0]!.prompt.length;
    expect((await size(1000 + left)).out.ok).toBe(true);
    expect((await size(1001 + left)).out).toMatchObject({ ok: false, reason: expect.stringContaining(`${REST_PROMPT_MAX + 1} characters`) });
  });

  test("the free read needs neither the instance nor claude-usage, only the mark", async () => {
    const g = await garden();
    const { inputs } = setup(g).deps;
    const got = await gatherRest("garden", g.root, { now: NOW, inputs: { ...inputs, urlConfigured: false }, heldBy });
    if (!got.ok) throw new Error(got.reason);
    expect([got.input.asked, got.input.worked]).toEqual([6, false]);
    expect(await gatherRest("garden", (await garden({ placed: false })).root, { now: NOW, inputs, heldBy })).toMatchObject({ ok: false, reason: expect.stringContaining("no mark") });
  });
});

describe("a saved answer", () => {
  test("is worked through on a later day by the ids the model was shown, with no call and no worked times, and applied", async () => {
    const g = await garden();
    const first = await setup(g).run();
    if (!first.ok) throw new Error(first.reason);
    const saved = parseSavedRest(readFileSync(first.answerFile, "utf8"));
    // Two days on: another map, a page before all the others, and b gone to shed.
    g.put(FILES.map, JSON.stringify(mapOf([effort("shed", ["plans/shed.md", "plans/b.md"]), effort("new", ["archive/0.md"])], { runAtMs: NOW + 1 })));
    const s = setup(g, {}, { now: NOW + 2 * 86_400_000, pages: [page("archive/00.md"), ...PAGES] });
    s.deps.inputs.ledger = async () => ({ ok: false, reason: "cold" });
    expect(await s.run({ answer: { file: first.answerFile, saved } })).toMatchObject({ ok: false, reason: expect.stringContaining("exists and may have been edited") });
    const out = await s.run({ replace: true, answer: { file: first.answerFile, saved } });
    if (!out.ok) throw new Error(out.reason);
    expect(s.calls).toEqual([]);
    const read = await readPreview(g.root);
    expect(read.kind === "ok" && read.preview.runAtMs).toBe(NOW);
    expect(read.kind === "ok" && brief(read.preview).map(([id, pages]) => [id, pages])).toEqual([["moss", ["plans/a.md", "plans/b.md"]], ["shed", ["archive/c.md"]]]);
    // b is shed's now, so moss has one page left.
    expect(out.additions.efforts.map((e) => [e.id, e.pages.map((p) => p.id)])).toEqual([["shed", ["archive/c.md"]]]);
    expect((await applyPreviewFile(g.write)).additions!.efforts).toEqual(out.additions.efforts);
  });

  test("worked through again once it is applied, it adds nothing: no preview is written, the next run is not refused, and the reason is given", async () => {
    const g = await garden();
    const first = await setup(g).run();
    if (!first.ok) throw new Error(first.reason);
    expect((await applyPreviewFile(g.write)).wrote.outcome).toBe("written");
    const answer = { file: first.answerFile, saved: parseSavedRest(readFileSync(first.answerFile, "utf8")) };
    const list = g.file(FILES.list);
    const again = await setup(g).run({ answer });
    expect(g.file(FILES.preview)).toBeNull();
    expect(again).toMatchObject({ ok: true, written: false, nothing: "3 pages an effort holds already, 1 page answered none, 2 pages not answered" });
    expect(g.file(FILES.list)).toBe(list);
    expect((await setup(g).run()).ok).toBe(true);
  });

  test("a preview is replaced by a new one alone: whatever empties the answer, the old one stays, an edited or a broken one too", async () => {
    const g = await garden();
    await g.preview(fresh("reed", ["plans/a.md", "plans/b.md"], { name: "Named by hand" }));
    const old = g.file(FILES.preview);
    const pages = (id: string, effort: string | null) => JSON.stringify({ efforts: [], pages: [{ id, effort }] });
    for (const [reply, nothing] of [
      [pages("page 4", "shed"), "1 page id that was not asked about, 6 pages not answered"],
      [pages("p1", "nobody"), "1 page given an effort that does not exist, 5 pages not answered"],
      [pages("p1", null), "1 page answered none, 5 pages not answered"],
    ] as const) {
      const out = await setup(g, {}, { reply }).run({ replace: true });
      expect(g.file(FILES.preview)).toBe(old);
      expect(out).toMatchObject({ ok: true, written: false, nothing, kept: { runAtMs: NOW } });
    }
    expect((await setup(g, {}, { reply: "Sorry." }).run({ replace: true })).ok).toBe(false);
    expect(g.file(FILES.preview)).toBe(old);
    g.put(FILES.preview, "{ edited");
    const broken = await setup(g, {}, { reply: pages("p1", null) }).run({ replace: true });
    expect(g.file(FILES.preview)).toBe("{ edited");
    expect(broken).toMatchObject({ kept: {} });
    expect((broken as { kept: object }).kept).not.toHaveProperty("runAtMs");
    expect((await setup(g).run({ replace: true })) as object).toMatchObject({ written: true });
    expect(g.file(FILES.preview)).toContain('"moss"');
    const none = await setup(await garden(), {}, { reply: pages("p1", null) }).run({ replace: true });
    expect(none).not.toHaveProperty("kept");
  });

  test("one about another wiki, or of another shape, is refused", async () => {
    const g = await garden();
    const saved = { wiki: "field", at: NOW, model: "m", shown: { pages: {}, efforts: [] }, text: "{}" };
    expect(await setup(g).run({ answer: { file: "x", saved } })).toMatchObject({ ok: false, reason: expect.stringContaining("about field") });
    for (const bad of ["{}", "[]", JSON.stringify({ ...saved, shown: null })]) expect(() => parseSavedRest(bad)).toThrow("not a saved answer");
  });
});

test("the script's free mode prints how many texts and pages an identity number keeps back, and no digit of it", async () => {
  // Synthetic: right check digits, no date.
  const number = "00000000191";
  const g = await garden({ pages: [...PAGES, page(`plans/sak-${number}.md`)], map: { ...MAP, runAtMs: Date.now() + 60_000 } });
  g.put("plans/a.md", `---\ndescription: About ${number}.\n---\n# T a\n`);
  const r = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/work-map-earlier-rest.ts", "--wiki", g.root], {
    cwd: path.join(import.meta.dir, "../../.."),
    env: { PATH: process.env.PATH, HOME: g.root, DATABASE_URL: "postgresql://x:x@127.0.0.1:1/x_test" },
  });
  const text = r.stdout.toString() + r.stderr.toString();
  expect(text).not.toContain(number);
  expect(text).toContain("An identity number kept back the text of 1 page and of 0 efforts, and 1 page whole.");
  expect(text).toContain("| plans/sak-###########.md |");
}, 60_000);

test("--run and --apply print no digit of a number in a living effort's name, and --run the same counts as the free mode", async () => {
  // Synthetic: right check digits, no date.
  const number = "00000000191";
  const map = mapOf([effort("shed", ["plans/shed.md"], { name: `Case ${number}`, oneLine: "Stands." })], { runAtMs: Date.now() + 60_000 });
  const g = await garden({ map });
  const answer = path.join(g.root, "answer.txt");
  writeFileSync(answer, JSON.stringify({ wiki: "garden", at: NOW, model: "m", shown: { pages: { p1: "archive/c.md" }, efforts: ["shed"] }, text: '{"pages": [{"id": "p1", "effort": "shed"}]}' }));
  const run = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/work-map-earlier-rest.ts", "--wiki", "garden", ...args], {
      cwd: path.join(import.meta.dir, "../../.."),
      env: { PATH: process.env.PATH, HOME: g.root, DATABASE_URL: "postgresql://x:x@127.0.0.1:1/x_test", WIKI_EXTRA: `garden=${g.root}`, WORK_MAP_WIKIS: "garden" },
    });
    return r.stdout.toString() + r.stderr.toString();
  };
  const [free, ran, applied] = [run(), run("--run", "--answer", answer), run("--apply")];
  for (const text of [free, ran, applied]) expect(text).not.toContain(number);
  for (const text of [ran, applied]) expect(text).toContain("| shed | Case ########### | yes | 1 |");
  // A saved answer was asked another day, so its counts are not what the model was shown.
  expect(ran).toContain("In the wiki as it is now, not as the model was shown it: An identity");
  expect(free).not.toContain("as it is now");
  for (const text of [free, ran]) expect(text).toContain("An identity number kept back the text of 0 pages and of 1 effort, and 0 pages whole.");
}, 60_000);

test("the script: the free mode, a saved answer, --apply, a second --apply; and --run outside WORK_MAP_WIKIS", async () => {
  const pages = PAGES.map((p) => ({ ...p, gitDirty: undefined }));
  // The files carry no git dates, so nothing is newer than the map.
  const g = await garden({ pages, map: { ...MAP, runAtMs: Date.now() + 60_000 } });
  const home = testTempDirSync(path.join(tmpdir(), "rest-home-"));
  const run = (wikis: string, ...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/work-map-earlier-rest.ts", "--wiki", "garden", ...args], {
      cwd: path.join(import.meta.dir, "../../.."),
      // An address nothing listens on: the run below must not need the database or claude-usage.
      env: { PATH: process.env.PATH, HOME: home, DATABASE_URL: "postgresql://x:x@127.0.0.1:1/x_test", WIKI_EXTRA: `garden=${g.root}`, WORK_MAP_WIKIS: wikis },
    });
    return { code: r.exitCode, text: r.stdout.toString() + r.stderr.toString() };
  };
  const before = g.file(FILES.list);
  const free = run("");
  expect(free.text).toContain("6 pages to ask about, 0 left out.");
  expect(free.text).toContain('p4 "a" | note | path=plans/a.md | excerpt: T a · About a.');
  expect(free.text).toContain("claude-usage gave no worked times");
  expect([free.code, g.file(FILES.preview), g.file(FILES.list)]).toEqual([0, null, before]);

  const answer = path.join(home, "answer.json");
  const shown = { pages: { p1: "archive/c.md", p2: "archive/d.md", p4: "plans/a.md", p5: "plans/b.md" }, efforts: ["shed"] };
  writeFileSync(answer, JSON.stringify({ wiki: "garden", at: NOW, model: "m", costUsd: 1.5, shown, text: JSON.stringify(ANSWER) }));
  const off = run("", "--run", "--answer", answer);
  expect([off.code, g.file(FILES.preview)]).toEqual([1, null]);
  expect(off.text).toContain("WORK_MAP_WIKIS does not list garden");
  const ran = run("garden", "--run", "--answer", answer);
  expect([ran.code, g.file(FILES.preview) !== null, g.file(FILES.list)]).toEqual([0, true, before]);
  expect(ran.text).toContain("1 new effort, 1 that gets pages, 3 pages placed. It cost $1.50.");
  expect(run("garden", "--run", "--answer", answer).text).toContain("exists and may have been edited");

  expect(ran.text).toContain("An identity number kept back the text of 0 pages and of 0 efforts, and 0 pages whole.");
  // An edited preview outlives an answer that adds nothing, and the output says what --apply would write.
  const edited = g.file(FILES.preview)!.replace('"Moss"', '"Moss by hand"');
  g.put(FILES.preview, edited);
  const empty = path.join(home, "empty.json");
  writeFileSync(empty, JSON.stringify({ wiki: "garden", at: NOW + 1, model: "m", shown, text: '{"pages": [{"id": "page 4", "effort": "shed"}]}' }));
  const kept = run("garden", "--run", "--replace", "--answer", empty);
  expect([kept.code, g.file(FILES.preview)]).toEqual([0, edited]);
  expect(kept.text).toContain("It adds nothing: 1 page id that was not asked about, 4 pages not answered. No preview was written.");
  expect(kept.text).toContain(".work-map-preview.json is still there, from the run of 2026-10-20 12:00 UTC: --apply would write that one.");

  const applied = run("", "--apply");
  expect([applied.code, g.file(FILES.preview)]).toEqual([0, null]);
  expect(applied.text).toContain("Written.");
  expect(g.list().entries.map((e) => [e.id, e.pages.length])).toEqual([["dam", 2], ["moss", 2], ["pond", 2], ["shed", 2]]);
  expect(run("", "--apply")).toMatchObject({ code: 1, text: expect.stringContaining("there is no .work-map-preview.json") });
  for (const args of [["--run", "--apply"], ["--replace"], ["--answer", answer]]) expect(run("garden", ...args).code).toBe(2);
}, 60_000);
