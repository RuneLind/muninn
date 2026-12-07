import { describe, expect, test } from "bun:test";
import { joinPlans } from "./join.ts";
import type { PlanRecord } from "./source.ts";
import type { LedgerPlan } from "./ledger.ts";

function rec(slug: string): PlanRecord {
  return {
    slug,
    title: slug,
    planStatus: "proposed",
    statusDate: undefined,
    statusNote: undefined,
    followupsOpen: false,
    movesYou: 0,
    movesYouSteps: [],
    priority: undefined,
    tags: [],
    relPath: `plans/${slug}.md`,
    mtimeMs: 0,
    hash: "h",
  };
}

const SHIPPED: LedgerPlan[] = [1, 2, 3].map((i) => ({
  slug: `shipped-${i}`,
  planStatus: "shipped",
  landed: 2,
  costUSD: 20 * i,
  total: 2,
  prs: [
    { repo: "/Users/rune/source/private/muninn" },
    { repo: "/Users/rune/source/private/muninn" },
  ],
}));

describe("joinPlans", () => {
  test("is outer on the mimir side — a plan with no ledger row is still a card", () => {
    const res = joinPlans([rec("a"), rec("b")], [{ slug: "a", planStatus: "proposed" }]);
    expect(res.plans.map((p) => p.plan.slug)).toEqual(["a", "b"]);
    expect(res.plans[0]!.ledger).not.toBeNull();
    expect(res.plans[1]!.ledger).toBeNull();
    expect(res.plans[1]!.estimate).toBeNull();
  });
});
