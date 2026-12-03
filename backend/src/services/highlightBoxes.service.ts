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
    return combined;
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
}): DocumentMistakeCheckInput[] {
  const { ocr, pageSizes, lineItems, billTotalMismatch, nonPayableRules, ruleVersion = "v1.0" } = params;
  const pageSizeMap = new Map<number, PageSize>(pageSizes.map((ps) => [ps.page, ps]));
  const allLines = collectOcrLinesWithPage(ocr);
  const checks: DocumentMistakeCheckInput[] = [];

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
