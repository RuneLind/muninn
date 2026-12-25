export function escHtml(s: string | null | undefined): string {
  if (!s) return "";
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The text inside a `<textarea>` tag pair: the HTML parser drops a newline right after the
 *  start tag, so a text that starts with one is written with one more. */
export function escTextarea(s: string | null | undefined): string { return (/^[\r\n]/.test(s ?? "") ? "\n" : "") + escHtml(s); }

export function escAttr(s: string | null | undefined): string { return escHtml(s); }

/** JSON.stringify safe to embed in an inline `<script>`: escapes `<` so a value
 *  containing `</script>` (e.g. a reflected `?bot=` query) can't break out. */
export function escJsonScript(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c");
}
