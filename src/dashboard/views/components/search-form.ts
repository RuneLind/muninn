/** Search page — search input, filters, and search execution logic */

export function searchFormStyles(): string {
  return `
    /* Search Area */
    .search-area {
      padding: 8px var(--phone-side, 24px) 16px;
    }
    .search-input-row {
      display: flex;
      gap: 12px;
      align-items: stretch;
    }
    .search-input {
      flex: 1;
      min-width: 0;
      background: var(--bg-surface);
      border: 1px solid var(--border-secondary);
      color: var(--text-secondary);
      padding: 10px 16px;
      border-radius: 8px;
      font-size: var(--phone-field, 15px);
      outline: none;
      transition: border-color 0.2s;
    }
    .search-input:focus { border-color: var(--accent); }
    .search-input::placeholder { color: var(--text-faint); }
    .search-btn {
      background: var(--accent);
      color: var(--on-accent-primary);
      border: none;
      padding: 10px 24px;
      border-radius: 8px;
      cursor: pointer;
      font-size: 14px;
      font-weight: 500;
      transition: background 0.2s;
      white-space: nowrap;
    }
    .search-btn:hover { background: var(--accent-hover); }
    .search-btn:disabled { opacity: 0.5; cursor: default; }

    /* Filters */
    .filters {
      padding: 8px var(--phone-side, 24px) 0;
      display: flex;
      gap: 12px;
      align-items: center;
      flex-wrap: wrap;
    }
    .filter-group {
      display: flex;
      align-items: center;
      gap: 6px;
      max-width: 100%;
    }
    .filter-label {
      white-space: nowrap;
      color: var(--text-dim);
      font-size: 12px;
    }
    .filters select {
      min-width: 0;
      background: var(--bg-surface);
      border: 1px solid var(--border-secondary);
      color: var(--text-secondary);
      padding: 5px 10px;
      border-radius: 6px;
      font-size: 13px;
    }
    .filters select:focus { outline: none; border-color: var(--accent); }

    .search-timing {
      margin-left: auto;
      color: var(--text-faint);
      font-size: 12px;
    }
    /* A line of its own: beside the fields a slow search's longer number would push the results down. */
    @media (max-width: 500px) { .search-timing { flex: 0 0 100%; text-align: right; } }
  `;
}

export function searchFormHtml(): string {
  // autocomplete="off": else Back puts an unsent draft over the address's search, and so does a reload in a browser that
  // keeps form values. Back still brings one when the browser kept the whole page (its back-forward cache).
  return `
  <div class="search-area">
    <div class="search-input-row">
      <input type="text" autocomplete="off" class="search-input" id="searchInput" placeholder="Search knowledge base... (vector similarity)" autofocus>
      <button class="search-btn" id="searchBtn" onclick="doSearch()">Search</button>
    </div>
  </div>

  <div class="filters">
    <div class="filter-group">
      <span class="filter-label">Collection:</span>
      <select id="filterCollection" autocomplete="off">
        <option value="">All collections</option>
      </select>
    </div>
    <div class="filter-group">
      <span class="filter-label">Results:</span>
      <select id="filterLimit" autocomplete="off">
        <option value="10" selected>10</option>
        <option value="25">25</option>
        <option value="50">50</option>
      </select>
    </div>
    <span class="search-timing" id="searchTiming"></span>
  </div>`;
}

