import { describe, expect, test } from "bun:test";
import path from "node:path";
import {
  buildPricing,
  calibration,
  declaredPrCount,
  estimate,
  normalizeRepo,
  planFamily,
  poolFor,
  quantile,
  repoFamily,
  CLAUDE_FAMILY,
  GLOBAL_POOL,
  MIN_FAMILY_SAMPLES,
} from "./estimate.ts";
import type { LedgerPlan } from "./ledger.ts";

const fixture = (await Bun.file(
  path.join(import.meta.dir, "fixtures", "ledger-plans.json"),
).json()) as { plans: LedgerPlan[] };
const FIXTURE_PLANS = fixture.plans;

describe("calibration", () => {
  test("a plan sitting exactly ON its band's endpoint counts as inside", () => {
    // Three identical plans ⇒ p25 = p50 = p75 = 7.7/3, and (7.7/3)*3 is
    // 7.700000000000001 in binary floating point. Compared exactly, every plan
    // in a perfectly calibrated pool scores OUTSIDE its own band.
    const plans = [1, 2, 3].map((i) => ({
      slug: `p${i}`,
      planStatus: "shipped",
      landed: 3,
      costUSD: 7.7,
      total: 3,
      prs: Array.from({ length: 3 }, () => ({ repo: "/Users/rune/source/private/muninn" })),
    }));
    const cal = calibration(plans, buildPricing(plans));
    expect(cal.n).toBe(3);
    expect(cal.inside).toBe(3);
    expect(cal.insideShare).toBe(1);
  });
});

function mkShipped(slug: string, repo: string, landed: number, cost: number): LedgerPlan {
  return {
    slug,
    planStatus: "shipped",
    landed,
    costUSD: cost,
    total: landed,
    slate: Array.from({ length: landed }, (_, i) => i + 1),
    prs: Array.from({ length: landed }, () => ({ repo: `/Users/rune/source/private/${repo}` })),
  };
}

function mkActive(slug: string, repo: string, total: number | undefined): LedgerPlan {
  return {
    slug,
    planStatus: "proposed",
    total: total ?? null,
    slate: total ? Array.from({ length: total }, (_, i) => i + 1) : [],
    prs: [{ repo: `/Users/rune/source/private/${repo}` }],
  };
}
