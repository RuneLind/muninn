/**
 * `previewRoleEnv`'s quiz additions (plan muninn-fag-quiz, P1): `--quiz-bank`
 * becomes `WIKI_QUIZ_BANKS`, `--role-keys` stands in for a wiki with no
 * `roleKeys`, and the role `none` is a colleague in no group.
 */
import { describe, expect, test } from "bun:test";
import { previewRoleEnv } from "./preview-role.ts";

const base = { wiki: "fagwiki", root: "/tmp/fag/wiki", port: 3013, botsDir: "/tmp/bots" };

describe("previewRoleEnv", () => {
  test("a role from --role-keys gets its synthetic ident and the groups; --quiz-bank names the bank", () => {
    const env = previewRoleEnv({ ...base, role: "utvikler", roleKeys: ["fag", "utvikler"], quizBank: "/tmp/scratch/quiz" });
    expect(env.MUNINN_LOCAL_IDENT).toBe("X900002");
    expect(env.WIKI_ANSWER_GROUPS).toBe("fag=X900001;utvikler=X900002");
    expect(env.WIKI_QUIZ_BANKS).toBe("fagwiki=/tmp/scratch/quiz");
    // The nais profile's self-check after boot would call a model.
    expect([env.MUNINN_PROFILE, env.SELF_CHECK_AT_BOOT]).toEqual(["nais", "0"]);
  });

  test("the role none carries an ident no group holds, and is no admin", () => {
    const env = previewRoleEnv({ ...base, role: "none", roleKeys: ["fag", "utvikler"] });
    expect(env.MUNINN_LOCAL_IDENT).toBe("X999998");
    expect(env.WIKI_ANSWER_GROUPS).not.toContain("X999998");
    expect(env.MUNINN_ADMIN_IDENTS).not.toContain("X999998");
    expect("WIKI_QUIZ_BANKS" in env).toBe(false);
  });

  test("refusals: a role key named none, a relative or comma bank, a role outside the keys", () => {
    expect(() => previewRoleEnv({ ...base, role: "fag", roleKeys: ["fag", "none"] })).toThrow("no-group role");
    expect(() => previewRoleEnv({ ...base, role: "fag", roleKeys: ["fag"], quizBank: "rel/quiz" })).toThrow("--quiz-bank");
    expect(() => previewRoleEnv({ ...base, role: "fag", roleKeys: ["fag"], quizBank: "/a,b" })).toThrow("--quiz-bank");
    // D4: a bank inside the previewed wiki's root is refused, its dot-folder too (a laptop root is no mirror).
    expect(() => previewRoleEnv({ ...base, role: "fag", roleKeys: ["fag"], quizBank: "/tmp/fag/wiki/bank" })).toThrow("inside a wiki root");
    expect(() => previewRoleEnv({ ...base, role: "fag", roleKeys: ["fag"], quizBank: "/tmp/fag/wiki" })).toThrow("inside a wiki root");
    expect(() => previewRoleEnv({ ...base, role: "fag", roleKeys: ["fag"], quizBank: "/tmp/fag/wiki/.quiz" })).toThrow("inside a wiki root");
    expect(previewRoleEnv({ ...base, role: "fag", roleKeys: ["fag"], quizBank: "/tmp/fag/quiz" }).WIKI_QUIZ_BANKS).toBe("fagwiki=/tmp/fag/quiz");
    expect(() => previewRoleEnv({ ...base, role: "jurist", roleKeys: ["fag"] })).toThrow("is not a role key");
    expect(() => previewRoleEnv({ ...base, role: "fag", roleKeys: [] })).toThrow("no roleKeys");
  });
});
