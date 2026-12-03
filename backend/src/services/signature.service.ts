import { CheckStatus } from "@prisma/client";
import { env } from "../config/env";
import { OcrLine, OcrResponse, OcrSignatureDetection } from "./ocr.client";
import { resolveCheckStyle } from "./highlightBoxes.service";

export type PagesToCheck = "any" | "first" | "last";

export interface NormalizedBox {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  confidence?: number;
}

export interface PageSize {
  page: number;
  w: number;
  h: number;
}

export interface ExpectedRegion {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  isDetection: false;
}

export interface SignatureRuleConfig {
  requireSignature: boolean;
  pagesToCheck: PagesToCheck;
  foundMinConfidence: number;
  ruleVersion?: string;
  expectedRegion?: { page?: number; x: number; y: number; w: number; h: number };
}

export interface NormalizedOcrSignals {
  signatures: NormalizedBox[];
  signalsRan: {
    signatures: boolean;
    signaturePagesSkipped: number[];
    signatureModel: string | null;
    signatureMinConfidence: number | null;
    detectorUnavailable: boolean;
  };
  pageSizes: PageSize[];
  missingPageSizePages: number[];
}

export interface SignatureEvaluationResult {
  key: "signature";
  status: CheckStatus;
  confidence: number | null;
  reason: string;
  boxes: NormalizedBox[];
  expectedRegion: ExpectedRegion | null;
  ruleVersion: string;
  modelVersion: string | null;
  ocrSignals: NormalizedOcrSignals;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

export function extractPageSizes(ocr: OcrResponse): Map<number, PageSize> {
  const map = new Map<number, PageSize>();

  if (Array.isArray(ocr.pages) && ocr.pages.length > 0) {
    for (const p of ocr.pages) {
      if (p.pageWidth && p.pageWidth > 0 && p.pageHeight && p.pageHeight > 0) {
        map.set(p.page, { page: p.page, w: p.pageWidth, h: p.pageHeight });
      }
    }
  }

  // Single-image upload dimensions fallback for page 1
  const singleW = ocr.imageWidth ?? ocr.pageWidth;
  const singleH = ocr.imageHeight ?? ocr.pageHeight;
  if (!map.has(1) && singleW && singleW > 0 && singleH && singleH > 0) {
    map.set(1, { page: 1, w: singleW, h: singleH });
  }

  return map;
}

export function collectRawSignatures(ocr: OcrResponse): OcrSignatureDetection[] {
  const collected: OcrSignatureDetection[] = [];

  if (Array.isArray(ocr.pages) && ocr.pages.length > 0) {
    let anyPageHasSigs = false;
    for (const p of ocr.pages) {
      if (Array.isArray(p.signatures) && p.signatures.length > 0) {
        anyPageHasSigs = true;
        for (const sig of p.signatures) {
          collected.push({ ...sig, page: sig.page ?? p.page });
        }
      }
    }
    if (!anyPageHasSigs && Array.isArray(ocr.signatures)) {
      for (const sig of ocr.signatures) {
        collected.push({ ...sig, page: sig.page ?? 1 });
      }
    }
  } else if (Array.isArray(ocr.signatures)) {
    for (const sig of ocr.signatures) {
      collected.push({ ...sig, page: sig.page ?? 1 });
    }
  }

  return collected;
}

/**
 * W2: Normalize raw pixel boxes {x0, y0, x1, y1} into 0..1 fractions {page, x, y, w, h}.
 * Drops zero-area or completely off-page boxes.
 * Records any page where detections exist or checking is needed but page size is missing.
 */
export function normalizeSignatureSignals(ocr: OcrResponse): NormalizedOcrSignals {
  const pageCount = ocr.pageCount ?? (ocr.pages?.length ? ocr.pages.length : 1);
  const pageSizeMap = extractPageSizes(ocr);
  const rawDetections = collectRawSignatures(ocr);

  const missingPageSizeSet = new Set<number>();
  for (let p = 1; p <= pageCount; p++) {
    if (!pageSizeMap.has(p)) {
      missingPageSizeSet.add(p);
    }
  }

  const normalizedBoxes: NormalizedBox[] = [];

  for (const det of rawDetections) {
    const page = det.page ?? 1;
    const size = pageSizeMap.get(page);
    if (!size) {
      missingPageSizeSet.add(page);
      continue;
    }

    const { x0, y0, x1, y1 } = det.bbox;
    if (
      !Number.isFinite(x0) ||
      !Number.isFinite(y0) ||
      !Number.isFinite(x1) ||
      !Number.isFinite(y1)
    ) {
      continue;
    }

    // Drop completely off-page or inverted boxes
    if (x1 <= x0 || y1 <= y0 || x1 <= 0 || y1 <= 0 || x0 >= size.w || y0 >= size.h) {
      continue;
    }

    const nx0 = clamp01(x0 / size.w);
    const ny0 = clamp01(y0 / size.h);
    const nx1 = clamp01(x1 / size.w);
    const ny1 = clamp01(y1 / size.h);

    const w = round4(nx1 - nx0);
    const h = round4(ny1 - ny0);
    if (w <= 0 || h <= 0) {
      continue;
    }

    normalizedBoxes.push({
      page,
      x: round4(nx0),
      y: round4(ny0),
      w,
      h,
      ...(det.confidence !== null && det.confidence !== undefined
        ? { confidence: round4(clamp01(det.confidence)) }
        : {}),
    });
  }

  const detectorRan = Boolean(ocr.signalsRan?.signatures);
  const skipped = Array.isArray(ocr.signalsRan?.signaturePagesSkipped)
    ? ocr.signalsRan!.signaturePagesSkipped!
    : [];

  return {
    signatures: normalizedBoxes,
    signalsRan: {
      signatures: detectorRan,
      signaturePagesSkipped: skipped,
      signatureModel: ocr.signalsRan?.signatureModel ?? null,
      signatureMinConfidence: ocr.signalsRan?.signatureMinConfidence ?? null,
      detectorUnavailable: ocr.reviewReasons.includes("signature_detector_unavailable"),
    },
    pageSizes: Array.from(pageSizeMap.values()).sort((a, b) => a.page - b.page),
    missingPageSizePages: Array.from(missingPageSizeSet).sort((a, b) => a - b),
  };
}

export function resolveTargetPages(pagesToCheck: PagesToCheck, pageCount: number): number[] {
  const safeCount = Math.max(1, pageCount);
  if (pagesToCheck === "first") return [1];
  if (pagesToCheck === "last") return [safeCount];
  return Array.from({ length: safeCount }, (_, idx) => idx + 1);
}

/**
 * W6: Optional bbox-proximity helper.
 * NEVER counts a printed label as proof of signature; only enriches the reason
 * when a real signature detection already exists nearby.
 */
function findNearbySignatureLabel(
  box: NormalizedBox,
  lines: OcrLine[],
  pageSize?: PageSize
): string | null {
  if (!pageSize) return null;
  const sigLabelRegex = /(signature|sign\.?|authorised|authorized|doctor|physician|patient)/i;
  const boxCenterY = box.y + box.h / 2;

  for (const line of lines) {
    const linePage = line.page ?? 1;
    if (linePage !== box.page || !line.bbox) continue;
    if (!sigLabelRegex.test(line.text)) continue;

    const labelCenterY = (line.bbox.y0 + line.bbox.y1) / 2 / pageSize.h;
    if (Math.abs(labelCenterY - boxCenterY) <= 0.15) {
      return line.text.trim().slice(0, 40);
    }
  }
  return null;
}

function findExpectedSignatureRegionFromLines(
  ocr: OcrResponse,
  targetPages: number[],
  pageSizes: PageSize[]
): ExpectedRegion | null {
  const sizeMap = new Map(pageSizes.map((ps) => [ps.page, ps]));
  const targetSet = new Set(targetPages);
  const sigPromptRegex =
    /(?:doctor(?:'s)?\s*signature|authorised\s*signatory|authorized\s*signatory|hospital\s*(?:stamp|seal)|treating\s*doctor\s*sign|signature\s*(?:of|&|\/)?|\[[^\]]*(?:signature|stamp)[^\]]*\])/i;

  const allLines =
    Array.isArray(ocr.pages) && ocr.pages.length > 0
      ? ocr.pages.flatMap((p) => (p.lines ?? []).map((l) => ({ ...l, page: l.page ?? p.page })))
      : (ocr.lines ?? []).map((l) => ({ ...l, page: l.page ?? 1 }));

  for (let i = allLines.length - 1; i >= 0; i--) {
    const line = allLines[i];
    const page = line.page ?? 1;
    if (!targetSet.has(page) || !line.bbox) continue;
    if (!sigPromptRegex.test(line.text)) continue;

    const size = sizeMap.get(page);
    if (!size) continue;

    const lineW = Math.max(20, line.bbox.x1 - line.bbox.x0);
    const lineH = Math.max(14, line.bbox.y1 - line.bbox.y0);
    const padX = Math.max(size.w * 0.03, lineW * 0.15);
    const padTop = Math.max(size.h * 0.045, lineH * 2.2);
    const padBottom = Math.max(size.h * 0.015, lineH * 0.5);

    const x = round4(clamp01((line.bbox.x0 - padX * 0.4) / size.w));
    const y = round4(clamp01((line.bbox.y0 - padTop) / size.h));
    const x2 = clamp01((line.bbox.x1 + padX) / size.w);
    const y2 = clamp01((line.bbox.y1 + padBottom) / size.h);
    const w = round4(Math.max(0.18, x2 - x));
    const h = round4(Math.max(0.06, y2 - y));

    return {
      page,
      x,
      y,
      w: round4(Math.min(1 - x, w)),
      h: round4(Math.min(1 - y, h)),
      isDetection: false,
    };
  }
  return null;
}

/**
 * W5: Plain deterministic signature status decision table (no LLM).
 */
export function evaluateSignatureSignal(
  ocr: OcrResponse,
  rule: SignatureRuleConfig,
  options: { signatureCheckEnabled?: boolean } = {}
): SignatureEvaluationResult {
  const signatureCheckEnabled = options.signatureCheckEnabled ?? env.SIGNATURE_CHECK_ENABLED;
  const ruleVersion = rule.ruleVersion ?? "v1.0";
  const ocrSignals = normalizeSignatureSignals(ocr);
  const modelVersion = ocrSignals.signalsRan.signatureModel;
  const pageCount = ocr.pageCount ?? (ocr.pages?.length ? ocr.pages.length : 1);

  // Row 1: Signature not required for this document type
  if (!rule.requireSignature) {
    return {
      key: "signature",
      status: CheckStatus.not_applicable,
      confidence: null,
      reason: "Signature is not required for this document type.",
      boxes: [],
      expectedRegion: null,
      ruleVersion,
      modelVersion,
      ocrSignals,
    };
  }

  const targetPages = resolveTargetPages(rule.pagesToCheck, pageCount);
  const skippedSet = new Set(ocrSignals.signalsRan.signaturePagesSkipped);
  const missingSizeSet = new Set(ocrSignals.missingPageSizePages);

  const anyTargetSkipped = targetPages.some((p) => skippedSet.has(p));
  const anyTargetMissingSize = targetPages.some((p) => missingSizeSet.has(p));

  // Row 2: Kill switch off, detector did not run, checked page skipped, or page size missing
  if (
    !signatureCheckEnabled ||
    !ocrSignals.signalsRan.signatures ||
    anyTargetSkipped ||
    anyTargetMissingSize
  ) {
    let reason = "Signature could not be verified automatically; please confirm manually.";
    if (!signatureCheckEnabled) {
      reason = "Automatic signature check is currently disabled; please confirm manually.";
    } else if (anyTargetSkipped) {
      reason = "One or more checked pages exceeded the signature scan page cap; please confirm manually.";
    } else if (anyTargetMissingSize) {
      reason = "Page dimensions were unavailable for signature verification; please confirm manually.";
    }

    return {
      key: "signature",
      status: CheckStatus.not_checked,
      confidence: null,
      reason,
      boxes: [],
      expectedRegion: null,
      ruleVersion,
      modelVersion,
      ocrSignals,
    };
  }

  const targetPageSet = new Set(targetPages);
  const matchingBoxes = ocrSignals.signatures.filter((b) => targetPageSet.has(b.page));

  // Row 3: Detector ran on all checked pages, no detections on pages to check
  // (W6: Printed labels like "Signature" do NOT prevent 'missing')
  if (matchingBoxes.length === 0) {
    const defaultPage = targetPages[targetPages.length - 1] ?? 1;
    const expectedRegion: ExpectedRegion | null = rule.expectedRegion
      ? {
          page: rule.expectedRegion.page ?? defaultPage,
          x: rule.expectedRegion.x,
          y: rule.expectedRegion.y,
          w: rule.expectedRegion.w,
          h: rule.expectedRegion.h,
          isDetection: false,
        }
      : findExpectedSignatureRegionFromLines(ocr, targetPages, ocrSignals.pageSizes) ?? {
          page: defaultPage,
          x: 0.45,
          y: 0.78,
          w: 0.5,
          h: 0.19,
          isDetection: false,
        };

    return {
      key: "signature",
      status: CheckStatus.missing,
      confidence: null,
      reason: "No handwritten signature detected on the required pages.",
      boxes: [],
      expectedRegion,
      ruleVersion,
      modelVersion,
      ocrSignals,
    };
  }

  const bestBox = matchingBoxes.reduce((best, curr) =>
    (curr.confidence ?? 0) > (best.confidence ?? 0) ? curr : best
  );
  const bestConfidence = bestBox.confidence ?? 0;

  // Row 4: Best confidence below foundMinConfidence
  if (bestConfidence < rule.foundMinConfidence) {
    return {
      key: "signature",
      status: CheckStatus.uncertain,
      confidence: bestConfidence,
      reason: `Possible signature detected on page ${bestBox.page} with low confidence (${bestConfidence}); please confirm.`,
      boxes: matchingBoxes,
      expectedRegion: null,
      ruleVersion,
      modelVersion,
      ocrSignals,
    };
  }

  // Row 5: Best confidence >= foundMinConfidence
  const pageSize = ocrSignals.pageSizes.find((ps) => ps.page === bestBox.page);
  const nearbyLabel = findNearbySignatureLabel(bestBox, ocr.lines, pageSize);
  const reason = nearbyLabel
    ? `Handwritten signature detected on page ${bestBox.page} (near '${nearbyLabel}').`
    : `Handwritten signature detected on page ${bestBox.page}.`;

  return {
    key: "signature",
    status: CheckStatus.found,
    confidence: bestConfidence,
    reason,
    boxes: matchingBoxes,
    expectedRegion: null,
    ruleVersion,
    modelVersion,
    ocrSignals,
  };
}

export function formatDocumentChecksResponse(
  documentId: string,
  docType: string,
  checks: Array<{
    checkKey: string;
    status: CheckStatus;
    confidence: unknown;
    reason: string | null;
    boxes: unknown;
    expectedRegion: unknown;
  }>
) {
  const formattedChecks = checks.map((c) => {
    const style = resolveCheckStyle(c.checkKey, c.status);
    const boxes = Array.isArray(c.boxes) ? c.boxes : [];
    const expectedRegion = c.expectedRegion ?? null;
    return {
      key: c.checkKey,
      status: c.status,
      severity: style.severity,
      color: style.color,
      colorHex: style.colorHex,
      confidence: c.confidence !== null && c.confidence !== undefined ? Number(c.confidence) : null,
      reason: c.reason ?? "",
      boxes,
      expectedRegion,
    };
  });

  const severityRank: Record<string, number> = { error: 0, warning: 1, ok: 2, info: 3 };
  const highlightBoxes: Array<Record<string, unknown>> = [];

  for (const check of formattedChecks) {
    for (const rawBox of check.boxes) {
      if (!rawBox || typeof rawBox !== "object") continue;
      const box = rawBox as Record<string, unknown>;
      highlightBoxes.push({
        checkKey: check.key,
        status: check.status,
        severity: check.severity,
        color: check.color,
        colorHex: check.colorHex,
        page: box.page ?? 1,
        x: box.x,
        y: box.y,
        w: box.w,
        h: box.h,
        confidence: box.confidence ?? check.confidence,
        label: typeof box.label === "string" ? box.label : check.key,
        reason: check.reason,
        isDetection: box.isDetection ?? true,
      });
    }

    if (check.boxes.length === 0 && check.expectedRegion && typeof check.expectedRegion === "object") {
      const region = check.expectedRegion as Record<string, unknown>;
      highlightBoxes.push({
        checkKey: check.key,
        status: check.status,
        severity: check.severity,
        color: check.color,
        colorHex: check.colorHex,
        page: region.page ?? 1,
        x: region.x,
        y: region.y,
        w: region.w,
        h: region.h,
        confidence: null,
        label: check.key === "signature" ? "Expected Signature Area" : check.key,
        reason: check.reason,
        isDetection: Boolean(region.isDetection ?? false),
      });
    }
  }

  highlightBoxes.sort(
    (a, b) =>
      (severityRank[String(a.severity)] ?? 9) - (severityRank[String(b.severity)] ?? 9) ||
      Number(a.page ?? 1) - Number(b.page ?? 1)
  );

  return {
    documentId,
    docType,
    checks: formattedChecks,
    highlightBoxes,
  };
}
