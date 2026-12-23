const last = new Map<string, string>();

/**
 * Whether `value` differs from the one last given for `key`, "" before the first. For a line about a state that is
 * read again and again, so it is written when the state changes and not on every read. The memory lasts as long as
 * the process, so a restart says it once more.
 */
export function changed(key: string, value: string): boolean {
  const before = last.get(key) ?? "";
  last.set(key, value);
  return before !== value;
}
