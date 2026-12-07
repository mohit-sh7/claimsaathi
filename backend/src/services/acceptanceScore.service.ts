import { CheckStatus, OcrStatus } from "@prisma/client";

export type ReadinessTier = "READY" | "FIX_FIRST" | "NOT_READY";
export type FactorSeverity = "blocker" | "warning";

export interface ReadinessFactor {
  factor: string;
  severity: FactorSeverity;
  reason: string;
  howToFix: string;
}

export interface PolicyRiskAlert {
  alert: string;
  severity: "warning" | "info";
  reason: string;
  howToFix: string;
}

export interface ReadinessEvaluation {
  tier: ReadinessTier;
  /** @deprecated Transitional indicator (0-100) for migration compatibility; never represents approval probability. */
  readinessScore: number;
  factors: ReadinessFactor[];
  policyRiskAlerts: PolicyRiskAlert[];
}

/** @deprecated Use ReadinessTier */
export type AcceptanceBand = ReadinessTier;
/** @deprecated Use ReadinessFactor */
export type AcceptanceFactor = ReadinessFactor;

export interface AcceptanceDocumentInput {
  docType: string;
  ocrStatus: OcrStatus;
  needsReview: boolean;
  userConfirmed: boolean;
  extractedJson: unknown;
  checks: Array<{ checkKey: string; status: CheckStatus }>;
}

function buildPolicyRiskAlerts(
  waitingPeriodAlerts: string[] = [],
  subLimitAlerts: string[] = []
): PolicyRiskAlert[] {
  const alerts: PolicyRiskAlert[] = [];
  for (const msg of waitingPeriodAlerts) {
    alerts.push({
      alert: "waiting_period_or_ped_risk",
      severity: "warning",
      reason: msg,
      howToFix:
        "Check your policy inception/PED clause; if this was an accidental emergency hospitalization, attach casualty/FIR or emergency admission notes.",
    });
  }
  for (const msg of subLimitAlerts) {
    alerts.push({
      alert: "policy_sublimit_risk",
      severity: "info",
      reason: msg,
      howToFix:
        "Review ailment sub-limits in your policy schedule so expected out-of-pocket deductions are clear before submission.",
    });
  }
  return alerts;
}

/**
 * Deterministic pre-submission claim readiness evaluator using hard blockers vs warnings.
 * Admissibility risks (waiting periods, sub-limits, PED) are returned separately in policyRiskAlerts.
 */
