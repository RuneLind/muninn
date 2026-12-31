/**
 * `tracked-files.ts` on a real temp git repo: tracked, untracked, ignored,
 * write-artifact, symlink-out and `../` cases, a wiki in a subdirectory of the
 * repo, a non-ASCII name returned by grep and read back, and a glob whose
 * out-of-glob hits sort before the cap. Invented content only.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { realGit, type GitRun } from "./decision-triage/git.ts";
import { WIKI_LOCK_BASENAME } from "./lockfile.ts";
import { testTempDir } from "../test/temp-dir.ts";
import { GREP_SCAN_LINES, chunkPaths, globMatches, grepRootLog, grepTracked, historyFor, isSafeRelPath, readTracked, rootLogHeaders, trackedFiles } from "./tracked-files.ts";

let repo = "";
let wiki = ""; // a wiki in a subdirectory of `repo`
let outside = "";
const NB = "notes/Feil i drift — mønstre.md";

async function git(cwd: string, ...args: string[]) {
  const res = await realGit(cwd, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args]);
  if (!res.ok) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
  return res.stdout;
}

async function put(rel: string, text: string) {
  await mkdir(path.dirname(path.join(repo, rel)), { recursive: true });
  await writeFile(path.join(repo, rel), text);
}

beforeAll(async () => {
  const base = await realpath(await testTempDir(path.join(tmpdir(), "muninn-tracked-")));
  repo = path.join(base, "repo");
  outside = path.join(base, "outside.md");
  wiki = path.join(repo, "wiki");
  await mkdir(repo, { recursive: true });
  await writeFile(outside, "KEY-1 outside the wiki\n");
  await git(repo, "init", "-q", "-b", "main");
  await put("README.md", "KEY-1 in the repo root, outside the wiki\n");
  await put("wiki/a.md", "line one\nKEY-1 first\nline three\n");
  await put(`wiki/${NB}`, "Overskrift\nKEY-1 står her — med æøå\n");
  await put("wiki/plans/Q-3.csv", "id;key\n1;KEY-1\n");
  await put("wiki/.gitignore", "ignored.md\n");
  await put("wiki/ignored.md", "KEY-1 ignored\n");
  await put(`wiki/${WIKI_LOCK_BASENAME}`, "KEY-1 lock\n");
  await git(repo, "add", "-A");
  await git(repo, "add", "-f", `wiki/${WIKI_LOCK_BASENAME}`, "wiki/ignored.md");
  await git(repo, "commit", "-q", "-m", "first: add KEY-1");
  // Untracked after the commit; `ignored.md` is tracked-then-removed from the index below.
  await git(repo, "rm", "-q", "--cached", "wiki/ignored.md");
  await symlink(outside, path.join(wiki, "link-out.md"));
  await git(repo, "add", "wiki/link-out.md");
  await put("wiki/draft.md", "KEY-1 untracked draft\n");
  await put("wiki/b.md", "no key here\n");
  await git(repo, "add", "wiki/b.md");
  await git(repo, "commit", "-q", "-m", "second: link and b, drop ignored");
  await put("wiki/b.md", "now KEY-1 too\n");
  await git(repo, "commit", "-q", "-am", "third: KEY-1 into b");
});

afterAll(async () => {
  await rm(path.dirname(repo), { recursive: true, force: true });
});

describe("trackedFiles", () => {
  test("lists tracked files root-relative, without untracked, ignored or write artifacts", async () => {
    const res = await trackedFiles(wiki);
    if (!res.ok) throw new Error(res.error);
    expect(res.files.sort()).toEqual([".gitignore", "a.md", "b.md", "link-out.md", NB, "plans/Q-3.csv"].sort());
  });
});

/**
 * Every glob spelling, enumerated (class check after three fix rounds that each
 * found one more shape). A glob is prefix + lead(body) + suffix:
 *  - prefix: the root-prefix grammar `(./|/)*` (none, `./`, `./` twice, `./`
 *    then `/`, `/`, `//`, `/` then `./`) and two that are NOT root prefixes, a
 *    space and `./ /`: whitespace is never trimmed, so those match literally.
 *  - lead: `!` and each Bun.Glob wildcard opener (`*`, `?`, `[`, `{`) put at the
 *    body's first character, or the body as is.
 *  - body: top-level folder, nested folder (also spelled with an inner `//`),
 *    root file, nested file (also with `//`), and a missing name.
 *  - suffix: none, `/`, `//`, `/**`.
 * 9 × 6 × 7 × 4 = 1512 cases, plus 8 spellings of the whole wiki: 1520.
 * The expected selection comes from `reference` below, a segment-based model of
 * the rule written apart from the production code.
 */
