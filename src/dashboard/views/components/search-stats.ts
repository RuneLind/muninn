/** Search page — stats bar showing collection/document/chunk/embedding counts */

export function searchStatsStyles(): string {
  return `
    /* Stats Bar */
    .stats-bar {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 12px;
      padding: 16px 24px;
    }
    .stat-card {
      background: linear-gradient(135deg, var(--bg-surface) 0%, var(--bg-gradient-end) 100%);
      border: 1px solid var(--border-primary);
      border-radius: 10px;
      padding: 16px;
    }
    .stat-value { color: var(--text-primary); font-weight: 700; font-size: 24px; transition: font-size 0.2s; }
    .stat-value.text-value { font-size: 18px; }
    .stat-label { color: var(--text-dim); font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; margin-top: 4px; }
  `;
}

export function searchStatsHtml(): string {
  return `
  <div class="stats-bar" id="statsBar">
    <div class="stat-card"><div class="stat-value" id="statCollections">-</div><div class="stat-label" id="statCollectionsLabel">Collections</div></div>
    <div class="stat-card"><div class="stat-value" id="statDocuments">-</div><div class="stat-label">Documents</div></div>
    <div class="stat-card"><div class="stat-value" id="statChunks">-</div><div class="stat-label">Chunks</div></div>
    <div class="stat-card"><div class="stat-value" id="statEmbeddings">-</div><div class="stat-label">Embeddings</div></div>
  </div>`;
}

export function searchStatsScript(): string {
  return `
    let allCollections = null; // until the list has loaded

    function showStats(label, first, docs, chunks, embeddings) {
      const text = (n) => n === null ? '-' : n.toLocaleString();
      const colValue = document.getElementById('statCollections');
      document.getElementById('statCollectionsLabel').textContent = label;
      colValue.textContent = text(first);
      colValue.title = '';
      colValue.classList.remove('text-value');
      document.getElementById('statDocuments').textContent = text(docs);
      document.getElementById('statChunks').textContent = text(chunks);
      document.getElementById('statEmbeddings').textContent = text(embeddings);
    }

    /** The numbers of one collection, or of all: dashes until the list has loaded and for a collection it does not have, 0 for a number it leaves out. */
    function updateStats(selectedName) {
      const label = selectedName ? 'Collection' : 'Collections';
      const shown = allCollections && allCollections.filter(c => !selectedName || c.name === selectedName);
      if (!shown || (selectedName && shown.length === 0)) return showStats(label, null, null, null, null);
      const sum = (field) => shown.reduce((n, c) => n + (c[field] || 0), 0);
      showStats(label, shown.length, sum('document_count'), sum('chunk_count'), sum('embedding_count'));
      // One collection shows when it was updated in place of the count.
      if (selectedName && shown[0].updatedTime) {
        const d = new Date(shown[0].updatedTime);
        const colValue = document.getElementById('statCollections');
        document.getElementById('statCollectionsLabel').textContent = 'Updated';
        colValue.textContent = formatRelativeTime(d);
        colValue.title = d.toLocaleString();
        colValue.classList.add('text-value');
      }
    }

    function formatRelativeTime(date) {
      const now = new Date();
      const diffMs = now - date;
      const diffMin = Math.floor(diffMs / 60000);
      if (diffMin < 1) return 'just now';
      if (diffMin < 60) return diffMin + 'm ago';
      const diffHrs = Math.floor(diffMin / 60);
      if (diffHrs < 24) return diffHrs + 'h ago';
      const diffDays = Math.floor(diffHrs / 24);
      if (diffDays < 30) return diffDays + 'd ago';
      return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }

    async function loadCollections() {
      try {
        const res = await fetch('/api/search/collections');
        if (!res.ok) return;
        const data = await res.json();
        allCollections = data.collections || [];

        // The address may have put a collection in the dropdown already: it gets its label, and stays selected.
        const select = document.getElementById('filterCollection');
        allCollections.forEach(c => {
          const opt = [...select.options].find(o => o.value === c.name) || new Option('', c.name);
          opt.textContent = c.name + ' (' + (c.document_count || 0) + ' docs)';
          select.appendChild(opt);
        });
        updateStats(select.value);
      } catch (e) {
        console.error('Failed to load collections', e);
      }
    }

    document.getElementById('filterCollection').addEventListener('change', (e) => updateStats(e.target.value));
  `;
}
