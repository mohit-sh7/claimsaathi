import test from "node:test";
import assert from "node:assert/strict";
import { runInsuranceRulesEngine } from "../src/services/rulesEngine.service";

const SAMPLE_RULES = [
  {
    listNumber: 2,
    slNo: 1,
    itemName: "Gloves",
    category: "Consumables",
    keywords: ["gloves"],
  },
  {
    listNumber: 2,
    slNo: 2,
    itemName: "Syringes",
    category: "Consumables",
    keywords: ["syringe"],
  },
];

test("runInsuranceRulesEngine computes IRDAI non-payables, proportionate room-rent deduction, and co-pay", () => {
  const result = runInsuranceRulesEngine({
    lineItems: [
      {
        page: 1,
        description: "Room Charges",
        qty: 4,
        ratePaise: 800000, // ₹8,000/day
        amountPaise: 3200000, // ₹32,000
        minConfidence: 0.98,
        rowText: "Room Charges | 4 | 8000 | 32000",
      },
      {
        page: 1,
        description: "Surgeon Fee",
        qty: 1,
        ratePaise: 10000000,
        amountPaise: 10000000, // ₹1,00,000
        minConfidence: 0.98,
        rowText: "Surgeon Fee | 100000",
      },
      {
        page: 1,
        description: "Disposable Gloves & Syrnge", // minor typo tested via fuzzy match
        qty: 1,
        ratePaise: 1000000,
        amountPaise: 1000000, // ₹10,000
        minConfidence: 0.9,
        rowText: "Disposable Gloves | 10000",
      },
    ],
    billedRoomRatePerDayPaise: 800000, // ₹8,000/day vs ₹5,000/day cap -> 37.5% cut
    admissionDate: new Date("2026-06-01"),
    diagnosis: "Cataract Right Eye",
    policy: {
      sumInsuredPaise: BigInt(50000000), // ₹5,00,000
      inceptionDate: new Date("2025-05-01"), // 13 months old (< 24m named ailment waiting period)
      roomRentCapPaise: BigInt(500000), // ₹5,000/day
      copayPct: 10,
      deductiblePaise: BigInt(0),
      subLimitsJson: { cataractPerEyePaise: 4000000 },
      waitingPeriodsJson: { initialDays: 30, namedAilmentMonths: 24, pedMonths: 36, namedAilments: ["cataract"] },
    },
    nonPayableRules: SAMPLE_RULES,
  });

  // Total billed = 1,42,000 (14,200,000 paise)
  assert.equal(result.totalBilledPaise, 14200000n);
  // Non-payables = 10,000 (1,000,000 paise)
  assert.equal(result.nonPayableDeductionPaise, 1000000n);
  // Associated room + surgeon = 1,32,000 * (1 - 5000/8000 = 0.375) = 49,500 (4,950,000 paise)
  assert.equal(result.roomRentDeductionPaise, 4950000n);
  // Admissible before copay = 132000 - 49500 = 82500; 10% copay = 8250 (825,000 paise)
  assert.equal(result.copayDeductionPaise, 825000n);
  // Net payable = 74,250 (7,425,000 paise)
  assert.equal(result.estimatedPayablePaise, 7425000n);
  // Waiting period + sub-limit alerts triggered
  assert.equal(result.waitingPeriodAlerts.length, 1);
  assert.equal(result.subLimitAlerts.length, 1);
});

test("LLM-classified non-payables use listNumber 0 and AI-suggested verify label", () => {
  const llmMatches = new Map([
    ["comfort kit fee", { category: "Consumables", reason: "Hospital comfort kit is non-medical" }],
  ]);

  const result = runInsuranceRulesEngine({
    lineItems: [
      {
        page: 1,
        description: "Comfort Kit Fee",
        qty: 1,
        ratePaise: 150000,
        amountPaise: 150000,
        minConfidence: 0.95,
        rowText: "Comfort Kit Fee | 1500",
      },
    ],
    policy: null,
    nonPayableRules: [],
    llmNonPayableMatches: llmMatches,
  });

  assert.equal(result.nonPayableItems.length, 1);
  assert.equal(result.nonPayableItems[0].listNumber, 0);
  assert.match(result.nonPayableItems[0].matchedRule, /AI-suggested, verify/i);
});
