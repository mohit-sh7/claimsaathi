import test from "node:test";
import assert from "node:assert/strict";
import { CheckStatus, OcrStatus } from "@prisma/client";
import { computeLiveClaimChecklist } from "../src/routes/checklists.routes";
import { calculateClaimAcceptancePossibility } from "../src/services/acceptanceScore.service";
import { ChecklistDocRule } from "../src/services/classification.service";

const SAMPLE_RULES: ChecklistDocRule[] = [
  {
    docType: "discharge_summary",
    label: "Discharge Summary",
    required: true,
    order: 1,
    requiredKeywords: ["discharge"],
    requireSignature: true,
    pagesToCheck: "last",
    foundMinConfidence: 0.6,
  },
  {
    docType: "itemized_bill",
    label: "Final Itemized Hospital Bill",
    required: true,
    order: 2,
    requiredKeywords: ["bill"],
    requireSignature: true,
    pagesToCheck: "last",
    foundMinConfidence: 0.6,
  },
  {
    docType: "lab_reports",
    label: "Diagnostic & Lab Reports",
    required: false,
    order: 3,
    requiredKeywords: [],
    requireSignature: false,
    pagesToCheck: "any",
    foundMinConfidence: 0.6,
  },
];

test("computeLiveClaimChecklist calculates readinessPct and maps PASSED, ACTION_REQUIRED, and MISSING", () => {
  const result = computeLiveClaimChecklist(SAMPLE_RULES, [
    {
      id: "doc-1",
      docType: "discharge_summary",
      ocrStatus: OcrStatus.COMPLETED,
      needsReview: false,
      userConfirmed: false,
      extractedJson: { missingKeywords: [] },
      checks: [{ checkKey: "signature", status: CheckStatus.found }],
    },
    {
      id: "doc-2",
      docType: "itemized_bill",
      ocrStatus: OcrStatus.COMPLETED,
      needsReview: false,
      userConfirmed: false,
      extractedJson: { missingKeywords: ["room"] },
      checks: [{ checkKey: "signature", status: CheckStatus.missing }],
    },
  ]);

  // 1 of 2 required docs passed -> 50%
  assert.equal(result.requiredTotal, 2);
  assert.equal(result.requiredPassed, 1);
  assert.equal(result.readinessPct, 50);
  assert.equal(result.items[0].title, "Discharge Summary");
  assert.equal(result.items[0].label, "Discharge Summary");
  assert.equal(result.items[0].status, "PASSED");
  assert.equal(result.items[1].status, "ACTION_REQUIRED");
  assert.equal(result.items[1].signatureStatus, CheckStatus.missing);
  assert.deepEqual(result.items[1].missingKeywords, ["room"]);
  assert.equal(result.items[2].title, "Diagnostic & Lab Reports");
  assert.equal(result.items[2].status, "MISSING");
});

test("calculateClaimAcceptancePossibility caps perfect claims at 99% and penalizes risks accurately", () => {
  const perfect = computeLiveClaimChecklist(SAMPLE_RULES, [
    {
      id: "doc-1",
      docType: "discharge_summary",
      ocrStatus: OcrStatus.COMPLETED,
      needsReview: false,
      userConfirmed: false,
      extractedJson: { missingKeywords: [] },
      checks: [{ checkKey: "signature", status: CheckStatus.found }],
    },
    {
      id: "doc-2",
      docType: "itemized_bill",
      ocrStatus: OcrStatus.COMPLETED,
      needsReview: false,
      userConfirmed: false,
      extractedJson: { missingKeywords: [] },
      checks: [{ checkKey: "signature", status: CheckStatus.found }],
    },
  ]);

  assert.equal(perfect.readinessPct, 100);
  assert.equal(perfect.acceptancePossibilityPct, 99);
  assert.equal(perfect.acceptanceMaxCapPct, 99);
  assert.equal(perfect.acceptanceBand, "HIGH");

  const empty = calculateClaimAcceptancePossibility({
    requiredTotal: 2,
    missingRequiredCount: 2,
    documents: [],
  });
  assert.equal(empty.acceptancePossibilityPct, 0);
  assert.equal(empty.band, "NOT_READY");

  const risky = calculateClaimAcceptancePossibility({
    requiredTotal: 6,
    missingRequiredCount: 4,
    waitingPeriodAlertsCount: 1,
    documents: [
      {
        docType: "itemized_bill",
        ocrStatus: OcrStatus.COMPLETED,
        needsReview: true,
        userConfirmed: false,
        extractedJson: {
          billTotalMismatch: true,
          aiMissingItems: ["Hospital stamp missing"],
        },
        checks: [
          { checkKey: "signature", status: CheckStatus.missing },
          { checkKey: "bill_total_mismatch", status: CheckStatus.missing },
        ],
      },
    ],
  });

  assert.ok(risky.acceptancePossibilityPct >= 5 && risky.acceptancePossibilityPct < 50);
  assert.equal(risky.band, "LOW");
  assert.ok(risky.factors.some((f) => f.factor === "missing_or_placeholder_signature"));
  assert.ok(risky.factors.some((f) => f.factor === "bill_total_mismatch"));
});