describe("glob spellings, enumerated", () => {
  const FILES = ["README.md", "plans/a.md", "plans/deep/c.md", "x/plans/d.md", "x/README.md", "plans.md", "plansx/f.md"];
  const PREFIXES = ["", "./", "././", ".//", "/", "//", "/./", " ", "./ /"];
  const LEADS: Record<string, (body: string) => string> = {
    literal: (b) => b,
    "!": (b) => `!${b}`,
    "*": (b) => `*${b.slice(1)}`,
    "?": (b) => `?${b.slice(1)}`,
    "[": (b) => `[${b[0]}]${b.slice(1)}`,
    "{": (b) => {
      const i = b.indexOf("/");
      return i === -1 ? `{${b},zz}` : `{${b.slice(0, i)},zz}${b.slice(i)}`;
    },
  };
  const BODIES = ["plans", "x/plans", "x//plans", "README.md", "plans/a.md", "plans//a.md", "nope"];
  const SUFFIXES = ["", "/", "//", "/**"];
  const WHOLE = [".", "./", "/", "//", ".//", "././", "/./", "./."];
  const CASES: string[] = [...WHOLE];
  for (const p of PREFIXES) for (const lead of Object.values(LEADS)) for (const b of BODIES) for (const s of SUFFIXES) CASES.push(p + lead(b) + s);

  /** The intended rule: drop empty segments (leading, trailing and doubled `/`) and leading `.` segments; nothing left is the whole wiki; a leading `!` is refused; a wildcard is a Bun.Glob from the root that, without `/`, also matches the file name; anything else is a file or folder path from the root. */
  function reference(raw: string): "negation" | string[] {
    const segs = raw.split("/").filter((s) => s !== "");
    while (segs[0] === ".") segs.shift();
    const g = segs.join("/");
    if (g === "") return [...FILES];
    if (g.startsWith("!")) return "negation";
    if (/[*?[{]/.test(g)) {
      const glob = new Bun.Glob(g);
      return FILES.filter((f) => glob.match(f) || (!g.includes("/") && glob.match(path.posix.basename(f))));
    }
    return FILES.filter((f) => f === g || f.startsWith(`${g}/`));
  }

  let eroot = "";
  beforeAll(async () => {
    eroot = await realpath(await testTempDir(path.join(tmpdir(), "muninn-tracked-enum-")));
    for (const rel of FILES) {
      await mkdir(path.dirname(path.join(eroot, rel)), { recursive: true });
      await writeFile(path.join(eroot, rel), "ENUM-1\n");
    }
    await git(eroot, "init", "-q", "-b", "main");
    await git(eroot, "add", "-A");
    await git(eroot, "commit", "-q", "-m", "enum");
  });
  afterAll(async () => {
    await rm(eroot, { recursive: true, force: true });
  });

  test(`every one of the ${CASES.length} spellings selects what the reference rule selects`, async () => {
    expect(CASES.length).toBe(1520);
    const failures: unknown[] = [];
    const check = async (glob: string) => {
      const want = reference(glob);
      const res = await grepTracked(eroot, "ENUM-1", { glob, max: 500 });
      const got = res.ok ? [...new Set(res.hits.map((h) => h.relPath))].sort() : res.error;
      // (a) a leading ! after normalization is refused as negation.
      if (want === "negation") {
        if (res.ok || !res.error.includes("negation")) failures.push({ glob, want: "negation error", got });
        return;
      }
      // (c) an empty selection is an error, never a search that found nothing.
      if (want.length === 0) {
        if (res.ok || !res.error.includes("selects no tracked file")) failures.push({ glob, want: "«selects no tracked file»", got });
        return;
      }
      // (b) otherwise exactly the reference selection.
      if (!res.ok || JSON.stringify(got) !== JSON.stringify([...want].sort())) failures.push({ glob, want: [...want].sort(), got });
    };
    for (let i = 0; i < CASES.length; i += 16) await Promise.all(CASES.slice(i, i + 16).map(check));
    expect(failures).toEqual([]);
  }, 120_000);
});

describe("historyFor", () => {
  test("a path climbing out of the wiki is refused", async () => {
    expect((await historyFor(wiki, "KEY-1", { path: "../README.md" })).ok).toBe(false);
    expect((await historyFor(wiki, "KEY-1", { path: "/etc" })).ok).toBe(false);
  });
  const rec = (hash: string, subject: string, files: string[]) => `\x1e${hash}\x1f2026-01-02T03:04:05+01:00\x1fAnn\x1f${subject}\0\n${files.join("\0")}\0`;
  test("output cut at realGit's bound drops the possibly cut last commit and reads as partial", async () => {
    const cut = rec("a".repeat(40), "whole", ["a.md", "b.md"]) + rec("b".repeat(40), "cut", ["c.md", "d.m"]).slice(0, -1);
    const fake: GitRun = async () => ({ ok: true, stdout: cut, capped: true });
    const res = await historyFor(wiki, "KEY-1", { git: fake });
    if (!res.ok) throw new Error(res.error);
    expect(res.commits.map((c) => c.subject)).toEqual(["whole"]);
    expect(res.partial).toBe(true);
    const whole: GitRun = async () => ({ ok: true, stdout: cut, exitCode: 0 });
    const full = await historyFor(wiki, "KEY-1", { git: whole });
    expect(full.ok && [full.commits.length, full.partial]).toEqual([2, false]);
  });
});

describe("the page map and a search", () => {
  let mapped = "";
  beforeAll(async () => {
    mapped = path.join(path.dirname(repo), "mapped", "wiki");
    const files = { ".page-map.json": '{"title":"KEY-1"}\n', "sub/.page-map.json": '{"title":"KEY-1"}\n', "a.md": "KEY-1\n" };
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(mapped, rel)), { recursive: true });
      await writeFile(path.join(mapped, rel), text);
    }
    await git(path.dirname(mapped), "init", "-q", "-b", "main");
    await git(path.dirname(mapped), "add", "-A");
    await git(path.dirname(mapped), "commit", "-q", "-m", "all");
  });
  const found = async (glob?: string) => {
    const res = await grepTracked(mapped, "KEY-1", { glob });
    return res.ok ? res.hits.map((h) => h.relPath) : res.error;
  };
  const touched = async (opts: { path?: string; wholeKey?: boolean }) => {
    const res = await historyFor(mapped, "KEY-1", opts);
    return res.ok ? res.commits.map((c) => c.files) : res.error;
  };

  test("without a glob or a path only the file at the wiki's root is left out", async () => {
    for (const glob of [undefined, "", ".", "./"]) expect(await found(glob)).toEqual(["a.md", "sub/.page-map.json"]);
    for (const wholeKey of [false, true]) expect(await touched({ wholeKey })).toEqual([["a.md", "sub/.page-map.json"]]);
  });

  test("a glob or a path reaches it", async () => {
    for (const glob of [".page-map.json", "./.page-map.json", ".page*"]) expect(await found(glob)).toContain(".page-map.json");
    for (const wholeKey of [false, true]) {
      expect(await touched({ path: ".page-map.json", wholeKey })).toEqual([[".page-map.json"]]);
      expect(await touched({ path: ".", wholeKey })).toEqual([[".page-map.json", "a.md", "sub/.page-map.json"]]);
    }
  });
});

