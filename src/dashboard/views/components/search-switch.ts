/** What the two search pages share: the switch between them, and on `/search` the line that says what stands on slides. */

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
    .search-switch-row { padding: 16px 24px 0; }
    .slides-line { padding: 12px 24px 0; font-size: 13px; }
    .slides-line a { display: inline-flex; align-items: center; min-height: 40px; color: var(--accent-light); }
  `;
}

export const slidesLineHtml = `<div class="slides-line" id="slidesLine" hidden><a></a></div>`;

/** Defines `slidesSearch(query)`, which the search calls and does not wait for. */
export function slidesLineScript(): string {
  return `
    let slidesAsked = 0; // an answer to an older question changes nothing

    function slidesAddress(query) {
      return '/search/slides' + (query ? '?' + new URLSearchParams({ q: query }) : '');
    }

    async function slidesSearch(query) {
      const mine = ++slidesAsked;
      const line = document.getElementById('slidesLine');
      line.hidden = true;
      document.getElementById('otherSearch').href = slidesAddress(query);
      if (!query) return;
      try {
        const res = await fetch('/api/slides/search?' + new URLSearchParams({ q: query, n: '1' }));
        const found = res.ok ? await res.json() : null;
        if (mine !== slidesAsked || !found || !found.slides) return;
        const link = line.firstElementChild;
        link.href = slidesAddress(query);
        link.textContent = found.slides.toLocaleString('en') + (found.slides === 1 ? ' slide in ' : ' slides in ') +
          found.videos.toLocaleString('en') + (found.videos === 1 ? ' video ' : ' videos ') + (found.slides === 1 ? 'says' : 'say') + ' this too';
        line.hidden = false;
      } catch { /* the documents' results stand without it */ }
    }

    document.getElementById('searchInput').addEventListener('input', (e) => {
      document.getElementById('otherSearch').href = slidesAddress(e.target.value.trim());
    });
  `;
}
