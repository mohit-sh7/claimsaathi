import { CheckStatus, ClaimStatus, OcrStatus, Prisma } from "@prisma/client";
import { prisma } from "../db/prisma";
import { evaluateClaimReadiness } from "./acceptanceScore.service";
import { ChecklistDocRule } from "./classification.service";
import { ParsedBillItem } from "./billParser.service";
import { classifyUnmatchedNonPayablesWithLlm } from "./llmAssist.service";
import { matchNonPayableRule, runInsuranceRulesEngine } from "./rulesEngine.service";

export async function recomputeClaimAudit(
  claimId: string,
  options: { finalizeDocIds?: string[] } = {}
) {
  const finalizeSet = new Set(options.finalizeDocIds ?? []);
  const claim = await prisma.claim.findUnique({
    where: { id: claimId },
    include: {
      policy: true,
      documents: {
        include: { checks: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!claim) return null;

  const effectiveStatus = (d: { id: string; ocrStatus: OcrStatus }): OcrStatus =>
    finalizeSet.has(d.id) ? OcrStatus.COMPLETED : d.ocrStatus;

  const checklist = await prisma.insurerChecklist.findUnique({
    where: {
      insurerCode_claimType: {
        insurerCode: claim.insurerCode,
        claimType: claim.claimType,
      },
    },
  });

  const requiredDocs = (checklist?.requiredDocsJson as unknown as ChecklistDocRule[]) ?? [];
  const nonPayableRules = await prisma.irdaiNonPayable.findMany();

  // 1. Checklist completeness + legibility + signature checks across documents
  const missingChecklist: Array<{ docType: string; label: string; reason: string }> = [];
  const legibilityAlerts: Array<{
    documentId: string;
    docType: string;
    status: string;
    reasons: string[];
  }> = [];

  const completedDocs = claim.documents.filter((d) => effectiveStatus(d) === OcrStatus.COMPLETED);
  const presentDocTypes = new Set(completedDocs.map((d) => d.docType));

  for (const reqDoc of requiredDocs) {
    if (reqDoc.required && !presentDocTypes.has(reqDoc.docType)) {
      missingChecklist.push({
        docType: reqDoc.docType,
        label: reqDoc.label,
        reason: `Required document '${reqDoc.label}' has not been uploaded or verified yet.`,
      });
    }
  }

  let hasActionRequired = missingChecklist.length > 0;
  let anyPendingOrProcessing = false;

  const aggregatedLineItems: ParsedBillItem[] = [];
  let billedRoomRatePerDayPaise: number | null = null;
  let overrideTotalBilledPaise = 0;
  let inferredHospitalName = claim.hospitalName;
  let inferredAdmissionDate = claim.admissionDate;
  let inferredDischargeDate = claim.dischargeDate;
  let inferredDiagnosis = claim.diagnosis;

  for (const doc of claim.documents) {
    const docStatus = effectiveStatus(doc);
    if (docStatus === OcrStatus.PENDING || docStatus === OcrStatus.PROCESSING) {
      anyPendingOrProcessing = true;
      continue;
    }

    if (docStatus === OcrStatus.REUPLOAD_REQUIRED || docStatus === OcrStatus.FAILED) {
      hasActionRequired = true;
      const ext = (doc.extractedJson ?? {}) as { rejectionReason?: string };
      const reasonMsg =
        doc.errorCode === "NON_MEDICAL_OR_IRRELEVANT_DOCUMENT"
          ? ext.rejectionReason ??
            "Uploaded file does not appear to be a medical or health insurance document."
          : "Document could not be read clearly. Please upload a sharper photo or valid PDF.";
      legibilityAlerts.push({
        documentId: doc.id,
        docType: doc.docType,
        status: doc.errorCode === "NON_MEDICAL_OR_IRRELEVANT_DOCUMENT" ? "non_medical_document" : docStatus,
        reasons: [reasonMsg],
      });
      continue;
    }

    const userVisibleReasons = ((doc.reviewReasons as string[]) ?? []).filter(
      (r) => r !== "signature_detector_unavailable"
    );

    if (doc.needsReview && !doc.userConfirmed && userVisibleReasons.length > 0) {
      hasActionRequired = true;
      legibilityAlerts.push({
        documentId: doc.id,
        docType: doc.docType,
        status: "needs_review",
        reasons: userVisibleReasons,
      });
    }

    const sigCheck = doc.checks.find((c) => c.checkKey === "signature");
    if (sigCheck) {
      if (sigCheck.status === CheckStatus.missing) {
        hasActionRequired = true;
        legibilityAlerts.push({
          documentId: doc.id,
          docType: doc.docType,
          status: "signature_missing",
          reasons: [sigCheck.reason ?? "Required signature is missing."],
        });
      } else if (sigCheck.status === CheckStatus.uncertain && !doc.userConfirmed) {
        hasActionRequired = true;
        legibilityAlerts.push({
          documentId: doc.id,
          docType: doc.docType,
          status: "signature_uncertain",
          reasons: [sigCheck.reason ?? "Signature confidence is low; please confirm."],
        });
      }
    }

    const extracted = (doc.extractedJson ?? {}) as {
      lineItems?: ParsedBillItem[];
      billedRoomRatePerDayPaise?: number | null;
      printedTotalPaise?: number | null;
      hospitalName?: string | null;
      admissionDate?: string | null;
      dischargeDate?: string | null;
      diagnosis?: string | null;
      aiMissingItems?: string[];
    };

    if (
      Array.isArray(extracted.aiMissingItems) &&
      extracted.aiMissingItems.length > 0 &&
      !doc.userConfirmed
    ) {
      hasActionRequired = true;
      legibilityAlerts.push({
        documentId: doc.id,
        docType: doc.docType,
        status: "missing_details",
        reasons: extracted.aiMissingItems,
      });
    }

    if (Array.isArray(extracted.lineItems)) {
      aggregatedLineItems.push(...extracted.lineItems);
    }
    if (extracted.billedRoomRatePerDayPaise && !billedRoomRatePerDayPaise) {
      billedRoomRatePerDayPaise = extracted.billedRoomRatePerDayPaise;
    }
    if (doc.docType === "itemized_bill" && extracted.printedTotalPaise) {
      overrideTotalBilledPaise += extracted.printedTotalPaise;
    }
    if (!inferredHospitalName && extracted.hospitalName) inferredHospitalName = extracted.hospitalName;
    if (!inferredAdmissionDate && extracted.admissionDate) {
      inferredAdmissionDate = new Date(extracted.admissionDate);
    }
    if (!inferredDischargeDate && extracted.dischargeDate) {
      inferredDischargeDate = new Date(extracted.dischargeDate);
    }
    if (!inferredDiagnosis && extracted.diagnosis) inferredDiagnosis = extracted.diagnosis;
  }

  // 2. Optional LLM classification ONLY on unmatched bill line descriptions (Stage 4)
  const unmatchedDescriptions = aggregatedLineItems
    .filter((item) => !matchNonPayableRule(item.description, nonPayableRules))
    .map((item) => item.description);

  const llmClassifications = await classifyUnmatchedNonPayablesWithLlm(unmatchedDescriptions);
  const llmNonPayableMatches = new Map<string, { category: string; reason: string }>();
  for (const c of llmClassifications) {
    if (c.isNonPayable) {
      llmNonPayableMatches.set(c.description.trim().toLowerCase(), {
        category: c.category,
        reason: c.reason,
      });
    }
  }

  // 3. Run Insurance Weigh-Against Rules Engine
  const engineResult = runInsuranceRulesEngine({
    lineItems: aggregatedLineItems,
    overrideTotalBilledPaise,
    billedRoomRatePerDayPaise,
    admissionDate: inferredAdmissionDate,
    diagnosis: inferredDiagnosis,
    policy: claim.policy
      ? {
          sumInsuredPaise: claim.policy.sumInsuredPaise,
          inceptionDate: claim.policy.inceptionDate,
          roomRentCapPaise: claim.policy.roomRentCapPaise,
          copayPct: Number(claim.policy.copayPct),
          deductiblePaise: claim.policy.deductiblePaise,
          subLimitsJson: (claim.policy.subLimitsJson as Record<string, unknown>) ?? {},
          waitingPeriodsJson: (claim.policy.waitingPeriodsJson as Record<string, unknown>) ?? {},
        }
      : null,
    nonPayableRules,
    llmNonPayableMatches,
  });

  // 3. Determine Claim Workflow Status
  let nextStatus: ClaimStatus = ClaimStatus.DRAFT;
  if (claim.documents.length === 0) {
    nextStatus = ClaimStatus.DRAFT;
  } else if (anyPendingOrProcessing) {
    nextStatus = ClaimStatus.OCR_PROCESSING;
  } else if (hasActionRequired) {
    nextStatus = ClaimStatus.ACTION_REQUIRED;
  } else {
    nextStatus = ClaimStatus.READY_TO_SUBMIT;
  }

  const audit = await prisma.$transaction(async (tx) => {
    if (finalizeSet.size > 0) {
      await tx.claimDocument.updateMany({
        where: { id: { in: Array.from(finalizeSet) } },
        data: { ocrStatus: OcrStatus.COMPLETED },
      });
    }

    await tx.claim.update({
      where: { id: claim.id },
      data: {
        status: nextStatus,
        hospitalName: inferredHospitalName,
        admissionDate: inferredAdmissionDate,
        dischargeDate: inferredDischargeDate,
        diagnosis: inferredDiagnosis,
      },
    });

    return tx.claimAudit.create({
      data: {
        claimId: claim.id,
        totalBilledPaise: engineResult.totalBilledPaise,
        nonPayableDeductionPaise: engineResult.nonPayableDeductionPaise,
        roomRentDeductionPaise: engineResult.roomRentDeductionPaise,
        copayDeductionPaise: engineResult.copayDeductionPaise + engineResult.deductibleAppliedPaise,
        estimatedPayablePaise: engineResult.estimatedPayablePaise,
        missingChecklistJson: missingChecklist as unknown as Prisma.InputJsonValue,
        legibilityAlertsJson: legibilityAlerts as unknown as Prisma.InputJsonValue,
        nonPayableItemsJson: engineResult.nonPayableItems as unknown as Prisma.InputJsonValue,
        waitingPeriodAlertsJson: [
          ...engineResult.waitingPeriodAlerts,
          ...engineResult.subLimitAlerts,
        ] as unknown as Prisma.InputJsonValue,
        grievanceSummary: engineResult.grievanceSummary,
      },
    });
  });

  const readiness = evaluateClaimReadiness({
    requiredTotal: requiredDocs.filter((r) => r.required).length,
    missingRequiredCount: missingChecklist.length,
    documents: claim.documents.map((d) => ({
      docType: d.docType,
      ocrStatus: effectiveStatus(d),
      needsReview: d.needsReview,
      userConfirmed: d.userConfirmed,
      extractedJson: d.extractedJson,
      checks: d.checks,
    })),
    waitingPeriodAlerts: engineResult.waitingPeriodAlerts,
    subLimitAlerts: engineResult.subLimitAlerts,
  });

  return {
    claimStatus: nextStatus,
    audit,
    engineResult,
    readiness,
  };
}

export async function getClaimReadinessEvaluation(
  claimId: string,
  waitingPeriodAlerts: string[] = [],
  subLimitAlerts: string[] = []
) {
  const claim = await prisma.claim.findUnique({
    where: { id: claimId },
    include: { documents: { include: { checks: true } } },
  });
  if (!claim) return null;

  const checklist = await prisma.insurerChecklist.findUnique({
    where: {
      insurerCode_claimType: {
        insurerCode: claim.insurerCode,
        claimType: claim.claimType,
      },
    },
  });
  const requiredDocs = (checklist?.requiredDocsJson as unknown as ChecklistDocRule[]) ?? [];
  const requiredOnly = requiredDocs.filter((r) => r.required);
  const completedTypes = new Set(
    claim.documents.filter((d) => d.ocrStatus === OcrStatus.COMPLETED).map((d) => d.docType)
  );
  const missingRequiredCount = requiredOnly.filter((r) => !completedTypes.has(r.docType)).length;

  return evaluateClaimReadiness({
    requiredTotal: requiredOnly.length,
    missingRequiredCount,
    documents: claim.documents,
    waitingPeriodAlerts,
    subLimitAlerts,
  });
}

/** @deprecated Use getClaimReadinessEvaluation */
export const getClaimAcceptanceEvaluation = getClaimReadinessEvaluation;
