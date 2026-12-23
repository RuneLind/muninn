/** The ledger's HTML, from the answer of `/api/agents/ledger`. Bundled for the browser: no server
 *  import but types. */
import type { AgentsLedger, LedgerCell, LedgerRow, RunState } from "../../agents-ledger.ts";
import { escHtml, escAttr } from "./escape.ts";
import { fmtCost } from "./fmt-cost.ts";
import { fmtMs, fmtTokens } from "./helpers.ts";

export type SortKey = "job" | "runs" | "failed" | "slept" | "median" | "max" | "tokens" | "cost";
export interface Sort {
  key: SortKey;
  dir: "asc" | "desc";
}
export const FIRST_SORT: Sort = { key: "failed", dir: "desc" };

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: "job", label: "Job" },
  { key: "runs", label: "Runs" },
  { key: "failed", label: "Failed" },
  { key: "slept", label: "Slept" },
  { key: "median", label: "Typical" },
  { key: "max", label: "Longest" },
  { key: "tokens", label: "Tokens" },
  { key: "cost", label: "Cost" },
];

export const STATE_LABELS: Record<RunState, string> = {
  sent: "sent",
  held: "held for the digest",
  nothing: "nothing new",
  empty: "nothing came in",
  skipped: "skipped",
  step: "a step failed",
  slept: "slept",
  failed: "failed",
  unfinished: "not finished",
};

/** What the row is called: a watcher's own name where the span has it, with the job's name below. */
export function jobLabel(row: Pick<LedgerRow, "name" | "watcherName">): string {
  return row.watcherName ?? row.name;
}

function sortValue(row: LedgerRow, key: SortKey): string | number | null {
  switch (key) {
    case "job": return jobLabel(row).toLowerCase();
    case "runs": return row.runs;
    case "failed": return row.failed;
    case "slept": return row.slept;
    case "median": return row.medianMs;
    case "max": return row.maxMs;
    case "tokens": return row.tokens;
    case "cost": return row.costUsd;
  }
}

/** Rows in the asked order. One without the number stands last both ways; ties keep the server's order. */
export function sortRows(rows: readonly LedgerRow[], { key, dir }: Sort): LedgerRow[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const [x, y] = [sortValue(a, key), sortValue(b, key)];
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return x === y ? 0 : x < y ? -sign : sign;
  });
}

/** Pressing the sorted column turns it round; another starts with the largest, names with A. */
export function nextSort(now: Sort, key: SortKey): Sort {
  if (now.key === key) return { key, dir: now.dir === "asc" ? "desc" : "asc" };
  return { key, dir: key === "job" ? "asc" : "desc" };
}

const at = (ms: number) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function duration(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 59_950) return fmtMs(ms); // fmtMs would round what is above to 60.0s
  const s = Math.round(ms / 1000);
  return s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

const small = (parts: (string | false)[]) => {
  const shown = parts.filter(Boolean);
  return shown.length ? `<div class="lg-sub">${escHtml(shown.join(" · "))}</div>` : "";
};
const tokens = (n: number) => (n >= 999_950 ? `${(n / 1e6).toFixed(1)}M` : fmtTokens(n)); // up to there fmtTokens says 999.9k
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function costNotes(row: LedgerRow): string {
  if (row.costUsd === null) return small([row.tokens !== null ? "no price reported" : row.priceableRuns > 0 && "no usage recorded"]);
  return small([
    row.pricedRuns < row.priceableRuns && `${row.pricedRuns} of ${plural(row.priceableRuns, "run")}`,
    row.partlyPricedRuns > 0 && "some calls without a price",
  ]);
}

function cellHtml(cell: LedgerCell, first: boolean): string {
  const label = escAttr(`${at(cell.at)}: ${STATE_LABELS[cell.state]}`);
  return `<a class="lg-cell lg-${cell.state}" href="/traces#${escAttr(cell.traceId)}" tabindex="${first ? 0 : -1}" title="${label}" aria-label="${label}"></a>`;
}

export function stripHtml(row: LedgerRow): string {
  const cells = row.cells ?? [];
  const states = (Object.keys(STATE_LABELS) as RunState[])
    .map((state) => ({ state, n: cells.filter((c) => c.state === state).length }))
    .filter(({ n }) => n > 0);
  const legend = states.map(({ state, n }) => `<span><i class="lg-cell lg-${state}"></i>${n} ${STATE_LABELS[state]}</span>`).join("");
  const older = row.runs - cells.length;
  return `<div class="lg-cells" role="group" aria-label="${escAttr(`Runs of ${jobLabel(row)}, oldest first`)}">${cells.map((c, i) => cellHtml(c, i === 0)).join("")}</div>` +
    `<div class="lg-legend">${legend}${older > 0 ? `<span>${plural(older, "older run")} not drawn</span>` : ""}</div>`;
}

