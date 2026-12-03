import { Router } from "express";
import { CheckStatus, ClaimType, OcrStatus } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { HttpError } from "../middleware/errorHandler";
import {
  AcceptanceBand,
  AcceptanceFactor,
  calculateClaimAcceptancePossibility,
} from "../services/acceptanceScore.service";
import { ChecklistDocRule } from "../services/classification.service";

export const checklistsRouter = Router();

export interface LiveChecklistItem {
  docType: string;
  title: string;
  label: string;
  required: boolean;
  order: number;
  status: "PASSED" | "ACTION_REQUIRED" | "PROCESSING" | "MISSING";
  documentId: string | null;
  ocrStatus: OcrStatus | null;
  signatureStatus: CheckStatus | null;
  missingKeywords: string[];
  hospitalName?: string | null;
  aiMissingItems?: string[];
  aiNotes?: string | null;
  needsReview: boolean;
}

export function computeLiveClaimChecklist(
  requiredDocs: ChecklistDocRule[],
  documents: Array<{
    id: string;
    docType: string;
    ocrStatus: OcrStatus;
    needsReview: boolean;
    userConfirmed: boolean;
    extractedJson: unknown;
    checks: Array<{ checkKey: string; status: CheckStatus }>;
  }>
): {
  readinessPct: number;
  requiredTotal: number;
  requiredPassed: number;
  acceptancePossibilityPct: number;
  acceptanceMaxCapPct: number;
  acceptanceBand: AcceptanceBand;
  acceptanceFactors: AcceptanceFactor[];
  items: LiveChecklistItem[];
} {
  const sortedRules = [...requiredDocs].sort((a, b) => a.order - b.order);
  const items: LiveChecklistItem[] = [];

  for (const rule of sortedRules) {
    // Pick the most recent / best matching uploaded document for this docType
    const matchingDocs = documents.filter((d) => d.docType === rule.docType);
    const doc = matchingDocs.at(-1) ?? null;

    if (!doc) {
      items.push({
        docType: rule.docType,
        title: rule.label,
        label: rule.label,
        required: rule.required,
        order: rule.order,
        status: "MISSING",
        documentId: null,
        ocrStatus: null,
        signatureStatus: null,
        missingKeywords: [],
        needsReview: false,
      });
      continue;
    }

    const sigCheck = doc.checks.find((c) => c.checkKey === "signature") ?? null;
    const extracted = (doc.extractedJson ?? {}) as {
      missingKeywords?: string[];
      hospitalName?: string | null;
      aiMissingItems?: string[];
      aiNotes?: string | null;
    };
    const missingKeywords = Array.isArray(extracted.missingKeywords) ? extracted.missingKeywords : [];
    const aiMissingItems = Array.isArray(extracted.aiMissingItems) ? extracted.aiMissingItems : [];
    const hospitalName = typeof extracted.hospitalName === "string" ? extracted.hospitalName : null;
    const aiNotes = typeof extracted.aiNotes === "string" ? extracted.aiNotes : null;

    let status: LiveChecklistItem["status"] = "PROCESSING";
    if (doc.ocrStatus === OcrStatus.PENDING || doc.ocrStatus === OcrStatus.PROCESSING) {
      status = "PROCESSING";
    } else if (doc.ocrStatus === OcrStatus.REUPLOAD_REQUIRED || doc.ocrStatus === OcrStatus.FAILED) {
      status = "ACTION_REQUIRED";
    } else if (
      sigCheck?.status === CheckStatus.missing ||
      (sigCheck?.status === CheckStatus.uncertain && !doc.userConfirmed) ||
      (doc.needsReview && !doc.userConfirmed)
    ) {
      status = "ACTION_REQUIRED";
    } else {
      status = "PASSED";
    }

    items.push({
      docType: rule.docType,
      title: rule.label,
      label: rule.label,
      required: rule.required,
      order: rule.order,
      status,
      documentId: doc.id,
      ocrStatus: doc.ocrStatus,
      signatureStatus: sigCheck?.status ?? null,
      missingKeywords,
      hospitalName,
      aiMissingItems,
      aiNotes,
      needsReview: doc.needsReview,
    });
  }

  const requiredItems = items.filter((i) => i.required);
  const requiredPassed = requiredItems.filter((i) => i.status === "PASSED").length;
  const readinessPct =
    requiredItems.length > 0 ? Math.round((requiredPassed / requiredItems.length) * 100) : 100;

  const missingRequiredCount = requiredItems.filter((i) => i.ocrStatus !== OcrStatus.COMPLETED).length;
  const acceptance = calculateClaimAcceptancePossibility({
    requiredTotal: requiredItems.length,
    missingRequiredCount,
    documents,
  });

  return {
    readinessPct,
    requiredTotal: requiredItems.length,
    requiredPassed,
    acceptancePossibilityPct: acceptance.acceptancePossibilityPct,
    acceptanceMaxCapPct: acceptance.maxCapPct,
    acceptanceBand: acceptance.band,
    acceptanceFactors: acceptance.factors,
    items,
  };
}

/**
 * Public: List all supported insurers & claim types for frontend selection dropdowns
 */
checklistsRouter.get("/", async (_req, res, next) => {
  try {
    const checklists = await prisma.insurerChecklist.findMany({
      orderBy: [{ insurerCode: "asc" }, { claimType: "asc" }],
    });
    res.json({ checklists });
  } catch (err) {
    next(err);
  }
});

/**
 * Public: Fetch checklist rules for a specific insurer and claim type
 */
checklistsRouter.get("/:insurerCode/:claimType", async (req, res, next) => {
  try {
    const insurerCode = req.params.insurerCode.toUpperCase();
    const claimType = z.nativeEnum(ClaimType).parse(req.params.claimType.toUpperCase());

    const checklist = await prisma.insurerChecklist.findUnique({
      where: {
        insurerCode_claimType: { insurerCode, claimType },
      },
    });
    if (!checklist) {
      throw new HttpError(404, `Checklist not found for ${insurerCode} (${claimType})`);
    }
    res.json({ checklist });
  } catch (err) {
    next(err);
  }
});
