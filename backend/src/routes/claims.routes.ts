import crypto from "crypto";
import path from "path";
import { Router } from "express";
import { ClaimStatus, ClaimType, OcrStatus, UserRole } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { requireAuth } from "../middleware/auth";
import { HttpError } from "../middleware/errorHandler";
import { documentUpload } from "../middleware/upload";
import { enqueueOcrJob } from "../queues/ocr.queue";
import { getClaimAcceptanceEvaluation, recomputeClaimAudit } from "../services/audit.service";
import { buildSanitizedClaimHistory } from "../services/history.service";
import { compileClaimPacketPdf } from "../services/packet.service";
import { ChecklistDocRule } from "../services/classification.service";
import { computeLiveClaimChecklist } from "./checklists.routes";
import { callGeminiWithMaskedText } from "../services/piiMasker.service";
import { runInsuranceRulesEngine } from "../services/rulesEngine.service";
import { formatDocumentChecksResponse } from "../services/signature.service";
import {
  createSignedPreviewUrl,
  downloadDecryptedObject,
  uploadEncryptedObject,
  verifyLocalPreviewToken,
} from "../services/storage.service";
import { serializeJson } from "../utils/serialize";

export const claimsRouter = Router();

async function assertClaimAccess(claimId: string, userId: string, role: UserRole) {
  const claim = await prisma.claim.findUnique({ where: { id: claimId } });
  if (!claim) throw new HttpError(404, "Claim not found");
  if (role !== UserRole.ADMIN && claim.userId !== userId) {
    throw new HttpError(403, "Forbidden: you do not own this claim");
  }
  return claim;
}

/**
 * Local encrypted file preview endpoint (validates short-lived signed JWT token).
 */
claimsRouter.get("/documents/preview", async (req, res, next) => {
  try {
    const token = String(req.query.token ?? "");
    if (!token) throw new HttpError(400, "Missing preview token");

    const decoded = verifyLocalPreviewToken(token);
    const bytes = await downloadDecryptedObject(decoded.objectKey);
    res.setHeader("Content-Type", decoded.mimeType);
    res.setHeader("Cache-Control", "no-store");
    res.send(bytes);
  } catch {
    next(new HttpError(401, "Invalid or expired preview token"));
  }
});

/**
 * Stateless payout calculator endpoint (mirrors Frontend Payout Calculator)
 */
claimsRouter.post("/payout-estimate", (req, res, next) => {
  try {
    const body = z
      .object({
        totalHospitalBillRupees: z.number().nonnegative(),
        sumInsuredRupees: z.number().positive(),
        policyRoomCapPerDayRupees: z.number().nonnegative(),
        actualRoomRentPerDayRupees: z.number().nonnegative(),
        hospitalStayDays: z.number().int().positive().default(1),
        copayPct: z.number().min(0).max(100).default(0),
        consumablesRupees: z.number().nonnegative().default(0),
        deductibleRupees: z.number().nonnegative().default(0),
      })
      .parse(req.body);

    const totalPaise = Math.round(body.totalHospitalBillRupees * 100);
    const consumablesPaise = Math.round(body.consumablesRupees * 100);
    const remainingPaise = Math.max(0, totalPaise - consumablesPaise);

    const result = runInsuranceRulesEngine({
      lineItems: [
        ...(consumablesPaise > 0
          ? [
              {
                page: 1,
                description: "Medical Consumables / Gloves / Syringes",
                qty: 1,
                ratePaise: consumablesPaise,
                amountPaise: consumablesPaise,
                minConfidence: 1,
                rowText: "Consumables",
              },
            ]
          : []),
        {
          page: 1,
          description: "Hospital Room & Associated Treatment Charges",
          qty: body.hospitalStayDays,
          ratePaise: Math.round(remainingPaise / body.hospitalStayDays),
          amountPaise: remainingPaise,
          minConfidence: 1,
          rowText: "Hospitalization",
        },
      ],
      overrideTotalBilledPaise: totalPaise,
      billedRoomRatePerDayPaise: Math.round(body.actualRoomRentPerDayRupees * 100),
      policy: {
        sumInsuredPaise: BigInt(Math.round(body.sumInsuredRupees * 100)),
        inceptionDate: new Date("2020-01-01"),
        roomRentCapPaise: BigInt(Math.round(body.policyRoomCapPerDayRupees * 100)),
        copayPct: body.copayPct,
        deductiblePaise: BigInt(Math.round(body.deductibleRupees * 100)),
        subLimitsJson: {},
        waitingPeriodsJson: {},
      },
      nonPayableRules: [
        {
          listNumber: 2,
          slNo: 1,
          itemName: "Non-Payable Consumables",
          category: "Consumables",
          keywords: ["consumables", "gloves", "syringes"],
        },
      ],
    });

    res.json({
      totalHospitalBillRupees: Number(result.totalBilledPaise) / 100,
      roomRentProportionateDeductionRupees: Number(result.roomRentDeductionPaise) / 100,
      nonPayableConsumablesRupees: Number(result.nonPayableDeductionPaise) / 100,
      copayShareRupees: Number(result.copayDeductionPaise) / 100,
      deductibleRupees: Number(result.deductibleAppliedPaise) / 100,
      expectedNetBankCreditRupees: Number(result.estimatedPayablePaise) / 100,
      proportionateCutRatio: result.proportionateCutRatio,
    });
  } catch (err) {
    next(err);
  }
});