function rowHtml(row: LedgerRow): string {
  const isWatcher = row.cells !== undefined;
  const output = row.output.filter((o) => o.count > 0);
  const td = (html: string) => `<td class="num">${html}</td>`;
  const main = `<tr class="lg-row"><th scope="row"><span class="lg-job">${escHtml(jobLabel(row))}</span>` +
    small([row.watcherName !== null && row.name, isWatcher && row.watcherName === null && "from before the watcher's name was recorded", row.bot ?? false]) + "</th>" +
    td(row.runs + small([row.quiet > 0 && `${row.quiet} in quiet hours`, row.overlap > 0 && `${row.overlap} overlapped`, row.unfinished > 0 && `${row.unfinished} not finished`])) +
    td((row.failed > 0 ? `<span class="lg-bad">${row.failed}</span>` : "0") + small([row.failedStep > 0 && `${row.failedStep} with a failed step`])) +
    td(String(row.slept)) +
    td(duration(row.medianMs)) +
    td(duration(row.maxMs)) +
    td(row.tokens === null ? "—" : tokens(row.tokens)) +
    td(fmtCost(row.costUsd) + costNotes(row)) +
    td(row.output.length === 0 ? "—" : output.map((o) => `${o.count} ${escHtml(o.count === 1 ? o.unit.replace(/s$/, "") : o.unit)}`).join("<br>") || `0 ${escHtml(row.output[0]!.unit)}`) +
    "</tr>";
  return isWatcher ? `${main}<tr class="lg-strip"><td colspan="${COLUMNS.length + 1}">${stripHtml(row)}</td></tr>` : main;
}

function notes(ledger: AgentsLedger, bot: string): string {
  const held = (ledger.countedAt - ledger.from) / 86_400_000;
  const lines = [
    `Runs from ${at(ledger.from)} to ${at(ledger.countedAt)}` +
      (held < ledger.days - 0.5 ? `: muninn holds ${held.toFixed(1)} days of runs, not ${ledger.days}.` : "."),
  ];
  if (ledger.sleepMeasured === null) lines.push("No watcher ran, so nothing here says whether sleep was measured. A run that sleep made fail may count as failed.");
  if (ledger.sleepMeasured === false) {
    lines.push(ledger.sleepMeasuredFrom === null
      ? "Sleep is not measured in these runs yet, so a run that sleep made fail counts as failed."
      : `Sleep is measured from ${at(ledger.sleepMeasuredFrom)}. Before that, a run that sleep made fail counts as failed.`);
  }
  const rounds = ledger.failedRounds > 0
    ? `<p>${plural(ledger.failedRounds, "scheduler round")}${bot ? " of all bots" : ""} failed outside a job, in no row here: <a href="/traces">/traces</a> lists them as scheduler_tick.</p>`
    : "";
  return `<div class="lg-notes">${lines.map((l) => `<p>${escHtml(l)}</p>`).join("")}${rounds}</div>`;
}

export function ledgerHtml(ledger: AgentsLedger, bot: string, sort: Sort): string {
  const rows = sortRows(ledger.rows.filter((r) => !bot || r.bot === bot), sort);
  if (rows.length === 0) return notes(ledger, bot) + `<div class="empty-msg">${bot ? `No runs for ${escHtml(bot)}.` : "No runs."}</div>`;
  const heads = COLUMNS.map(({ key, label }) => {
    const on = sort.key === key;
    return `<th scope="col"${key === "job" ? "" : ' class="num"'}${on ? ` aria-sort="${sort.dir}ending"` : ""}>` +
      `<button type="button" data-sort="${key}">${label}${on ? `<span aria-hidden="true"> ${sort.dir === "asc" ? "↑" : "↓"}</span>` : ""}</button></th>`;
  }).join("");
  return notes(ledger, bot) + `<div class="lg-scroll"><table class="lg-table"><thead><tr>${heads}<th scope="col" class="num">Output</th></tr></thead>` +
    `<tbody>${rows.map(rowHtml).join("")}</tbody></table></div>`;
}
