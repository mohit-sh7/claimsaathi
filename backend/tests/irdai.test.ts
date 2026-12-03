import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDeterministicGrievanceDraft,
  IRDAI_POLICYHOLDER_RIGHTS,
} from "../src/routes/irdai.routes";

test("IRDAI rights list covers 30-day settlement, Annexure I, proportionate deductions, moratorium, and Ombudsman", () => {
  assert.equal(IRDAI_POLICYHOLDER_RIGHTS.length, 5);
  assert.ok(IRDAI_POLICYHOLDER_RIGHTS.some((r) => /30-Day/i.test(r.title)));
  assert.ok(IRDAI_POLICYHOLDER_RIGHTS.some((r) => /Ombudsman/i.test(r.title)));
});

test("buildDeterministicGrievanceDraft computes Bank Rate + 2% penalty interest when delay > 30 days", () => {
  const draft = buildDeterministicGrievanceDraft({
    insurerName: "Star Health",
    claimRef: "CLM-2026-001",
    hospitalName: "City Care Hospital",
    billedAmountRupees: 200000,
    approvedAmountRupees: 100000,
    delayDays: 60, // 30 days overdue beyond 30-day limit
    disputeReason: "Arbitrary deduction on medicines and delayed settlement.",
    bankRatePct: 6.5,
  });

  assert.equal(draft.interestRateAppliedPct, 8.5);
  // 100000 * 0.085 * (30 / 365) = ~699
  assert.equal(draft.estimatedPenaltyInterestRupees, 699);
  assert.match(draft.letterText, /Bima Bharosa/);
  assert.match(draft.letterText, /8\.5% p\.a\./);
});