export function evaluateClaimReadiness(params: {
  requiredTotal: number;
  missingRequiredCount: number;
  documents: AcceptanceDocumentInput[];
  waitingPeriodAlerts?: string[];
  subLimitAlerts?: string[];
}): ReadinessEvaluation {
  const {
    requiredTotal,
    missingRequiredCount,
    documents,
    waitingPeriodAlerts = [],
    subLimitAlerts = [],
  } = params;

  const policyRiskAlerts = buildPolicyRiskAlerts(waitingPeriodAlerts, subLimitAlerts);

  if (documents.length === 0) {
    return {
      tier: "NOT_READY",
      readinessScore: 0,
      factors: [
        {
          factor: "no_documents_uploaded",
          severity: "blocker",
          reason: "No claim documents have been uploaded yet.",
          howToFix: "Upload at least your discharge summary, final itemized bill, or claim form to begin verification.",
        },
      ],
      policyRiskAlerts,
    };
  }

  const completedValidDocs = documents.filter(
    (d) => d.ocrStatus === OcrStatus.COMPLETED && d.docType !== "irrelevant"
  );
  const processingDocs = documents.filter(
    (d) => d.ocrStatus === OcrStatus.PENDING || d.ocrStatus === OcrStatus.PROCESSING
  );
  const rejectedDocs = documents.filter(
    (d) => d.ocrStatus === OcrStatus.REUPLOAD_REQUIRED || d.ocrStatus === OcrStatus.FAILED
  );

  const blockers: ReadinessFactor[] = [];
  const warnings: ReadinessFactor[] = [];

  // Hard Blocker 1: Missing required insurer checklist documents
  if (requiredTotal > 0 && missingRequiredCount > 0) {
    blockers.push({
      factor: "missing_required_documents",
      severity: "blocker",
      reason: `${missingRequiredCount} of ${requiredTotal} required insurer document(s) are missing or unverified.`,
      howToFix: "Upload clear scans or PDFs for every mandatory document listed in your insurer checklist.",
    });
  }

  let sigMissingCount = 0;
  let sigUncertainCount = 0;
  let billMismatchCount = 0;
  let missingDetailsCount = 0;

  for (const doc of completedValidDocs) {
    const sigCheck = doc.checks.find((c) => c.checkKey === "signature");
    const placeholderCheck = doc.checks.find((c) => c.checkKey === "placeholders");
    const mismatchCheck = doc.checks.find((c) => c.checkKey === "bill_total_mismatch");
    const ext = (doc.extractedJson ?? {}) as {
      missingKeywords?: string[];
      aiMissingItems?: string[];
      billTotalMismatch?: boolean;
    };

    if (sigCheck?.status === CheckStatus.missing || placeholderCheck) {
      sigMissingCount += 1;
    } else if (sigCheck?.status === CheckStatus.uncertain && !doc.userConfirmed) {
      sigUncertainCount += 1;
    }

    if (mismatchCheck || ext.billTotalMismatch) {
      billMismatchCount += 1;
    }

    const hasMissingText =
      (Array.isArray(ext.missingKeywords) && ext.missingKeywords.length > 0) ||
      (Array.isArray(ext.aiMissingItems) && ext.aiMissingItems.length > 0);
    if (hasMissingText && !doc.userConfirmed) {
      missingDetailsCount += 1;
    }
  }

  // Hard Blocker 2: Missing or placeholder signatures/stamps
  if (sigMissingCount > 0) {
    blockers.push({
      factor: "missing_or_placeholder_signature",
      severity: "blocker",
      reason: `${sigMissingCount} document(s) are missing a verified handwritten signature or contain placeholder text.`,
      howToFix: "Obtain the treating doctor's signature and official hospital seal on the document, then re-upload.",
    });
  }

  // Hard Blocker 3: Rejected or unreadable files
  if (rejectedDocs.length > 0) {
    blockers.push({
      factor: "rejected_or_unreadable_documents",
      severity: "blocker",
      reason: `${rejectedDocs.length} uploaded file(s) failed domain or legibility checks and must be re-uploaded.`,
      howToFix: "Replace rejected or blurry uploads with well-lit, uncropped medical/claim documents.",
    });
  }

  // Warnings (never elevate over blockers; adjust position within tier)
  if (sigUncertainCount > 0) {
    warnings.push({
      factor: "uncertain_signature",
      severity: "warning",
      reason: `${sigUncertainCount} document(s) have faint or uncertain signature marks needing visual confirmation.`,
      howToFix: "Inspect the highlighted signature box and either confirm it or upload a sharper scan.",
    });
  }

  if (billMismatchCount > 0) {
    warnings.push({
      factor: "bill_total_mismatch",
      severity: "warning",
      reason: `${billMismatchCount} bill document(s) show a difference between printed grand total and extracted line items.`,
      howToFix: "Check if discounts, taxes, or a cropped page affected the bill sum before submission.",
    });
  }

  if (missingDetailsCount > 0) {
    warnings.push({
      factor: "missing_claim_details",
      severity: "warning",
      reason: `${missingDetailsCount} document(s) are missing optional or secondary details flagged in review.`,
      howToFix: "Verify hospital name, dates, diagnosis, and insurer keywords, then confirm flagged details.",
    });
  }

  if (processingDocs.length > 0) {
    warnings.push({
      factor: "ocr_still_processing",
      severity: "warning",
      reason: `${processingDocs.length} document(s) are still being verified by OCR.`,
      howToFix: "Wait a few moments for OCR verification to finish.",
    });
  }

  const factors = [...blockers, ...warnings];
  let tier: ReadinessTier;
  let readinessScore: number;

  if (completedValidDocs.length === 0) {
    tier = "NOT_READY";
    readinessScore = processingDocs.length > 0 ? 15 : 10;
  } else if (blockers.length > 0) {
    const allRequiredMissing = requiredTotal > 0 && missingRequiredCount >= requiredTotal;
    if (allRequiredMissing || blockers.length >= 3) {
      tier = "NOT_READY";
      readinessScore = Math.max(10, 35 - blockers.length * 5 - warnings.length * 3);
    } else {
      tier = "FIX_FIRST";
      readinessScore = Math.max(40, 75 - blockers.length * 10 - warnings.length * 4);
    }
  } else {
    tier = "READY";
    readinessScore = Math.max(80, 100 - warnings.length * 5);
  }

  return {
    tier,
    readinessScore,
    factors,
    policyRiskAlerts,
  };
}

/** @deprecated Use evaluateClaimReadiness */
export const calculateClaimAcceptancePossibility = evaluateClaimReadiness;
