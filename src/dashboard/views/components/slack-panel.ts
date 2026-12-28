/** Slack analytics panel — message stats, platform breakdown, user drill-down */
import { MARK, SECTION_TITLE, wholeOnPhone } from "../shared-styles.ts";

export function slackPanelStyles(): string {
  return `
    #slackContent .summary-tiles { margin: 12px; }
    .slack-section-title {
      ${SECTION_TITLE}
      padding: 8px 12px 4px;
    }
    .slack-breakdown {
      padding: 0 12px 8px;
    }
    .slack-breakdown-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 0;
      font-size: 12px;
      border-bottom: 1px solid var(--bg-surface);
    }
    .slack-breakdown-row:last-child { border-bottom: none; }
    .slack-platform-badge { ${MARK} font-size: 11px; }
    .slack-platform-badge.slack_dm { background: var(--tint-info); color: var(--ink-info); }
    .slack-platform-badge.slack_channel { background: var(--tint-success); color: var(--ink-success); }
    .slack-platform-badge.slack_assistant { background: var(--tint-magenta); color: var(--ink-magenta); }
    .slack-user-item {
      display: flex;
      flex-wrap: wrap; /* the numbers go under a name they leave no room for */
      align-items: center;
      gap: 2px 10px;
      padding: 8px 12px;
      border-radius: 6px;
      transition: background 0.15s;
      cursor: pointer;
    }
    .slack-user-item:hover { background: var(--bg-hover); }
    .slack-user-item.active { background: color-mix(in srgb, var(--accent) 8%, transparent); border: 1px solid color-mix(in srgb, var(--accent) 20%, transparent); margin: -1px; }
    .slack-user-name { font-size: 13px; color: var(--text-tertiary); flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    ${wholeOnPhone(".slack-user-name")}
    .slack-user-meta { font-size: 11px; color: var(--text-faint); display: flex; gap: 8px; align-items: center; }

    /* Slack message conversation in detail panel */
    .slack-msg {
      padding: 10px 14px;
      border-radius: 8px;
      margin: 4px 8px;
      max-width: 85%;
      font-size: 13px;
      line-height: 1.5;
      word-break: break-word;
      white-space: pre-wrap;
    }
    .slack-msg.role-user {
      background: var(--tint-info);
      color: var(--chat-user-text);
      align-self: flex-end;
      margin-left: auto;
      border-bottom-right-radius: 2px;
    }
    .slack-msg.role-assistant {
      background: var(--tint-success);
      color: var(--chat-assistant-text);
      align-self: flex-start;
      margin-right: auto;
      border-bottom-left-radius: 2px;
    }
    .slack-msg-header {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 4px;
      font-size: 11px;
    }
    .slack-msg-role {
      font-weight: 600;
      font-size: 12px;
      padding: 1px 5px;
      border-radius: 3px;
    }
    .role-user .slack-msg-role { background: var(--tint-info); color: var(--ink-info); }
    .role-assistant .slack-msg-role { background: var(--tint-success); color: var(--ink-success); }
    .slack-msg-time { color: var(--text-faint); font-family: monospace; font-size: 11px; }
    .slack-msg-model { color: var(--text-dim); font-size: 11px; }
    .slack-msg-content { overflow: hidden; }
    .slack-msg-content.collapsed { max-height: 120px; }
    .slack-msg-expand {
      display: inline-block;
      margin-top: 4px;
      color: var(--accent-light);
      font-size: 11px;
      cursor: pointer;
    }
    .slack-msg-expand:hover { color: var(--accent-light); }
    .slack-convo-container {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 8px 0;
    }
  `;
}

export function slackPanelHtml(): string {
  return `
      <div class="panel" id="slackPanel" style="display:none">
        <div class="panel-header">
          Slack analytics <span class="count" id="slackMsgCount">0</span>
        </div>
        <div id="slackContent"></div>
      </div>`;
}

export function slackPanelScript(): string {
  return `
    let slackAnalyticsData = null;

    async function showSlackUserMessages(userId, username) {
      // Open user detail panel instead of hijacking feed
      const user = slackAnalyticsData && slackAnalyticsData.users
        ? slackAnalyticsData.users.find(u => u.userId === userId)
        : null;

      openDetail('user', {
        userId: userId,
        username: username,
        platform: user ? user.primaryPlatform : 'slack',
        messageCount: user ? user.messageCount : 0,
        memoryCount: user ? (user.personalMemories + user.sharedMemories) : 0,
        threadCount: 0,
        lastActive: user ? user.lastSeen : null,
      });
    }

    // --- Slack Analytics Panel ---
    function renderSlackAnalytics(data) {
      slackAnalyticsData = data;
      const panel = document.getElementById('slackPanel');
      if (!data || data.totalMessages === 0) {
        panel.style.display = 'none';
        hideTab('slack');
        return;
      }
      panel.style.display = '';
      showTab('slack');
      const grouped = n => Number(n).toLocaleString('en'), amount = (n, one) => grouped(n) + ' ' + one + (Number(n) === 1 ? '' : 's');
      document.getElementById('slackMsgCount').textContent = grouped(data.totalMessages);

      const breakdownHtml = data.platformBreakdown.map(b =>
        '<div class="slack-breakdown-row">' +
          '<span class="slack-platform-badge ' + escapeAttr(b.platform) + '">' + escapeHtml(platformName(b.platform)) + '</span>' +
          '<span style="color:var(--text-soft)">' + amount(b.messages, 'msg') + '</span>' +
          '<span style="color:var(--text-dim)">' + amount(b.users, 'user') + '</span>' +
        '</div>'
      ).join('');

      const usersHtml = data.users.map(u => {
        const memCount = u.personalMemories + u.sharedMemories;
        const badge = u.primaryPlatform ? '<span class="slack-platform-badge ' + escapeAttr(u.primaryPlatform) + '">' + escapeHtml(platformName(u.primaryPlatform)) + '</span>' : '';
        const tipData = JSON.stringify({ type: 'user', platform: u.primaryPlatform || 'slack', messageCount: u.messageCount, lastActive: timeAgo(u.lastSeen) });
        return '<div class="slack-user-item" data-user-id="' + escapeAttr(u.userId) + '" data-username="' + escapeAttr(u.username) + '" data-tip=\\'' + escapeAttr(tipData) + '\\'>' +
          '<span class="slack-user-name">' + escapeHtml(u.username) + '</span>' +
          '<span class="slack-user-meta">' +
            amount(u.messageCount, 'msg') +
            (memCount > 0 ? ' &middot; ' + memCount + ' mem' : '') +
            ' &middot; ' + badge +
          '</span>' +
        '</div>';
      }).join('');

      document.getElementById('slackContent').innerHTML =
        '<div class="summary-tiles">' + [
          { label: 'Messages', value: data.totalMessages }, { label: 'Users', value: data.uniqueUsers },
          { label: 'Personal memories', value: data.totalPersonalMemories }, { label: 'Shared memories', value: data.totalSharedMemories },
        ].map(t => tileHtml({ ...t, value: grouped(t.value) })).join('') + '</div>' +
        (breakdownHtml ? '<div class="slack-section-title">Platform breakdown</div><div class="slack-breakdown">' + breakdownHtml + '</div>' : '') +
        (usersHtml ? '<div class="slack-section-title">Users</div><div class="panel-body">' + usersHtml + '</div>' : '');
    }
  `;
}