// Authenticated Claim routes below
claimsRouter.use("/claims", requireAuth);

claimsRouter.get("/claims", async (req, res, next) => {
  try {
    const claims = await prisma.claim.findMany({
      where: { userId: req.user!.userId },
      include: {
        documents: {
          select: {
            id: true,
            docType: true,
            originalFilename: true,
            ocrStatus: true,
            needsReview: true,
            pageCount: true,
            version: true,
            createdAt: true,
          },
        },
        audits: {
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
      orderBy: { createdAt: "desc" },
    });
    res.json({ claims: serializeJson(claims) });
  } catch (err) {
    next(err);
  }
});

/**
 * Zero-PII scan & audit history derived from operational logs and alert events
 */
claimsRouter.get("/claims/history", async (req, res, next) => {
  try {
    const claims = await prisma.claim.findMany({
      where: { userId: req.user!.userId },
      include: {
        documents: {
          select: {
            id: true,
            docType: true,
            originalFilename: true,
            ocrStatus: true,
            version: true,
            needsReview: true,
            errorCode: true,
            createdAt: true,
            updatedAt: true,
          },
          orderBy: { createdAt: "asc" },
        },
        audits: {
          select: {
            id: true,
            totalBilledPaise: true,
            estimatedPayablePaise: true,
            nonPayableDeductionPaise: true,
            roomRentDeductionPaise: true,
            copayDeductionPaise: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
        alerts: {
          select: {
            id: true,
            alertKey: true,
            severity: true,
            title: true,
            message: true,
            readAt: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
          take: 20,
        },
      },
      orderBy: { updatedAt: "desc" },
      take: 25,
    });

    res.json({ history: buildSanitizedClaimHistory(claims) });
  } catch (err) {
    next(err);
  }
});

claimsRouter.post("/claims", async (req, res, next) => {
  try {
    const body = z
      .object({
        insurerCode: z.string().min(2).max(50),
        claimType: z.nativeEnum(ClaimType).default(ClaimType.REIMBURSEMENT),
        policyId: z.string().uuid().optional(),
        hospitalName: z.string().max(150).optional(),
      })
      .parse(req.body);

    if (body.policyId) {
      const policy = await prisma.policy.findUnique({ where: { id: body.policyId } });
      if (!policy || policy.userId !== req.user!.userId) {
        throw new HttpError(403, "Forbidden: policy does not belong to you");
      }
    }

    const claim = await prisma.claim.create({
      data: {
        userId: req.user!.userId,
        insurerCode: body.insurerCode.toUpperCase(),
        claimType: body.claimType,
        policyId: body.policyId ?? null,
        hospitalName: body.hospitalName ?? null,
        status: ClaimStatus.DRAFT,
      },
    });
    res.status(201).json({ claim: serializeJson(claim) });
  } catch (err) {
    next(err);
  }
});

claimsRouter.get("/claims/:claimId", async (req, res, next) => {
  try {
    await assertClaimAccess(req.params.claimId, req.user!.userId, req.user!.role);

    const claim = await prisma.claim.findUnique({
      where: { id: req.params.claimId },
      include: {
        policy: true,
        documents: {
          include: { checks: true },
          orderBy: { createdAt: "asc" },
        },
        audits: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });
    res.json({ claim: serializeJson(claim) });
  } catch (err) {
    next(err);
  }
});

/**
 * Upload medical document -> store encrypted -> create ClaimDocument (PENDING) -> enqueue OCR job
 */
claimsRouter.post(
  "/claims/:claimId/documents",
  documentUpload.single("file"),
  async (req, res, next) => {
    try {
      const claimId = String(req.params.claimId);
      const claim = await assertClaimAccess(claimId, req.user!.userId, req.user!.role);
      if (!req.file) {
        throw new HttpError(400, "Missing file upload field 'file'");
      }

      const explicitDocType =
        typeof req.body?.docType === "string" && req.body.docType.trim()
          ? req.body.docType.trim()
          : "unknown";

      const ext = path.extname(req.file.originalname).toLowerCase() || ".bin";
      const objectKey = `claims/${claim.id}/${crypto.randomUUID()}${ext}`;

      await uploadEncryptedObject(objectKey, req.file.buffer, req.file.mimetype);

      const doc = await prisma.claimDocument.create({
        data: {
          claimId: claim.id,
          s3ObjectKey: objectKey,
          originalFilename: req.file.originalname,
          mimeType: req.file.mimetype,
          fileSizeBytes: req.file.size,
          docType: explicitDocType,
          version: 1,
          ocrStatus: OcrStatus.PENDING,
        },
      });

      await prisma.claim.update({
        where: { id: claim.id },
        data: { status: ClaimStatus.OCR_PROCESSING },
      });

      const jobId = await enqueueOcrJob({
        claimId: claim.id,
        claimDocumentId: doc.id,
        userId: claim.userId,
        documentVersion: doc.version,
        explicitDocType,
      });

      res.status(202).json({
        document: serializeJson(doc),
        jobId,
        status: "OCR_PROCESSING",
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Re-upload replacement document (increments document version so W8 alerts re-trigger cleanly)
 */
claimsRouter.post(
  "/claims/:claimId/documents/:docId/reupload",
  documentUpload.single("file"),
  async (req, res, next) => {
    try {
      const claimId = String(req.params.claimId);
      const claim = await assertClaimAccess(claimId, req.user!.userId, req.user!.role);
      const existingDoc = await prisma.claimDocument.findUnique({
        where: { id: String(req.params.docId) },
      });
      if (!existingDoc || existingDoc.claimId !== claim.id) {
        throw new HttpError(404, "Document not found");
      }
      if (!req.file) {
        throw new HttpError(400, "Missing file upload field 'file'");
      }

      const ext = path.extname(req.file.originalname).toLowerCase() || ".bin";
      const objectKey = `claims/${claim.id}/${crypto.randomUUID()}${ext}`;
      await uploadEncryptedObject(objectKey, req.file.buffer, req.file.mimetype);

      const nextVersion = existingDoc.version + 1;
      const updated = await prisma.claimDocument.update({
        where: { id: existingDoc.id },
        data: {
          s3ObjectKey: objectKey,
          originalFilename: req.file.originalname,
          mimeType: req.file.mimetype,
          fileSizeBytes: req.file.size,
          version: nextVersion,
          ocrStatus: OcrStatus.PENDING,
          needsReview: false,
          reviewReasons: [],
          userConfirmed: false,
          errorCode: null,
        },
      });

      await prisma.claim.update({
        where: { id: claim.id },
        data: { status: ClaimStatus.OCR_PROCESSING },
      });

      const jobId = await enqueueOcrJob({
        claimId: claim.id,
        claimDocumentId: updated.id,
        userId: claim.userId,
        documentVersion: nextVersion,
        explicitDocType: existingDoc.docType,
      });

      res.status(202).json({
        document: serializeJson(updated),
        jobId,
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * W7: Return per-document checks with normalized 0..1 boxes, status, reason, and confidence.
 */
claimsRouter.get("/claims/:claimId/documents/:docId/checks", async (req, res, next) => {
  try {
    await assertClaimAccess(req.params.claimId, req.user!.userId, req.user!.role);

    const doc = await prisma.claimDocument.findUnique({
      where: { id: req.params.docId },
      include: { checks: { orderBy: { createdAt: "desc" } } },
    });
    if (!doc || doc.claimId !== req.params.claimId) {
      throw new HttpError(404, "Document not found");
    }

    res.json(formatDocumentChecksResponse(doc.id, doc.docType, doc.checks));
  } catch (err) {
    next(err);
  }
});

/**
 * User confirms flagged document lines, totals, uncertain signature, or not_checked signature
 */
claimsRouter.post("/claims/:claimId/documents/:docId/confirm", async (req, res, next) => {
  try {
    await assertClaimAccess(req.params.claimId, req.user!.userId, req.user!.role);

    const doc = await prisma.claimDocument.findUnique({ where: { id: req.params.docId } });
    if (!doc || doc.claimId !== req.params.claimId) {
      throw new HttpError(404, "Document not found");
    }

    const updated = await prisma.claimDocument.update({
      where: { id: doc.id },
      data: { userConfirmed: true },
    });

    const audit = await recomputeClaimAudit(req.params.claimId);
    res.json({
      document: serializeJson(updated),
      claimStatus: audit?.claimStatus,
      audit: serializeJson(audit?.audit),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Live per-claim checklist progress (matches Live Claim Audit UI)
 */
claimsRouter.get("/claims/:claimId/checklist", async (req, res, next) => {
  try {
    const claim = await assertClaimAccess(req.params.claimId, req.user!.userId, req.user!.role);

    const [checklist, documents] = await Promise.all([
      prisma.insurerChecklist.findUnique({
        where: {
          insurerCode_claimType: {
            insurerCode: claim.insurerCode,
            claimType: claim.claimType,
          },
        },
      }),
      prisma.claimDocument.findMany({
        where: { claimId: claim.id },
        include: { checks: true },
        orderBy: { createdAt: "asc" },
      }),
    ]);

    const requiredDocs = (checklist?.requiredDocsJson as unknown as ChecklistDocRule[]) ?? [];
    const live = computeLiveClaimChecklist(requiredDocs, documents);

    res.json({
      claimId: claim.id,
      insurerCode: claim.insurerCode,
      claimType: claim.claimType,
      claimStatus: claim.status,
      ruleVersion: checklist?.ruleVersion ?? "v1.0",
      ...live,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Short-lived signed URL for document preview (ownership-verified)
 */
claimsRouter.get("/claims/:claimId/documents/:docId/preview-url", async (req, res, next) => {
  try {
    await assertClaimAccess(req.params.claimId, req.user!.userId, req.user!.role);

    const doc = await prisma.claimDocument.findUnique({ where: { id: req.params.docId } });
    if (!doc || doc.claimId !== req.params.claimId) {
      throw new HttpError(404, "Document not found");
    }

    const signed = await createSignedPreviewUrl(doc.s3ObjectKey, doc.id, doc.mimeType);
    res.setHeader("Cache-Control", "no-store");
    res.json(signed);
  } catch (err) {
    next(err);
  }
});

claimsRouter.get("/claims/:claimId/audit", async (req, res, next) => {
  try {
    await assertClaimAccess(req.params.claimId, req.user!.userId, req.user!.role);
    const audit = await prisma.claimAudit.findFirst({
      where: { claimId: req.params.claimId },
      orderBy: { createdAt: "desc" },
    });
    if (!audit) {
      const fresh = await recomputeClaimAudit(req.params.claimId);
      const serialized = serializeJson(fresh?.audit) as Record<string, unknown> | null;
      res.json({
        audit: serialized
          ? {
              ...serialized,
              acceptancePossibilityPct: fresh?.acceptance.acceptancePossibilityPct,
              acceptanceMaxCapPct: fresh?.acceptance.maxCapPct,
              acceptanceBand: fresh?.acceptance.band,
              acceptanceFactors: fresh?.acceptance.factors,
            }
          : null,
        claimStatus: fresh?.claimStatus,
      });
      return;
    }
    const waitingAlerts = Array.isArray(audit.waitingPeriodAlertsJson)
      ? audit.waitingPeriodAlertsJson.length
      : 0;
    const acceptance = await getClaimAcceptanceEvaluation(req.params.claimId, waitingAlerts);
    const serialized = serializeJson(audit) as Record<string, unknown>;
    res.json({
      audit: {
        ...serialized,
        ...(acceptance
          ? {
              acceptancePossibilityPct: acceptance.acceptancePossibilityPct,
              acceptanceMaxCapPct: acceptance.maxCapPct,
              acceptanceBand: acceptance.band,
              acceptanceFactors: acceptance.factors,
            }
          : {}),
      },
    });
  } catch (err) {
    next(err);
  }
});

claimsRouter.post("/claims/:claimId/audit/run", async (req, res, next) => {
  try {
    await assertClaimAccess(req.params.claimId, req.user!.userId, req.user!.role);
    const fresh = await recomputeClaimAudit(req.params.claimId);
    const serialized = serializeJson(fresh?.audit) as Record<string, unknown> | null;
    res.json({
      audit: serialized
        ? {
            ...serialized,
            acceptancePossibilityPct: fresh?.acceptance.acceptancePossibilityPct,
            acceptanceMaxCapPct: fresh?.acceptance.maxCapPct,
            acceptanceBand: fresh?.acceptance.band,
            acceptanceFactors: fresh?.acceptance.factors,
          }
        : null,
      claimStatus: fresh?.claimStatus,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Stage 5: Compile final PDF claim packet in insurer-specified order
 */
claimsRouter.get("/claims/:claimId/packet", async (req, res, next) => {
  try {
    const claim = await assertClaimAccess(req.params.claimId, req.user!.userId, req.user!.role);

    const docs = await prisma.claimDocument.findMany({
      where: { claimId: claim.id, ocrStatus: OcrStatus.COMPLETED },
    });
    if (docs.length === 0) {
      throw new HttpError(400, "No verified documents available to assemble claim packet.");
    }

    const checklist = await prisma.insurerChecklist.findUnique({
      where: {
        insurerCode_claimType: {
          insurerCode: claim.insurerCode,
          claimType: claim.claimType,
        },
      },
    });
    const packetOrder = (checklist?.packetOrderJson as string[]) ?? [
      "discharge_summary",
      "itemized_bill",
      "payment_receipts",
      "claim_form_part_a_b",
      "pharmacy_receipt",
      "lab_reports",
      "id_card",
    ];

    const pdfBuffer = await compileClaimPacketPdf({
      claimId: claim.id,
      insurerCode: claim.insurerCode,
      claimType: claim.claimType,
      packetOrder,
      documents: docs,
    });

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="claimsaathi-packet-${claim.id}.pdf"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
});

/**
 * Stage 3: Optional policy/claim Q&A with PII masking before any Gemini call
 */
claimsRouter.post("/claims/:claimId/qa", async (req, res, next) => {
  try {
    const claim = await assertClaimAccess(req.params.claimId, req.user!.userId, req.user!.role);
    const { question } = z.object({ question: z.string().min(3).max(500) }).parse(req.body);

    const [audit, docs] = await Promise.all([
      prisma.claimAudit.findFirst({
        where: { claimId: claim.id },
        orderBy: { createdAt: "desc" },
      }),
      prisma.claimDocument.findMany({
        where: { claimId: claim.id },
        include: { checks: { where: { checkKey: "signature" } } },
        orderBy: { createdAt: "asc" },
      }),
    ]);

    const docSummaries = docs
      .map((d) => {
        const ext = (d.extractedJson ?? {}) as {
          hospitalName?: string | null;
          aiMissingItems?: string[];
          rejectionReason?: string;
        };
        const missingList =
          Array.isArray(ext.aiMissingItems) && ext.aiMissingItems.length > 0
            ? `, missing=[${ext.aiMissingItems.join("; ")}]`
            : "";
        const hospPart = ext.hospitalName ? `, hospital="${ext.hospitalName}"` : "";
        const rejectPart = ext.rejectionReason ? `, reason="${ext.rejectionReason}"` : "";
        return `${d.docType}(ocr=${d.ocrStatus}, sig=${d.checks[0]?.status ?? "unknown"}${hospPart}${missingList}${d.errorCode ? `, err=${d.errorCode}` : ""}${rejectPart})`;
      })
      .join("; ");

    const waitingAlertsCount = Array.isArray(audit?.waitingPeriodAlertsJson)
      ? audit.waitingPeriodAlertsJson.length
      : 0;
    const acceptance = await getClaimAcceptanceEvaluation(claim.id, waitingAlertsCount);

    const summaryContext = `Claim ${claim.id} (${claim.insurerCode} ${claim.claimType}), status=${claim.status}, acceptancePossibilityPct=${acceptance?.acceptancePossibilityPct ?? "unknown"}% (max 99%), band=${acceptance?.band ?? "unknown"}, hospital=${claim.hospitalName ?? "unknown"}, diagnosis=${claim.diagnosis ?? "unknown"}, documents=[${docSummaries || "none"}], summary=${audit?.grievanceSummary ?? "none"}`;
    const geminiReply = await callGeminiWithMaskedText(summaryContext, question);

    if (!geminiReply) {
      res.json({
        answer:
          audit?.grievanceSummary ??
          "Gemini API key is not configured. Review your deterministic audit breakdown above.",
        maskedPiiCount: 0,
        mode: "deterministic-fallback",
      });
      return;
    }

    res.json({
      answer: geminiReply.output,
      maskedPiiCount: geminiReply.maskedCount,
      mode: "gemini-pii-masked",
    });
  } catch (err) {
    next(err);
  }
});
