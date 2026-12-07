import { describe, expect, test } from "bun:test";
import {
  fellesBtnHtml,
  fellesDialogHtml,
  fellesOutcomeLine,
  fellesOutputHtml,
  fellesPublishCommand,
  fellesStateMap,
  fellesSyncChipHtml,
  fellesSyncDialogHtml,
  fellesSyncListHtml,
  fellesSyncOutcomeLine,
  FELLES_STALE_CLASS,
  FELLES_STALE_TITLE,
  shellQuote,
  type FellesSyncStatus,
} from "./wiki-felles-publish.ts";
// The names this fix round added, read off the namespace so each test fails on
// its own rather than the whole file failing to link.
import * as felles from "./wiki-felles-publish.ts";
const fellesSyncRunOutcome = (...a: Parameters<typeof felles.fellesSyncRunOutcome>) => felles.fellesSyncRunOutcome(...a);

describe("fellesPublishCommand", () => {

  test("quotes what a shell would split", () => {
    expect(fellesPublishCommand({ bin: "/b.ts", root: "/w w", relPath: "x/it's.md", allowIdent: false, dryRun: true })).toBe(
      "bun --no-env-file /b.ts --dry-run '/w w' 'x/it'\\''s.md'",
    );
  });
});

// The decision table's OUTCOMES (src/wiki/CLAUDE.md, felles remove): one row
// per cell. `row` is what the confirm row offers; a retry row never names the
// page, and only a page proven gone offers it.
describe("fellesRemoveView: one row per outcome cell", () => {
  const PAGE = "plans/case.mdx";
  const DATA = ["plans/case.yaml", "plans/runs.csv"];
  const cmd = { bin: "/n/publiser.ts", relPath: PAGE };
  type Want = { text: RegExp; ok: boolean; row: "hidden" | "confirm" | "retry" | "none"; has?: string[]; lacks?: string[] };
  const real = (over: Record<string, unknown>) => ({ exitCode: 0, removes: [PAGE, ...DATA], dataFiles: DATA, retryDataFiles: false, ...over });
  const retry = (over: Record<string, unknown>) => ({ exitCode: 0, removes: DATA, dataFiles: DATA, dataFilesOnly: true, retryDataFiles: false, ...over });
  const ROWS: [string, "remove" | "remove-data", boolean, number, Record<string, unknown> | null, Want][] = [
    // Dry runs never ask the bucket.
    ["D1 dry run exit 0: the confirm row lists every object", "remove", true, 200, { exitCode: 0, removes: [PAGE, ...DATA], keptShared: [], keptRefused: [] }, { text: /does not check/, ok: true, row: "confirm", has: DATA }],
    // The answer's kept lists reach the confirm row (the view passes both on).
    ["D6 dry run exit 0: the confirm row names the kept data files", "remove", true, 200, { exitCode: 0, removes: [PAGE, ...DATA], keptShared: ["shared/s.csv"], keptRefused: ["plans/a[1].csv"] }, { text: /does not check/, ok: true, row: "confirm", has: ["another page reads it: <code>shared/s.csv</code>", "the script refuses its name: <code>plans/a[1].csv</code>"] }],
    ["D2 dry run exit 3", "remove", true, 200, { exitCode: 3 }, { text: /^Delete failed in a dry run/, ok: false, row: "hidden" }],
    ["D3 dry run exit 1", "remove", true, 200, { exitCode: 1 }, { text: /dry run deletes nothing/, ok: false, row: "hidden" }],
    ["D4 dry run exit 2", "remove", true, 200, { exitCode: 2 }, { text: /^Usage or environment error/, ok: false, row: "hidden" }],
    ["D5 dry run another code", "remove", true, 200, { exitCode: 9 }, { text: /exited with code 9/, ok: false, row: "hidden" }],
    // Page run deleted the page.
    ["P1 page deleted, no data files", "remove", false, 200, real({ pageRun: "deleted", dataFiles: [], removes: [PAGE] }), { text: /^Removed\. The pod drops the page/, ok: true, row: "hidden" }],
    ["P2 page deleted, data deleted", "remove", false, 200, real({ pageRun: "deleted", dataRun: "deleted", dataFilesExitCode: 0 }), { text: /^Removed the page and its data files/, ok: true, row: "hidden" }],
    ["P3 page deleted, data not-found only", "remove", false, 200, real({ pageRun: "deleted", dataRun: "missing", dataFilesExitCode: 3 }), { text: /^Removed the page\. Its data files are gone from the bucket too/, ok: true, row: "hidden" }],
    ["P4 page deleted, data exit 3 other", "remove", false, 200, real({ pageRun: "deleted", dataRun: "failed", dataFilesExitCode: 3, retryDataFiles: true }), { text: /^Removed the page\. At least one data-file delete failed with an error muninn does not read/, ok: false, row: "retry", has: DATA, lacks: [PAGE] }],
    ["P5 page deleted, data other code", "remove", false, 200, real({ pageRun: "deleted", dataRun: "error", dataFilesExitCode: 2 }), { text: /^Removed the page\. The data-file delete exited with code 2/, ok: false, row: "none", has: [`--fjern -- ${DATA.join(" ")}`], lacks: [PAGE] }],
    ["P6 page deleted, data timeout", "remove", false, 200, real({ pageRun: "deleted", dataRun: "timeout", dataFilesExitCode: null, retryDataFiles: true }), { text: /^Removed the page\. The data-file delete timed out/, ok: false, row: "retry", has: DATA, lacks: [PAGE] }],
    // Page run proved the page not in the bucket: no data run, since a page
    // published under another name (this one before a rename) may still show them.
    ["P7 page not found, no data files", "remove", false, 200, real({ exitCode: 3, pageRun: "missing", dataFiles: [], removes: [PAGE] }), { text: /^The page was not in the bucket .*Nothing was deleted/, ok: true, row: "hidden" }],
    ["P8 page not found, data files: kept, with their command", "remove", false, 200, real({ exitCode: 3, pageRun: "missing" }), { text: /^The page was not in the bucket .*Its data files were left in the bucket/, ok: true, row: "none", has: [`--fjern -- ${DATA.join(" ")}`, "no published page"], lacks: [PAGE] }],
    ["P9 an answer pairing a page not found with a failed data run offers no retry", "remove", false, 200, real({ exitCode: 3, pageRun: "missing", dataRun: "failed", dataFilesExitCode: 3, retryDataFiles: true }), { text: /left in the bucket/, ok: true, row: "none", lacks: [PAGE] }],
    // Page run left the page possibly published: no retry, ever, whatever the answer claims.
    ["P13 page exit 3 other (logged out)", "remove", false, 200, real({ exitCode: 3, pageRun: "failed", dataRun: "failed", retryDataFiles: true }), { text: /^The page delete failed .*may still be published/, ok: false, row: "none", has: [`--fjern -- ${PAGE} ${DATA.join(" ")}`] }],
    ["P14 page exit 1", "remove", false, 200, real({ exitCode: 1, pageRun: "error" }), { text: /refused the path or failed \(exit 1\)/, ok: false, row: "none", has: ["--fjern --"] }],
    ["P15 page exit 2", "remove", false, 200, real({ exitCode: 2, pageRun: "error" }), { text: /^Usage or environment error \(exit 2\)/, ok: false, row: "none" }],
    ["P16 page another code", "remove", false, 200, real({ exitCode: 9, pageRun: "error" }), { text: /exited with code 9\. The page may still be published/, ok: false, row: "none" }],
    ["P18 an answer that claims a retry without the page gone is not trusted", "remove", false, 504, { error: "The script did not return in time and was stopped.", pageRun: "timeout", dataRun: "timeout", retryDataFiles: true, dataFiles: DATA }, { text: /did not return in time/, ok: false, row: "hidden" }],
    ["P17 page run timed out (504)", "remove", false, 504, { error: "The script did not return in time and was stopped.", reason: "timeout", pageRun: "timeout", retryDataFiles: false, dataFiles: DATA }, { text: /did not return in time/, ok: false, row: "hidden" }],
    // Retry data files.
    ["T1 retry deleted all", "remove-data", false, 200, retry({ dataRun: "deleted", dataFilesExitCode: 0 }), { text: /^Removed the data files/, ok: true, row: "hidden" }],
    ["T2 retry not-found only", "remove-data", false, 200, retry({ exitCode: 3, dataRun: "missing", dataFilesExitCode: 3 }), { text: /^The data files are gone from the bucket/, ok: true, row: "hidden" }],
    ["T3 retry exit 3 other", "remove-data", false, 200, retry({ exitCode: 3, dataRun: "failed", dataFilesExitCode: 3, retryDataFiles: true }), { text: /^At least one data-file delete failed with an error muninn does not read/, ok: false, row: "retry", has: DATA, lacks: [PAGE, "others were deleted"] }],
    ["T4 retry other code", "remove-data", false, 200, retry({ exitCode: 2, dataRun: "error", dataFilesExitCode: 2 }), { text: /exited with code 2/, ok: false, row: "none", has: [`--fjern -- ${DATA.join(" ")}`], lacks: [PAGE] }],
    ["T5 retry timed out (504)", "remove-data", false, 504, { error: "The data-file delete did not return in time", reason: "timeout", dataFilesOnly: true, dataRun: "timeout", retryDataFiles: true, dataFiles: DATA }, { text: /did not return in time/, ok: false, row: "retry", lacks: [PAGE] }],
    ["T6 retry refused, page not proven gone (409)", "remove-data", false, 409, { error: "This instance has no recent record that the page is gone", reason: "page-not-gone" }, { text: /no recent record/, ok: false, row: "hidden" }],
    ["T7 a retry answer the route marks not retryable", "remove-data", false, 200, retry({ exitCode: 3, dataRun: "failed", retryDataFiles: false }), { text: /failed/, ok: false, row: "hidden" }],
    ["E1 no JSON", "remove", false, 500, null, { text: /^Request failed \(HTTP 500\)/, ok: false, row: "hidden" }],
  ];
  test.each(ROWS)("%s", (_name, action, dryRun, status, data, want) => {
    const view = felles.fellesRemoveView(action, dryRun, status, data as never, cmd);
    expect(view.text).toMatch(want.text);
    expect(view.ok).toBe(want.ok);
    expect(view.row.hidden ? "hidden" : (view.row as { button: string }).button).toBe(want.row);
    const html = view.row.hidden ? "" : (view.row as { html: string }).html;
    for (const s of want.has ?? []) expect(html).toContain(s);
    for (const s of want.lacks ?? []) expect(html).not.toContain(s);
  });
});

