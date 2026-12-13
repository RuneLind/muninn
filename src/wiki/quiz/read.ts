/**
 * Reading a quiz bank and the fag wiki pages its questions rest on, from disk
 * (plan muninn-fag-quiz, P1). Reads only: nothing here writes.
 *
 * A bank entry is read only when its name passes the pod's bucket mirror
 * (`validateMirrorRelPath(".quiz/" + name)`, so case, extension, dot, depth,
 * control characters, backslash and segment bytes follow the mirror's rule)
 * and it is a regular file of at most {@link QUIZ_BANK_FILE_MAX_BYTES} at the
 * top of the bank directory. Every other entry is a problem the lint makes an
 * error; the lint is meant to gate P3b's publish (no publish path runs it yet),
 * so the bank is refused there rather than the pod dropping its questions; only the mirror's own temp file is skipped silently. A missing bank directory reads as
 * `loading` only while the wiki has no pages (the mirror's first poll has not
 * landed); after that it is an empty bank, since the mirror prunes an emptied
 * `.quiz/`. A bank root that is a symlink is followed; a symlink inside it is not.
 *
 * A `rests_on` page must be in the published set (`concepts/`, `entities/`,
 * `analyses/`, a `.md` file directly in one of them, no `Lint …` page): the
 * pod copy holds those and nothing else. The publisher uploads every file under
 * its NFC name, so a `rests_on` path must be NFC and each segment is matched
 * case-exactly against the NFC form of the directory's entries.
 */
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { stripFrontmatter } from "../store.ts";
import { validateMirrorRelPath } from "../bucket-mirror.ts";
import { parseBank, type ParsedBankFile, type QuizBlockProblem } from "./bank.ts";

/** One bank file's bound: a bank is 30-odd questions over a few files. Below
 *  the mirror's 2 MiB object cap on purpose: a file between the two is
 *  mirrored, then reported here, never dropped unseen. */
export const QUIZ_BANK_FILE_MAX_BYTES = 1_000_000;

/** The mirror's in-flight download (`.<name>.bmtmp-<uuid>`, `atomicWrite` in
 *  bucket-mirror.ts), renamed into place when done: skipped without a problem.
 *  Anchored on the UUID, so a look-alike name is still a dot-file problem. */
const MIRROR_TEMP = /^\..+\.bmtmp-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type BankRead =
  | { state: "loading" }
  | { state: "error"; error: string }
  | ({ state: "ok"; files: string[] } & ParsedBankFile);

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
    const mirrored = validateMirrorRelPath(`.quiz/${name}`);
    try {
      const st = await lstat(full);
      if (st.isSymbolicLink()) problem(name, "a symlink is not read");
      else if (st.isDirectory()) problem(name, "a folder inside the bank is not read (the bank is one level deep)");
      else if (!st.isFile()) problem(name, "not a regular file");
      else if (!name.endsWith(".md")) problem(name, 'a bank file ends in lowercase ".md"');
      else if ("refused" in mirrored) problem(name, `the pod's bucket mirror refuses this name (${mirrored.refused})`);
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
  if (page !== page.normalize("NFC")) return `"${page}" is not in NFC (the publisher uploads every name in NFC)`;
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
    // Each segment case-exactly against the entries' NFC form, as the pod sees
    // the publisher's NFC uploads; APFS would also open `årsavregning.md`. The
    // path continues through the entry as named on disk.
    let full = root;
    for (const segment of page.split("/")) {
      const entry = (await readdir(full)).find((e) => e.normalize("NFC") === segment);
      if (entry === undefined) return null;
      full = path.join(full, entry);
    }
    const st = await lstat(full);
    if (!st.isFile()) return null;
    const [realRoot, realFile] = await Promise.all([realpath(root), realpath(full)]);
    if (!realFile.startsWith(realRoot + path.sep)) return null;
    return stripFrontmatter(await readFile(full, "utf8"));
  } catch {
    return null;
  }
}
