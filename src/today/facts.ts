import { shortCode } from "../observability/logged-error.ts";

/** What the log says of an error: only its kind, because its text can hold a page's name or a subject. */
export function kindOf(err: unknown): string {
  const { name, code } = (err ?? {}) as { name?: unknown; code?: unknown };
  return [name, code].map(shortCode).filter(Boolean).join(" ") || "error";
}

export const httpUrl = (url: string | null | undefined): string | null =>
  url && URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? new URL(url).href : null;
