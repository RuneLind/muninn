/** The import as it is run: a made-up drawing into a scratch wiki that is a git repo with no remote. */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PAGE_MAP_FILE, parsePageMap } from "../src/wiki/work-map/page-map.ts";
import { testTempDir } from "../src/test/temp-dir.ts";

const DRAWING = {
  day0: "2026-04-01",
  regions: [
    { id: "trees", name: "Trees and shrubs", short: "Trees", hue: 90, at: [0, 0], src: ["claude", ""], n: 1, shape: [] },
    { id: "bread", name: "Bread", hue: 30, at: [1, 1], src: ["page", "concepts/bread.md"], n: 1, shape: [] },
  ],
  hoods: [
    { name: "Rye", reg: 1, at: [1, 1.1], src: ["theme", "Rye"], n: 1 },
    { name: "Oak", reg: 0, at: [0, 0.1], src: ["claude", ""], n: 1 },
  ],
  pages: [
    ["sources/rye.md", "Rye", 0, 31, 2, 1.01, 1.02, 0, "First.", null, "", 10, "", "", [], []],
    ["sources/oak.md", "Oak", 0, 0, 0, 0.01, 0.02, 1, "First.", null, "", 10, "", "", [], []],
  ],
};

test("--out writes beside the wiki, --write into it with a commit, and a wiki that has the file refuses both", async () => {
  const dir = await testTempDir(path.join(tmpdir(), "page-map-import-"));
  const root = path.join(dir, "wiki");
  const data = path.join(dir, "data.json");
  const out = path.join(dir, "first.json");
  const stored = path.join(root, PAGE_MAP_FILE);
  await mkdir(root, { recursive: true });
  await writeFile(data, JSON.stringify(DRAWING));
  await writeFile(path.join(root, "index.md"), "# Garden\n");
  const env = { PATH: process.env.PATH!, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) => Bun.spawnSync(["git", "-C", root, ...args], { env }).stdout.toString().trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("add", "index.md");
  git("commit", "-qm", "start");
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, "--no-env-file", "scripts/page-map-import.ts", "--data", data, "--root", root, ...args], { env, cwd: path.join(import.meta.dir, "..") }).exitCode;

  expect(run()).toBe(2);
  expect(run("--out", out)).toBe(0);
  expect(run("--out", path.join(root, "inside.json"))).toBe(2);
  expect(git("status", "--short")).toBe("");
  expect(existsSync(stored)).toBe(false);
  const map = parsePageMap(await readFile(out, "utf8"))!;
  expect(map.areas[0]).toEqual({ id: "trees", name: "Trees and shrubs", at: [0, 0], by: "claude", short: "Trees", hue: 90 });
  expect(map.places[0]).toEqual({ id: "bread-1", name: "Rye", at: [1, 1.1], by: "theme", ref: "Rye", area: "bread" });
  expect(map.pages).toEqual([
    { path: "sources/oak.md", title: "Oak", at: [0.01, 0.02], area: "trees", place: "trees-1", day: "2026-04-01" },
    { path: "sources/rye.md", title: "Rye", at: [1.01, 1.02], area: "bread", place: "bread-1", day: "2026-05-02" },
  ]);

  expect(run("--write")).toBe(0);
  expect(await readFile(stored, "utf8")).toBe(await readFile(out, "utf8"));
  expect(git("show", "--name-only", "--format=", "HEAD")).toBe(PAGE_MAP_FILE);
  await writeFile(stored, "not a map");
  expect(run("--write")).toBe(2);
  expect(run("--out", out)).toBe(2);
  expect(await readFile(stored, "utf8")).toBe("not a map");
}, 30_000);
