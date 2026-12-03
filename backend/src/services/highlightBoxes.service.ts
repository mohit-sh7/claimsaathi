import { CheckStatus } from "@prisma/client";
import { ParsedBillItem } from "./billParser.service";
import { OcrBbox, OcrLine, OcrResponse } from "./ocr.client";
import { matchNonPayableRule, NonPayableRule } from "./rulesEngine.service";
import { PageSize } from "./signature.service";

export type MistakeSeverity = "ok" | "warning" | "error" | "info";
export type HighlightColorName = "green" | "amber" | "red" | "slate";

export interface ColorStyle {
  severity: MistakeSeverity;
  color: HighlightColorName;
  colorHex: string;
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
  status: CheckStatus;
  confidence: number | null;
  reason: string;
  boxes: HighlightBox[];
  expectedRegion: HighlightBox | null;
  ruleVersion: string;
  modelVersion: string | null;
}

const COLOR_MAP: Record<MistakeSeverity, Omit<ColorStyle, "severity">> = {
  ok: { color: "green", colorHex: "#22C55E" },
  warning: { color: "amber", colorHex: "#F59E0B" },
  error: { color: "red", colorHex: "#EF4444" },
  info: { color: "slate", colorHex: "#64748B" },
};

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function resolveCheckStyle(checkKey: string, status: CheckStatus): ColorStyle {
  let severity: MistakeSeverity;
  if (status === CheckStatus.found) {
    severity = "ok";
  } else if (status === CheckStatus.missing) {
    severity = "error";
  } else if (status === CheckStatus.uncertain) {
    severity = "warning";
  } else if (status === CheckStatus.not_checked) {
    severity = checkKey === "signature" ? "warning" : "info";
  } else {
    severity = "info";
  }

  return { severity, ...COLOR_MAP[severity] };
}

function toNormalizedBox(
  page: number,
  bbox: OcrBbox,
  pageSize: PageSize,
  extra: Partial<Pick<HighlightBox, "confidence" | "label" | "isDetection">> = {}
): HighlightBox | null {
  if (
    !Number.isFinite(bbox.x0) ||
    !Number.isFinite(bbox.y0) ||
    !Number.isFinite(bbox.x1) ||
    !Number.isFinite(bbox.y1) ||
    bbox.x1 <= bbox.x0 ||
    bbox.y1 <= bbox.y0 ||
    bbox.x1 <= 0 ||
    bbox.y1 <= 0 ||
    bbox.x0 >= pageSize.w ||
    bbox.y0 >= pageSize.h
  ) {
    return null;
  }

  const x = round4(clamp01(bbox.x0 / pageSize.w));
  const y = round4(clamp01(bbox.y0 / pageSize.h));
  const w = round4(clamp01(bbox.x1 / pageSize.w) - x);
  const h = round4(clamp01(bbox.y1 / pageSize.h) - y);
  if (w <= 0 || h <= 0) return null;

  return { page, x, y, w, h, ...extra };
}

function collectOcrLinesWithPage(ocr: OcrResponse): OcrLine[] {
  if (Array.isArray(ocr.pages) && ocr.pages.length > 0) {
    const combined: OcrLine[] = [];
    for (const p of ocr.pages) {
      for (const l of p.lines ?? []) {
        combined.push({ ...l, page: l.page ?? p.page });
      }
    }
    if (combined.length > 0) return combined;
  }
  return (ocr.lines ?? []).map((l) => ({ ...l, page: l.page ?? 1 }));
}

