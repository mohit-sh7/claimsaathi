import { Client } from "pg";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { Env } from "../types";
import { queryAll, queryOne, withTransaction } from "../lib/db";
import { HttpError, logStructured } from "../lib/errors";
import { loadDecryptedDocument } from "../lib/storage";
import { ParsedBillItem } from "../../../backend/src/services/billParser.service";
import { NonPayableRule, runInsuranceRulesEngine } from "../../../backend/src/services/rulesEngine.service";
import { formatRupeesAscii, sanitizePdfText, wrapText } from "../../../backend/src/services/pdfText.util";
import {
  ChecklistDocRule,
  OcrStatusValue,
  computeLiveClaimChecklist,
  evaluateClaimReadiness,
} from "./checksAndReadiness";
import { classifyUnmatchedNonPayablesWithLlm, sanitizeLogText } from "./piiAndLlm";

export interface DbClaim {
  id: string;
  user_id: string;
  policy_id: string | null;
  insurer_code: string;
  claim_type: string;
  status: string;
  hospital_name: string | null;
  admission_date: Date | string | null;
  discharge_date: Date | string | null;
  diagnosis: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface DbPolicy {
  id: string;
  user_id: string;
  insurer_code: string;
  policy_number_masked: string | null;
  sum_insured: string | number | bigint;
  inception_date: Date | string;
  room_rent_limit_type: string;
  room_rent_cap: string | number | bigint;
  copay_pct: string | number;
  deductible: string | number | bigint;
  sub_limits_json: Record<string, unknown>;
  waiting_periods_json: Record<string, unknown>;
}

export interface DbDocument {
  id: string;
  claim_id: string;
  s3_object_key: string;
  original_filename: string;
  mime_type: string;
  file_size_bytes: number;
  doc_type: string;
  version: number;
  ocr_status: OcrStatusValue;
  ocr_source: string | null;
  confidence: string | number | null;
  page_count: number;
  needs_review: boolean;
  review_reasons: unknown;
  extracted_json: Record<string, unknown> | null;
  ocr_signals: Record<string, unknown> | null;
  user_confirmed: boolean;
  error_code: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface DbCheck {
  id: string;
  claim_document_id: string;
  check_key: string;
  status: "found" | "uncertain" | "missing" | "not_checked" | "not_applicable";
  confidence: string | number | null;
  boxes: unknown;
  expected_region: unknown;
  reason: string | null;
  rule_version: string | null;
  model_version: string | null;
}

export async function loadNonPayableRules(db: Client): Promise<NonPayableRule[]> {
  const rows = await queryAll<{
    list_number: number;
    sl_no: number;
    item_name: string;
    category: string;
    keywords: string[];
    regex_pattern: string | null;
  }>(db, `SELECT list_number, sl_no, item_name, category, keywords, regex_pattern FROM irdai_non_payables ORDER BY list_number ASC, sl_no ASC`);

  return rows.map((r) => ({
    listNumber: r.list_number,
    slNo: r.sl_no,
    itemName: r.item_name,
    category: r.category,
    keywords: r.keywords ?? [],
    regexPattern: r.regex_pattern,
  }));
}

export async function createDeduplicatedAlert(
  db: Client,
  env: Env,
  input: {
    userId: string;
    claimId: string;
    claimDocumentId?: string | null;
    documentVersion?: number;
    alertKey: string;
    severity?: string;
    title: string;
    message: string;
  }
): Promise<boolean> {
  const res = await db.query(
    `INSERT INTO alerts (id, user_id, claim_id, claim_document_id, document_version, alert_key, channel, severity, title, message, delivered, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'IN_APP', $7, $8, $9, true, NOW())
     ON CONFLICT (claim_document_id, document_version, alert_key) DO NOTHING
     RETURNING id`,
    [
      crypto.randomUUID(),
      input.userId,
      input.claimId,
      input.claimDocumentId ?? null,
      input.documentVersion ?? 1,
      input.alertKey,
      input.severity ?? "ACTION_REQUIRED",
      input.title,
      input.message,
    ]
  );

  if ((res.rowCount ?? 0) > 0 && env.ALERT_WEBHOOK_URL?.trim()) {
    fetch(env.ALERT_WEBHOOK_URL.trim(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        alertKey: input.alertKey,
        claimId: input.claimId,
        severity: input.severity ?? "ACTION_REQUIRED",
        title: input.title,
        message: sanitizeLogText(input.message),
      }),
    }).catch(() => {});
  }

