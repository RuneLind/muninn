/** Scheduled tasks panel — data setter only (rendering handled by automation-panel.ts) */
import { MARK } from "../shared-styles.ts";

export function tasksPanelStyles(): string {
  return `
    .task-badge { ${MARK} font-size: 11px; }
    .task-badge.reminder { background: var(--tint-info); color: var(--ink-info); }
    .task-badge.briefing { background: var(--tint-magenta); color: var(--ink-magenta); }
    .task-badge.custom { background: var(--tint-warning); color: var(--ink-warning); }
    /* A schedule that is off is grey, and with forced colours only this line says so. */
    :is(.task-badge, .watcher-badge).disabled { outline: 1px dashed; outline-offset: -1px; }
  `;
}

export function tasksPanelHtml(): string {
  return ``;
}

export function tasksPanelScript(): string {
  return `
    let tasksData = [];

    function renderTasks(tasks) {
      tasksData = tasks;
    }
  `;
}