function findMatchingLineBox(
  targetText: string,
  targetPage: number,
  allLines: OcrLine[],
  pageSizeMap: Map<number, PageSize>,
  label: string
): HighlightBox | null {
  const pageSize = pageSizeMap.get(targetPage);
  if (!pageSize) return null;

  const needle = targetText.toLowerCase().trim();
  if (!needle) return null;

  // Match exact phrase or significant tokens on the same page
  const tokens = needle
    .split(/\s+/)
    .map((t) => t.replace(/[^a-z0-9]/g, ""))
    .filter((t) => t.length >= 3);

  const pageLines = allLines.filter((l) => (l.page ?? 1) === targetPage && Boolean(l.bbox));
  const candidates = pageLines.filter((l) => {
    const lineLower = l.text.toLowerCase();
    if (lineLower.includes(needle) || needle.includes(lineLower.trim())) return true;
    return tokens.length > 0 && tokens.filter((t) => lineLower.includes(t)).length >= Math.min(2, tokens.length);
  });

  if (candidates.length === 0) return null;

  // If multiple matches share the same vertical band (table cells on one row), union their bboxes
  const anchor = candidates[0];
  const anchorMid = (anchor.bbox!.y0 + anchor.bbox!.y1) / 2;
  const anchorH = Math.max(10, anchor.bbox!.y1 - anchor.bbox!.y0);
  const rowBoxes = pageLines
    .filter((l) => {
      const mid = (l.bbox!.y0 + l.bbox!.y1) / 2;
      return Math.abs(mid - anchorMid) <= anchorH * 0.65;
    })
    .map((l) => l.bbox!);

  const targetBoxes = rowBoxes.length > 0 ? rowBoxes : [anchor.bbox!];
  const merged: OcrBbox = {
    x0: Math.min(...targetBoxes.map((b) => b.x0)),
    y0: Math.min(...targetBoxes.map((b) => b.y0)),
    x1: Math.max(...targetBoxes.map((b) => b.x1)),
    y1: Math.max(...targetBoxes.map((b) => b.y1)),
  };

  return toNormalizedBox(targetPage, merged, pageSize, { label, isDetection: true });
}

