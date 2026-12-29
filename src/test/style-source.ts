/** The text of the source files that hold styles, for the tests that read them. */
import { join } from "node:path";
import { Glob } from "bun";

const ROOT = join(import.meta.dir, "../..");

/** A file's code without its comments; the lines keep their numbers. */
export function withoutComments(source: string): string {
  return source
    // Not the `/*` of a path pattern such as "**/*" or "/api/*".
    .replace(/(?<!\*)\/\*(?!["'`])[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ""))
    .replace(/(^|\s)\/\/[^\n]*/g, "$1");
}

/** Path below the repo → code without comments, for every file that is no test. */
export async function styleSources(...folders: string[]): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const folder of folders) for await (const file of new Glob("**/*.ts").scan(join(ROOT, folder))) {
    if (!file.endsWith(".test.ts")) files.set(`${folder}/${file}`, withoutComments(await Bun.file(join(ROOT, folder, file)).text()));
  }
  return files;
}

/** What stands from `from` up to one of `ends` outside brackets and quotes, or to the end of the bracket it stands in. */
function upTo(code: string, from: number, ends: string): string {
  let depth = 0, quote = "", i = from;
  for (; i < code.length; i++) {
    const c = code[i]!;
    if (c === "\\") i++;
    else if (quote) quote = c === quote ? "" : quote;
    else if (!depth && ends.includes(c)) break;
    else if (/["'`]/.test(c)) quote = c;
    else if (/[([{]/.test(c)) depth++;
    else if (/[)\]}]/.test(c) && --depth < 0) break;
  }
  return code.slice(from, i);
}

const strings = (code: string) => [...code.matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((m) => m[2]!);

export type Setting = { rule: string; value: string };

/** What code puts into a value: nobody knows it here. */
const HOLE = /\$\{[^}]*\}/g;
export const UNKNOWN = "…";

/**
 * Each value a file gives a property, in a rule, a `style`, an attribute or from
 * a script: the rule's selector (or «style»), and the value with «…» where code
 * puts something in. Of a choice (`a ? "12px" : "9px"`) each text is a value.
 * Several properties have a `|` between them.
 */
export function settings(code: string, property: string): Setting[] {
  const inScript = property.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
  const places = code.matchAll(new RegExp(`(?<![\\w-])(?:(${property})|${inScript})(?:(\\\\?["'\`])\\]?\\s*[:=,]|\\s*[:=])(?!=)\\s*`, "gi"));
  return [...places].flatMap((m) => {
    const at = m.index + m[0].length, before = code.slice(Math.max(0, m.index - 4000), m.index), open = before.lastIndexOf("{");
    const css = m[1] && !m[2] && /:\s*$/.test(m[0]) && !/^["'`](?!\s*\+)/.test(code.slice(at));
    if (!css) {
      const attribute = m[1] && /=$/.test(m[0]) && /^\\?["'`]([^"'`\\]*)/.exec(code.slice(at, at + 200));
      return (attribute ? [attribute[1]!] : strings(upTo(code, at, ";,"))).map((value) => ({ rule: "style", value: value.replace(HOLE, UNKNOWN) }));
    }
    const written = upTo(code, at, ";\"'`\\").trim(), inline = /style\s*=\s*\\?["'][^"'{}<>]*$/.test(before) || before.lastIndexOf("}") > open;
    const rule = inline ? "style" : before.slice(0, open).split(/[{};`]/).at(-1)!.trim().replace(/\s+/g, " ");
    // `font-size:' + (a ? "12px" : "9px")` goes on after the quote.
    const chosen = strings(written ? (written.match(HOLE) ?? []).join() : upTo(code, at + 1, ";,").split("+")[1] ?? "");
    return [written.replace(HOLE, UNKNOWN), ...chosen].filter(Boolean).map((value) => ({ rule, value }));
  });
}

/** Each `--name` and what it is set to, in all of the files. */
export function variables(codes: Iterable<string>): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const code of codes) for (const [, name, value] of code.matchAll(/(--[\w-]+)(?:["'`]?\s*:|["'`]\s*,)\s*["'`]?([^;"'`}]+)/g)) {
    found.set(name!, [...(found.get(name!) ?? []), value!.trim()]);
  }
  return found;
}

/** A value with each `var(--name)` in it replaced: one value for each way the name is set, and for what stands after the comma. */
export function resolved(value: string, names: Map<string, string[]>, deep = 0): string[] {
  const m = /var\(\s*(--[\w-]+)\s*(?:,([^()]*(?:\([^()]*\)[^()]*)*))?\)/.exec(value);
  if (!m || deep > 4) return [value];
  return [...names.get(m[1]!) ?? [], ...(m[2] ? [m[2]] : [])].flatMap((x) => resolved(value.replace(m[0], () => x.trim()), names, deep + 1));
}

/** The wiki reader has its own small text and its own labels. */
export const isWikiFile = (path: string): boolean => /\/wiki-[^/]*(\/|\.ts$)/.test(path);
