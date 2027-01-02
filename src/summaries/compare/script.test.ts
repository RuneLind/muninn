/** `scripts/compare-summaries.ts` as a process, on a real database, with a made-up `claude` that notes each call. */
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getDb } from "../../db/client.ts";
import { storeSummaryPoints } from "../../db/summary-points.ts";
import { setupTestDb } from "../../test/setup-db.ts";
import { testTempDirSync } from "../../test/temp-dir.ts";
import { TEST_DATABASE_URL } from "../../test/test-db-url.ts";
import { EMBED_MODEL } from "./embed-client.ts";

setupTestDb();
setDefaultTimeout(30_000); // each test starts one or two processes

const SCRIPT = path.join(import.meta.dir, "..", "..", "..", "scripts", "compare-summaries.ts");
const C = "youtube-summaries";

/** `alike` points have an older one that looks like them, `far` ones have none. */
async function save(docId: string, day: string, alike: number, far = 0) {
  await storeSummaryPoints({
    collection: C, docId, url: `https://example.com/${docId}`, copyKey: docId, author: "Ann", day, modifiedTime: day,
    savedAt: new Date(`${day}T10:00:00Z`).getTime(), pointsHash: docId, model: EMBED_MODEL,
    points: Array.from({ length: alike + far }, (_, n) => ({
      heading: "H", text: `ferns ${docId} ${n}`, embedding: Float32Array.from({ length: 768 }, (_, i) => (i === (n < alike ? 0 : n + 1) ? 1 : 0)),
    })),
  });
}

let dir: string;
let out: string;
beforeEach(async () => {
  dir = testTempDirSync(path.join(tmpdir(), "compare-script-"));
  out = path.join(dir, "out.json");
  mkdirSync(path.join(dir, "bots"));
  claude("");
  await save("old", "2026-12-01", 1);
  await save("new", "2026-12-20", 1);
});