describe("the retry's request and the confirm row's paint", () => {
  test("Retry data files posts a real remove with dataFilesOnly, never a remove-data action", () => {
    const page = { wiki: "kode", relPath: "plans/case.mdx" };
    expect(felles.fellesRunBody(page, "remove-data", false, true)).toEqual({ ...page, dryRun: false, allowIdent: true, action: "remove", dataFilesOnly: true });
    expect(felles.fellesRunBody(page, "remove", false, true)).toEqual({ ...page, dryRun: false, allowIdent: true, action: "remove" });
    expect(felles.fellesRunBody(page, "publish", true, false)).toEqual({ ...page, dryRun: true, allowIdent: false, action: "publish" });
  });

  test("the terminal command can name the data files after the page", () => {
    expect(felles.fellesRemoveCommand({ bin: "/b.ts", relPath: "p/a.mdx", alsoRemove: ["p/x y.csv"] })).toBe("bun --no-env-file /b.ts --fjern -- p/a.mdx 'p/x y.csv'");
  });
});

test("the bucket prefix is shell-quoted", () => {
  expect(fellesPublishCommand({ bin: "/b.ts", root: "/w", relPath: "a.md", allowIdent: false, bucket: "x;rm -rf ~" })).toBe(
    "FELLES_WIKI_BUCKET='x;rm -rf ~' bun --no-env-file /b.ts /w a.md",
  );
});

