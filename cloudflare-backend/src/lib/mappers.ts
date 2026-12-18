import { sanitizeLogText } from "../services/piiAndLlm";

function iso(d: Date | string | null | undefined): string {
  if (!d) return new Date(0).toISOString();
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

function isoNullable(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function numNullable(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function fileExtOf(filename: string): string {
  const idx = filename.lastIndexOf(".");
  if (idx <= 0 || idx === filename.length - 1) return "doc";
  return filename.slice(idx + 1).toLowerCase() || "doc";
}

export function mapUserPublic(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    email: (row.email as string | null) ?? null,
    phone: (row.phone as string | null) ?? null,
    name: String(row.name ?? ""),
    role: String(row.role ?? "PATIENT"),
    ...(row.created_at ? { createdAt: iso(row.created_at as Date | string) } : {}),
  };
}

export function mapPolicy(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    insurerCode: String(row.insurer_code),
    policyNumberMasked: (row.policy_number_masked as string | null) ?? null,
    sumInsured: num(row.sum_insured),
    inceptionDate: iso(row.inception_date as Date | string),
    roomRentLimitType: String(row.room_rent_limit_type ?? "FIXED_AMOUNT"),
    roomRentCap: num(row.room_rent_cap),
    copayPct: num(row.copay_pct),
    deductible: num(row.deductible),
    subLimitsJson: (row.sub_limits_json as Record<string, unknown>) ?? {},
    waitingPeriodsJson: (row.waiting_periods_json as Record<string, unknown>) ?? {},
    createdAt: iso(row.created_at as Date | string),
    updatedAt: iso(row.updated_at as Date | string),
  };
}

export function mapDocumentCheck(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    claimDocumentId: String(row.claim_document_id),
    checkKey: String(row.check_key),
    status: String(row.status),
    confidence: numNullable(row.confidence),
    boxes: row.boxes ?? null,
    expectedRegion: row.expected_region ?? null,
    reason: (row.reason as string | null) ?? null,
    ruleVersion: (row.rule_version as string | null) ?? null,
    modelVersion: (row.model_version as string | null) ?? null,
    createdAt: iso(row.created_at as Date | string),
  };
}

export function mapClaimDocument(
  row: Record<string, unknown>,
  checks?: Array<Record<string, unknown>>
) {
  return {
    id: String(row.id),
    claimId: String(row.claim_id),
    s3ObjectKey: String(row.s3_object_key),
    originalFilename: String(row.original_filename),
    mimeType: String(row.mime_type),
    fileSizeBytes: num(row.file_size_bytes),
    docType: String(row.doc_type),
    version: num(row.version, 1),
    ocrStatus: String(row.ocr_status),
    ocrSource: (row.ocr_source as string | null) ?? null,
    confidence: numNullable(row.confidence),
    pageCount: num(row.page_count, 1),
    needsReview: Boolean(row.needs_review),
    reviewReasons: row.review_reasons ?? [],
    extractedJson: row.extracted_json ?? null,
    ocrSignals: row.ocr_signals ?? null,
    userConfirmed: Boolean(row.user_confirmed),
    errorCode: (row.error_code as string | null) ?? null,
    createdAt: iso(row.created_at as Date | string),
    updatedAt: iso(row.updated_at as Date | string),
    ...(checks ? { checks: checks.map(mapDocumentCheck) } : {}),
  };
}

export function mapClaimAudit(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    claimId: String(row.claim_id),
    totalBilledPaise: num(row.total_billed_paise),
    nonPayableDeductionPaise: num(row.non_payable_deduction_paise),
    roomRentDeductionPaise: num(row.room_rent_deduction_paise),
    copayDeductionPaise: num(row.copay_deduction_paise),
    estimatedPayablePaise: num(row.estimated_payable_paise),
    missingChecklistJson: row.missing_checklist_json ?? [],
    legibilityAlertsJson: row.legibility_alerts_json ?? [],
    nonPayableItemsJson: row.non_payable_items_json ?? [],
    waitingPeriodAlertsJson: row.waiting_period_alerts_json ?? [],
    grievanceSummary: (row.grievance_summary as string | null) ?? null,
    createdAt: iso(row.created_at as Date | string),
  };
}

export function mapClaim(
  row: Record<string, unknown>,
  relations?: {
    policy?: Record<string, unknown> | null;
    documents?: Array<{ doc: Record<string, unknown>; checks?: Array<Record<string, unknown>> }>;
    audits?: Array<Record<string, unknown>>;
  }
) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    policyId: (row.policy_id as string | null) ?? null,
    insurerCode: String(row.insurer_code),
    claimType: String(row.claim_type),
    status: String(row.status),
    hospitalName: (row.hospital_name as string | null) ?? null,
    admissionDate: isoNullable(row.admission_date as Date | string | null),
    dischargeDate: isoNullable(row.discharge_date as Date | string | null),
    diagnosis: (row.diagnosis as string | null) ?? null,
    createdAt: iso(row.created_at as Date | string),
    updatedAt: iso(row.updated_at as Date | string),
    ...(relations?.policy !== undefined
      ? { policy: relations.policy ? mapPolicy(relations.policy) : null }
      : {}),
    ...(relations?.documents
      ? { documents: relations.documents.map((d) => mapClaimDocument(d.doc, d.checks)) }
      : {}),
    ...(relations?.audits ? { audits: relations.audits.map(mapClaimAudit) } : {}),
  };
}