  return (res.rowCount ?? 0) > 0;
}

export async function recomputeClaimAudit(
  db: Client,
  env: Env,
  claimId: string,
  options: { finalizeDocIds?: string[] } = {}
) {
  const finalizeSet = new Set(options.finalizeDocIds ?? []);
  const claim = await queryOne<DbClaim>(db, `SELECT * FROM claims WHERE id = $1`, [claimId]);
  if (!claim) return null;

  const [policy, docs, checklistRow, nonPayableRules] = await Promise.all([
    claim.policy_id ? queryOne<DbPolicy>(db, `SELECT * FROM policies WHERE id = $1`, [claim.policy_id]) : Promise.resolve(null),
    queryAll<DbDocument>(db, `SELECT * FROM claim_documents WHERE claim_id = $1 ORDER BY created_at ASC`, [claim.id]),
    queryOne<{ rule_version: string; required_docs_json: unknown }>(
      db,
      `SELECT rule_version, required_docs_json FROM insurer_checklists WHERE insurer_code = $1 AND claim_type = $2`,
      [claim.insurer_code, claim.claim_type]
    ),
    loadNonPayableRules(db),
  ]);

  const docIds = docs.map((d) => d.id);
  const checks =
    docIds.length > 0
      ? await queryAll<DbCheck>(db, `SELECT * FROM document_checks WHERE claim_document_id = ANY($1::uuid[])`, [docIds])
      : [];
  const checksByDoc = new Map<string, DbCheck[]>();
  for (const chk of checks) {
    const arr = checksByDoc.get(chk.claim_document_id) ?? [];
    arr.push(chk);
    checksByDoc.set(chk.claim_document_id, arr);
  }

  const effectiveStatus = (d: DbDocument): OcrStatusValue =>
    finalizeSet.has(d.id) ? "COMPLETED" : d.ocr_status;

  const requiredDocs = (checklistRow?.required_docs_json as ChecklistDocRule[] | undefined) ?? [];
  const completedDocs = docs.filter((d) => effectiveStatus(d) === "COMPLETED");
  const presentDocTypes = new Set(completedDocs.map((d) => d.doc_type));

  const missingChecklist = requiredDocs
    .filter((r) => r.required && !presentDocTypes.has(r.docType))
    .map((r) => ({
      docType: r.docType,
      label: r.label,
      reason: `Required document '${r.label}' has not been uploaded or verified yet.`,
    }));

  let hasActionRequired = missingChecklist.length > 0;
  let anyPendingOrProcessing = false;
  const legibilityAlerts: Array<{ documentId: string; docType: string; status: string; reasons: string[] }> = [];
  const aggregatedLineItems: ParsedBillItem[] = [];
  let billedRoomRatePerDayPaise: number | null = null;
  let overrideTotalBilledPaise = 0;
  let inferredHospitalName = claim.hospital_name;
  let inferredAdmissionDate = claim.admission_date ? new Date(claim.admission_date) : null;
  let inferredDischargeDate = claim.discharge_date ? new Date(claim.discharge_date) : null;
  let inferredDiagnosis = claim.diagnosis;

  for (const doc of docs) {
    const st = effectiveStatus(doc);
    if (st === "PENDING" || st === "PROCESSING") {
      anyPendingOrProcessing = true;
      continue;
    }
    if (st === "REUPLOAD_REQUIRED" || st === "FAILED") {
      hasActionRequired = true;
      legibilityAlerts.push({
        documentId: doc.id,
        docType: doc.doc_type,
        status: st,
        reasons: Array.isArray(doc.review_reasons) ? (doc.review_reasons as string[]) : ["ocr_failed"],
      });
      continue;
    }
    if (doc.needs_review && !doc.user_confirmed) hasActionRequired = true;

    const ext = (doc.extracted_json ?? {}) as {
      hospitalName?: string | null;
      admissionDate?: string | null;
      dischargeDate?: string | null;
      diagnosis?: string | null;
      printedTotalPaise?: number | null;
      billedRoomRatePerDayPaise?: number | null;
      lineItems?: ParsedBillItem[];
    };
    if (!inferredHospitalName && ext.hospitalName) inferredHospitalName = ext.hospitalName;
    if (!inferredDiagnosis && ext.diagnosis) inferredDiagnosis = ext.diagnosis;
    if (!inferredAdmissionDate && ext.admissionDate && !Number.isNaN(Date.parse(ext.admissionDate))) {
      inferredAdmissionDate = new Date(ext.admissionDate);
    }
    if (!inferredDischargeDate && ext.dischargeDate && !Number.isNaN(Date.parse(ext.dischargeDate))) {
      inferredDischargeDate = new Date(ext.dischargeDate);
    }
    if (Array.isArray(ext.lineItems)) aggregatedLineItems.push(...ext.lineItems);
    if (ext.printedTotalPaise && ext.printedTotalPaise > overrideTotalBilledPaise) {
      overrideTotalBilledPaise = ext.printedTotalPaise;
    }
    if (ext.billedRoomRatePerDayPaise && !billedRoomRatePerDayPaise) {
      billedRoomRatePerDayPaise = ext.billedRoomRatePerDayPaise;
    }
  }

  const unmatched = aggregatedLineItems.map((i) => i.description);
  const llmMatches = new Map<string, { category: string; reason: string }>();
  if (unmatched.length > 0 && env.GEMINI_API_KEY?.trim()) {
    const llmClassified = await classifyUnmatchedNonPayablesWithLlm(env, unmatched);
    for (const item of llmClassified) {
      if (item.isNonPayable) {
        llmMatches.set(item.description.trim().toLowerCase(), {
          category: item.category,
          reason: item.reason,
        });
      }
    }
  }

  const engineResult = runInsuranceRulesEngine({
    lineItems: aggregatedLineItems,
    overrideTotalBilledPaise: overrideTotalBilledPaise > 0 ? overrideTotalBilledPaise : undefined,
    billedRoomRatePerDayPaise,
    admissionDate: inferredAdmissionDate,
    diagnosis: inferredDiagnosis,
    policy: policy
      ? {
          sumInsuredPaise: BigInt(policy.sum_insured),
          inceptionDate: new Date(policy.inception_date),
          roomRentCapPaise: BigInt(policy.room_rent_cap),
          copayPct: Number(policy.copay_pct ?? 0),
          deductiblePaise: BigInt(policy.deductible),
          subLimitsJson: policy.sub_limits_json ?? {},
          waitingPeriodsJson: policy.waiting_periods_json ?? {},
        }
      : null,
    nonPayableRules,
    llmNonPayableMatches: llmMatches,
  });

  const nextStatus =
    docs.length === 0
      ? "DRAFT"
      : anyPendingOrProcessing
      ? "OCR_PROCESSING"
      : hasActionRequired
      ? "ACTION_REQUIRED"
      : "READY_TO_SUBMIT";

  const auditRow = await withTransaction(db, async (tx) => {
    if (finalizeSet.size > 0) {
      await tx.query(
        `UPDATE claim_documents SET ocr_status = 'COMPLETED', updated_at = NOW() WHERE id = ANY($1::uuid[])`,
        [Array.from(finalizeSet)]
      );
    }

    await tx.query(
      `UPDATE claims SET status = $2, hospital_name = $3, admission_date = $4, discharge_date = $5, diagnosis = $6, updated_at = NOW() WHERE id = $1`,
      [claim.id, nextStatus, inferredHospitalName, inferredAdmissionDate, inferredDischargeDate, inferredDiagnosis]
    );

    const inserted = await queryOne<Record<string, unknown>>(
      tx,
      `INSERT INTO claim_audits (
        id, claim_id, total_billed_paise, non_payable_deduction_paise, room_rent_deduction_paise,
        copay_deduction_paise, estimated_payable_paise, missing_checklist_json, legibility_alerts_json,
        non_payable_items_json, waiting_period_alerts_json, grievance_summary, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12,NOW())
      RETURNING *`,
      [
        crypto.randomUUID(),
        claim.id,
        engineResult.totalBilledPaise.toString(),
        engineResult.nonPayableDeductionPaise.toString(),
        engineResult.roomRentDeductionPaise.toString(),
        (engineResult.copayDeductionPaise + engineResult.deductibleAppliedPaise).toString(),
        engineResult.estimatedPayablePaise.toString(),
        JSON.stringify(missingChecklist),
        JSON.stringify(legibilityAlerts),
        JSON.stringify(engineResult.nonPayableItems),
        JSON.stringify([...engineResult.waitingPeriodAlerts, ...engineResult.subLimitAlerts]),
        engineResult.grievanceSummary,
      ]
    );
    return inserted;
  });

  const readiness = evaluateClaimReadiness({
    requiredTotal: requiredDocs.filter((r) => r.required).length,
    missingRequiredCount: missingChecklist.length,
    documents: docs.map((d) => ({
      docType: d.doc_type,
      ocrStatus: effectiveStatus(d),
      needsReview: d.needs_review,
      userConfirmed: d.user_confirmed,
      extractedJson: d.extracted_json,
      checks: (checksByDoc.get(d.id) ?? []).map((c) => ({ checkKey: c.check_key, status: c.status })),
    })),
    waitingPeriodAlerts: engineResult.waitingPeriodAlerts,
    subLimitAlerts: engineResult.subLimitAlerts,
  });

  return { claimStatus: nextStatus, audit: auditRow, engineResult, readiness };
}

