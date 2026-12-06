import test from "node:test";
import assert from "node:assert/strict";
import { CheckStatus, OcrStatus } from "@prisma/client";
import { computeLiveClaimChecklist } from "../src/routes/checklists.routes";
import { evaluateClaimReadiness } from "../src/services/acceptanceScore.service";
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

  assert.equal(result.requiredTotal, 2);
  assert.equal(result.requiredPassed, 1);
  assert.equal(result.readinessPct, 50);
  assert.equal(result.readinessTier, "FIX_FIRST");
  assert.equal(result.items[0].title, "Discharge Summary");
  assert.equal(result.items[0].label, "Discharge Summary");
  assert.equal(result.items[0].status, "PASSED");
  assert.equal(result.items[1].status, "ACTION_REQUIRED");
  assert.equal(result.items[1].signatureStatus, CheckStatus.missing);
  assert.deepEqual(result.items[1].missingKeywords, ["room"]);
  assert.equal(result.items[2].title, "Diagnostic & Lab Reports");
  assert.equal(result.items[2].status, "MISSING");
});

test("evaluateClaimReadiness returns READY when required docs pass and keeps empty claims NOT_READY", () => {
  const ready = computeLiveClaimChecklist(SAMPLE_RULES, [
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

  assert.equal(ready.readinessPct, 100);
  assert.equal(ready.readinessTier, "READY");
  assert.equal(ready.readinessFactors.length, 0);

  const empty = evaluateClaimReadiness({
    requiredTotal: 2,
    missingRequiredCount: 2,
    documents: [],
  });
  assert.equal(empty.tier, "NOT_READY");
  assert.ok(empty.factors.some((f) => f.factor === "no_documents_uploaded" && f.severity === "blocker"));
});

test("blockers cap readiness tier regardless of completed docs and warnings never override blockers", () => {
  const sigBlocker = evaluateClaimReadiness({
    requiredTotal: 2,
    missingRequiredCount: 0,
    documents: [
      {
        docType: "discharge_summary",
        ocrStatus: OcrStatus.COMPLETED,
        needsReview: false,
        userConfirmed: false,
        extractedJson: {},
        checks: [{ checkKey: "signature", status: CheckStatus.found }],
      },
      {
        docType: "itemized_bill",
        ocrStatus: OcrStatus.COMPLETED,
        needsReview: true,
        userConfirmed: false,
        extractedJson: {},
        checks: [{ checkKey: "signature", status: CheckStatus.missing }],
      },
    ],
  });

  assert.equal(sigBlocker.tier, "FIX_FIRST");
  assert.ok(
    sigBlocker.factors.some(
      (f) => f.factor === "missing_or_placeholder_signature" && f.severity === "blocker" && f.howToFix.length > 0
    )
  );

  // Two hard blockers + several warnings should still result in NOT_READY (warnings cannot override blockers)
  const multiBlocker = evaluateClaimReadiness({
    requiredTotal: 4,
    missingRequiredCount: 2,
    documents: [
      {
        docType: "itemized_bill",
        ocrStatus: OcrStatus.REUPLOAD_REQUIRED,
        needsReview: true,
        userConfirmed: false,
        extractedJson: { billTotalMismatch: true },
        checks: [
          { checkKey: "signature", status: CheckStatus.missing },
          { checkKey: "bill_total_mismatch", status: CheckStatus.missing },
        ],
      },
    ],
  });

  assert.equal(multiBlocker.tier, "NOT_READY");
  assert.ok(multiBlocker.factors.filter((f) => f.severity === "blocker").length >= 2);
});

test("warnings adjust score within READY tier and waiting/sub-limit alerts stay in policyRiskAlerts", () => {
  const clean = evaluateClaimReadiness({
    requiredTotal: 1,
    missingRequiredCount: 0,
    documents: [
      {
        docType: "discharge_summary",
        ocrStatus: OcrStatus.COMPLETED,
        needsReview: false,
        userConfirmed: false,
        extractedJson: {},
        checks: [{ checkKey: "signature", status: CheckStatus.found }],
      },
    ],
  });

  const warned = evaluateClaimReadiness({
    requiredTotal: 1,
    missingRequiredCount: 0,
    waitingPeriodAlerts: ["Initial 30-day waiting period review advised"],
    subLimitAlerts: ["Room rent exceeded policy 1% SI cap"],
    documents: [
      {
        docType: "discharge_summary",
        ocrStatus: OcrStatus.COMPLETED,
        needsReview: false,
        userConfirmed: false,
        extractedJson: { billTotalMismatch: true, aiMissingItems: ["Doctor reg number"] },
        checks: [
          { checkKey: "signature", status: CheckStatus.uncertain },
          { checkKey: "bill_total_mismatch", status: CheckStatus.missing },
        ],
      },
    ],
  });

  assert.equal(clean.tier, "READY");
  assert.equal(warned.tier, "READY");
  assert.ok(warned.readinessScore < clean.readinessScore);
  assert.ok(warned.factors.every((f) => f.severity === "warning"));
  assert.ok(warned.factors.some((f) => f.factor === "uncertain_signature"));
  assert.ok(warned.factors.some((f) => f.factor === "bill_total_mismatch"));
  assert.equal(warned.policyRiskAlerts.length, 2);
  assert.ok(!warned.factors.some((f) => f.factor.includes("waiting") || f.factor.includes("sub")));
});
