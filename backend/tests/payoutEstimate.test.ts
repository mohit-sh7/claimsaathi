process.env.NODE_ENV = "test";

import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app";
import { computeLocalPayoutEstimate, LocalPayoutInput } from "../../frontend/src/lib/payoutMath";
import { PayoutEstimateResponse } from "../src/services/payoutEstimate.service";

async function postPayoutEstimate(
  port: number,
  input: LocalPayoutInput
): Promise<PayoutEstimateResponse> {
  const effectiveConsumables = input.consumablesCovered
    ? 0
    : Math.min(input.consumablesAmount, input.totalBill);
  const res = await fetch(`http://127.0.0.1:${port}/api/payout-estimate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      totalHospitalBillRupees: input.totalBill,
      sumInsuredRupees: input.sumInsured,
      policyRoomCapPerDayRupees: input.hasRoomCap ? input.roomRentCap : 0,
      actualRoomRentPerDayRupees: input.actualRoomRent,
      hospitalStayDays: input.hospitalStayDays,
      copayPct: input.copayPercent,
      consumablesRupees: effectiveConsumables,
      deductibleRupees: input.deductibleRupees,
    }),
  });
  assert.equal(res.status, 200, `Expected HTTP 200 from /api/payout-estimate, got ${res.status}`);
  return (await res.json()) as PayoutEstimateResponse;
}

function assertLocalAndServerAgree(
  label: string,
  local: ReturnType<typeof computeLocalPayoutEstimate>,
  server: PayoutEstimateResponse
) {
  assert.equal(server.netApprovedPayoutRupees, local.netApprovedPayoutRupees, `${label}: netApprovedPayoutRupees`);
  assert.equal(server.totalOutOfPocketRupees, local.totalOutOfPocketRupees, `${label}: totalOutOfPocketRupees`);
  assert.equal(server.coveragePercent, local.coveragePercent, `${label}: coveragePercent`);
  assert.equal(server.roomRentExcessRupees, local.roomRentExcessRupees, `${label}: roomRentExcessRupees`);
  assert.equal(server.roomRentDeductionRupees, local.roomRentDeductionRupees, `${label}: roomRentDeductionRupees`);
  assert.equal(server.consumablesDeductionRupees, local.consumablesDeductionRupees, `${label}: consumablesDeductionRupees`);
  assert.equal(server.copayDeductionRupees, local.copayDeductionRupees, `${label}: copayDeductionRupees`);
  assert.equal(server.deductibleDeductionRupees, local.deductibleDeductionRupees, `${label}: deductibleDeductionRupees`);
  assert.equal(server.sumInsuredCapDeductionRupees, local.sumInsuredCapDeductionRupees, `${label}: sumInsuredCapDeductionRupees`);
  // Room excess + proportionate must equal engine roomRentProportionateDeductionRupees without double counting
  assert.equal(
    server.roomRentExcessRupees + server.roomRentDeductionRupees,
    server.roomRentProportionateDeductionRupees,
    `${label}: room split sum`
  );
  // Backwards-compatible fields still populated accurately
  assert.equal(server.expectedNetBankCreditRupees, server.netApprovedPayoutRupees, `${label}: legacy net`);
  assert.equal(server.nonPayableConsumablesRupees, server.consumablesDeductionRupees, `${label}: legacy consumables`);
  assert.equal(server.copayShareRupees, server.copayDeductionRupees, `${label}: legacy copay`);
  assert.equal(server.deductibleRupees, server.deductibleDeductionRupees, `${label}: legacy deductible`);
}

test("POST /api/payout-estimate matches local PayoutCalculator math on default inputs and edge cases", async () => {
  const app = createApp();
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;

  try {
    // 1. Default calculator inputs (bill 250000, SI 500000, cap 5000, actual 8000, 4 days, co-pay 10%, consumables 18000, deductible 0)
    const defaults: LocalPayoutInput = {
      totalBill: 250000,
      sumInsured: 500000,
      hasRoomCap: true,
      roomRentCap: 5000,
      actualRoomRent: 8000,
      hospitalStayDays: 4,
      copayPercent: 10,
      consumablesAmount: 18000,
      consumablesCovered: false,
      deductibleRupees: 0,
    };
    const defaultLocal = computeLocalPayoutEstimate(defaults);
    const defaultServer = await postPayoutEstimate(port, defaults);
    assert.equal(defaultServer.netApprovedPayoutRupees, 130500);
    assert.equal(defaultServer.totalOutOfPocketRupees, 119500);
    assert.equal(defaultServer.coveragePercent, 52);
    assert.equal(defaultServer.roomRentExcessRupees, 12000);
    assert.equal(defaultServer.roomRentDeductionRupees, 75000);
    assertLocalAndServerAgree("default", defaultLocal, defaultServer);

    // 2. Edge case: no room cap
    const noCap: LocalPayoutInput = { ...defaults, hasRoomCap: false };
    assertLocalAndServerAgree("no-cap", computeLocalPayoutEstimate(noCap), await postPayoutEstimate(port, noCap));

    // 3. Edge case: actual room rent below cap
    const belowCap: LocalPayoutInput = { ...defaults, roomRentCap: 6000, actualRoomRent: 4500 };
    const belowCapServer = await postPayoutEstimate(port, belowCap);
    assert.equal(belowCapServer.roomRentExcessRupees, 0);
    assert.equal(belowCapServer.roomRentDeductionRupees, 0);
    assertLocalAndServerAgree("actual-below-cap", computeLocalPayoutEstimate(belowCap), belowCapServer);

    // 4. Edge case: deductible larger than admissible amount
    const largeDeductible: LocalPayoutInput = {
      totalBill: 100000,
      sumInsured: 500000,
      hasRoomCap: false,
      roomRentCap: 0,
      actualRoomRent: 3000,
      hospitalStayDays: 2,
      copayPercent: 10,
      consumablesAmount: 10000,
      consumablesCovered: false,
      deductibleRupees: 150000,
    };
    const largeDedServer = await postPayoutEstimate(port, largeDeductible);
    assert.equal(largeDedServer.netApprovedPayoutRupees, 0);
    assert.equal(largeDedServer.deductibleDeductionRupees, 90000);
    assert.equal(largeDedServer.copayDeductionRupees, 0);
    assert.equal(largeDedServer.totalOutOfPocketRupees, 100000);
    assertLocalAndServerAgree("deductible-gt-admissible", computeLocalPayoutEstimate(largeDeductible), largeDedServer);

    // 5. Edge case: bill above sum insured vs bill below sum insured
    const aboveSi: LocalPayoutInput = {
      totalBill: 700000,
      sumInsured: 500000,
      hasRoomCap: false,
      roomRentCap: 0,
      actualRoomRent: 4000,
      hospitalStayDays: 5,
      copayPercent: 0,
      consumablesAmount: 0,
      consumablesCovered: true,
      deductibleRupees: 0,
    };
    const aboveSiServer = await postPayoutEstimate(port, aboveSi);
    assert.equal(aboveSiServer.netApprovedPayoutRupees, 500000);
    assert.equal(aboveSiServer.sumInsuredCapDeductionRupees, 200000);
    assertLocalAndServerAgree("above-si", computeLocalPayoutEstimate(aboveSi), aboveSiServer);

    const belowSi: LocalPayoutInput = { ...aboveSi, totalBill: 180000 };
    const belowSiServer = await postPayoutEstimate(port, belowSi);
    assert.equal(belowSiServer.sumInsuredCapDeductionRupees, 0);
    assertLocalAndServerAgree("below-si", computeLocalPayoutEstimate(belowSi), belowSiServer);

    // 6. Edge case: zero stay days
    const zeroDays: LocalPayoutInput = { ...defaults, hospitalStayDays: 0 };
    const zeroDaysServer = await postPayoutEstimate(port, zeroDays);
    assertLocalAndServerAgree("zero-stay-days", computeLocalPayoutEstimate(zeroDays), zeroDaysServer);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