export async function getClaimReadinessEvaluation(
  db: Client,
  claimId: string,
  waitingPeriodAlerts: string[] = [],
  subLimitAlerts: string[] = []
) {
  const claim = await queryOne<DbClaim>(db, `SELECT * FROM claims WHERE id = $1`, [claimId]);
  if (!claim) return null;

  const [docs, checklistRow] = await Promise.all([
    queryAll<DbDocument>(db, `SELECT * FROM claim_documents WHERE claim_id = $1 ORDER BY created_at ASC`, [claim.id]),
    queryOne<{ required_docs_json: unknown }>(
      db,
      `SELECT required_docs_json FROM insurer_checklists WHERE insurer_code = $1 AND claim_type = $2`,
      [claim.insurer_code, claim.claim_type]
    ),
  ]);

  const docIds = docs.map((d) => d.id);
  const checks =
    docIds.length > 0
      ? await queryAll<DbCheck>(db, `SELECT * FROM document_checks WHERE claim_document_id = ANY($1::uuid[])`, [docIds])
      : [];
  const checksByDoc = new Map<string, DbCheck[]>();
  for (const c of checks) {
    const arr = checksByDoc.get(c.claim_document_id) ?? [];
    arr.push(c);
    checksByDoc.set(c.claim_document_id, arr);
  }

  const requiredDocs = (checklistRow?.required_docs_json as ChecklistDocRule[] | undefined) ?? [];
  const requiredOnly = requiredDocs.filter((r) => r.required);
  const completedTypes = new Set(docs.filter((d) => d.ocr_status === "COMPLETED").map((d) => d.doc_type));
  const missingRequiredCount = requiredOnly.filter((r) => !completedTypes.has(r.docType)).length;

  return evaluateClaimReadiness({
    requiredTotal: requiredOnly.length,
    missingRequiredCount,
    documents: docs.map((d) => ({
      docType: d.doc_type,
      ocrStatus: d.ocr_status,
      needsReview: d.needs_review,
      userConfirmed: d.user_confirmed,
      extractedJson: d.extracted_json,
      checks: (checksByDoc.get(d.id) ?? []).map((c) => ({ checkKey: c.check_key, status: c.status })),
    })),
    waitingPeriodAlerts,
    subLimitAlerts,
  });
}