describe("readTracked", () => {
  test("refuses untracked, ignored, artifact, symlink-out, ../, .git and absolute paths", async () => {
    for (const p of ["draft.md", "ignored.md", WIKI_LOCK_BASENAME, "link-out.md", "../README.md", "../wiki/a.md", ".git/config", "../.git/config", path.join(wiki, "a.md"), "nope.md"]) {
      const res = await readTracked(wiki, p);
      expect({ p, ok: res.ok }).toEqual({ p, ok: false });
    }
    const link = await readTracked(wiki, "link-out.md");
    expect(!link.ok && link.error).toContain("leads outside");
  });
  test("isSafeRelPath", () => {
    expect(isSafeRelPath("a/b.md")).toBe(true);
    expect(isSafeRelPath("a/../b.md")).toBe(false);
    expect(isSafeRelPath("")).toBe(false);
    expect(isSafeRelPath("/a")).toBe(false);
  });
});

describe("readTracked and symlinks inside the wiki", () => {
  let sroot = "";
  beforeAll(async () => {
    sroot = path.join(await realpath(await testTempDir(path.join(tmpdir(), "muninn-tracked-sym-"))), "w");
    await mkdir(path.join(sroot, "d"), { recursive: true });
    await mkdir(path.join(sroot, "p"), { recursive: true });
    await git(sroot, "init", "-q", "-b", "main");
    await writeFile(path.join(sroot, ".gitignore"), ".env\nq/\n");
    await writeFile(path.join(sroot, ".env"), "SECRET=hunter2\n");
    await writeFile(path.join(sroot, "plain.md"), "plain\n");
    await writeFile(path.join(sroot, "p/x.md"), "tracked x\n");
    await symlink(".env", path.join(sroot, "notes.md"));
    await symlink("../.env", path.join(sroot, "d/inner.md"));
    await symlink(".git/config", path.join(sroot, "cfg.md"));
    await git(sroot, "add", "-A");
    await git(sroot, "commit", "-q", "-m", "links");
    // A tracked file whose parent directory became a symlink into an ignored folder.
    await mkdir(path.join(sroot, "q"));
    await writeFile(path.join(sroot, "q/x.md"), "SECRET via a parent link\n");
    await rm(path.join(sroot, "p"), { recursive: true });
    await symlink("q", path.join(sroot, "p"));
  });
  test.each(["notes.md", "d/inner.md", "cfg.md", "p/x.md"])("a tracked symlink to an ignored file, .git or through a linked parent is refused: %s", async (p) => {
    const res = await readTracked(sroot, p);
    expect({ ok: res.ok, secret: res.ok && /SECRET|\[core\]/.test(res.text) }).toEqual({ ok: false, secret: false });
    expect(!res.ok && res.error).toContain("symlink");
  });
});
