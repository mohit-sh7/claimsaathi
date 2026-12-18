import { NormalizedOcrResponse, OcrBoxLine } from "../lib/ocrClient";
import { ParsedBillItem } from "../../../backend/src/services/billParser.service";
import { NonPayableRule, matchNonPayableRule } from "../../../backend/src/services/rulesEngine.service";

export type CheckStatusValue = "found" | "uncertain" | "missing" | "not_checked" | "not_applicable";
export type OcrStatusValue = "PENDING" | "PROCESSING" | "COMPLETED" | "REUPLOAD_REQUIRED" | "FAILED";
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

export interface ChecklistDocRule {
  docType: string;
  label: string;
  required: boolean;
  order: number;
  requiredKeywords: string[];
  requireSignature: boolean;
  pagesToCheck: "any" | "first" | "last";
  foundMinConfidence: number;
  expectedRegion?: { page?: number; x: number; y: number; w: number; h: number };
}

export interface HighlightBox {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  confidence?: number;
  label?: string;
  isDetection?: boolean;
}

export interface DocumentMistakeCheckInput {
  checkKey: string;
  status: CheckStatusValue;
  confidence: number | null;
  reason: string;
  boxes: HighlightBox[];
  expectedRegion: HighlightBox | null;
  ruleVersion: string;
  modelVersion: string | null;
}

const COLOR_MAP = {
  ok: { color: "green", colorHex: "#22C55E" },
  warning: { color: "amber", colorHex: "#F59E0B" },
  error: { color: "red", colorHex: "#EF4444" },
  info: { color: "slate", colorHex: "#64748B" },
} as const;

export function resolveCheckStyle(checkKey: string, status: CheckStatusValue | string) {
  let severity: keyof typeof COLOR_MAP = "info";
  if (status === "found") severity = "ok";
  else if (status === "missing") severity = "error";
  else if (status === "uncertain") severity = "warning";
  else if (status === "not_checked") severity = checkKey === "signature" ? "warning" : "info";
  return { severity, ...COLOR_MAP[severity] };
}

export function classifyDocument(ocrText: string, filename: string, explicitDocType?: string): string {
  if (explicitDocType && explicitDocType !== "unknown") return explicitDocType;
  const hay = `${filename}\n${ocrText}`.toLowerCase();
  if (/\bdischarge\s*summary\b/.test(hay)) return "discharge_summary";
  if (/\bclaim\s*form\b|part\s*[ab]\b/.test(hay)) return "claim_form_part_a_b";
  if (/\bitemized\b|\bfinal\s*bill\b|\bhospital\s*bill\b/.test(hay)) return "itemized_bill";
  if (/\bpayment\s*receipt\b|\badvance\s*receipt\b/.test(hay)) return "payment_receipts";
  if (/\bpharmacy\b|\bchemist\b|\bcash\s*memo\b/.test(hay)) return "pharmacy_receipt";
  if (/\blab\b|\bpathology\b|\bradiology\b|\bdiagnostic\b/.test(hay)) return "lab_reports";
  if (/\baadhaar\b|\bpan\b|\bhealth\s*id\b|\bkYC\b/i.test(hay)) return "id_card";
  return "itemized_bill";
}

export function evaluateChecklistKeywords(
  ocrText: string,
  docType: string,
  requiredDocs: ChecklistDocRule[]
): { missingKeywords: string[]; hasStampSignal: boolean } {
  const rule = requiredDocs.find((r) => r.docType === docType);
  const lower = ocrText.toLowerCase();
  const missingKeywords = (rule?.requiredKeywords ?? []).filter((kw) => !lower.includes(kw.toLowerCase()));
  const hasStampSignal = /\b(stamp|seal|rohini|reg(?:istration)?\s*no|authorised\s*signatory)\b/i.test(lower);
  return { missingKeywords, hasStampSignal };
}