export async function generateClaimAuditReportPdf(db: Client, claimId: string): Promise<Uint8Array> {
  const claim = await queryOne<DbClaim>(db, `SELECT * FROM claims WHERE id = $1`, [claimId]);
  if (!claim) throw new HttpError(404, "Claim not found");

  const [docs, checklistRow, latestAudit] = await Promise.all([
    queryAll<DbDocument>(db, `SELECT * FROM claim_documents WHERE claim_id = $1 ORDER BY created_at ASC`, [claim.id]),
    queryOne<{ required_docs_json: unknown }>(
      db,
      `SELECT required_docs_json FROM insurer_checklists WHERE insurer_code = $1 AND claim_type = $2`,
      [claim.insurer_code, claim.claim_type]
    ),
    queryOne<Record<string, unknown>>(db, `SELECT * FROM claim_audits WHERE claim_id = $1 ORDER BY created_at DESC LIMIT 1`, [claim.id]),
  ]);

  const docIds = docs.map((d) => d.id);
  const checks =
    docIds.length > 0
      ? await queryAll<DbCheck>(db, `SELECT * FROM document_checks WHERE claim_document_id = ANY($1::uuid[])`, [docIds])
      : [];
  const checksByDoc = new Map<string, DbCheck[]>();
  for (const c of checks) {
    const arr = checksByDoc.get(c.claim_document_id) ?? [];
    arr.push(c);
    checksByDoc.set(c.claim_document_id, arr);
  }

  const requiredDocs = (checklistRow?.required_docs_json as ChecklistDocRule[] | undefined) ?? [];
  const live = computeLiveClaimChecklist(
    requiredDocs,
    docs.map((d) => ({
      id: d.id,
      docType: d.doc_type,
      ocrStatus: d.ocr_status,
      needsReview: d.needs_review,
      userConfirmed: d.user_confirmed,
      extractedJson: d.extracted_json,
      checks: (checksByDoc.get(d.id) ?? []).map((c) => ({ checkKey: c.check_key, status: c.status })),
    }))
  );

  const waitingAlerts = Array.isArray(latestAudit?.waiting_period_alerts_json)
    ? (latestAudit.waiting_period_alerts_json as unknown[]).filter((x): x is string => typeof x === "string")
    : [];
  const readiness = await getClaimReadinessEvaluation(db, claim.id, waitingAlerts);

  const pdfDoc = await PDFDocument.create();
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  let page = pdfDoc.addPage([595.28, 841.89]);
  let y = 795;

  const ensureSpace = (minY = 60) => {
    if (y < minY) {
      page = pdfDoc.addPage([595.28, 841.89]);
      y = 795;
    }
  };
  const writeLine = (text: string, opts: { size?: number; isBold?: boolean; color?: ReturnType<typeof rgb> } = {}) => {
    const size = opts.size ?? 10;
    const font = opts.isBold ? bold : regular;
    const wrapped = wrapText(text, 510, font, size);
    for (const line of wrapped) {
      ensureSpace();
      page.drawText(line, { x: 42, y, size, font, color: opts.color ?? rgb(0.08, 0.1, 0.14) });
      y -= size + 5;
    }
  };

  writeLine("CLAIMSAATHI - CLAIM AUDIT & READINESS REPORT", { size: 15, isBold: true, color: rgb(0.02, 0.35, 0.25) });
  writeLine(`Claim: ${claim.id} | Insurer: ${claim.insurer_code} (${claim.claim_type}) | Status: ${claim.status}`, { size: 9 });
  writeLine(`Hospital: ${claim.hospital_name ?? "Not extracted"} | Diagnosis: ${claim.diagnosis ?? "Not specified"}`, { size: 9 });
  y -= 8;

  writeLine("1. CLAIM READINESS TIER & CHECKLIST COMPLETENESS", { size: 12, isBold: true });
  writeLine(`Readiness Tier: ${readiness?.tier ?? live.readinessTier} | Checklist Completeness: ${live.readinessPct}% (${live.requiredPassed}/${live.requiredTotal} required docs)`, { size: 10 });
  for (const factor of readiness?.factors ?? live.readinessFactors) {
    writeLine(`- [${factor.severity.toUpperCase()}] ${factor.factor.replace(/_/g, " ")}: ${factor.reason}`, { size: 9 });
    writeLine(`  Fix: ${factor.howToFix}`, { size: 9, color: rgb(0.02, 0.38, 0.26) });
  }
  if ((readiness?.policyRiskAlerts?.length ?? 0) > 0) {
    y -= 4;
    writeLine("Policy Risk Alerts (Admissibility):", { size: 10, isBold: true, color: rgb(0.65, 0.35, 0.0) });
    for (const r of readiness!.policyRiskAlerts) {
      writeLine(`- ${r.reason} | Action: ${r.howToFix}`, { size: 9 });
    }
  }
  y -= 8;

  writeLine("2. PAYOUT & IRDAI DEDUCTION SUMMARY", { size: 12, isBold: true });
  writeLine(`Total Billed: ${formatRupeesAscii(Number(latestAudit?.total_billed_paise ?? 0))}`, { size: 10 });
  writeLine(`Estimated Payable: ${formatRupeesAscii(Number(latestAudit?.estimated_payable_paise ?? 0))}`, { size: 10, isBold: true, color: rgb(0.02, 0.4, 0.28) });
  writeLine(`Non-Payables Cut: -${formatRupeesAscii(Number(latestAudit?.non_payable_deduction_paise ?? 0))} | Room/Co-pay Cut: -${formatRupeesAscii(Number(latestAudit?.room_rent_deduction_paise ?? 0) + Number(latestAudit?.copay_deduction_paise ?? 0))}`, { size: 9 });
  y -= 8;

  writeLine("3. DOCUMENT CHECKS", { size: 12, isBold: true });
  for (const d of docs) {
    writeLine(`* ${d.doc_type} (${d.original_filename}) - OCR: ${d.ocr_status}, Confirmed: ${d.user_confirmed ? "Yes" : "No"}`, { size: 9, isBold: true });
    for (const c of checksByDoc.get(d.id) ?? []) {
      writeLine(`  - ${c.check_key}: ${c.status} ${c.reason ? `(${c.reason})` : ""}`, { size: 8.5 });
    }
  }

  return pdfDoc.save();
}

