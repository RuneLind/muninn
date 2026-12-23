/** What a `/search` row says about its document. Inlined into the page with `toString()`, so each function stands alone. */

export interface SearchRow {
  title?: string | null;
  modifiedTime?: string | null;
  metadata?: Record<string, unknown> | null;
}

/** The document's own title; huginn's `title` is its file name, used without the extension when there is no other. */
export function searchRowTitle(r: SearchRow): string {
  const own = r.metadata && typeof r.metadata.title === "string" ? r.metadata.title.trim() : "";
  return own || String(r.title || "").replace(/\.(mdx?|html?|txt)$/i, "") || "Untitled";
}

/** Date and author, those the document has. Without a date of its own (wiki pages, Jira, Confluence, Notion): when it was updated. */
export function searchRowFacts(r: SearchRow): string[] {
  const m = r.metadata || {};
  const updated = /^\d{4}-\d\d-\d\d/.exec(r.modifiedTime || "");
  const date = typeof m.date === "string" && m.date.trim() ? m.date : updated && "updated " + updated[0];
  return [date, m.author].filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim());
}
