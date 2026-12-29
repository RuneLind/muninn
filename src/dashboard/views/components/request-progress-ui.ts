/** Live request progress panel — mini-waterfall showing tool timing + parallelism */

import { wholeOnPhone } from "../shared-styles.ts";

export function requestProgressStyles(): string {
  return `
    .request-progress {
      background: var(--bg-panel);
      border-bottom: 1px solid var(--border-primary);
      max-height: 0;
      overflow: hidden;
      transition: max-height 0.35s ease, padding 0.35s ease, opacity 0.3s ease;
      opacity: 0;
      padding: 0 var(--phone-side, 24px);
    }
    .request-progress.visible {
      max-height: 400px;
      overflow-y: auto;
      opacity: 1;
      padding: 0 var(--phone-side, 24px) 12px;
    }
    /* The script below keeps the reader's place. A browser that moves it too would look like the reader's own scroll. */
    .request-progress > * { overflow-anchor: none; }
    .request-progress.completed {
      border-left: 3px solid var(--status-success);
    }
    .rp-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 0 8px;
      /* Stays when the steps scroll, over the line that marks now. */
      position: sticky;
      top: 0;
      z-index: 2;
      background: var(--bg-panel);
    }
    .rp-header-left {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .rp-phase {
      font-size: 12px;
      font-weight: 500;
      color: var(--accent-light);
    }
    .rp-elapsed {
      font-size: 11px;
      color: var(--text-dim);
      font-variant-numeric: tabular-nums;
    }
    .rp-bot {
      font-size: 11px;
      color: var(--text-muted);
      background: color-mix(in srgb, var(--accent) 10%, transparent);
      padding: 1px 6px;
      border-radius: 4px;
    }
    .rp-user {
      font-size: 11px;
      color: var(--text-faint);
    }
    .rp-dismiss {
      background: none;
      border: none;
      color: var(--text-faint);
      cursor: pointer;
      font-size: 16px;
      padding: 2px 6px;
      border-radius: 4px;
      line-height: 1;
      transition: color 0.15s, background 0.15s;
    }
    .rp-dismiss:hover {
      color: var(--text-tertiary);
      background: rgba(255,255,255,0.06);
    }

    /* Mini-waterfall */
    .rp-waterfall {
      margin: 6px 0;
    }
    .rp-wf-row {
      display: grid;
      grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
      align-items: center;
      gap: 8px;
      min-height: 22px;
      margin-bottom: 2px;
    }
    /* A step's name and what it was asked, on two lines where one is too short, left of its bar: a step that runs has a bar to the right edge. */
    .rp-wf-what {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 0 8px;
      padding: 3px 0;
    }
    .rp-wf-label {
      flex: none;
      max-width: 100%;
      font-size: 11px;
      color: var(--text-soft);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .rp-wf-track {
      position: relative;
      margin-right: 60px; /* the time after a bar that ends here */
      height: 14px;
      background: rgba(255,255,255,0.02);
      border-radius: 3px;
    }
    .rp-wf-bar {
      position: absolute;
      top: 1px;
      height: 12px;
      border-radius: 2px;
      background: var(--status-tool);
      min-width: 3px;
      transition: left 0.12s linear, width 0.12s linear;
    }
    .rp-wf-bar.active {
      animation: rp-bar-pulse 1.5s ease-in-out infinite;
    }
    .rp-wf-bar.done {
      background: color-mix(in srgb, var(--status-tool) 50%, transparent);
    }
    @keyframes rp-bar-pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.6; }
    }
    .rp-wf-meta {
      position: absolute;
      top: 0;
      display: flex; /* else the time stands on the line of 16 px letters, 2 px too low */
      line-height: 14px;
      pointer-events: none;
    }
    .rp-wf-dur {
      font-size: 11px;
      color: var(--text-dim);
      font-variant-numeric: tabular-nums;
    }
    .rp-wf-input {
      font-size: 11px;
      color: var(--text-dim);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    ${wholeOnPhone(".rp-wf-label, .rp-wf-input")}

    /* Now marker */
    .rp-wf-now {
      position: absolute;
      top: 0;
      width: 1px;
      height: 100%;
      background: color-mix(in srgb, var(--accent) 40%, transparent);
      z-index: 1;
      transition: left 0.12s linear;
    }

    /* Summary */
    .rp-summary {
      display: flex;
      align-items: center;
      gap: 12px;
      font-size: 11px;
      color: var(--text-muted);
      margin-top: 6px;
    }
    .rp-summary-stat {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .rp-summary-val {
      color: var(--text-tertiary);
      font-variant-numeric: tabular-nums;
    }
    .rp-trace-link {
      color: var(--accent-light);
      text-decoration: none;
      font-size: 11px;
    }
    .rp-trace-link:hover {
      text-decoration: underline;
    }
    @media (max-width: 700px) {
      .rp-header { align-items: flex-start; }
      .rp-header-left, .rp-summary { flex-wrap: wrap; row-gap: 2px; }
      .rp-wf-row { grid-template-columns: minmax(0, 1fr); gap: 0; margin-bottom: 4px; }
      /* What a step was asked goes on in the line of its name: whole, and a line less than under it. */
      .rp-wf-what { display: block; font-size: 11px; }
      .rp-wf-input::before { content: " "; margin-left: 5px; }
    }
  `;
}

