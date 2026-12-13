/**
 * When a Needs you item is done by GitHub's word: it has at least one PR entry
 * in the check, the item asks for its PRs (`asksForIt`: every PR it names was
 * resolved and the action asks for them), and GitHub says every one is merged.
 * Overview strikes such an item through and Respond moves it to its overtaken
 * group; both read this one function, so the two cannot differ. Pure and
 * import-safe for the reader's bundle.
 */
export function needStruck(entries: readonly { state: string | null; asksForIt: boolean }[]): boolean {
  return entries.length > 0 && entries.every((e) => e.asksForIt && e.state === "MERGED");
}