test("a dash-led relPath is copied as a path", () => {
  expect(fellesPublishCommand({ bin: "/b.ts", root: "/w", relPath: "-x.md", allowIdent: false })).toBe(
    "bun --no-env-file /b.ts /w ./-x.md",
  );
});

test("output is escaped, and https addresses become links", () => {
  expect(fellesOutputHtml("<b> https://x.nav.no/wiki?wiki=a&relPath=b")).toBe(
    '&lt;b&gt; <a href="https://x.nav.no/wiki?wiki=a&amp;relPath=b" target="_blank" rel="noopener">https://x.nav.no/wiki?wiki=a&amp;relPath=b</a>',
  );
});

test("the button carries its page's relPath, escaped", () => {
  expect(fellesBtnHtml('a"b.md')).toContain('data-felles-relpath="a&quot;b.md"');
});

// Architecture review 2026-10, finding 80: "Missing locally" listed published
// pages with no way to remove them. Read off the namespace, so a missing export
// fails these tests alone.
describe("finding 80 — a page missing locally carries its remove command", () => {
  const removeCmd = (o: { bin: string; relPath: string; bucket?: string }) => felles.fellesRemoveCommand(o);
  const bin = "/n/muninn-nais/scripts/publiser-felles-wiki.ts";

  test("the command is --fjern -- <relPath>, NFC, quoted, with no --ja and no ./", () => {
    expect(removeCmd({ bin, relPath: "plans/gone.mdx" })).toBe(`bun --no-env-file ${bin} --fjern -- plans/gone.mdx`);
    const nfd = "plans/på.mdx".normalize("NFD");
    expect(removeCmd({ bin, relPath: nfd })).toBe(`bun --no-env-file ${bin} --fjern -- '${"plans/på.mdx".normalize("NFC")}'`);
    expect(removeCmd({ bin, relPath: "it's.md" })).toBe(`bun --no-env-file ${bin} --fjern -- 'it'\\''s.md'`);
    expect(removeCmd({ bin, relPath: "--x.md" })).toBe(`bun --no-env-file ${bin} --fjern -- --x.md`);
    expect(removeCmd({ bin: "/a b/p.ts", relPath: "x y.md" })).toBe("bun --no-env-file '/a b/p.ts' --fjern -- 'x y.md'");
    expect(removeCmd({ bin, relPath: "a.md" })).not.toContain("--ja");
  });

  const status: FellesSyncStatus = {
    bucket: "b",
    changed: 0,
    pages: [
      { relPath: "gone<x>.md", masked: false, state: "missing-locally", changedFiles: [], refusals: [], warnings: [] },
      { relPath: "[skjult sti: 1 funn]", masked: true, state: "missing-locally", changedFiles: [], refusals: [], warnings: [] },
    ],
    orphans: [],
    maybeOrphans: [],
  };
  const href = (rel: string) => "/wiki?relPath=" + rel;
  const cmdFor = (rel: string) => removeCmd({ bin, relPath: rel });
});

// Batch H fix round 1, P: a copied line run from a muninn checkout would load
// that checkout's `.env`, whose variables can override the bucket or the
// credentials the line means. The route spawns with `--no-env-file`; so do these.
test("both copyable command lines tell bun not to load a .env", () => {
  const pub = fellesPublishCommand({ bin: "/b.ts", root: "/w", relPath: "a.md", allowIdent: false, bucket: "b-1" });
  const rem = felles.fellesRemoveCommand({ bin: "/b.ts", relPath: "a.md", bucket: "b-1" });
  for (const line of [pub, rem]) expect(line.split(" ").slice(1, 3)).toEqual(["bun", "--no-env-file"]);
});
