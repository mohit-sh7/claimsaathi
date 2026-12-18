import { Client } from "pg";
import { Env, OcrQueuePayload } from "../types";
import { withDb, queryOne, withTransaction } from "../lib/db";
import { logStructured } from "../lib/errors";
import { callClaimSaathiOcrService, OcrServiceError } from "../lib/ocrClient";
import { loadDecryptedDocument } from "../lib/storage";
import { parseDocumentFields } from "../../../backend/src/services/billParser.service";
import { createDeduplicatedAlert, loadNonPayableRules, recomputeClaimAudit } from "../services/auditAndPdf";
import {
  ChecklistDocRule,
  buildMistakeHighlightChecks,
  classifyDocument,
  evaluateChecklistKeywords,
  evaluateSignatureSignal,
  getSignatureRuleForDocType,
} from "../services/checksAndReadiness";
import { checkClaimDocumentRelevance, runSemanticChecklistAssist } from "../services/piiAndLlm";

async function processSingleOcrMessage(db: Client, env: Env, payload: OcrQueuePayload): Promise<void> {
  const { claimId, claimDocumentId, userId, documentVersion, explicitDocType } = payload;

  const doc = await queryOne<{
    id: string;
    claim_id: string;
    s3_object_key: string;
    original_filename: string;
    mime_type: string;
    doc_type: string;
    insurer_code: string;
    claim_type: string;
  }>(
    db,
    `SELECT d.*, c.insurer_code, c.claim_type
     FROM claim_documents d
     JOIN claims c ON c.id = d.claim_id
     WHERE d.id = $1`,
    [claimDocumentId]
  );
  if (!doc) {
    logStructured("warn", "ocr_queue_doc_not_found", { claimDocumentId });
    return;
  }

  await db.query(`UPDATE claim_documents SET ocr_status = 'PROCESSING', error_code = NULL, updated_at = NOW() WHERE id = $1`, [doc.id]);

  try {
    const fileBytes = await loadDecryptedDocument(db, env, doc.s3_object_key);
    const sigEnabled = (env.SIGNATURE_CHECK_ENABLED ?? "true").toLowerCase() !== "false";

    const ocr = await callClaimSaathiOcrService(env, fileBytes, doc.original_filename, doc.mime_type, {
      includeBbox: true,
      detectSignatures: sigEnabled,
      domainPrecheck: "medical",
    });

    const relevance = await checkClaimDocumentRelevance(env, ocr.text, doc.original_filename);
    if (!relevance.isRelevant) {
      await withTransaction(db, async (tx) => {
        await tx.query(`DELETE FROM document_checks WHERE claim_document_id = $1`, [doc.id]);
        await tx.query(
          `UPDATE claim_documents SET
            doc_type = 'irrelevant',
            ocr_status = 'REUPLOAD_REQUIRED',
            ocr_source = $2,
            confidence = $3,
            page_count = $4,
            needs_review = true,
            error_code = 'NON_MEDICAL_OR_IRRELEVANT_DOCUMENT',
            review_reasons = $5::jsonb,
            extracted_json = $6::jsonb,
            ocr_signals = NULL,
            updated_at = NOW()
          WHERE id = $1`,
          [
            doc.id,
            ocr.source,
            ocr.confidence,
            ocr.pageCount || 1,
            JSON.stringify(["non_medical_document"]),
            JSON.stringify({
              rejectedAsIrrelevant: true,
              detectedCategory: relevance.detectedCategory,
              rejectionReason: relevance.reason,
              checkedBy: relevance.checkedBy,
              missingKeywords: [],
              aiNotes: relevance.reason,
            }),
          ]
        );
        await tx.query(
          `INSERT INTO document_checks (id, claim_document_id, check_key, status, confidence, boxes, expected_region, reason, rule_version, model_version, created_at)
           VALUES ($1,$2,'non_medical_document','missing',1,$3::jsonb,NULL,$4,'v1.0',$5,NOW())`,
          [
            crypto.randomUUID(),
            doc.id,
            JSON.stringify([{ page: 1, x: 0.02, y: 0.02, w: 0.96, h: 0.96, label: `Rejected: ${relevance.detectedCategory}`, isDetection: false }]),
            relevance.reason,
            relevance.checkedBy,
          ]
        );
      });

      await createDeduplicatedAlert(db, env, {
        userId,
        claimId,
        claimDocumentId: doc.id,
        documentVersion,
        alertKey: "non_medical_document",
        severity: "ACTION_REQUIRED",
        title: "Unrelated File Rejected — Upload Medical or Insurance Document",
        message: `${doc.original_filename} was flagged as unrelated (${relevance.detectedCategory}): ${relevance.reason}`,
      });
      await recomputeClaimAudit(db, env, claimId);
      return;
    }

    const docType = classifyDocument(ocr.text, doc.original_filename, explicitDocType ?? doc.doc_type);
    const checklistRow = await queryOne<{ rule_version: string; required_docs_json: unknown }>(
      db,
      `SELECT rule_version, required_docs_json FROM insurer_checklists WHERE insurer_code = $1 AND claim_type = $2`,
      [doc.insurer_code, doc.claim_type]
    );
    const requiredDocs = (checklistRow?.required_docs_json as ChecklistDocRule[] | undefined) ?? [];
    const ruleVersion = checklistRow?.rule_version ?? "v1.1";

    const classResult = evaluateChecklistKeywords(ocr.text, docType, requiredDocs);
    const normalizedPages = ocr.pages.map((p) => ({
      page: p.page,
      text: p.text,
      source: ocr.source,
      confidence: p.confidence,
      pageWidth: p.pageWidth,
      pageHeight: p.pageHeight,
      needsReview: ocr.needsReview,
      reviewReasons: ocr.reviewReasons,
      lines: p.lines.map((l) => ({
        page: l.page,
        lineIndex: l.lineIndex,
        text: l.text,
        confidence: l.confidence,
        bbox: l.bbox,
      })),
    }));
    const parsedFields = parseDocumentFields({
      text: ocr.text,
      source: ocr.source,
      confidence: ocr.confidence,
      pageCount: ocr.pageCount,
      needsReview: ocr.needsReview,
      reviewReasons: ocr.reviewReasons,
      lines: normalizedPages.flatMap((p) => p.lines),
      pages: normalizedPages,
    });

    const sigRule = getSignatureRuleForDocType(docType, requiredDocs, ruleVersion);
    const sigResult = evaluateSignatureSignal(ocr, sigRule, sigEnabled);

    let remainingMissingKeywords = [...classResult.missingKeywords];
    let aiMissingItems: string[] = [];
    let aiNotes: string | null = null;
    const semantic = await runSemanticChecklistAssist(env, ocr.text, docType, remainingMissingKeywords, {
      signatureStatus: sigResult.status,
      hasStampSignal: classResult.hasStampSignal,
      insurerCode: doc.insurer_code,
      claimType: doc.claim_type,
    });
    if (semantic) {
      const sat = new Set(semantic.satisfiedKeywords.map((k) => k.toLowerCase()));
      remainingMissingKeywords = remainingMissingKeywords.filter((k) => !sat.has(k.toLowerCase()));
      if (!parsedFields.diagnosis && semantic.diagnosis) parsedFields.diagnosis = semantic.diagnosis;
      if (semantic.hospitalName) parsedFields.hospitalName = parsedFields.hospitalName ?? semantic.hospitalName;
      aiMissingItems = semantic.missingItems;
      aiNotes = semantic.aiNotes;
    }

    const publicReasons = ocr.reviewReasons.filter((r) => r !== "signature_detector_unavailable");
    if (parsedFields.billTotalMismatch && !publicReasons.includes("bill_total_mismatch")) {
      publicReasons.push("bill_total_mismatch");
    }
    if (remainingMissingKeywords.length > 0) {
      publicReasons.push(`missing_keywords:${remainingMissingKeywords.join(",")}`);
    }
    if (aiMissingItems.length > 0) {
      publicReasons.push("missing_claim_details");
    }

    const needsReview = ocr.needsReview || publicReasons.length > 0;
    const nonPayableRules = await loadNonPayableRules(db);
    const mistakeChecks = buildMistakeHighlightChecks({
      ocr,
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
        status: "missing",
        confidence: null,
        reason: aiMissingItems.join("; "),
        boxes: [],
        expectedRegion: null,
        ruleVersion,
        modelVersion: env.GEMINI_MODEL || "gemini-2.5-flash-lite",
      });
    }

    await withTransaction(db, async (tx) => {
      await tx.query(
        `UPDATE claim_documents SET
          doc_type = $2,
          ocr_status = 'COMPLETED',
          ocr_source = $3,
          confidence = $4,
          page_count = $5,
          needs_review = $6,
          review_reasons = $7::jsonb,
          extracted_json = $8::jsonb,
          ocr_signals = $9::jsonb,
          updated_at = NOW()
        WHERE id = $1`,
        [
          doc.id,
          docType,
          ocr.source,
          ocr.confidence,
          ocr.pageCount || 1,
          needsReview,
          JSON.stringify(publicReasons),
          JSON.stringify({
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
          }),
          JSON.stringify(sigResult.ocrSignals),
        ]
      );

      await tx.query(`DELETE FROM document_checks WHERE claim_document_id = $1`, [doc.id]);
      await tx.query(
        `INSERT INTO document_checks (id, claim_document_id, check_key, status, confidence, boxes, expected_region, reason, rule_version, model_version, created_at)
         VALUES ($1,$2,'signature',$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9,NOW())`,
        [
          crypto.randomUUID(),
          doc.id,
          sigResult.status,
          sigResult.confidence,
          JSON.stringify(sigResult.boxes),
          sigResult.expectedRegion ? JSON.stringify(sigResult.expectedRegion) : null,
          sigResult.reason,
          ruleVersion,
          sigResult.modelVersion,
        ]
      );

      for (const chk of mistakeChecks) {
        await tx.query(
          `INSERT INTO document_checks (id, claim_document_id, check_key, status, confidence, boxes, expected_region, reason, rule_version, model_version, created_at)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,NOW())`,
          [
            crypto.randomUUID(),
            doc.id,
            chk.checkKey,
            chk.status,
            chk.confidence,
            JSON.stringify(chk.boxes),
            chk.expectedRegion ? JSON.stringify(chk.expectedRegion) : null,
            chk.reason,
            chk.ruleVersion,
            chk.modelVersion,
          ]
        );
      }
    });

    if (sigResult.status === "missing") {
      await createDeduplicatedAlert(db, env, {
        userId,
        claimId,
        claimDocumentId: doc.id,
        documentVersion,
        alertKey: "signature_missing",
        severity: "ACTION_REQUIRED",
        title: "Missing Doctor Signature / Stamp",
        message: `${doc.original_filename} requires a verified handwritten signature before submission.`,
      });
    }

    await recomputeClaimAudit(db, env, claimId, { finalizeDocIds: [doc.id] });
    logStructured("info", "ocr_queue_job_completed", { claimId, claimDocumentId: doc.id, docType });
  } catch (err) {
    if (err instanceof OcrServiceError && err.retryable) {
      await db.query(`UPDATE claim_documents SET ocr_status = 'PENDING', error_code = 'OCR_TEMPORARY_UNAVAILABLE', updated_at = NOW() WHERE id = $1`, [doc.id]);
      throw err;
    }
    await db.query(
      `UPDATE claim_documents SET ocr_status = 'FAILED', needs_review = true, error_code = 'OCR_PROCESSING_FAILED', updated_at = NOW() WHERE id = $1`,
      [doc.id]
    );
    await recomputeClaimAudit(db, env, claimId);
    logStructured("error", "ocr_queue_job_failed", {
      claimId,
      claimDocumentId: doc.id,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function handleOcrQueueBatch(
  batch: MessageBatch<OcrQueuePayload>,
  env: Env,
  ctx: ExecutionContext
): Promise<void> {
  for (const msg of batch.messages) {
    try {
      await withDb(env, ctx, (db) => processSingleOcrMessage(db, env, msg.body));
      msg.ack();
    } catch (err) {
      if (err instanceof OcrServiceError && err.retryable) {
        msg.retry({ delaySeconds: 15 });
      } else {
        logStructured("error", "ocr_queue_message_error", {
          err: err instanceof Error ? err.message : String(err),
        });
        msg.retry({ delaySeconds: 15 });
      }
    }
  }
}
