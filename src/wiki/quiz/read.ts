/**
 * Reading a quiz bank and the fag wiki pages its questions rest on, from disk
 * (plan muninn-fag-quiz, P1). Reads only: nothing here writes.
 *
 * The bank is read with the read-only wiki's rules: `.md` files only, at the
 * top of the bank directory, regular files only (a symlink is skipped, so no
 * path leaves the directory), dot files skipped, each under a size bound. A
 * bank directory that does not exist yet reads as `loading`, as an empty
 * mirror root does: a new pod fills it on the mirror's first poll.
 *
 * A `rests_on` page must be in the published set (`concepts/`, `entities/`,
 * `analyses/`, a `.md` file directly in one of them, no `Lint …` page): the
 * pod copy holds those and nothing else.
 */
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { rootForms } from "../readonly.ts";
import { stripFrontmatter } from "../store.ts";
import { parseBank, type ParsedBankFile } from "./bank.ts";

/** One bank file's bound: a bank is 30-odd questions over a few files. */
export const QUIZ_BANK_FILE_MAX_BYTES = 1_000_000;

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

/** The bank at `dir`, parsed. Never throws. */
export async function readQuizBank(dir: string): Promise<BankRead> {
  let names: string[];
  try {
    const st = await lstat(dir);
    if (!st.isDirectory()) return { state: "error", error: "the bank path is not a directory" };
    names = await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { state: "loading" };
    return { state: "error", error: "the bank directory cannot be read" };
  }
  const files: { file: string; text: string }[] = [];
  for (const name of names.sort()) {
    if (name.startsWith(".") || !name.toLowerCase().endsWith(".md")) continue;
    const full = path.join(dir, name);
    try {
      const st = await lstat(full);
      if (!st.isFile() || st.size > QUIZ_BANK_FILE_MAX_BYTES) continue;
      files.push({ file: name, text: await readFile(full, "utf8") });
    } catch {
      continue;
    }
  }
  return { state: "ok", files: files.map((f) => f.file), ...parseBank(files) };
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