export async function compileClaimPacketPdf(
  db: Client,
  env: Env,
  params: {
    claim: DbClaim;
    packetOrder: string[];
    documents: DbDocument[];
    readinessTier?: string;
    totalBilledPaise?: number;
    estimatedPayablePaise?: number;
    issueCount?: number;
  }
): Promise<Uint8Array> {
  const { claim, packetOrder, documents, readinessTier, totalBilledPaise, estimatedPayablePaise, issueCount } = params;
  const orderMap = new Map(packetOrder.map((dt, idx) => [dt, idx]));
  const sortedDocs = [...documents].sort(
    (a, b) => (orderMap.get(a.doc_type) ?? 999) - (orderMap.get(b.doc_type) ?? 999)
  );

  const merged = await PDFDocument.create();
  const cover = merged.addPage([595.28, 841.89]);
  const bold = await merged.embedFont(StandardFonts.HelveticaBold);
  const regular = await merged.embedFont(StandardFonts.Helvetica);

  cover.drawText(sanitizePdfText("CLAIMSAATHI - SUBMISSION CLAIM PACKET"), { x: 48, y: 780, size: 17, font: bold, color: rgb(0.02, 0.35, 0.25) });
  cover.drawText(sanitizePdfText(`Claim ID: ${claim.id}`), { x: 48, y: 750, size: 10, font: regular });
  cover.drawText(sanitizePdfText(`Insurer: ${claim.insurer_code} (${claim.claim_type})`), { x: 48, y: 732, size: 10, font: regular });
  if (readinessTier) {
    cover.drawText(sanitizePdfText(`Readiness Tier: ${readinessTier} | Open Flags: ${issueCount ?? 0}`), { x: 48, y: 714, size: 10, font: regular });
  }
  cover.drawText(
    sanitizePdfText(`Total Billed: ${formatRupeesAscii(totalBilledPaise ?? 0)} | Est. Payable: ${formatRupeesAscii(estimatedPayablePaise ?? 0)}`),
    { x: 48, y: 696, size: 10, font: regular }
  );

  let cy = 656;
  cover.drawText("Included Documents:", { x: 48, y: cy, size: 11, font: bold });
  cy -= 20;
  for (let i = 0; i < sortedDocs.length; i++) {
    cover.drawText(sanitizePdfText(`${i + 1}. ${sortedDocs[i].doc_type} - ${sortedDocs[i].original_filename}`), { x: 56, y: cy, size: 9, font: regular });
    cy -= 16;
  }

  for (const doc of sortedDocs) {
    try {
      const bytes = await loadDecryptedDocument(db, env, doc.s3_object_key);
      if (doc.mime_type === "application/pdf") {
        const srcPdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const copied = await merged.copyPages(srcPdf, srcPdf.getPageIndices());
        copied.forEach((p) => merged.addPage(p));
      } else if (doc.mime_type === "image/png" || doc.mime_type === "image/jpeg" || doc.mime_type === "image/jpg") {
        const img = doc.mime_type === "image/png" ? await merged.embedPng(bytes) : await merged.embedJpg(bytes);
        const page = merged.addPage([595.28, 841.89]);
        const scale = Math.min(515 / img.width, 760 / img.height, 1);
        page.drawImage(img, {
          x: (595.28 - img.width * scale) / 2,
          y: (841.89 - img.height * scale) / 2,
          width: img.width * scale,
          height: img.height * scale,
        });
      } else {
        const fallbackPage = merged.addPage([595.28, 841.89]);
        fallbackPage.drawText(sanitizePdfText(`Document archived (${doc.mime_type}): ${doc.original_filename}`), { x: 48, y: 760, size: 12, font: regular });
      }
    } catch (err) {
      logStructured("warn", "packet_doc_embed_skipped", { docId: doc.id, err: err instanceof Error ? err.message : String(err) });
      const errPage = merged.addPage([595.28, 841.89]);
      errPage.drawText(sanitizePdfText(`Could not embed ${doc.original_filename} safely.`), { x: 48, y: 760, size: 11, font: regular });
    }
  }

  return merged.save();
}
