import { describe, expect, test } from "bun:test";
import { commitFailureFields, type CommitWikiResult } from "../commit.ts";
import { heldNote, lockedError, uncommittedNote } from "./write-answer.ts";

const BY_HAND = "The change is saved, but the commit failed: commit it by hand.";
const WAITS = "The change is saved but not committed. The wiki's git repository waits for a person";
const OFF_DEFAULT =
  "The change is saved but not committed. The wiki's git repository is not on its default branch, and muninn commits only there. Commit the change once that branch is checked out again.";

// Every reason a commit can give, by type: a new one does not compile without a row here.
const NOTES: Record<NonNullable<CommitWikiResult["reason"]>, string | null> = {
  "not-a-repo": null,
  "nothing-to-commit": null,
  "not-default-branch": OFF_DEFAULT,
  error: BY_HAND,
  "git-operation": `${WAITS}. Commit the change once that is done.`,
};

describe("uncommittedNote, over the fields the routes send", () => {
  test.each(Object.entries(NOTES))("%s", (reason, note) => {
    const text = uncommittedNote(commitFailureFields({ committed: false, reason: reason as keyof typeof NOTES }));
    expect(text).toBe(note);
    expect(text ?? "").not.toContain(reason);
  });

  test("git-operation says what git waits for; a commit that landed says nothing", () => {
    const fields = commitFailureFields({ committed: false, reason: "git-operation", detail: "unmerged paths (index.md)" });
    expect(uncommittedNote(fields)).toBe(`${WAITS}: unmerged paths (index.md). Commit the change once that is done.`);
    expect(uncommittedNote(commitFailureFields({ committed: true }))).toBeNull();
  });
});

test("lockedError is the server's sentence, on a locked answer only", () => {
  expect(lockedError({ error: "why", locked: true })).toBe("why");
  expect([lockedError({ error: "why", stale: true }), lockedError(null)]).toEqual([null, null]);
});

describe("heldNote", () => {
  const at = new Date(2026, 11, 24, 1, 10).getTime();
  const git = (what: string) => heldNote(`The wiki's git repository waits for a person: ${what}`, at);

  test("a git reason is told in the past, with its time and no command to run", () => {
    expect(git("a git operation is in progress (MERGE_HEAD) — finish it with `git merge --continue` or drop it with `git merge --abort`")).toBe(
      "Not added on its own: git waited for a person (24 Dec 01:10): a git operation was in progress (MERGE_HEAD).",
    );
    expect(git("a stale .git/index.lock (15 min old) — remove it by hand once no git process is running")).toBe(
      "Not added on its own: git waited for a person (24 Dec 01:10): a stale .git/index.lock (15 min old).",
    );
    expect(git("unmerged paths (a — b.md)")).toBe("Not added on its own: git waited for a person (24 Dec 01:10): unmerged paths (a — b.md).");
  });

  test("another reason is told as it was saved", () => {
    expect(heldNote("a.md already uses the name of this page", at)).toBe("Not added without a review: a.md already uses the name of this page.");
  });
});