export function requestProgressHtml(): string {
  return `<div class="request-progress" id="requestProgress"></div>`;
}

export function requestProgressScript(): string {
  return `
    let rpAnimFrame = null;
    let rpLastProgress = null;
    let rpLastTickTime = 0;
    const RP_TICK_MS = 50;

    // A restarted server numbers its runs from 1 again.
    function runKey(run) { return run.requestId + '@' + run.startedAt; }

    // One at the end of the panel follows the run: the newest step stays in sight, also when the phone is turned or the
    // panel gets another height. One who has scrolled up keeps the step under the head, also while another run has the panel.
    const rpPanel = document.getElementById('requestProgress');
    const rpUp = new Map(); // a run → for one who has scrolled up in it: the step under the head, and how much of it is past
    // The run in the panel, and how it lay when it was last put right: where each step comes under the head, and how high it is.
    let rpRun = null, rpTop = 0, rpSteps = [[0, 1]], rpEnd = 0;
    function lookAtRpPlace(frameComes) {
      const top = rpPanel.scrollTop, end = rpPanel.scrollHeight - rpPanel.clientHeight;
      if (Math.abs(top - rpTop) >= 2) { // less is the browser's rounding, on a zoomed page
        // Where there is no more room the browser moves the place up to the end, which the rounded sum misses by up to 2 px. The rest is the reader's doing.
        if (top > rpTop || end - top >= 3) {
          // The reader scrolled what they saw, not the heights that came in the same frame.
          const step = Math.max(0, rpSteps.findLastIndex(([at]) => at <= top)), [at, high] = rpSteps[step];
          if (top > rpTop && Math.min(end, rpEnd) - top < 8) rpUp.delete(rpRun);
          else rpUp.set(rpRun, [step, (top - at) / high]);
        }
        rpTop = top;
      }
      // Who sees the newest step as the next frame comes follows, also when a turn brought them there.
      if (frameComes && end - top < 8) rpUp.delete(rpRun);
    }
    function keepRpPlace() {
      const zero = rpPanel.offsetTop + (rpPanel.firstElementChild?.offsetHeight ?? 0);
      rpSteps = [[0, 1], ...[...rpPanel.querySelectorAll('.rp-wf-row')].map((row) => [row.offsetTop - zero, row.offsetHeight])];
      rpEnd = rpPanel.scrollHeight - rpPanel.clientHeight;
      const [step, past] = rpUp.get(rpRun) ?? [], [at, high] = rpSteps[step] ?? [rpEnd, 0];
      const to = Math.min(rpEnd, at + (past ?? 0) * high);
      const there = Math.abs(to - rpPanel.scrollTop) < 2;
      if (!there) rpPanel.scrollTop = to; // the same place again would end a finger's roll
      rpTop = there && past !== undefined ? to : rpPanel.scrollTop; // further up a finger may be 1 px on its way
    }
    const rpSizes = new ResizeObserver(() => { lookAtRpPlace(); keepRpPlace(); });
    rpPanel?.addEventListener('scroll', () => lookAtRpPlace(), { passive: true });

    function updateRequestProgress(progress) {
      // Global flag: suppress waterfall panel for bots with showWaterfall=false
      // Set by chat page's selectBot() — checked here to avoid IIFE scope issues
      if (window._suppressWaterfall) {
        if (typeof updateAgentStatusFromProgress === 'function') {
          updateAgentStatusFromProgress(progress);
        }
        return;
      }

      const panel = document.getElementById('requestProgress');
      if (!panel) return;

      if (!progress) {
        panel.classList.remove('visible', 'completed');
        stopRpAnim();
        rpLastProgress = null;
        if (typeof updateAgentStatusFromProgress === 'function') {
          updateAgentStatusFromProgress(null);
        }
        return;
      }

      if (panel.classList.contains('visible')) lookAtRpPlace(true);
      else rpUp.clear(); // a panel that opens shows the newest step
      rpRun = runKey(progress);

      rpLastProgress = progress;
      panel.classList.add('visible');
      panel.classList.toggle('completed', !!progress.completed);

      // Full structural render on SSE events (new tools, phase changes, completion)
      renderRpPanel(progress);
      keepRpPlace();
      rpSizes.disconnect();
      for (const part of [panel, ...panel.children]) rpSizes.observe(part);

      if (!progress.completed) {
        startRpAnim();
      } else {
        stopRpAnim();
      }

      if (typeof updateAgentStatusFromProgress === 'function') {
        updateAgentStatusFromProgress(progress);
      }
    }

    // Full innerHTML render — called on SSE events (structural changes)
    function renderRpPanel(progress) {
      const panel = document.getElementById('requestProgress');
      if (!panel) return;

      const now = Date.now();
      const elapsed = progress.completed && progress.completedAt
        ? fmtMs(progress.completedAt - progress.startedAt)
        : fmtMs(now - progress.startedAt);

      let phaseLabel = (typeof phaseLabels !== 'undefined' && phaseLabels[progress.phase]) || progress.phase;
      if (progress.phase === 'calling_claude' && progress.connectorLabel) {
        let connLabel = progress.connectorLabel;
        if (progress.model) connLabel += ' (' + progress.model + ')';
        phaseLabel = 'Calling ' + connLabel;
      }
      const toolCount = progress.toolCount ?? progress.tools.length;
      const userHtml = progress.username ? '<span class="rp-user">@' + escapeHtml(progress.username) + '</span>' : '';

      const reqStart = progress.startedAt;
      const reqEnd = progress.completed && progress.completedAt ? progress.completedAt : now;
      const totalDuration = Math.max(reqEnd - reqStart, 1);

      // Waterfall rows with data attributes for in-place tick updates
      let waterfallHtml = '';
      if (progress.tools.length > 0) {
        waterfallHtml = '<div class="rp-waterfall" id="rpWaterfall">';
        for (let i = 0; i < progress.tools.length; i++) {
          const t = progress.tools[i];
          const isActive = !t.endedAt;
          const toolStart = t.startedAt - reqStart;
          const toolEnd = t.endedAt ? (t.endedAt - reqStart) : (now - reqStart);
          const leftPct = (toolStart / totalDuration) * 100;
          const widthPct = Math.max((toolEnd - toolStart) / totalDuration * 100, 0.5);
          const barClass = isActive ? 'rp-wf-bar active' : 'rp-wf-bar done';
          const dur = t.durationMs != null ? fmtMs(t.durationMs) : (isActive ? fmtMs(now - t.startedAt) : '');

          const inputText = toolInputLabel(t.input);
          const rightEdgePct = leftPct + widthPct;
          const metaStyle = 'left:calc(' + rightEdgePct.toFixed(1) + '% + 4px)';
          waterfallHtml +=
            '<div class="rp-wf-row" data-rp-tool="' + i + '">' +
              '<div class="rp-wf-what">' +
                '<span class="rp-wf-label" title="' + escapeHtml(t.displayName) + '">' + escapeHtml(t.displayName) + '</span>' +
                (inputText ? '<span class="rp-wf-input" title="' + escapeHtml(inputText) + '">' + escapeHtml(inputText) + '</span>' : '') +
              '</div>' +
              '<div class="rp-wf-track">' +
                '<div class="' + barClass + '" data-rp-bar style="left:' + leftPct.toFixed(1) + '%;width:' + widthPct.toFixed(1) + '%"></div>' +
                (!progress.completed ? '<div class="rp-wf-now" data-rp-now style="left:' + (((now - reqStart) / totalDuration) * 100).toFixed(1) + '%"></div>' : '') +
                '<div class="rp-wf-meta" data-rp-meta style="' + metaStyle + '">' +
                  '<span class="rp-wf-dur" data-rp-dur>' + dur + '</span>' +
                '</div>' +
              '</div>' +
            '</div>';
        }
        waterfallHtml += '</div>';
      }

      // Summary (only on completion)
      let summaryHtml = '';
      if (progress.completed) {
        const parts = [];
        if (progress.inputTokens != null) {
          parts.push('<span class="rp-summary-stat"><span class="rp-summary-val">' + fmtTokens(progress.inputTokens) + '</span> in</span>');
        }
        if (progress.outputTokens != null) {
          parts.push('<span class="rp-summary-stat"><span class="rp-summary-val">' + fmtTokens(progress.outputTokens) + '</span> out</span>');
        }
        if (progress.numTurns != null) {
          parts.push('<span class="rp-summary-stat"><span class="rp-summary-val">' + progress.numTurns + '</span> turn' + (progress.numTurns !== 1 ? 's' : '') + '</span>');
        }
        if (toolCount > 0) {
          parts.push('<span class="rp-summary-stat"><span class="rp-summary-val">' + toolCount + '</span> tool' + (toolCount !== 1 ? 's' : '') + '</span>');
        }
        if (progress.traceId) {
          parts.push('<a class="rp-trace-link" href="/traces#' + escapeHtml(progress.traceId) + '">View trace</a>');
        }
        summaryHtml = '<div class="rp-summary">' + parts.join('') + '</div>';
      }

      panel.innerHTML =
        '<div class="rp-header">' +
          '<div class="rp-header-left">' +
            '<span class="rp-bot">' + escapeHtml(progress.botName) + '</span>' +
            '<span class="rp-phase">' + escapeHtml(phaseLabel) + '</span>' +
            userHtml +
            (toolCount > 0 && !progress.completed ? '<span class="rp-elapsed" id="rpToolCount">' + toolCount + ' tool' + (toolCount !== 1 ? 's' : '') + '</span>' : '') +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px">' +
            '<span class="rp-elapsed" id="rpElapsed">' + elapsed + '</span>' +
            '<button class="rp-dismiss" onclick="dismissRequestProgress()" title="Dismiss">&times;</button>' +
          '</div>' +
        '</div>' +
        waterfallHtml +
        summaryHtml;
    }

    // In-place DOM updates — no innerHTML, preserves animations and transitions
    function tickRpPanel() {
      const progress = rpLastProgress;
      if (!progress || progress.completed) return;
      const now = Date.now();

      // Update elapsed time
      const elapsedEl = document.getElementById('rpElapsed');
      if (elapsedEl) {
        elapsedEl.textContent = fmtMs(now - progress.startedAt);
      }

      // Update bar positions and durations in place
      const reqStart = progress.startedAt;
      const totalDuration = Math.max(now - reqStart, 1);

      for (let i = 0; i < progress.tools.length; i++) {
        const t = progress.tools[i];
        const row = document.querySelector('[data-rp-tool="' + i + '"]');
        if (!row) continue;

        const bar = row.querySelector('[data-rp-bar]');
        const durEl = row.querySelector('[data-rp-dur]');
        const nowMarker = row.querySelector('[data-rp-now]');

        if (bar) {
          const isActive = !t.endedAt;
          const toolStart = t.startedAt - reqStart;
          const toolEnd = t.endedAt ? (t.endedAt - reqStart) : (now - reqStart);
          const leftPct = (toolStart / totalDuration) * 100;
          const widthPct = Math.max((toolEnd - toolStart) / totalDuration * 100, 0.5);
          bar.style.left = leftPct.toFixed(1) + '%';
          bar.style.width = widthPct.toFixed(1) + '%';

          const rightEdge = leftPct + widthPct;
          if (durEl) {
            durEl.textContent = t.durationMs != null ? fmtMs(t.durationMs) : (isActive ? fmtMs(now - t.startedAt) : '');
          }
          const metaEl = row.querySelector('[data-rp-meta]');
          if (metaEl) {
            metaEl.style.left = 'calc(' + rightEdge.toFixed(1) + '% + 4px)';
          }
        }

        if (nowMarker) {
          nowMarker.style.left = (((now - reqStart) / totalDuration) * 100).toFixed(1) + '%';
        }
      }
    }

    function dismissRequestProgress() {
      const panel = document.getElementById('requestProgress');
      if (panel) {
        panel.classList.remove('visible', 'completed');
        stopRpAnim();
        rpLastProgress = null;
      }
    }

    // requestAnimationFrame loop, throttled to ~20fps
    function startRpAnim() {
      if (rpAnimFrame) return;
      function loop(ts) {
        if (ts - rpLastTickTime >= RP_TICK_MS) {
          rpLastTickTime = ts;
          tickRpPanel();
        }
        rpAnimFrame = requestAnimationFrame(loop);
      }
      rpAnimFrame = requestAnimationFrame(loop);
    }

    function stopRpAnim() {
      if (rpAnimFrame) {
        cancelAnimationFrame(rpAnimFrame);
        rpAnimFrame = null;
      }
    }
  `;
}
