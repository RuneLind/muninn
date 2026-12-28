/** Every top-level function and variable of a page script, doing nothing: what the rest of the page's
 *  script calls is there, also on a page without that part. */
export function emptyNames(script: string, except: readonly string[] = []): string {
  return [...script.matchAll(/^  (?:async )?(function|var) (\w+)/gm)]
    .filter(([, , name]) => !except.includes(name!))
    .map(([, kind, name]) => (kind === "var" ? `var ${name};` : `function ${name}() {}`))
    .join("\n");
}
