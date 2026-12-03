import { CheckStatus, OcrStatus } from "@prisma/client";

export const MAX_ACCEPTANCE_PCT = 99;

export type AcceptanceBand = "HIGH" | "MODERATE" | "LOW" | "NOT_READY";

export interface AcceptanceFactor {
  factor: string;
  impactPct: number;
  reason: string;
}

export interface AcceptanceEvaluation {
  acceptancePossibilityPct: number;
  maxCapPct: number;
  band: AcceptanceBand;
  factors: AcceptanceFactor[];
}

export interface AcceptanceDocumentInput {
  docType: string;
  ocrStatus: OcrStatus;
  needsReview: boolean;
  userConfirmed: boolean;
  extractedJson: unknown;
  checks: Array<{ checkKey: string; status: CheckStatus }>;
}

export function calculateClaimAcceptancePossibility(params: {
  requiredTotal: number;
  missingRequiredCount: number;
  documents: AcceptanceDocumentInput[];
  waitingPeriodAlertsCount?: number;
}): AcceptanceEvaluation {
  const { requiredTotal, missingRequiredCount, documents, waitingPeriodAlertsCount = 0 } = params;

  if (documents.length === 0) {
    return {
      acceptancePossibilityPct: 0,
      maxCapPct: MAX_ACCEPTANCE_PCT,
      band: "NOT_READY",
      factors: [
        {
          factor: "no_documents_uploaded",
          impactPct: -MAX_ACCEPTANCE_PCT,
          reason: "No claim documents have been uploaded yet.",
        },
      ],
    };
  }

  let score = MAX_ACCEPTANCE_PCT;
  const factors: AcceptanceFactor[] = [];

  const completedValidDocs = documents.filter(
    (d) => d.ocrStatus === OcrStatus.COMPLETED && d.docType !== "irrelevant"
  );
  const processingDocs = documents.filter(
    (d) => d.ocrStatus === OcrStatus.PENDING || d.ocrStatus === OcrStatus.PROCESSING
  );
  const rejectedDocs = documents.filter(
    (d) => d.ocrStatus === OcrStatus.REUPLOAD_REQUIRED || d.ocrStatus === OcrStatus.FAILED
  );

  // 1. Missing required insurer checklist documents
  if (requiredTotal > 0 && missingRequiredCount > 0) {
    const deduction = Math.round((missingRequiredCount / requiredTotal) * 45);
    if (deduction > 0) {
      score -= deduction;
      factors.push({
        factor: "missing_required_documents",
        impactPct: -deduction,
        reason: `${missingRequiredCount} of ${requiredTotal} required insurer document(s) are missing or unverified.`,
      });
    }
  }

  // 2. Signature checks & placeholder detection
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

  if (sigMissingCount > 0) {
    const deduction = Math.min(36, sigMissingCount * 18);
    score -= deduction;
    factors.push({
      factor: "missing_or_placeholder_signature",
      impactPct: -deduction,
      reason: `${sigMissingCount} document(s) are missing a verified handwritten signature or contain placeholder text.`,
    });
  }

  if (sigUncertainCount > 0) {
    const deduction = Math.min(16, sigUncertainCount * 8);
    score -= deduction;
    factors.push({
      factor: "uncertain_signature",
      impactPct: -deduction,
      reason: `${sigUncertainCount} document(s) have low-confidence signatures needing user confirmation.`,
    });
  }

  if (rejectedDocs.length > 0) {
    const deduction = Math.min(40, rejectedDocs.length * 20);
    score -= deduction;
    factors.push({
      factor: "rejected_or_unreadable_documents",
      impactPct: -deduction,
      reason: `${rejectedDocs.length} uploaded file(s) failed domain or legibility checks and must be re-uploaded.`,
    });
  }

  if (billMismatchCount > 0) {
    const deduction = Math.min(24, billMismatchCount * 12);
    score -= deduction;
    factors.push({
      factor: "bill_total_mismatch",
      impactPct: -deduction,
      reason: `${billMismatchCount} bill document(s) have a printed total mismatch against line items.`,
    });
  }

  if (missingDetailsCount > 0) {
    const deduction = Math.min(20, missingDetailsCount * 8);
    score -= deduction;
    factors.push({
      factor: "missing_claim_details",
      impactPct: -deduction,
      reason: `${missingDetailsCount} document(s) are missing required claim/hospital details.`,
    });
  }

  if (waitingPeriodAlertsCount > 0) {
    const deduction = Math.min(44, waitingPeriodAlertsCount * 22);
    score -= deduction;
    factors.push({
      factor: "policy_waiting_period_or_sublimit",
      impactPct: -deduction,
      reason: `${waitingPeriodAlertsCount} waiting period or policy sub-limit alert(s) triggered.`,
    });
  }

  if (processingDocs.length > 0) {
    score -= 10;
    factors.push({
      factor: "ocr_still_processing",
      impactPct: -10,
      reason: `${processingDocs.length} document(s) are still being verified.`,
    });
  }

  // If zero valid medical documents completed yet, keep upper bound low (<= 15%)
  const upperCap = completedValidDocs.length === 0 ? 15 : MAX_ACCEPTANCE_PCT;
  const bounded = Math.max(5, Math.min(upperCap, score));

  let band: AcceptanceBand = "LOW";
  if (completedValidDocs.length === 0) {
    band = "NOT_READY";
  } else if (bounded >= 80) {
    band = "HIGH";
  } else if (bounded >= 50) {
    band = "MODERATE";
  } else {
    band = "LOW";
  }

  return {
    acceptancePossibilityPct: bounded,
    maxCapPct: MAX_ACCEPTANCE_PCT,
    band,
    factors,
  };
}