export function getSignatureRuleForDocType(
  docType: string,
  requiredDocs: ChecklistDocRule[],
  ruleVersion = "v1.1"
) {
  const matched = requiredDocs.find((r) => r.docType === docType);
  if (matched) {
    return {
      requireSignature: matched.requireSignature,
      pagesToCheck: matched.pagesToCheck,
      foundMinConfidence: matched.foundMinConfidence,
      ruleVersion,
      expectedRegion: matched.expectedRegion,
    };
  }
  const skip = docType === "id_card" || docType === "irrelevant";
  return {
    requireSignature: !skip,
    pagesToCheck: "last" as const,
    foundMinConfidence: 0.6,
    ruleVersion,
  };
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function toNormalizedBox(
  page: number,
  bbox: { x0: number; y0: number; x1: number; y1: number },
  pageW: number,
  pageH: number,
  extra: Partial<HighlightBox> = {}
): HighlightBox | null {
  if (bbox.x1 <= bbox.x0 || bbox.y1 <= bbox.y0 || pageW <= 0 || pageH <= 0) return null;
  const x = clamp01(bbox.x0 / pageW);
  const y = clamp01(bbox.y0 / pageH);
  const x1 = clamp01(bbox.x1 / pageW);
  const y1 = clamp01(bbox.y1 / pageH);
  if (x1 <= x || y1 <= y) return null;
  return {
    page,
    x: round4(x),
    y: round4(y),
    w: round4(x1 - x),
    h: round4(y1 - y),
    ...extra,
  };
}

export function evaluateSignatureSignal(
  ocr: NormalizedOcrResponse,
  rule: ReturnType<typeof getSignatureRuleForDocType>,
  signatureCheckEnabled: boolean
) {
  const pageSizes = ocr.pages
    .filter((p) => (p.pageWidth ?? 0) > 0 && (p.pageHeight ?? 0) > 0)
    .map((p) => ({ page: p.page, w: p.pageWidth!, h: p.pageHeight! }));
  const sizeMap = new Map(pageSizes.map((s) => [s.page, s]));

  const normalizedSigs: Array<HighlightBox & { confidence: number }> = [];
  for (const p of ocr.pages) {
    const ps = sizeMap.get(p.page);
    if (!ps) continue;
    for (const s of p.signatures) {
      const box = toNormalizedBox(p.page, s.bbox, ps.w, ps.h, { confidence: round4(s.confidence), isDetection: true });
      if (box) normalizedSigs.push({ ...box, confidence: round4(s.confidence) });
    }
  }

  const detectorAvailable = Boolean(ocr.signalsRan?.signatures) && signatureCheckEnabled;
  if (!rule.requireSignature) {
    return {
      status: "not_applicable" as CheckStatusValue,
      confidence: null,
      reason: "Signature not required for this document type.",
      boxes: [],
      expectedRegion: null,
      modelVersion: ocr.signalsRan?.signatureModel ?? null,
      ocrSignals: { signatures: normalizedSigs, signalsRan: ocr.signalsRan, pageSizes },
    };
  }
  if (!detectorAvailable) {
    return {
      status: "not_checked" as CheckStatusValue,
      confidence: null,
      reason: "Automatic signature check disabled or unavailable; confirm manually.",
      boxes: [],
      expectedRegion: null,
      modelVersion: null,
      ocrSignals: { signatures: normalizedSigs, signalsRan: ocr.signalsRan, pageSizes },
    };
  }

  const bestConf = normalizedSigs.reduce((m, s) => Math.max(m, s.confidence), 0);
  if (normalizedSigs.length > 0 && bestConf >= rule.foundMinConfidence) {
    return {
      status: "found" as CheckStatusValue,
      confidence: round4(bestConf),
      reason: `Detected ${normalizedSigs.length} signature/seal region(s).`,
      boxes: normalizedSigs,
      expectedRegion: null,
      modelVersion: ocr.signalsRan?.signatureModel ?? "onnx",
      ocrSignals: { signatures: normalizedSigs, signalsRan: ocr.signalsRan, pageSizes },
    };
  }
  if (normalizedSigs.length > 0) {
    return {
      status: "uncertain" as CheckStatusValue,
      confidence: round4(bestConf),
      reason: "Faint or low-confidence signature mark detected; please inspect and confirm.",
      boxes: normalizedSigs,
      expectedRegion: null,
      modelVersion: ocr.signalsRan?.signatureModel ?? "onnx",
      ocrSignals: { signatures: normalizedSigs, signalsRan: ocr.signalsRan, pageSizes },
    };
  }

  const targetPage = rule.pagesToCheck === "last" ? Math.max(1, ocr.pages.length) : 1;
  const fallbackRegion: HighlightBox = {
    page: rule.expectedRegion?.page ?? targetPage,
    x: rule.expectedRegion?.x ?? 0.52,
    y: rule.expectedRegion?.y ?? 0.74,
    w: rule.expectedRegion?.w ?? 0.4,
    h: rule.expectedRegion?.h ?? 0.14,
    isDetection: false,
  };
  return {
    status: "missing" as CheckStatusValue,
    confidence: 0,
    reason: "No verified handwritten signature detected in expected sign-off zone.",
    boxes: [],
    expectedRegion: fallbackRegion,
    modelVersion: ocr.signalsRan?.signatureModel ?? "onnx",
    ocrSignals: { signatures: normalizedSigs, signalsRan: ocr.signalsRan, pageSizes },
  };
}

export function buildMistakeHighlightChecks(params: {
  ocr: NormalizedOcrResponse;
  lineItems: ParsedBillItem[];
  billTotalMismatch: boolean;
  nonPayableRules: NonPayableRule[];
  ruleVersion: string;
  signatureStatus: CheckStatusValue;
  signatureBoxes: HighlightBox[];
}): DocumentMistakeCheckInput[] {
  const { ocr, lineItems, billTotalMismatch, nonPayableRules, ruleVersion, signatureStatus, signatureBoxes } = params;
  const checks: DocumentMistakeCheckInput[] = [];
  const sizeMap = new Map(
    ocr.pages
      .filter((p) => (p.pageWidth ?? 0) > 0 && (p.pageHeight ?? 0) > 0)
      .map((p) => [p.page, { w: p.pageWidth!, h: p.pageHeight! }])
  );

  const allLines: OcrBoxLine[] = ocr.pages.flatMap((p) => p.lines);
  const sigLabelPattern = /\b(signature|signatory|stamp|seal|signed\s*by|authorized)\b/i;
  const placeholderPattern = /\[.*(?:placeholder|signature|stamp).*\]|\b(sample\s*signature|unsigned|placeholder)\b/i;

  const placeholderBoxes: HighlightBox[] = [];
  const unsignedBoxes: HighlightBox[] = [];
  const emptyBoxes: HighlightBox[] = [];

  for (const line of allLines) {
    const ps = sizeMap.get(line.page);
    if (!ps || !line.bbox) continue;

    if (placeholderPattern.test(line.text)) {
      const box = toNormalizedBox(line.page, line.bbox, ps.w, ps.h, { label: "Placeholder signature/stamp", isDetection: false });
      if (box) placeholderBoxes.push(box);
    }

    if (sigLabelPattern.test(line.text) && signatureStatus !== "found") {
      const nearSig = signatureBoxes.some((s) => s.page === line.page);
      if (!nearSig) {
        const box = toNormalizedBox(line.page, line.bbox, ps.w, ps.h, { label: `Unsigned line (Page ${line.page})`, isDetection: false });
        if (box) unsignedBoxes.push(box);
      }
    }

    if (/:\s*[-_.\s]*$/.test(line.text) || /\b(?:diagnosis|policy\s*no|uhid)\s*:\s*$/i.test(line.text)) {
      const box = toNormalizedBox(line.page, line.bbox, ps.w, ps.h, { label: "Empty field", isDetection: false });
      if (box) emptyBoxes.push(box);
    }
  }

  if (placeholderBoxes.length > 0) {
    checks.push({
      checkKey: "placeholders",
      status: "missing",
      confidence: null,
      reason: `Placeholder text found (${placeholderBoxes.length} occurrence(s)) instead of actual signature/stamp.`,
      boxes: placeholderBoxes,
      expectedRegion: null,
      ruleVersion,
      modelVersion: null,
    });
  }

  if (unsignedBoxes.length > 0) {
    checks.push({
      checkKey: "missing_signature",
      status: "missing",
      confidence: null,
      reason: `Signature or hospital stamp line appears unsigned (${unsignedBoxes.length} location(s)).`,
      boxes: unsignedBoxes,
      expectedRegion: null,
      ruleVersion,
      modelVersion: null,
    });
  }

  if (emptyBoxes.length > 0) {
    checks.push({
      checkKey: "empty_fields",
      status: "uncertain",
      confidence: null,
      reason: `Unfilled / blank claim fields detected (${emptyBoxes.length} field(s)).`,
      boxes: emptyBoxes,
      expectedRegion: null,
      ruleVersion,
      modelVersion: null,
    });
  }

  const matchedNonPayables = lineItems.filter((i) => Boolean(matchNonPayableRule(i.description, nonPayableRules)));
  if (matchedNonPayables.length > 0) {
    checks.push({
      checkKey: "non_payable_items",
      status: "uncertain",
      confidence: null,
      reason: `${matchedNonPayables.length} IRDAI Annexure I non-payable item(s) detected on bill.`,
      boxes: [],
      expectedRegion: null,
      ruleVersion,
      modelVersion: null,
    });
  }

  if (billTotalMismatch) {
    checks.push({
      checkKey: "bill_total_mismatch",
      status: "missing",
      confidence: null,
      reason: "Printed grand total differs from sum of itemized charges.",
      boxes: [],
      expectedRegion: null,
      ruleVersion,
      modelVersion: null,
    });
  }

  return checks;
}

export function formatDocumentChecksResponse(
  documentId: string,
  docType: string,
  checks: Array<{
    check_key?: string;
    checkKey?: string;
    status: CheckStatusValue;
    confidence: number | string | null;
    boxes: unknown;
    expected_region?: unknown;
    expectedRegion?: unknown;
    reason: string | null;
  }>
) {
  const highlightBoxes: Array<HighlightBox & { checkKey: string; severity: string; color: string; colorHex: string; title: string }> = [];
  const items = checks.map((c) => {
    const key = c.checkKey ?? c.check_key ?? "";
    const style = resolveCheckStyle(key, c.status);
    const boxes = Array.isArray(c.boxes) ? (c.boxes as HighlightBox[]) : [];
    const expectedRegion = (c.expectedRegion ?? c.expected_region ?? null) as HighlightBox | null;

    for (const box of boxes) {
      highlightBoxes.push({
        ...box,
        checkKey: key,
        severity: style.severity,
        color: style.color,
        colorHex: style.colorHex,
        title: box.label || c.reason || key,
      });
    }
    if (boxes.length === 0 && expectedRegion) {
      highlightBoxes.push({
        ...expectedRegion,
        checkKey: key,
        severity: style.severity,
        color: style.color,
        colorHex: style.colorHex,
        title: c.reason || key,
      });
    }

    return {
      key,
      checkKey: key,
      status: c.status,
      severity: style.severity,
      color: style.color,
      colorHex: style.colorHex,
      confidence: c.confidence === null || c.confidence === undefined ? null : Number(c.confidence),
      reason: c.reason,
      boxes,
      expectedRegion,
    };
  });

  return { documentId, docType, checks: items, items, highlightBoxes };
}

export function evaluateClaimReadiness(params: {
  requiredTotal: number;
  missingRequiredCount: number;
  documents: Array<{
    docType: string;
    ocrStatus: OcrStatusValue | string;
    needsReview: boolean;
    userConfirmed: boolean;
    extractedJson: unknown;
    checks: Array<{ checkKey: string; status: CheckStatusValue | string }>;
  }>;
  waitingPeriodAlerts?: string[];
  subLimitAlerts?: string[];
}) {
  const policyRiskAlerts: PolicyRiskAlert[] = [
    ...(params.waitingPeriodAlerts ?? []).map((msg) => ({
      alert: "waiting_period_or_ped_risk",
      severity: "warning" as const,
      reason: msg,
      howToFix: "Check policy inception/PED clause; attach emergency admission notes if accidental.",
    })),
    ...(params.subLimitAlerts ?? []).map((msg) => ({
      alert: "policy_sublimit_risk",
      severity: "info" as const,
      reason: msg,
      howToFix: "Review ailment sub-limits in your policy schedule.",
    })),
  ];

  if (params.documents.length === 0) {
    return {
      tier: "NOT_READY" as ReadinessTier,
      readinessScore: 0,
      factors: [
        {
          factor: "no_documents_uploaded",
          severity: "blocker" as FactorSeverity,
          reason: "No claim documents have been uploaded yet.",
          howToFix: "Upload at least your discharge summary, itemized bill, or claim form.",
        },
      ],
      policyRiskAlerts,
    };
  }

  const completedValidDocs = params.documents.filter((d) => d.ocrStatus === "COMPLETED" && d.docType !== "irrelevant");
  const processingDocs = params.documents.filter((d) => d.ocrStatus === "PENDING" || d.ocrStatus === "PROCESSING");
  const rejectedDocs = params.documents.filter((d) => d.ocrStatus === "REUPLOAD_REQUIRED" || d.ocrStatus === "FAILED");

  const blockers: ReadinessFactor[] = [];
  const warnings: ReadinessFactor[] = [];

  if (params.requiredTotal > 0 && params.missingRequiredCount > 0) {
    blockers.push({
      factor: "missing_required_documents",
      severity: "blocker",
      reason: `${params.missingRequiredCount} of ${params.requiredTotal} required insurer document(s) are missing or unverified.`,
      howToFix: "Upload clear scans or PDFs for every mandatory checklist document.",
    });
  }

  let sigMissing = 0;
  let sigUncertain = 0;
  let billMismatch = 0;
  let missingDetails = 0;

  for (const doc of completedValidDocs) {
    const sigCheck = doc.checks.find((c) => c.checkKey === "signature");
    const placeholder = doc.checks.find((c) => c.checkKey === "placeholders");
    const mismatch = doc.checks.find((c) => c.checkKey === "bill_total_mismatch");
    const ext = (doc.extractedJson ?? {}) as {
      missingKeywords?: string[];
      aiMissingItems?: string[];
      billTotalMismatch?: boolean;
    };

    if (sigCheck?.status === "missing" || placeholder) sigMissing += 1;
    else if (sigCheck?.status === "uncertain" && !doc.userConfirmed) sigUncertain += 1;
    if (mismatch || ext.billTotalMismatch) billMismatch += 1;
    if (
      ((Array.isArray(ext.missingKeywords) && ext.missingKeywords.length > 0) ||
        (Array.isArray(ext.aiMissingItems) && ext.aiMissingItems.length > 0)) &&
      !doc.userConfirmed
    ) {
      missingDetails += 1;
    }
  }

  if (sigMissing > 0) {
    blockers.push({
      factor: "missing_or_placeholder_signature",
      severity: "blocker",
      reason: `${sigMissing} document(s) are missing a verified handwritten signature or contain placeholder text.`,
      howToFix: "Obtain the treating doctor's signature and official hospital seal, then re-upload.",
    });
  }
  if (rejectedDocs.length > 0) {
    blockers.push({
      factor: "rejected_or_unreadable_documents",
      severity: "blocker",
      reason: `${rejectedDocs.length} uploaded file(s) failed domain or legibility checks.`,
      howToFix: "Replace rejected or blurry uploads with clear medical/claim documents.",
    });
  }
  if (sigUncertain > 0) {
    warnings.push({
      factor: "uncertain_signature",
      severity: "warning",
      reason: `${sigUncertain} document(s) have faint or uncertain signature marks needing visual confirmation.`,
      howToFix: "Inspect the highlighted signature box and confirm or upload a sharper scan.",
    });
  }
  if (billMismatch > 0) {
    warnings.push({
      factor: "bill_total_mismatch",
      severity: "warning",
      reason: `${billMismatch} bill document(s) show a difference between printed grand total and extracted line items.`,
      howToFix: "Check if discounts, taxes, or a cropped page affected the bill sum.",
    });
  }
  if (missingDetails > 0) {
    warnings.push({
      factor: "missing_claim_details",
      severity: "warning",
      reason: `${missingDetails} document(s) are missing optional or secondary details flagged in review.`,
      howToFix: "Verify hospital name, dates, diagnosis, and insurer keywords, then confirm.",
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
    const allReqMissing = params.requiredTotal > 0 && params.missingRequiredCount >= params.requiredTotal;
    if (allReqMissing || blockers.length >= 3) {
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

  return { tier, readinessScore, factors, policyRiskAlerts };
}

export function computeLiveClaimChecklist(
  requiredDocs: ChecklistDocRule[],
  documents: Array<{
    id: string;
    docType: string;
    ocrStatus: OcrStatusValue | string;
    needsReview: boolean;
    userConfirmed: boolean;
    extractedJson: unknown;
    checks: Array<{ checkKey: string; status: CheckStatusValue | string }>;
  }>
) {
  const sorted = [...requiredDocs].sort((a, b) => a.order - b.order);
  const items = sorted.map((rule) => {
    const doc = documents.filter((d) => d.docType === rule.docType).at(-1) ?? null;
    if (!doc) {
      return {
        docType: rule.docType,
        title: rule.label,
        label: rule.label,
        required: rule.required,
        order: rule.order,
        status: "MISSING" as const,
        documentId: null,
        ocrStatus: null,
        signatureStatus: null,
        missingKeywords: [],
        needsReview: false,
      };
    }

    const sigCheck = doc.checks.find((c) => c.checkKey === "signature") ?? null;
    const ext = (doc.extractedJson ?? {}) as {
      missingKeywords?: string[];
      hospitalName?: string | null;
      aiMissingItems?: string[];
      aiNotes?: string | null;
    };

    let status: "PASSED" | "ACTION_REQUIRED" | "PROCESSING" | "MISSING" = "PROCESSING";
    if (doc.ocrStatus === "PENDING" || doc.ocrStatus === "PROCESSING") status = "PROCESSING";
    else if (doc.ocrStatus === "REUPLOAD_REQUIRED" || doc.ocrStatus === "FAILED") status = "ACTION_REQUIRED";
    else if (
      sigCheck?.status === "missing" ||
      (sigCheck?.status === "uncertain" && !doc.userConfirmed) ||
      (doc.needsReview && !doc.userConfirmed)
    ) {
      status = "ACTION_REQUIRED";
    } else {
      status = "PASSED";
    }

    return {
      docType: rule.docType,
      title: rule.label,
      label: rule.label,
      required: rule.required,
      order: rule.order,
      status,
      documentId: doc.id,
      ocrStatus: doc.ocrStatus,
      signatureStatus: sigCheck?.status ?? null,
      missingKeywords: Array.isArray(ext.missingKeywords) ? ext.missingKeywords : [],
      hospitalName: typeof ext.hospitalName === "string" ? ext.hospitalName : null,
      aiMissingItems: Array.isArray(ext.aiMissingItems) ? ext.aiMissingItems : [],
      aiNotes: typeof ext.aiNotes === "string" ? ext.aiNotes : null,
      needsReview: doc.needsReview,
    };
  });

  const requiredItems = items.filter((i) => i.required);
  const requiredPassed = requiredItems.filter((i) => i.status === "PASSED").length;
  const readinessPct = requiredItems.length > 0 ? Math.round((requiredPassed / requiredItems.length) * 100) : 100;
  const missingRequiredCount = requiredItems.filter((i) => i.ocrStatus !== "COMPLETED").length;

  const readiness = evaluateClaimReadiness({
    requiredTotal: requiredItems.length,
    missingRequiredCount,
    documents,
  });

  return {
    readinessPct,
    requiredTotal: requiredItems.length,
    requiredPassed,
    readinessTier: readiness.tier,
    readinessScore: readiness.readinessScore,
    readinessFactors: readiness.factors,
    policyRiskAlerts: readiness.policyRiskAlerts,
    items,
  };
}
