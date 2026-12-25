import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { unsafeTextareas } from "./textarea-scan.ts";

/**
 * An HTML parser drops one newline right after `<textarea …>`, so a template that
 * writes a text there goes through `escTextarea` (`src/utils/escape-html.ts`),
 * which writes one more. The scan is `textarea-scan.ts`.
 */

const ROOT = path.join(import.meta.dir, "..", "..");

/** [case, source, refused]. */
const CASES: [string, string, boolean][] = [
  ["the helper", "x = `<textarea id=\"${esc(id)}\">${escTextarea(v)}</textarea>`;", false],
  ["bare-escaped", "x = `<textarea id=\"a\">${esc(v)}</textarea>`;", true],
  ["unescaped", "x = `<textarea>${v}</textarea>`;", true],
  ["the helper on a part of the text only", "x = `<textarea>${escTextarea(a)}${esc(b)}</textarea>`;", true],
  ["a text before the value", "x = `<textarea>Note: ${esc(v)}</textarea>`;", true],
  ["the helper inside another call", "x = `<textarea>${trim(escTextarea(v))}</textarea>`;", true],
  ["the helper in one branch only", "x = `<textarea>${v ? escTextarea(v) : esc(w)}</textarea>`;", true],
  ["strings joined over lines, the helper", `x =\n  '<textarea rows="3" ' +\n  'title="' + esc(t) + '">' + escTextarea(v) + "</textarea>";`, false],
  ["strings joined over lines, bare-escaped", `x =\n  '<textarea rows="3" ' +\n  'title="' + esc(t) + '">' + esc(v) + "</textarea>";`, true],
  ["`>` in an attribute", "x = `<textarea title=\"a > b\" ${v.busy ? \" disabled\" : \"\"}>${esc(v)}</textarea>`;", true],
  ["`>` in an attribute, the helper", "x = `<textarea title=\"a > b\">${escTextarea(v)}</textarea>`;", false],
  ["in a branch of another template", "x = `<p>${open ? `<textarea>${esc(v)}</textarea>` : \"\"}</p>`;", true],
  ["the second of two fields", "x = `<textarea>${escTextarea(a)}</textarea><textarea>${esc(b)}</textarea>`;", true],
  ["a page script in a template, the helper", "x = `h = '<textarea id=\"a\">' + escTextarea(t.a || '') + '</textarea>';`;", false],
  ["a page script in a template, bare-escaped", "x = `h = '<textarea id=\"a\">' + escapeHtml(t.a || '') + '</textarea>';`;", true],
  ["a page script, the helper on a part only", "x = `h = '<textarea>' + escTextarea(a) + esc(b) + '</textarea>';`;", true],
  ["a page script's own template, bare-escaped", "x = `h = \\`<textarea>\\${esc(a)}</textarea>\\`;`;", true],
  ["a page script's own template, the helper", "x = `h = \\`<textarea>\\${escTextarea(a)}</textarea>\\`;`;", false],
  ["written in two statements", "h = '<textarea>'; h += esc(v); h += '</textarea>';", true],
  ["a fixed text that starts with a newline", "x = `<textarea>\nHello</textarea>`;", true],
  ["empty", "x = `<textarea id=\"a\" placeholder=\"${esc(p)}\"></textarea>`;", false],
  ["a comment", "/** The text inside a `<textarea>` tag pair. */\n// <textarea>${esc(v)}</textarea>\nconst a = 1;", false],
  ["a made element", "const t = document.createElement('textarea'); t.value = v;", false],
];

describe("textarea scan", () => {
  for (const [name, source, want] of CASES)
    test(`${want ? "refuses" : "allows"}: ${name}`, () => {
      expect(unsafeTextareas("a.ts", source).length > 0).toBe(want);
    });
});

test("every template in src/ writes a textarea's text with escTextarea", () => {
  const out = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "src/*.ts"], { cwd: ROOT });
  expect(out.exitCode).toBe(0);
  const files = out.stdout.toString().split("\0").filter((f) => f && !f.endsWith(".test.ts") && existsSync(path.join(ROOT, f)));
  const sources = files.map((f) => [f, readFileSync(path.join(ROOT, f), "utf8")] as const);
  // The scan sees the fields: with none found, an empty list below would prove nothing.
  expect(sources.filter(([, s]) => s.includes("escTextarea(")).length).toBeGreaterThan(3);
  expect(sources.flatMap(([f, s]) => unsafeTextareas(f, s))).toEqual([]);
});
