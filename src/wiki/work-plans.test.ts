/**
 * The plan a session's title names in another registered wiki (plan
 * `muninn-fag-wiki-areas`, P2): `resolveSessionPlans` over real files in temp
 * roots, through the cross-wiki reading.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { testTempDirSync } from "../test/temp-dir.ts";
import { clearCrossWikiAliasMemo } from "./cross-wiki-targets.ts";
import { resolveSessionPlans, titlePathTokens } from "./work-plans.ts";

function wiki(name: string, files: Record<string, string>): { name: string; root: string } {
  const root = path.join(testTempDirSync(path.join(tmpdir(), "work-plans-")), name);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  mkdirSync(root, { recursive: true });
  return { name, root };
}

const PLAN = `---\ntitle: "The code wiki's big plan"\ntype: plan\n---\n# Heading\n`;

describe("titlePathTokens", () => {
  test("paths end at .md/.mdx; trailing punctuation and brackets are not part of them", () => {
    expect(titlePathTokens("do /a/b/plans/x.mdx, then «c/d.md» and (e.md).")).toEqual(["/a/b/plans/x.mdx", "c/d.md", "e.md"]);
    expect(titlePathTokens("cut at /a/plans/x.mdx And more /…")).toEqual(["/a/plans/x.mdx"]);
  });
});

describe("resolveSessionPlans", () => {
  test("an absolute path into another wiki's plans/ names that plan, with its registry name and frontmatter title", async () => {
    clearCrossWikiAliasMemo();
    const code = wiki("code-wiki-p2", { "plans/2026-01-01-big.mdx": PLAN, "concepts/X.md": "# X\n", "concepts/plans/Z.md": PLAN });
    const fag = wiki("fag-wiki-p2", { "concepts/Y.md": "# Y\n" });
    const registry = [fag, code];
    const sessions = [
      { id: "a", title: `la oss gjøre neste runde ${code.root}/plans/2026-01-01-big.mdx` },
      // `.md` written for a `.mdx` file: the file that exists.
      { id: "b", title: `Fresh session for ${code.root}/plans/2026-01-01-big.md And then /…` },
      // A page of the other wiki outside plans/ is no plan.
      { id: "c", title: `Look at ${code.root}/concepts/X.md` },
      // A plans/ folder deeper down is not the wiki's plans/.
      { id: "c2", title: `Look at ${code.root}/concepts/plans/Z.md` },
      // A page of this wiki is not another wiki's plan.
      { id: "d", title: `Se på ${fag.root}/concepts/Y.md` },
      // A plan that does not exist names nothing.
      { id: "e", title: `${code.root}/plans/2026-09-09-gone.mdx` },
      { id: "f", title: "no paths at all" },
    ];
    const plans = await resolveSessionPlans(sessions, registry, fag.root);
    const want = { wiki: "code-wiki-p2", relPath: "plans/2026-01-01-big.mdx", title: "The code wiki's big plan" };
    expect(Object.fromEntries(plans)).toEqual({ a: want, b: want });
  });

  test("a plan with no frontmatter title is named by its file stem", async () => {
    clearCrossWikiAliasMemo();
    const code = wiki("code-wiki-p2b", { "plans/untitled.md": "# Just a heading\n" });
    const own = wiki("own-wiki-p2b", {});
    const plans = await resolveSessionPlans([{ id: "a", title: `${code.root}/plans/untitled.md` }], [own, code], own.root);
    expect(plans.get("a")).toEqual({ wiki: "code-wiki-p2b", relPath: "plans/untitled.md", title: "untitled" });
  });

  test("an unregistered root names nothing", async () => {
    clearCrossWikiAliasMemo();
    const code = wiki("code-wiki-p2c", { "plans/p.mdx": PLAN });
    const own = wiki("own-wiki-p2c", {});
    const plans = await resolveSessionPlans([{ id: "a", title: `${code.root}/plans/p.mdx` }], [own], own.root);
    expect(plans.size).toBe(0);
  });
});

describe("resolveSessionPlans: the relPath the plan wiki's reader serves", () => {
  test("a miscased token resolves to the on-disk spelling, so both spellings key one plan", async () => {
    clearCrossWikiAliasMemo();
    const code = wiki("code-wiki-p2d", { "plans/muninn-wiki-x.mdx": PLAN });
    const own = wiki("own-wiki-p2d", {});
    const plans = await resolveSessionPlans(
      [
        { id: "a", title: `${code.root}/plans/muninn-wiki-x.mdx` },
        { id: "b", title: `${code.root}/plans/Muninn-Wiki-X.mdx` },
        { id: "c", title: `${code.root}/Plans/MUNINN-wiki-x.md` },
      ],
      [own, code],
      own.root,
    );
    expect(plans.get("a")?.relPath).toBe("plans/muninn-wiki-x.mdx");
    expect(plans.get("b")?.relPath).toBe("plans/muninn-wiki-x.mdx");
    expect(plans.get("c")?.relPath).toBe("plans/muninn-wiki-x.mdx");
  });

  test("with x.md and x.mdx both on disk, either token names x.md (the reader's .md > .mdx)", async () => {
    clearCrossWikiAliasMemo();
    const code = wiki("code-wiki-p2e", { "plans/x.md": PLAN, "plans/x.mdx": PLAN });
    const own = wiki("own-wiki-p2e", {});
    const plans = await resolveSessionPlans(
      [
        { id: "a", title: `${code.root}/plans/x.mdx` },
        { id: "b", title: `${code.root}/plans/x.md` },
      ],
      [own, code],
      own.root,
    );
    expect(plans.get("a")?.relPath).toBe("plans/x.md");
    expect(plans.get("b")?.relPath).toBe("plans/x.md");
  });

  test("a folder on disk in NFC and a file in NFD resolve from a token in either form, to the on-disk spelling", async () => {
    clearCrossWikiAliasMemo();
    const dir = "år".normalize("NFC");
    const file = "å-plan.mdx".normalize("NFD");
    const code = wiki("code-wiki-p2g", { [`plans/${dir}/${file}`]: PLAN });
    const own = wiki("own-wiki-p2g", {});
    const tok = (form: "NFC" | "NFD") => `${code.root}/plans/${"år".normalize(form)}/${"å-plan.mdx".normalize(form)}`;
    const plans = await resolveSessionPlans(
      [
        { id: "a", title: `see ${tok("NFC")}` },
        { id: "b", title: `see ${tok("NFD")}` },
      ],
      [own, code],
      own.root,
    );
    expect(plans.get("a")?.relPath).toBe(`plans/${dir}/${file}`);
    expect(plans.get("b")?.relPath).toBe(`plans/${dir}/${file}`);
  });

  test("reserved bookkeeping pages, hidden folders and pages outside the reader's include name no plan", async () => {
    clearCrossWikiAliasMemo();
    const code = wiki("code-wiki-p2f", {
      "plans/index.md": PLAN,
      "plans/log.mdx": PLAN,
      "plans/.drafts/hidden.md": PLAN,
      "plans/kept.md": PLAN,
      "plans/scratch/out.md": PLAN,
      ".wiki-reader.json": JSON.stringify({ include: ["plans/*.md", "plans/*.mdx"] }),
    });
    const own = wiki("own-wiki-p2f", {});
    const titles = ["plans/index.md", "plans/log.mdx", "plans/.drafts/hidden.md", "plans/scratch/out.md", "plans/kept.md"];
    const plans = await resolveSessionPlans(
      titles.map((t, i) => ({ id: String(i), title: `${code.root}/${t}` })),
      [own, code],
      own.root,
    );
    expect(Object.fromEntries([...plans].map(([id, p]) => [id, p.relPath]))).toEqual({ "4": "plans/kept.md" });
  });
});

test("a plan in a dot folder names no plan when the wiki has no include", async () => {
  clearCrossWikiAliasMemo();
  const code = wiki("code-wiki-p2g", { "plans/.drafts/hidden.md": PLAN, "plans/sub/seen.md": PLAN });
  const own = wiki("own-wiki-p2g", {});
  const plans = await resolveSessionPlans(
    [
      { id: "a", title: `${code.root}/plans/.drafts/hidden.md` },
      { id: "b", title: `${code.root}/plans/sub/seen.md` },
    ],
    [own, code],
    own.root,
  );
  expect(Object.fromEntries([...plans].map(([id, p]) => [id, p.relPath]))).toEqual({ b: "plans/sub/seen.md" });
});