/** Every answer is «new» for one point. `first` is done before it. */
function claude(first: string) {
  const answer = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: '[{"i":1,"v":"new"}]', stop_reason: "end_turn", num_turns: 1 });
  writeFileSync(path.join(dir, "claude"), `#!/bin/sh\necho called >> '${dir}/calls'\n${first}\ncat <<'END'\n${answer}\nEND\n`);
  chmodSync(path.join(dir, "claude"), 0o755);
}
const calls = () => (existsSync(path.join(dir, "calls")) ? readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n").length : 0);

async function script(args: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn([process.execPath, "--no-env-file", SCRIPT, ...args.split(" ")], {
    env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, DATABASE_URL: TEST_DATABASE_URL, MUNINN_BOTS_DIR: path.join(dir, "bots"), ...env },
    stdout: "pipe", stderr: "pipe", detached: true,
  });
  const [said, error, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { said, error: error.trim(), code };
}

describe("--out", () => {
  test("that cannot be written is found before any model is asked", async () => {
    writeFileSync(path.join(dir, "file"), "");
    const r = await script(`--since 2026-12-18 --out ${dir}/file/out.json`);
    expect(r.error).toStartWith("compare-summaries: --out cannot be written: ");
    expect([r.code, calls()]).toEqual([2, 0]);
    mkdirSync(`${out}.part`); // the name each answer is written under first
    expect([(await script(`--since 2026-12-18 --out ${out}`)).code, calls()]).toEqual([2, 0]);
  });

  test("that fails later makes the exit code 1, and what stood in it is there until the first answer", async () => {
    writeFileSync(out, "the run before");
    claude(`mv '${out}' '${dir}/before'; mkdir '${out}'`);
    const r = await script(`--since 2026-12-18 --limit 1 --out ${out}`);
    expect(r.said).toContain("1 of 1 summaries judged");
    expect([r.code, calls(), readFileSync(path.join(dir, "before"), "utf8")]).toEqual([1, 1, "the run before"]);
  });

  test("holds the verdicts, in a folder that is made for it, and the exit code is 0", async () => {
    const r = await script(`--since 2026-12-18 --out ${dir}/made/here/out.json`);
    expect([r.code, r.error]).toEqual([0, ""]);
    expect(await Bun.file(path.join(dir, "made/here/out.json")).json()).toMatchObject([{ docId: "new", outcome: "done", points: [{ verdict: "new" }] }]);
  });
});

test("--out gets each new answer in one step: no write empties what stands there", async () => {
  await save("newer", "2026-12-21", 1);
  claude(`[ -s '${out}' ] && ln '${out}' '${dir}/held'`); // the file as it is when the next answer comes
  expect((await script(`--since 2026-12-18 --out ${out}`)).code).toBe(0);
  const ids = async (file: string) => (await Bun.file(file).json()).map((c: { docId: string }) => c.docId);
  expect([await ids(out), await ids(`${dir}/held`)]).toEqual([["newer", "new"], ["newer"]]);
  expect(readdirSync(dir).filter((f) => f.startsWith("out.json"))).toEqual(["out.json"]);
});

test("--limit judges the newest and leaves the rest", async () => {
  await save("newer", "2026-12-21", 1);
  const r = await script("--since 2026-12-18 --limit 1");
  expect(r.said).toContain("1 of 1 summaries judged");
  expect([r.code, calls()]).toEqual([0, 1]);
});

describe("a wrong choice", () => {
  test("an empty --out: 2, and no model is asked", async () => {
    const r = await script("--since 2026-12-18 --out ");
    expect(r.error).toStartWith("compare-summaries: --out cannot be written: ");
    expect([r.code, calls()]).toEqual([2, 0]);
  });

  const wrong: [args: string, code: number, error: string][] = [
    ["--since 2026-12-18 --collection youtube-sumaries", 1, "no summary was saved since 2026-12-18 in «youtube-sumaries»"],
    ["--since 2026-12-21 --until 2026-12-22", 1, "no summary was saved from 2026-12-21 to 2026-12-22"],
    ["--since 2026-12-18 --only new --only nwe", 1, "no summary saved since 2026-12-18 has the id nwe"],
    ["--since 2026-12-18 --until 2026-12-17", 2, "--until is before --since"],
    ["--since 2026-02-30", 2, "--since takes a day as YYYY-MM-DD"],
    ["--since 2026-12-18 --until 2026-12-32", 2, "--until takes a day as YYYY-MM-DD"],
    ["--since 2026-12", 2, "--since takes a day as YYYY-MM-DD"],
    ["--since 2026-12-18 --backend vertex", 2, "--backend is one of cli, anthropic, copilot"],
  ];
  for (const [args, code, error] of wrong) {
    test(`${args}: ${code}, and no model is asked`, async () => {
      const r = await script(args);
      expect({ code: r.code, error: r.error, calls: calls() }).toEqual({ code, error: `compare-summaries: ${error}`, calls: 0 });
    });
  }

  test("what is judged already is no wrong choice, and --again judges it once more", async () => {
    await getDb()`UPDATE summary_compares SET compare_state = 'done' WHERE doc_id = 'new'`;
    const only = "--since 2026-12-20 --until 2026-12-20 --only new";
    const r = await script(only);
    expect(r.said).toContain("Nothing left to judge: 1 of 1 summaries have a finished comparison");
    expect([r.code, calls()]).toEqual([0, 0]);
    expect([(await script(`${only} --again`)).code, calls()]).toEqual([0, 1]);
  });
});

test("vertex as the process's own backend is refused before any call, and the summary keeps its turn", async () => {
  const r = await script("--since 2026-12-18", { HAIKU_BACKEND: "vertex" });
  expect({ code: r.code, error: r.error, calls: calls() }).toEqual({
    code: 1, error: "compare-summaries: the backend is vertex, which does not serve these models", calls: 0,
  });
  expect((await getDb()`SELECT compare_attempts AS n FROM summary_compares WHERE doc_id = 'new'`)[0]!.n).toBe(0);
});

test("a call that fails: its tokens are named as unknown, in and out", async () => {
  claude("exit 1");
  const r = await script("--since 2026-12-18");
  expect(r.said).toContain("an unknown number of tokens in, an unknown number of tokens out,");
  expect(r.code).toBe(1);
});

test("the dry run's price counts the calls: each has a fixed part, and nothing asked costs nothing", async () => {
  await save("long", "2026-12-21", 31);
  await save("other", "2026-12-22", 0, 1);
  const r = await script("--since 2026-12-18 --dry-run");
  expect(r.said).toContain("Would judge 3 summaries: 32 of 33 points, about $0.14, or $0.35 when each needs the third look");
  expect([r.code, calls()]).toEqual([0, 0]);
});
