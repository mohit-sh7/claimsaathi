import { CheckStatus, ClaimStatus, OcrStatus, Prisma } from "@prisma/client";
import { DelayedError, Job, UnrecoverableError, Worker } from "bullmq";
import { env } from "../config/env";
import { logger, logOcrEvent } from "../config/logger";
import { prisma } from "../db/prisma";
import { createDeduplicatedAlert } from "../services/alert.service";
import { recomputeClaimAudit } from "../services/audit.service";
import { parseDocumentFields } from "../services/billParser.service";
import {
  ChecklistDocRule,
  classifyDocument,
  evaluateChecklistKeywords,
  getSignatureRuleForDocType,
} from "../services/classification.service";
import { callClaimSaathiOCR, OcrClientError } from "../services/ocr.client";
import { buildMistakeHighlightChecks } from "../services/highlightBoxes.service";
import { checkClaimDocumentRelevance, runSemanticChecklistAssist } from "../services/llmAssist.service";
import { evaluateSignatureSignal } from "../services/signature.service";
import { downloadDecryptedObject } from "../services/storage.service";
import { getRedisConnection, OCR_QUEUE_NAME, OcrJobPayload } from "./ocr.queue";

export async function processOcrJob(job: Job<OcrJobPayload>, token?: string): Promise<void> {
  const startedAt = Date.now();
  const { claimId, claimDocumentId, userId, documentVersion, explicitDocType } = job.data;

  const doc = await prisma.claimDocument.findUnique({
    where: { id: claimDocumentId },
    include: {
      claim: { include: { user: true } },
    },
  });

  if (!doc) {
    throw new UnrecoverableError(`ClaimDocument ${claimDocumentId} not found`);
  }

  await prisma.claimDocument.update({
    where: { id: doc.id },
    data: { ocrStatus: OcrStatus.PROCESSING, errorCode: null },
  });

  try {
    const fileBytes = await downloadDecryptedObject(doc.s3ObjectKey);

    const ocr = await callClaimSaathiOCR(fileBytes, doc.originalFilename, doc.mimeType, {
      includeBbox: true,
      detectSignatures: env.SIGNATURE_CHECK_ENABLED,
      domainPrecheck: "medical",
    });

    const elapsedMs = Date.now() - startedAt;

    // 0. Gatekeeper: Flag and stop processing if uploaded file is unrelated to medical / health insurance claims
    const relevance = await checkClaimDocumentRelevance(ocr.text, doc.originalFilename);
    if (!relevance.isRelevant) {
      await prisma.$transaction(async (tx) => {
        await tx.documentCheck.deleteMany({
          where: { claimDocumentId: doc.id },
        });
        await tx.claimDocument.update({
          where: { id: doc.id },
          data: {
            docType: "irrelevant",
            ocrStatus: OcrStatus.REUPLOAD_REQUIRED,
            ocrSource: ocr.source,
            confidence: ocr.confidence,
            pageCount: ocr.pageCount ?? (ocr.pages?.length || 1),
            needsReview: true,
            errorCode: "NON_MEDICAL_OR_IRRELEVANT_DOCUMENT",
            reviewReasons: ["non_medical_document"] as unknown as Prisma.InputJsonValue,
            extractedJson: {
              rejectedAsIrrelevant: true,
              detectedCategory: relevance.detectedCategory,
              rejectionReason: relevance.reason,
              checkedBy: relevance.checkedBy,
              missingKeywords: [],
              aiNotes: relevance.reason,
            } as unknown as Prisma.InputJsonValue,
            ocrSignals: Prisma.JsonNull,
          },
        });
        await tx.documentCheck.create({
          data: {
            claimDocumentId: doc.id,
            checkKey: "non_medical_document",
            status: CheckStatus.missing,
            confidence: 1,
            boxes: [
              {
                page: 1,
                x: 0.02,
                y: 0.02,
                w: 0.96,
                h: 0.96,
                label: `Rejected: ${relevance.detectedCategory}`,
                isDetection: false,
              },
            ] as unknown as Prisma.InputJsonValue,
            expectedRegion: Prisma.JsonNull,
            reason: relevance.reason,
            ruleVersion: "v1.0",
            modelVersion: relevance.checkedBy,
          },
        });
      });

      await createDeduplicatedAlert({
        userId,
        claimId,
        claimDocumentId: doc.id,
        documentVersion,
        alertKey: "non_medical_document",
        severity: "ACTION_REQUIRED",
        title: "Unrelated File Rejected — Upload Medical or Insurance Document",
        message: `${doc.originalFilename} was flagged as unrelated (${relevance.detectedCategory}): ${relevance.reason}`,
        userPhone: doc.claim.user.phone,
      });

      await recomputeClaimAudit(claimId);

      logOcrEvent("ocr_job_rejected_irrelevant", {
        claim_id: claimId,
        doc_id: claimDocumentId,
        http_status: 200,
        source: ocr.source,
        elapsed_ms: Date.now() - startedAt,
        code: "NON_MEDICAL_OR_IRRELEVANT_DOCUMENT",
      });
      return;
    }

    // Ops alert only if signature detector was unavailable; never surface to patient
    if (ocr.reviewReasons.includes("signature_detector_unavailable")) {
      logOcrEvent("signature_detector_unavailable", {
        claim_id: claimId,
        doc_id: claimDocumentId,
        elapsed_ms: elapsedMs,
        code: "SIGNATURE_DETECTOR_UNAVAILABLE",
      });
    }

    // 1. Classify document & check insurer checklist rules
    const docType = classifyDocument(ocr.text, doc.originalFilename, explicitDocType ?? doc.docType);
    const checklist = await prisma.insurerChecklist.findUnique({
      where: {
        insurerCode_claimType: {
          insurerCode: doc.claim.insurerCode,
          claimType: doc.claim.claimType,
        },
      },
    });
    const requiredDocs = (checklist?.requiredDocsJson as unknown as ChecklistDocRule[]) ?? [];
    const ruleVersion = checklist?.ruleVersion ?? "v1.0";
    const classResult = evaluateChecklistKeywords(ocr.text, docType, requiredDocs);

    // 2. Parse hospital bill table rows & fields deterministically
    const parsedFields = parseDocumentFields(ocr);

    // 3. Evaluate visual signature signal BEFORE AI assist so Gemini sees real ONNX signature status
    const sigRule = getSignatureRuleForDocType(docType, requiredDocs, ruleVersion);
    const sigResult = evaluateSignatureSignal(ocr, sigRule, {
      signatureCheckEnabled: env.SIGNATURE_CHECK_ENABLED,
    });

    if (sigResult.ocrSignals.missingPageSizePages.length > 0) {
      logOcrEvent("signature_missing_page_size", {
        claim_id: claimId,
        doc_id: claimDocumentId,
        elapsed_ms: elapsedMs,
        code: "SIGNATURE_MISSING_PAGE_SIZE",
      });
    }

    // 3b. PII-masked Gemini analysis: synonym checklist check, hospital extraction, & missing claim details
    let remainingMissingKeywords = [...classResult.missingKeywords];
    let aiMissingItems: string[] = [];
    let aiNotes: string | null = null;
    const semantic = await runSemanticChecklistAssist(
      ocr.text,
      docType,
      remainingMissingKeywords,
      {
        signatureStatus: sigResult.status,
        hasStampSignal: classResult.hasStampSignal,
        insurerCode: doc.claim.insurerCode,
        claimType: doc.claim.claimType,
      }
    );
    if (semantic) {
      const satisfiedLower = new Set(semantic.satisfiedKeywords.map((k) => k.toLowerCase()));
      remainingMissingKeywords = remainingMissingKeywords.filter(
        (k) => !satisfiedLower.has(k.toLowerCase())
      );
      if (!parsedFields.diagnosis && semantic.diagnosis) {
        parsedFields.diagnosis = semantic.diagnosis;
      }
      if (semantic.hospitalName) {
        parsedFields.hospitalName = parsedFields.hospitalName ?? semantic.hospitalName;
      }
      aiMissingItems = semantic.missingItems;
      aiNotes = semantic.aiNotes;
    }

    // Combine review reasons (filtering out internal-only detector unavailable flag)
    const publicReviewReasons = ocr.reviewReasons.filter(
      (r) => r !== "signature_detector_unavailable"
    );
    if (parsedFields.billTotalMismatch && !publicReviewReasons.includes("bill_total_mismatch")) {
      publicReviewReasons.push("bill_total_mismatch");
    }
    if (remainingMissingKeywords.length > 0) {
      publicReviewReasons.push(`missing_keywords:${remainingMissingKeywords.join(",")}`);
    }
    if (aiMissingItems.length > 0) {
      publicReviewReasons.push("missing_claim_details");
    }

    const needsReview = ocr.needsReview || publicReviewReasons.length > 0;

    const nonPayableRules = await prisma.irdaiNonPayable.findMany();
    const mistakeChecks = buildMistakeHighlightChecks({
      ocr,
      pageSizes: sigResult.ocrSignals.pageSizes,
      lineItems: parsedFields.lineItems,
      billTotalMismatch: parsedFields.billTotalMismatch,
      nonPayableRules,
      ruleVersion,
      signatureStatus: sigResult.status,
      signatureBoxes: sigResult.boxes,
    });

    if (aiMissingItems.length > 0) {
      mistakeChecks.push({
        checkKey: "missing_claim_details",
        status: CheckStatus.missing,
        confidence: null,
        reason: aiMissingItems.join("; "),
        boxes: [],
        expectedRegion: null,
        ruleVersion,
        modelVersion: env.GEMINI_MODEL,
      });
    }

    // 4. Persist OCR signals + extracted structured fields (no raw image crops)
    await prisma.$transaction(async (tx) => {
      await tx.claimDocument.update({
        where: { id: doc.id },
        data: {
          docType,
          ocrSource: ocr.source,
          confidence: ocr.confidence,
          pageCount: ocr.pageCount ?? (ocr.pages?.length || 1),
          needsReview,
          reviewReasons: publicReviewReasons as unknown as Prisma.InputJsonValue,
          extractedJson: {
            hospitalName: parsedFields.hospitalName,
            admissionDate: parsedFields.admissionDate,
            dischargeDate: parsedFields.dischargeDate,
            stayDays: parsedFields.stayDays,
            diagnosis: parsedFields.diagnosis,
            printedTotalPaise: parsedFields.printedTotalPaise,
            computedItemsSumPaise: parsedFields.computedItemsSumPaise,
            billTotalMismatch: parsedFields.billTotalMismatch,
            billedRoomRatePerDayPaise: parsedFields.billedRoomRatePerDayPaise,
            lineItems: parsedFields.lineItems,
            tableRowCount: parsedFields.tableRows.length,
            hasStampSignal: classResult.hasStampSignal,
            missingKeywords: remainingMissingKeywords,
            aiMissingItems,
            aiNotes,
          } as unknown as Prisma.InputJsonValue,
          ocrSignals: {
            signatures: sigResult.ocrSignals.signatures,
            signalsRan: sigResult.ocrSignals.signalsRan,
            pageSizes: sigResult.ocrSignals.pageSizes,
          } as unknown as Prisma.InputJsonValue,
        },
      });

      // Replace previous checks on re-processing
      await tx.documentCheck.deleteMany({
        where: { claimDocumentId: doc.id },
      });

      await tx.documentCheck.create({
        data: {
          claimDocumentId: doc.id,
          checkKey: "signature",
          status: sigResult.status,
          confidence: sigResult.confidence,
          boxes: sigResult.boxes as unknown as Prisma.InputJsonValue,
          expectedRegion: sigResult.expectedRegion as unknown as Prisma.InputJsonValue,
          reason: sigResult.reason,
          ruleVersion: sigResult.ruleVersion,
          modelVersion: sigResult.modelVersion,
        },
      });

      for (const check of mistakeChecks) {
        await tx.documentCheck.create({
          data: {
            claimDocumentId: doc.id,
            checkKey: check.checkKey,
            status: check.status,
            confidence: check.confidence,
            boxes: check.boxes as unknown as Prisma.InputJsonValue,
            expectedRegion: check.expectedRegion
              ? (check.expectedRegion as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            reason: check.reason,
            ruleVersion: check.ruleVersion,
            modelVersion: check.modelVersion,
          },
        });
      }
    });

    // 5. W8: Trigger deduplicated alerts based on signature & review status
    if (sigResult.status === CheckStatus.missing) {
      await createDeduplicatedAlert({
        userId,
        claimId,
        claimDocumentId: doc.id,
        documentVersion,
        alertKey: "signature_missing",
        severity: "ACTION_REQUIRED",
        title: "Signature Missing on Document",
        message: `${doc.originalFilename} appears to be missing a required signature. Please get it signed and re-upload before leaving the hospital.`,
        userPhone: doc.claim.user.phone,
      });
    } else if (sigResult.status === CheckStatus.uncertain) {
      await createDeduplicatedAlert({
        userId,
        claimId,
        claimDocumentId: doc.id,
        documentVersion,
        alertKey: "signature_uncertain",
        severity: "WARNING",
        title: "Please Confirm Signature",
        message: `We detected a possible signature on ${doc.originalFilename} with low confidence. Please inspect and confirm.`,
        userPhone: doc.claim.user.phone,
      });
    }

    if (needsReview) {
      await createDeduplicatedAlert({
        userId,
        claimId,
        claimDocumentId: doc.id,
        documentVersion,
        alertKey: "document_needs_review",
        severity: "WARNING",
        title: "Document Needs Quick Review",
        message: `Please verify extracted details for ${doc.originalFilename} (${publicReviewReasons.join(", ")}).`,
        userPhone: doc.claim.user.phone,
      });
    }

    // 6. Atomically compute ClaimAudit, update claim metadata/status, and finalize ocrStatus=COMPLETED
    await recomputeClaimAudit(claimId, { finalizeDocIds: [doc.id] });

    // 7. W9: Zero-PII structured log
    logOcrEvent("ocr_job_completed", {
      claim_id: claimId,
      doc_id: claimDocumentId,
      http_status: 200,
      status: sigResult.status,
      source: ocr.source,
      elapsed_ms: Date.now() - startedAt,
      signature_detector_ran: sigResult.ocrSignals.signalsRan.signatures,
      signature_count: sigResult.boxes.length,
      skipped_pages: sigResult.ocrSignals.signalsRan.signaturePagesSkipped.length,
    });
  } catch (err) {
    const elapsedMs = Date.now() - startedAt;

    if (err instanceof OcrClientError) {
      logOcrEvent("ocr_job_http_error", {
        claim_id: claimId,
        doc_id: claimDocumentId,
        http_status: err.status,
        elapsed_ms: elapsedMs,
        code: `OCR_HTTP_${err.status}`,
      });

      // 422 / 400 / 413 -> Do not retry. Mark REUPLOAD_REQUIRED & alert immediately.
      if (err.status === 422 || err.status === 400 || err.status === 413) {
        await prisma.claimDocument.update({
          where: { id: doc.id },
          data: {
            ocrStatus: OcrStatus.REUPLOAD_REQUIRED,
            errorCode: `OCR_HTTP_${err.status}`,
          },
        });
        await prisma.claim.update({
          where: { id: claimId },
          data: { status: ClaimStatus.ACTION_REQUIRED },
        });
        await createDeduplicatedAlert({
          userId,
          claimId,
          claimDocumentId: doc.id,
          documentVersion,
          alertKey: "legibility_reupload",
          severity: "ACTION_REQUIRED",
          title: "Document Unreadable — Please Re-upload",
          message: `${doc.originalFilename} could not be processed (${err.message}). Please take a clearer photo or split large PDFs.`,
          userPhone: doc.claim.user.phone,
        });
        throw new UnrecoverableError(err.message);
      }

      // 401 / 403 -> Configuration error (alert ops, do not retry)
      if (err.status === 401 || err.status === 403) {
        logger.error(
          { claim_id: claimId, doc_id: claimDocumentId, http_status: err.status },
          "ocr_auth_config_error"
        );
        await prisma.claimDocument.update({
          where: { id: doc.id },
          data: {
            ocrStatus: OcrStatus.FAILED,
            errorCode: `OCR_CONFIG_${err.status}`,
          },
        });
        throw new UnrecoverableError("OCR service authentication configuration error");
      }

      // OCR microservice down/restarting -> defer cleanly without burning attempts or affecting Main Backend
      if (err.serviceUnavailable && token) {
        const defers = job.data._unavailableDefers ?? 0;
        if (defers < env.OCR_MAX_UNAVAILABLE_DEFERS) {
          await prisma.claimDocument.update({
            where: { id: doc.id },
            data: {
              ocrStatus: OcrStatus.PENDING,
              errorCode: "OCR_SERVICE_UNAVAILABLE",
            },
          });
          await job.updateData({ ...job.data, _unavailableDefers: defers + 1 });
          await job.moveToDelayed(Date.now() + env.OCR_UNAVAILABLE_RETRY_DELAY_MS, token);
          throw new DelayedError();
        }
      }

      // >= 500 or 504 Timeout -> retry with backoff up to attempts limit
      const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 3);
      if (isLastAttempt) {
        await prisma.claimDocument.update({
          where: { id: doc.id },
          data: {
            ocrStatus: OcrStatus.FAILED,
            errorCode: `OCR_HTTP_${err.status}`,
          },
        });
        await recomputeClaimAudit(claimId);
      }
      throw err;
    }

    logger.error(
      { claim_id: claimId, doc_id: claimDocumentId, elapsed_ms: elapsedMs },
      "ocr_worker_unexpected_error"
    );
    throw err;
  }
}

export function startOcrWorker(): Worker<OcrJobPayload> {
  const worker = new Worker<OcrJobPayload>(OCR_QUEUE_NAME, processOcrJob, {
    connection: getRedisConnection(),
    concurrency: env.OCR_QUEUE_CONCURRENCY, // Must be 1 per OCR container
  });

  worker.on("error", (err) => {
    logger.error({ err: err.message }, "ocr_worker_error");
  });

  worker.on("failed", (job, err) => {
    if (job) {
      logOcrEvent("ocr_job_failed", {
        claim_id: job.data.claimId,
        doc_id: job.data.claimDocumentId,
        elapsed_ms: 0,
        code: err.name,
      });
    }
  });

  return worker;
}
