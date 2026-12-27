/** Bot selector — pill-style filter in header area */
export function botSelectorStyles(): string {
  return `
    .bot-selector { display: flex; align-items: center; gap: 2px; }
    .bot-pill {
      flex: none; padding: 5px 10px; border: 1px solid transparent; border-radius: 999px; background: none; cursor: pointer;
      font-size: 12px; font-weight: 500; white-space: nowrap; user-select: none; color: var(--text-muted); transition: color 0.15s, background 0.15s;
    }
    .bot-pill:hover { color: var(--text-primary); background: var(--bg-hover); }
    .bot-pill.active { border-color: var(--border-secondary); background: var(--bg-surface); color: var(--text-primary); }
  `;
}

export function botSelectorHtml(): string {
  return `
    <div class="bot-selector" id="botSelector">
      <button class="bot-pill active" data-bot="">All Bots</button>
    </div>`;
}

export function botSelectorScript(): string {
  return `
    let selectedBot = '';

    (function initBotSelector() {
      try {
        selectedBot = localStorage.getItem('muninn-selected-bot') || '';
      } catch {}
      loadBotList();
    })();

    async function loadBotList() {
      try {
        const res = await fetch('/api/bots').then(r => r.json());
        const container = document.getElementById('botSelector');
        const bots = res.bots || [];
        container.innerHTML =
          '<button class="bot-pill' + (!selectedBot ? ' active' : '') + '" data-bot="">All Bots</button>' +
          bots.map(b =>
            '<button class="bot-pill' + (selectedBot === b ? ' active' : '') + '" data-bot="' + escapeAttr(b) + '">' + escapeHtml(b.charAt(0).toUpperCase() + b.slice(1)) + '</button>'
          ).join('');
      } catch {}
    }

    function selectBot(name) {
      selectedBot = name;
      try { localStorage.setItem('muninn-selected-bot', name); } catch {}
      document.querySelectorAll('.bot-pill').forEach(p => {
        p.classList.toggle('active', p.dataset.bot === name);
      });
      renderNow(); // it holds every bot's runs, so it need not wait for a read
      loadDashboard();
    }

    document.getElementById('botSelector').addEventListener('click', (e) => {
      const pill = e.target.closest('.bot-pill');
      if (pill) selectBot(pill.dataset.bot);
    });
  `;
}
