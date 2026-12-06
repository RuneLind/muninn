import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DIAGRAM_HTML_MAX_BYTES, loadPageFiles } from "./page-files.ts";
import { PAGE_FILE_MAX_BYTES } from "../format/query-block.ts";
import { checkDiagrams } from "./lint-diagram.ts";
import { checkPageText } from "./lint.ts";
import { testTempDir } from "../test/temp-dir.ts";

let base = "";
let root = "";
const PAGE = "flows/page.mdx";
const JSON_OK = JSON.stringify({ components: [{ id: "a", label: "A", type: "backend" }] });
const PICTURE = `<!doctype html><html><body><svg viewBox="0 0 1 1"><g data-node-id="a" class="c-backend"/></svg><script>1</script></body></html>`;
const tag = (src: string) => `<Diagram src="${src}" />`;
const load = (...srcs: string[]) => loadPageFiles(root, PAGE, srcs.map(tag).join("\n\n"));

beforeAll(async () => {
  base = await testTempDir(path.join(tmpdir(), "muninn-diagram-files-"));
  root = path.join(base, "wiki");
  await mkdir(path.join(root, "flows"), { recursive: true });
  await writeFile(path.join(root, "flows", "ok.architecture.json"), JSON_OK);
  await writeFile(path.join(root, "flows", "ok.html"), PICTURE);
  await writeFile(path.join(root, "flows", "lone.architecture.json"), JSON_OK);
  await writeFile(path.join(root, "flows", "two.architecture.json"), JSON_OK);
  await writeFile(path.join(root, "flows", "two.html"), "<svg></svg><svg></svg>");
  await writeFile(path.join(root, "flows", "big.architecture.json"), JSON_OK);
  await writeFile(path.join(root, "flows", "big.html"), `<svg>${" ".repeat(DIAGRAM_HTML_MAX_BYTES)}</svg>`);
  await writeFile(path.join(root, "flows", "dirty.architecture.json"), JSON_OK);
  await writeFile(path.join(root, "flows", "dirty.html"), `<svg><script/><rect onclick="x()" class="zz c-backend"/></svg>`);
  await writeFile(path.join(root, "flows", "bad.workflow.json"), "[]");
  await writeFile(path.join(root, "flows", "bad.html"), PICTURE);
  await writeFile(path.join(root, "flows", "nopic.workflow.json"), "[]");
  await writeFile(path.join(base, "outside.html"), PICTURE);
  await writeFile(path.join(root, "flows", "link.architecture.json"), JSON_OK);
  await symlink(path.join(base, "outside.html"), path.join(root, "flows", "link.html"));
  await writeFile(path.join(root, "flows", "plain.json"), JSON_OK);
  await writeFile(path.join(root, "flows", "nojson.html"), PICTURE);
  await writeFile(path.join(root, "flows", "huge.lifecycle.json"), `{"x":"${"a".repeat(PAGE_FILE_MAX_BYTES)}"}`);
  await writeFile(path.join(root, "flows", "huge.html"), PICTURE);
  // One sibling named by five refs: 1.9 MB each time it is counted, so five
  // counts (9.5 MB) overrun the 8 MB page budget and one count does not.
  // Each flavor's node list, so no shared file is a defines-no-nodes finding.
  const sharedJson = JSON.stringify({ components: [{ id: "a", label: "A", type: "backend" }], nodes: [{ id: "a" }], states: [{ id: "a" }] });
  for (const kind of ["architecture", "workflow", "lifecycle"]) await writeFile(path.join(root, "flows", `shared.${kind}.json`), sharedJson);
  await writeFile(path.join(root, "flows", "shared.html"), `${PICTURE.replace("<script>1</script>", `<script>${" ".repeat(1900 * 1024)}</script>`)}`);
  await writeFile(path.join(root, "flows", "marked.architecture.json"), JSON_OK);
  await writeFile(path.join(root, "flows", "marked.html"), `<svg viewBox="0 0 1 1"><text>reserved __dgm-id__ text</text></svg>`);
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("loadPageFiles: a <Diagram>'s html sibling", () => {
  test("reads the json and sanitizes the sibling's one svg", async () => {
    const r = (await load("./ok.architecture.json")).get("./ok.architecture.json");
    expect(r?.ok).toBe(true);
    if (!r?.ok) return;
    expect(r.text).toBe(JSON_OK);
    expect(r.svg?.svg).toContain('data-node-id="a"');
    expect(r.svg?.svg).not.toContain("script");
    expect(r.svg?.problem).toBeUndefined();
  });

  test("one sibling named by several refs is read once and counted once against the page budget", async () => {
    const refs = ["./shared.architecture.json", "shared.architecture.json", "./shared.workflow.json", "./shared.lifecycle.json", "shared.lifecycle.json"];
    const files = await load(...refs);
    expect(refs.map((ref) => {
      const r = files.get(ref);
      return r?.ok ? (r.svg?.problem ?? "drawn") : r?.reason;
    })).toEqual(["drawn", "drawn", "drawn", "drawn", "drawn"]);
  });

  test("a symlink out of the root is missing, never read", async () => {
    const r = (await load("./link.architecture.json")).get("./link.architecture.json");
    expect(r?.ok && r.svg?.problem).toBe("missing");
  });

  test("a bare .json is not a page file", async () => {
    const r = (await load("./plain.json")).get("./plain.json");
    expect(r).toEqual({ ok: false, reason: "extension" });
  });
});