export function buildMistakeHighlightChecks(params: {
  ocr: OcrResponse;
  pageSizes: PageSize[];
  lineItems: ParsedBillItem[];
  billTotalMismatch: boolean;
  nonPayableRules: NonPayableRule[];
  ruleVersion?: string;
  signatureStatus?: CheckStatus;
  signatureBoxes?: HighlightBox[];
}): DocumentMistakeCheckInput[] {
  const {
    ocr,
    pageSizes,
    lineItems,
    billTotalMismatch,
    nonPayableRules,
    ruleVersion = "v1.0",
    signatureStatus,
    signatureBoxes = [],
  } = params;
  const pageSizeMap = new Map<number, PageSize>(pageSizes.map((ps) => [ps.page, ps]));
  const allLines = collectOcrLinesWithPage(ocr);
  const checks: DocumentMistakeCheckInput[] = [];

  const signatureLineRegex =
    /(?:doctor(?:'s)?\s*signature|authorised\s*signatory|authorized\s*signatory|patient\s*signature|attendant\s*signature|cashier\s*signature|pharmacist\s*signature|hospital\s*(?:stamp|seal)|treating\s*doctor\s*sign|signature\s*(?:of\s+[a-z\s.&\/]{2,30})?)(?:\s*\([^)]{0,30}\))?\s*[:\-]?\s*(?:_{2,}|-{2,}|\.{3,}|\[?\s*(?:blank|empty|missing|pending|tbd|unsigned|placeholder)\s*\]?)?$/i;

  // 1. Placeholder signature / stamp markers ([SIGNATURE PLACEHOLDER], [HOSPITAL STAMP PLACEHOLDER], etc.)
  const placeholderRegex =
    /\[\s*(?:doctor\s*)?(?:signature|stamp|seal)[^\]]*placeholder[^\]]*\]|intentionally\s+left\s+as\s+labelled\s+placeholders/i;
  const placeholderBoxes: HighlightBox[] = [];
  for (const line of allLines) {
    if (!placeholderRegex.test(line.text) || !line.bbox) continue;
    const page = line.page ?? 1;
    const size = pageSizeMap.get(page);
    if (!size) continue;
    const box = toNormalizedBox(page, line.bbox, size, {
      label: line.text.trim().slice(0, 60),
      isDetection: true,
    });
    if (box) placeholderBoxes.push(box);
  }
  if (placeholderBoxes.length > 0 || placeholderRegex.test(ocr.text)) {
    checks.push({
      checkKey: "placeholders",
      status: CheckStatus.missing,
      confidence: 1,
      reason: `Placeholder text found (${placeholderBoxes.length || 1} occurrence(s)) instead of an actual signature or hospital stamp.`,
      boxes: placeholderBoxes,
      expectedRegion: null,
      ruleVersion,
      modelVersion: "deterministic-rules-v1",
    });
  }

  // 1b. Unfilled / missing signature lines across ALL pages (highlighted in RED when no verified signature overlaps that zone)
  {
    const missingSigBoxes: HighlightBox[] = [];
    for (const line of allLines) {
      if (!line.bbox || placeholderRegex.test(line.text)) continue;
      if (!signatureLineRegex.test(line.text.trim())) continue;
      const page = line.page ?? 1;
      const size = pageSizeMap.get(page);
      if (!size) continue;
      const lineH = Math.max(12, line.bbox.y1 - line.bbox.y0);
      const expanded: OcrBbox = {
        x0: Math.max(0, line.bbox.x0 - 8),
        y0: Math.max(0, line.bbox.y0 - lineH * 1.6),
        x1: Math.min(size.w, Math.max(line.bbox.x1 + 24, line.bbox.x0 + size.w * 0.28)),
        y1: Math.min(size.h, line.bbox.y1 + lineH * 0.4),
      };
      const box = toNormalizedBox(page, expanded, size, {
        label: `Missing Signature: ${line.text.trim().slice(0, 42)}`,
        isDetection: false,
      });
      if (!box) continue;

      // Skip if a verified/found signature detection already covers this signature line region
      const coveredBySignature =
        signatureStatus === CheckStatus.found &&
        signatureBoxes.some((sig) => {
          if (sig.page !== page) return false;
          const sigCy = sig.y + sig.h / 2;
          const boxCy = box.y + box.h / 2;
          const sigCx = sig.x + sig.w / 2;
          const boxCx = box.x + box.w / 2;
          const xOverlaps = sig.x <= box.x + box.w + 0.06 && sig.x + sig.w >= box.x - 0.06;
          return Math.abs(sigCy - boxCy) <= 0.16 && (xOverlaps || Math.abs(sigCx - boxCx) <= 0.2);
        });
      if (coveredBySignature) continue;

      missingSigBoxes.push(box);
    }
    if (missingSigBoxes.length > 0) {
      checks.push({
        checkKey: "missing_signature",
        status: CheckStatus.missing,
        confidence: null,
        reason: `Signature or hospital stamp line appears unsigned or unfilled (${missingSigBoxes.length} location(s) across pages).`,
        boxes: missingSigBoxes.slice(0, 12),
        expectedRegion: null,
        ruleVersion,
        modelVersion: "deterministic-rules-v1",
      });
    }
  }

  // 1c. Empty / unfilled form & bill fields (highlighted in YELLOW)
  const emptyExplicitRegex =
    /^([A-Za-z][A-Za-z0-9\s./()&-]{2,42}?)\s*[:\-]\s*(?:_{2,}|-{2,}|\.{3,}|\[?\s*(?:n\/?a|tbd|nil|blank|empty|missing|pending|none|placeholder)\s*\]?|\s*)$/i;
  const standaloneBlankRegex =
    /^(?:_{3,}|-{3,}|\[?\s*(?:blank|empty|missing|tbd|n\/?a|placeholder)\s*\]?)$/i;
  const emptyFieldBoxes: HighlightBox[] = [];
  const emptyFieldLabels: string[] = [];

  for (const line of allLines) {
    const lineBbox = line.bbox;
    if (!lineBbox) continue;
    const text = line.text.trim();
    if (!text || placeholderRegex.test(text) || signatureLineRegex.test(text)) continue;

    const page = line.page ?? 1;
    const size = pageSizeMap.get(page);
    if (!size) continue;

    const explicitMatch = text.match(emptyExplicitRegex);
    let fieldLabel: string | null = null;

    if (explicitMatch) {
      const candidateLabel = explicitMatch[1].trim();
      const hasTrailingColonOnly = /[:\-]\s*$/.test(text);
      if (hasTrailingColonOnly) {
        // Check if a filled sibling cell sits to the right on the same row
        const lineMid = (lineBbox.y0 + lineBbox.y1) / 2;
        const lineH = Math.max(10, lineBbox.y1 - lineBbox.y0);
        const hasRightValue = allLines.some((other) => {
          if (other === line || (other.page ?? 1) !== page || !other.bbox) return false;
          const otherMid = (other.bbox.y0 + other.bbox.y1) / 2;
          return (
            Math.abs(otherMid - lineMid) <= lineH * 0.65 &&
            other.bbox.x0 > lineBbox.x1 - 4 &&
            Boolean(other.text.trim()) &&
            !standaloneBlankRegex.test(other.text.trim())
          );
        });
        if (!hasRightValue && candidateLabel.length >= 3) {
          fieldLabel = candidateLabel;
        }
      } else {
        fieldLabel = candidateLabel;
      }
    } else if (standaloneBlankRegex.test(text)) {
      fieldLabel = "Unfilled Value";
    }

    if (!fieldLabel) continue;
    const box = toNormalizedBox(page, lineBbox, size, {
      label: `Empty Field: ${fieldLabel.slice(0, 36)}`,
      isDetection: true,
    });
    if (box) {
      emptyFieldBoxes.push(box);
      emptyFieldLabels.push(fieldLabel);
    }
  }

  if (emptyFieldBoxes.length > 0) {
    checks.push({
      checkKey: "empty_fields",
      status: CheckStatus.uncertain,
      confidence: 0.9,
      reason: `Detected ${emptyFieldBoxes.length} empty or unfilled field(s): ${Array.from(new Set(emptyFieldLabels)).slice(0, 4).join(", ")}.`,
      boxes: emptyFieldBoxes.slice(0, 25),
      expectedRegion: null,
      ruleVersion,
      modelVersion: "deterministic-rules-v1",
    });
  }

  // 2. IRDAI Non-Payable bill items matched to line bounding boxes
  const nonPayableBoxes: HighlightBox[] = [];
  const matchedLabels: string[] = [];
  for (const item of lineItems) {
    const matched = matchNonPayableRule(item.description, nonPayableRules);
    if (!matched) continue;
    matchedLabels.push(`${item.description} (${matched.itemName})`);
    const rowBox = findMatchingLineBox(
      item.description,
      item.page,
      allLines,
      pageSizeMap,
      `Non-Payable: ${matched.itemName}`
    );
    if (rowBox) nonPayableBoxes.push(rowBox);
  }
  if (matchedLabels.length > 0) {
    checks.push({
      checkKey: "non_payable_items",
      status: CheckStatus.uncertain,
      confidence: 0.9,
      reason: `Detected ${matchedLabels.length} IRDAI non-payable line item(s): ${matchedLabels.slice(0, 4).join(", ")}.`,
      boxes: nonPayableBoxes,
      expectedRegion: null,
      ruleVersion,
      modelVersion: "irdai-rules-v1",
    });
  }

  // 3. Bill total arithmetic mismatch
  if (billTotalMismatch) {
    const totalBoxes: HighlightBox[] = [];
    const totalRegex = /(grand\s*total|total\s*amount|net\s*amount|net\s*payable|bill\s*total|\btotal\b)/i;
    for (const line of allLines) {
      if (!totalRegex.test(line.text) || !line.bbox) continue;
      const page = line.page ?? 1;
      const box = findMatchingLineBox(line.text, page, allLines, pageSizeMap, "Bill Total Mismatch");
      if (box) {
        totalBoxes.push(box);
        break;
      }
    }
    checks.push({
      checkKey: "bill_total_mismatch",
      status: CheckStatus.missing,
      confidence: 1,
      reason: "Printed hospital bill total does not match the sum of parsed line items.",
      boxes: totalBoxes,
      expectedRegion: null,
      ruleVersion,
      modelVersion: "deterministic-arithmetic-v1",
    });
  }

  // 4. Low-confidence illegible OCR lines (< 0.55)
  const lowConfBoxes: HighlightBox[] = [];
  for (const line of allLines) {
    if (line.confidence === null || line.confidence === undefined || line.confidence >= 0.55 || !line.bbox) {
      continue;
    }
    const page = line.page ?? 1;
    const size = pageSizeMap.get(page);
    if (!size) continue;
    const box = toNormalizedBox(page, line.bbox, size, {
      confidence: round4(line.confidence),
      label: `Low OCR confidence (${Math.round(line.confidence * 100)}%)`,
      isDetection: true,
    });
    if (box) lowConfBoxes.push(box);
  }
  if (lowConfBoxes.length > 0) {
    const minConf = Math.min(...lowConfBoxes.map((b) => b.confidence ?? 1));
    checks.push({
      checkKey: "low_confidence_lines",
      status: CheckStatus.uncertain,
      confidence: minConf,
      reason: `${lowConfBoxes.length} OCR line(s) have low recognition confidence (<55%) and need verification.`,
      boxes: lowConfBoxes.slice(0, 25),
      expectedRegion: null,
      ruleVersion,
      modelVersion: ocr.source || "ocr",
    });
  }

  return checks;
}
