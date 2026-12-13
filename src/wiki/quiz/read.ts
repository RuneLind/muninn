/**
 * Reading a quiz bank and the fag wiki pages its questions rest on, from disk
 * (plan muninn-fag-quiz, P1). Reads only: nothing here writes.
 *
 * The bank admits exactly what the pod's bucket mirror carries into `.quiz/`
 * (`validateMirrorRelPath`): a regular file, its name ending in lowercase
 * `.md`, not a dot file, at the top of the bank directory. Every other entry
 * is a problem the lint makes an error, so a publish refuses the bank rather
 * than the pod dropping its questions. A missing bank directory reads as
 * `loading` only while the wiki has no pages (the mirror's first poll has not
 * landed); after that it is an empty bank, since the mirror prunes an emptied
 * `.quiz/`. A bank root that is a symlink is followed; a symlink inside it is not.
 *
 * A `rests_on` page must be in the published set (`concepts/`, `entities/`,
 * `analyses/`, a `.md` file directly in one of them, no `Lint …` page): the
 * pod copy holds those and nothing else. It is found by its exact name, as the
 * pod's case-sensitive filesystem finds it, not through APFS's folding.
 */
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { rootForms } from "../readonly.ts";
import { stripFrontmatter } from "../store.ts";
import { parseBank, type ParsedBankFile, type QuizBlockProblem } from "./bank.ts";

/** One bank file's bound: a bank is 30-odd questions over a few files. Below
 *  the mirror's 2 MiB object cap on purpose: a file between the two is
 *  mirrored, then reported here, never dropped unseen. */
export const QUIZ_BANK_FILE_MAX_BYTES = 1_000_000;

/** The mirror's in-flight download (`.<name>.bmtmp-<uuid>`), renamed into place
 *  when done: skipped without a problem. */
const MIRROR_TEMP = /^\..+\.bmtmp-/;

export type BankRead =
  | { state: "loading" }
  | { state: "error"; error: string }
  | ({ state: "ok"; files: string[] } & ParsedBankFile);

/**
 * D4: a bank lives beside the wiki, never in it, or its unconfirmed keys and
 * distractors reach the page list, the index and every model reader. Why
 * `bankDir` may not be served, or null. Refused at or under any of `wikiRoots`,
 * except under a dot-folder directly below a root (the pod's
 * `<mirror>/.quiz`), which the index scan and search skip. Compared in every
 * spelling {@link rootForms} gives, so a symlinked path is the root it names.
 */
export function quizBankPlacementProblem(bankDir: string, wikiRoots: readonly string[]): string | null {
  const banks = rootForms(path.resolve(bankDir));
  for (const root of wikiRoots) {
    for (const r of rootForms(path.resolve(root))) {
      for (const b of banks) {
        const rel = path.relative(r, b);
        if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
        if (rel !== "" && rel.split(path.sep)[0]!.startsWith(".")) continue;
        return "the quiz bank is inside a wiki root: move it beside the wiki, or into a dot-folder directly below its root";
      }
    }
  }
  return null;
}

/** The bank at `dir`, parsed. Never throws. `wikiHasPages` decides a missing
 *  directory: absent or false, it is `loading`; true, an empty bank. */
export async function readQuizBank(dir: string, opts: { wikiHasPages?: () => Promise<boolean> } = {}): Promise<BankRead> {
  let names: string[];
  try {
    // The root itself may be a symlink (a scratch copy linked into place): it is
    // resolved and read there. D4's placement check already compares the
    // resolved form (`rootForms`). Entries inside stay lstat'ed below.
    dir = await realpath(dir);
    const st = await lstat(dir);
    if (!st.isDirectory()) return { state: "error", error: "the bank path is not a directory" };
    names = await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { state: "error", error: "the bank directory cannot be read" };
    const hasPages = opts.wikiHasPages ? await opts.wikiHasPages().catch(() => false) : false;
    return hasPages ? { state: "ok", files: [], questions: [], problems: [] } : { state: "loading" };
  }
  const files: { file: string; text: string }[] = [];
  const problems: QuizBlockProblem[] = [];
  const problem = (file: string, message: string) => problems.push({ file, line: 0, id: null, message });
  for (const name of names.sort()) {
    if (MIRROR_TEMP.test(name)) continue;
    if (name.startsWith(".")) {
      problem(name, "a dot file is not part of the bank");
      continue;
    }
    const full = path.join(dir, name);
    try {
      const st = await lstat(full);
      if (st.isSymbolicLink()) problem(name, "a symlink is not read");
      else if (st.isDirectory()) problem(name, "a folder inside the bank is not read (the bank is one level deep)");
      else if (!st.isFile()) problem(name, "not a regular file");
      else if (!name.endsWith(".md")) problem(name, 'a bank file ends in lowercase ".md"');
      else if (st.size > QUIZ_BANK_FILE_MAX_BYTES) problem(name, `the file is ${st.size} bytes, over the ${QUIZ_BANK_FILE_MAX_BYTES}-byte cap`);
      else files.push({ file: name, text: await readFile(full, "utf8") });
    } catch {
      problem(name, "the file cannot be read");
    }
  }
  const parsed = parseBank(files);
  return { state: "ok", files: files.map((f) => f.file), questions: parsed.questions, problems: [...problems, ...parsed.problems] };
}

/** The published folders a `rests_on` page may be in (D5). */
export const QUIZ_PUBLISHED_FOLDERS = ["concepts", "entities", "analyses"] as const;

/** Why `page` is not a published page, or null. `concepts/X.md` is; a nested
 *  path, another folder, `index.md`, a `Lint …` page or a non-`.md` is not. */
export function unpublishedPageReason(page: string): string | null {
  const parts = page.split("/");
  if (parts.length !== 2 || !(QUIZ_PUBLISHED_FOLDERS as readonly string[]).includes(parts[0]!)) {
    return `"${page}" is not directly in ${QUIZ_PUBLISHED_FOLDERS.join("/, ")}/`;
  }
  const name = parts[1]!;
  if (!name.endsWith(".md") || name === ".md" || name.startsWith(".")) return `"${page}" is not a .md page`;
  if (name.startsWith("Lint ")) return `"${page}" is a Lint report, which is not published`;
  return null;
}

/** A published page's body (frontmatter cut), or null when it is missing,
 *  not a regular file, or resolves outside `root`. `page` must already pass
 *  {@link unpublishedPageReason}. */
export async function readRestsOnPage(root: string, page: string): Promise<string | null> {
  if (unpublishedPageReason(page) !== null) return null;
  try {
    // Each segment by its exact name: APFS would open `årsavregning.md` or an
    // NFD spelling of `Årsavregning.md`; the pod's filesystem does not.
    let dir = root;
    for (const segment of page.split("/")) {
      if (!(await readdir(dir)).includes(segment)) return null;
      dir = path.join(dir, segment);
    }
    const full = path.join(root, page);
    const st = await lstat(full);
    if (!st.isFile()) return null;
    const [realRoot, realFile] = await Promise.all([realpath(root), realpath(full)]);
    if (!realFile.startsWith(realRoot + path.sep)) return null;
    return stripFrontmatter(await readFile(full, "utf8"));
  } catch {
    return null;
  }
}