/** `slides`: whether this machine has slides, which a search finds without huginn. */
export function searchFormScript({ slides }: { slides: boolean }): string {
  return `
    let blocked = false; // until the health check answers, a search is tried
    let answered = false; // huginn has answered a search: what the health check says is older

    async function checkApiHealth() {
      try {
        const res = await fetch('/api/search/health');
        if (!res.ok) throw new Error('not ok');
      } catch {
        if (answered) return;
        blocked = ${!slides};
        document.getElementById('errorBanner').classList.add('visible');
        showButton();
      }
    }

    // The search lives in the address bar, so it survives a reload, a bookmark and Back.
    // The form is a draft of the next one.
    function addressSearch() {
      const params = new URLSearchParams(location.search);
      const limit = params.get('limit') || '';
      return {
        query: (params.get('q') || '').replace(/[\\r\\n]+/g, ' ').trim(), // a text field holds no line break
        collection: params.get('collection') || '',
        limit: ['25', '50'].includes(limit) ? limit : '10',
      };
    }

    function formSearch() {
      return {
        query: document.getElementById('searchInput').value.trim(),
        collection: document.getElementById('filterCollection').value,
        limit: document.getElementById('filterLimit').value,
      };
    }

    // One text per search, however an address happens to spell it.
    function searchAddress(s) {
      const params = new URLSearchParams({ q: s.query });
      if (s.collection) params.set('collection', s.collection);
      if (s.limit !== '10') params.set('limit', s.limit);
      return '?' + params;
    }

    let running = null; // the newest search's AbortController; an older search changes nothing on the page

    function showButton() {
      const btn = document.getElementById('searchBtn');
      btn.disabled = blocked || running !== null;
      btn.textContent = running ? 'Searching...' : 'Search';
    }

    function startRun(next) {
      if (running) running.abort();
      running = next;
      showButton();
    }

    // A value the list does not offer gets an option, so the search is the one the address names.
    function selectValue(select, value) {
      if (![...select.options].some(o => o.value === value)) select.add(new Option(value, value));
      select.value = value;
    }

    const emptyResultsHtml = document.getElementById('results').innerHTML;

    let shownAddress = searchAddress(addressSearch());

    function searchFromAddress() {
      const wanted = addressSearch();
      shownAddress = searchAddress(wanted);
      document.getElementById('searchInput').value = wanted.query;
      selectValue(document.getElementById('filterCollection'), wanted.collection);
      document.getElementById('filterLimit').value = wanted.limit;
      updateStats(wanted.collection);
      if (wanted.query) return runSearch(wanted);
      slidesSearch('');
      startRun(null);
      document.getElementById('results').innerHTML = emptyResultsHtml;
      document.getElementById('resultCount').textContent = '';
      document.getElementById('searchTiming').textContent = '';
    }

    // A # link fires popstate too, with the search unchanged.
    window.addEventListener('popstate', () => {
      if (searchAddress(addressSearch()) === shownAddress) return;
      closeDocPanel(); // it belongs to the search the reader leaves
      searchFromAddress();
    });

    function doSearch() {
      const wanted = formSearch();
      if (!wanted.query || blocked) return;
      const address = searchAddress(wanted);
      if (address !== searchAddress(addressSearch())) history.pushState(null, '', address);
      shownAddress = address;
      closeDocPanel(); // it would hide the results
      return runSearch(wanted);
    }

    async function runSearch({ query, collection, limit }) {
      const run = new AbortController();
      startRun(run);
      slidesSearch(query);

      const resultsEl = document.getElementById('results');
      const countEl = document.getElementById('resultCount');
      const timingEl = document.getElementById('searchTiming');

      resultsEl.innerHTML = '<div class="loading"><span class="spinner"></span>Searching knowledge base...</div>';
      countEl.textContent = '';
      timingEl.textContent = '';

      const startTime = performance.now();

      try {
        const params = new URLSearchParams({ q: query, limit });
        if (collection) params.append('collection', collection);

        const res = await fetch('/api/search/search?' + params, { signal: run.signal });
        const data = await res.json();
        if (run !== running) return;

        if (!res.ok) {
          throw new Error(data.error || 'Search failed');
        }
        if (${slides}) {
          answered = true;
          document.getElementById('errorBanner').classList.remove('visible');
          if (!allCollections) loadCollections();
        }

        searchResults = data.results || [];

        const elapsed = Math.round(performance.now() - startTime);
        timingEl.textContent = elapsed + 'ms';

        if (searchResults.length === 0) {
          countEl.textContent = '';
          resultsEl.innerHTML = '<div class="empty">No results found for "' + esc(query) + '"<div class="empty-hint">Try different keywords or a different collection</div></div>';
          return;
        }

        countEl.textContent = searchResults.length + ' result' + (searchResults.length !== 1 ? 's' : '');
        // Without reranking, huginn ranks a row only inside its own collection, and drops none that do not fit.
        if (!collection && data.reranked === false) {
          countEl.textContent += ', roughly sorted. Some may not hold your words. Choose a collection for a better answer.';
        }
        // When huginn searched again in other words, it does not say whether those rows were reranked.
        const scored = data.reranked !== false && !(data.corrective && data.corrective.rescueFired);
        renderResults(searchResults, query, scored);
      } catch (err) {
        if (run !== running) return;
        resultsEl.innerHTML = '<div class="empty">Search failed: ' + esc(err.message) + '</div>';
        countEl.textContent = '';
      } finally {
        if (run === running) startRun(null);
      }
    }

    // Enter key triggers search
    document.getElementById('searchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doSearch();
    });
  `;
}
