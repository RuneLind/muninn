/** What the two search pages share: the switch between them, and on `/search` the line that says what stands on slides. */
import { oneLine } from "../../../summaries/slide-words.ts";

/**
 * The most characters of a question that go to the slides, by {@link oneLine}. An
 * address with 2,000 letters of three bytes is one the server refuses. The
 * search uses fewer than this, so it says so of every question that is cut here.
 */
export const LONGEST_QUESTION = 600;

export function searchSwitchStyles(): string {
  return `
    .search-switch { display: inline-flex; border: 1px solid var(--border-secondary); border-radius: 8px; background: var(--bg-panel); overflow: hidden; }
    .search-switch a { display: inline-flex; align-items: center; min-height: 40px; padding: 0 16px; font-size: 14px; color: var(--text-muted); text-decoration: none; }
    .search-switch a + a { border-left: 1px solid var(--border-secondary); }
    .search-switch a[aria-current] { background: var(--text-primary); color: var(--bg-panel); font-weight: 600; }
    .search-switch a:not([aria-current]):hover { background: var(--bg-hover); color: var(--text-primary); }
    .search-switch a:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  `;
}

export function searchSwitchHtml(here: "documents" | "slides"): string {
  const link = (page: typeof here, href: string, label: string) =>
    `<a href="${href}" ${page === here ? 'aria-current="page"' : 'id="otherSearch"'}>${label}</a>`;
  return `<nav class="search-switch" aria-label="Search in">${link("documents", "/search", "Documents")}${link("slides", "/search/slides", "Slides")}</nav>`;
}

export function slidesLineStyles(): string {
  return `
    .search-switch-row { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 16px; padding: 16px var(--phone-side, 24px) 0; }
    .search-switch-row + .error-banner { margin-top: 12px; }
    /* It has its place, beside the switch or under it, before there is anything to say. */
    .slides-line { flex: 1 1 260px; min-width: 0; height: 42px; font-size: 13px; }
    .slides-line a { display: flex; align-items: center; height: 100%; color: var(--accent-light); }
    .slides-line a[hidden] { display: none; }
  `;
}

export const slidesLineHtml = `<div class="slides-line" id="slidesLine"><a hidden></a></div>`;

/** Defines `slidesSearch(query)`, which the search calls and does not wait for. */
export function slidesLineScript(): string {
  return `
    let slidesAsked = 0; // an answer to an older question changes nothing
    ${oneLine.toString()}
    const slidesQuestion = (query) => '?' + new URLSearchParams({ q: oneLine(query, ${LONGEST_QUESTION}) });
    const slidesAddress = (query) => '/search/slides' + (query.trim() ? slidesQuestion(query) : '');

    async function slidesSearch(query) {
      const mine = ++slidesAsked;
      const link = document.getElementById('slidesLine').firstElementChild;
      link.hidden = true;
      document.getElementById('otherSearch').href = slidesAddress(query);
      if (!query) return;
      try {
        const res = await fetch('/api/slides/search' + slidesQuestion(query) + '&n=0');
        const found = res.ok ? await res.json() : null;
        if (mine !== slidesAsked || !found || !found.slides) return;
        link.href = slidesAddress(query);
        link.textContent = found.slides.toLocaleString('en') + (found.slides === 1 ? ' slide in ' : ' slides in ') +
          found.videos.toLocaleString('en') + (found.videos === 1 ? ' video ' : ' videos ') + (found.slides === 1 ? 'says' : 'say') + (found.cut ? ' the beginning of this too' : ' this too');
        link.hidden = false;
      } catch { /* the documents' results stand without it */ }
    }

    document.getElementById('searchInput').addEventListener('input', (e) => {
      document.getElementById('otherSearch').href = slidesAddress(e.target.value);
    });
  `;
}