export function mapChecklist(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    insurerCode: String(row.insurer_code),
    insurerName: String(row.insurer_name),
    claimType: String(row.claim_type),
    ruleVersion: String(row.rule_version),
    requiredDocsJson: row.required_docs_json ?? [],
    packetOrderJson: row.packet_order_json ?? [],
    createdAt: iso(row.created_at as Date | string),
    updatedAt: iso(row.updated_at as Date | string),
  };
}

export function mapNonPayable(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    listNumber: num(row.list_number),
    slNo: num(row.sl_no),
    itemName: String(row.item_name),
    category: String(row.category),
    keywords: Array.isArray(row.keywords) ? row.keywords : [],
    regexPattern: (row.regex_pattern as string | null) ?? null,
    createdAt: iso(row.created_at as Date | string),
  };
}

export function mapAlert(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    claimId: String(row.claim_id),
    claimDocumentId: (row.claim_document_id as string | null) ?? null,
    documentVersion: num(row.document_version, 1),
    alertKey: String(row.alert_key),
    channel: String(row.channel),
    severity: String(row.severity),
    title: String(row.title),
    message: String(row.message),
    delivered: Boolean(row.delivered),
    readAt: isoNullable(row.read_at as Date | string | null),
    createdAt: iso(row.created_at as Date | string),
  };
}

export function mapClaimOutcome(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    claimId: String(row.claim_id),
    outcome: String(row.outcome),
    reasonCode: (row.reason_code as string | null) ?? null,
    readinessTier: String(row.readiness_tier),
    factorKeysJson: row.factor_keys_json ?? [],
    readinessSnapshot: row.readiness_snapshot ?? null,
    submittedAt: iso(row.submitted_at as Date | string),
    createdAt: iso(row.created_at as Date | string),
  };
}

export function buildSanitizedClaimHistory(
  claims: Array<{
    claim: Record<string, unknown>;
    documents: Array<Record<string, unknown>>;
    latestAudit: Record<string, unknown> | null;
    alerts: Array<Record<string, unknown>>;
  }>
) {
  return claims.map(({ claim, documents, latestAudit, alerts }) => {
    const docLogs = documents.map((doc) => ({
      id: `doc-${String(doc.id)}-v${num(doc.version, 1)}`,
      timestamp: iso(doc.updated_at as Date | string),
      event: `ocr_${String(doc.ocr_status).toLowerCase()}`,
      severity:
        doc.ocr_status === "FAILED" || doc.ocr_status === "REUPLOAD_REQUIRED"
          ? "ACTION_REQUIRED"
          : doc.needs_review
          ? "WARNING"
          : "INFO",
      detail: `${String(doc.doc_type).replace(/_/g, " ")} (v${num(doc.version, 1)}) -> ${String(doc.ocr_status)}${
        doc.error_code ? ` [${String(doc.error_code)}]` : ""
      }`,
      read: true,
    }));

    const alertLogs = alerts.map((alert) => ({
      id: String(alert.id),
      timestamp: iso(alert.created_at as Date | string),
      event: String(alert.alert_key),
      severity: String(alert.severity),
      detail: sanitizeLogText(`${String(alert.title)}: ${String(alert.message)}`).replace(
        /[A-Za-z0-9_[\]-]+\.(pdf|png|jpe?g|webp)\b/gi,
        (_m, ext: string) => `document.${ext.toLowerCase()}`
      ),
      read: Boolean(alert.read_at),
    }));

    const logs = [...alertLogs, ...docLogs].sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );

    return {
      claimId: String(claim.id),
      insurerCode: String(claim.insurer_code),
      claimType: String(claim.claim_type),
      status: String(claim.status),
      createdAt: iso(claim.created_at as Date | string),
      updatedAt: iso(claim.updated_at as Date | string),
      documents: documents.map((doc) => ({
        docId: String(doc.id),
        docType: String(doc.doc_type),
        fileExt: fileExtOf(String(doc.original_filename ?? "")),
        ocrStatus: String(doc.ocr_status),
        version: num(doc.version, 1),
        needsReview: Boolean(doc.needs_review),
        errorCode: (doc.error_code as string | null) ?? null,
        updatedAt: iso(doc.updated_at as Date | string),
      })),
      auditSummary: latestAudit
        ? {
            totalBilledPaise: num(latestAudit.total_billed_paise),
            estimatedPayablePaise: num(latestAudit.estimated_payable_paise),
            nonPayableDeductionPaise: num(latestAudit.non_payable_deduction_paise),
            roomRentDeductionPaise: num(latestAudit.room_rent_deduction_paise),
            copayDeductionPaise: num(latestAudit.copay_deduction_paise),
            createdAt: iso(latestAudit.created_at as Date | string),
          }
        : null,
      logs,
    };
  });
}
