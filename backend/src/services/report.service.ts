import { CheckStatus, ClaimStatus, OcrStatus } from "@prisma/client";
import { PDFDocument, PDFFont, PDFPage, StandardFonts, rgb } from "pdf-lib";
import { prisma } from "../db/prisma";
import { HttpError } from "../middleware/errorHandler";
import { computeLiveClaimChecklist, LiveChecklistItem } from "../routes/checklists.routes";
import {
  PolicyRiskAlert,
  ReadinessFactor,
  ReadinessTier,
} from "./acceptanceScore.service";
import { getClaimReadinessEvaluation, recomputeClaimAudit } from "./audit.service";
import { ChecklistDocRule } from "./classification.service";
import { formatRupeesAscii, sanitizePdfText, wrapText } from "./pdfText.util";

export interface ReportCheckItem {
  checkKey: string;
  status: CheckStatus | string;
  confidence: number | null;
  reason: string | null;
  pages: number[];
}

export interface ReportDocumentItem {
  id: string;
  docType: string;
  originalFilename: string;
  ocrStatus: OcrStatus | string;
  pageCount: number;
  needsReview: boolean;
  userConfirmed: boolean;
  errorCode: string | null;
  rejectionReason?: string | null;
  checks: ReportCheckItem[];
}

export interface AuditReportData {
  claimId: string;
  insurerCode: string;
  claimType: string;
  claimStatus: ClaimStatus | string;
  hospitalName: string | null;
  diagnosis: string | null;
  generatedAt: Date;
  readinessTier: ReadinessTier | string;
  readinessScore?: number;
  readinessFactors: ReadinessFactor[];
  policyRiskAlerts?: PolicyRiskAlert[];
  readinessPct: number;
  requiredReadyCount: number;
  requiredTotalCount: number;
  totalBilledPaise: bigint | number;
  estimatedPayablePaise: bigint | number;
  nonPayableDeductionPaise: bigint | number;
  roomRentDeductionPaise: bigint | number;
  copayDeductionPaise: bigint | number;
  checklistItems: Array<{
    docType: string;
    title: string;
    status: string;
    required: boolean;
    missingKeywords?: string[];
    aiMissingItems?: string[];
  }>;
  documents: ReportDocumentItem[];
  nonPayableItems: Array<{
    itemName?: string;
    description?: string;
    category?: string;
    amountPaise?: number;
    listNumber?: number;
  }>;
  waitingPeriodAlerts: string[];
  grievanceSummary: string | null;
}

const CHECK_DISPLAY_TITLES: Record<string, string> = {
  signature: "Handwritten Signature & Stamp Verification",
  missing_signature: "Unsigned Signature / Stamp Line",
  placeholders: "Placeholder Text Check",
  empty_fields: "Empty / Unfilled Fields",
  non_payable_items: "IRDAI Non-Payable Items",
  bill_total_mismatch: "Bill Total Discrepancy",
  low_confidence_lines: "Low OCR Readability Region",
  missing_claim_details: "Missing Claim / Hospital Details",
};

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 44;
const CONTENT_WIDTH = A4_WIDTH - MARGIN_X * 2;
const BOTTOM_LIMIT = 56;

const COLOR_DARK = rgb(0.08, 0.12, 0.2);
const COLOR_MUTED = rgb(0.38, 0.44, 0.52);
const COLOR_EMERALD = rgb(0.02, 0.37, 0.27);
const COLOR_EMERALD_BG = rgb(0.93, 0.98, 0.95);
const COLOR_RED = rgb(0.75, 0.14, 0.14);
const COLOR_AMBER = rgb(0.72, 0.42, 0.04);
const COLOR_BORDER = rgb(0.84, 0.87, 0.91);
const COLOR_SLATE_BG = rgb(0.96, 0.97, 0.98);

function resolveStatusColor(status: string) {
  const s = status.toUpperCase();
  if (s === "FOUND" || s === "PASSED" || s === "COMPLETED" || s === "READY_TO_SUBMIT") {
    return COLOR_EMERALD;
  }
  if (s === "MISSING" || s === "ERROR" || s === "FAILED" || s === "REUPLOAD_REQUIRED" || s === "NOT_READY") {
    return COLOR_RED;
  }
  if (s === "UNCERTAIN" || s === "WARNING" || s === "ACTION_REQUIRED" || s === "PROCESSING" || s === "LOW") {
    return COLOR_AMBER;
  }
  return COLOR_MUTED;
}

class PdfReportWriter {
  pdf!: PDFDocument;
  page!: PDFPage;
  regular!: PDFFont;
  bold!: PDFFont;
  y = A4_HEIGHT - 44;
  pageNumber = 1;

  async init() {
    this.pdf = await PDFDocument.create();
    this.bold = await this.pdf.embedFont(StandardFonts.HelveticaBold);
    this.regular = await this.pdf.embedFont(StandardFonts.Helvetica);
    this.page = this.pdf.addPage([A4_WIDTH, A4_HEIGHT]);
    this.y = A4_HEIGHT - 44;
  }

  ensureSpace(requiredHeight: number) {
    if (this.y - requiredHeight < BOTTOM_LIMIT) {
      this.drawFooter();
      this.page = this.pdf.addPage([A4_WIDTH, A4_HEIGHT]);
      this.pageNumber += 1;
      this.y = A4_HEIGHT - 48;
    }
  }

  drawFooter() {
    this.page.drawLine({
      start: { x: MARGIN_X, y: 38 },
      end: { x: A4_WIDTH - MARGIN_X, y: 38 },
      thickness: 0.6,
      color: COLOR_BORDER,
    });
    this.page.drawText(
      sanitizePdfText("ClaimSaathi Pre-Submission Claim Verification Report (Advisory Only)"),
      { x: MARGIN_X, y: 24, size: 8, font: this.regular, color: COLOR_MUTED }
    );
    const pageLabel = `Page ${this.pageNumber}`;
    const labelW = this.regular.widthOfTextAtSize(pageLabel, 8);
    this.page.drawText(pageLabel, {
      x: A4_WIDTH - MARGIN_X - labelW,
      y: 24,
      size: 8,
      font: this.regular,
      color: COLOR_MUTED,
    });
  }

  drawSectionTitle(title: string) {
    this.ensureSpace(34);
    this.y -= 8;
    this.page.drawRectangle({
      x: MARGIN_X,
      y: this.y - 18,
      width: CONTENT_WIDTH,
      height: 22,
      color: COLOR_EMERALD_BG,
      borderColor: COLOR_BORDER,
      borderWidth: 0.6,
    });
    this.page.drawText(sanitizePdfText(title), {
      x: MARGIN_X + 10,
      y: this.y - 11,
      size: 10.5,
      font: this.bold,
      color: COLOR_EMERALD,
    });
    this.y -= 28;
  }

  drawParagraph(
    text: string,
    options: {
      font?: PDFFont;
      size?: number;
      color?: ReturnType<typeof rgb>;
      indent?: number;
      lineGap?: number;
    } = {}
  ) {
    const font = options.font ?? this.regular;
    const size = options.size ?? 9.5;
    const color = options.color ?? COLOR_DARK;
    const indent = options.indent ?? 0;
    const lineGap = options.lineGap ?? 13;
    const lines = wrapText(text, CONTENT_WIDTH - indent, font, size);

    for (const line of lines) {
      this.ensureSpace(lineGap + 4);
      this.page.drawText(line, {
        x: MARGIN_X + indent,
        y: this.y,
        size,
        font,
        color,
      });
      this.y -= lineGap;
    }
  }

  drawKeyValueRow(label: string, value: string, valueColor = COLOR_DARK) {
    this.ensureSpace(16);
    const labelText = sanitizePdfText(`${label}:`);
    this.page.drawText(labelText, {
      x: MARGIN_X + 6,
      y: this.y,
      size: 9.5,
      font: this.bold,
      color: COLOR_MUTED,
    });
    const valLines = wrapText(value, CONTENT_WIDTH - 170, this.regular, 9.5);
    valLines.forEach((line, idx) => {
      if (idx > 0) this.ensureSpace(13);
      this.page.drawText(line, {
        x: MARGIN_X + 165,
        y: this.y,
        size: 9.5,
        font: idx === 0 ? this.bold : this.regular,
        color: valueColor,
      });
      this.y -= 13;
    });
  }
}

export async function buildClaimAuditReportPdf(data: AuditReportData): Promise<Buffer> {
  const writer = new PdfReportWriter();
  await writer.init();

  // Top Brand Header
  writer.page.drawRectangle({
    x: MARGIN_X,
    y: writer.y - 46,
    width: CONTENT_WIDTH,
    height: 54,
    color: COLOR_EMERALD,
  });
  writer.page.drawText("CLAIMSAATHI - CLAIM AUDIT & READINESS REPORT", {
    x: MARGIN_X + 14,
    y: writer.y - 18,
    size: 13,
    font: writer.bold,
    color: rgb(1, 1, 1),
  });
  writer.page.drawText(
    sanitizePdfText(
      `Claim ID: ${data.claimId}  |  Insurer: ${data.insurerCode.replace(/_/g, " ")} (${data.claimType})`
    ),
    {
      x: MARGIN_X + 14,
      y: writer.y - 36,
      size: 9,
      font: writer.regular,
      color: rgb(0.86, 0.96, 0.91),
    }
  );
  writer.y -= 62;

  // Claim Metadata
  writer.drawKeyValueRow("Generated At", data.generatedAt.toISOString().replace("T", " ").slice(0, 19) + " UTC");
  writer.drawKeyValueRow("Claim Status", String(data.claimStatus).replace(/_/g, " "), resolveStatusColor(String(data.claimStatus)));
  if (data.hospitalName) writer.drawKeyValueRow("Hospital Name", data.hospitalName);
  if (data.diagnosis) writer.drawKeyValueRow("Diagnosis", data.diagnosis);

  // 1. Readiness Tier & Checklist Completeness
  writer.drawSectionTitle("1. CLAIM READINESS TIER & CHECKLIST COMPLETENESS");
  const tierColor =
    data.readinessTier === "READY"
      ? COLOR_EMERALD
      : data.readinessTier === "FIX_FIRST"
        ? COLOR_AMBER
        : COLOR_RED;
  const tierSummary =
    typeof data.readinessScore === "number"
      ? `${data.readinessTier} (Checklist/Verification Indicator: ${Math.round(data.readinessScore)}/100)`
      : `${data.readinessTier}`;
  writer.drawKeyValueRow("Readiness Tier", tierSummary, tierColor);
  writer.drawKeyValueRow(
    "Checklist Completeness",
    `${data.readinessPct}% (${data.requiredReadyCount} of ${data.requiredTotalCount} required documents ready)`
  );

  if (data.readinessFactors.length > 0) {
    writer.y -= 3;
    writer.drawParagraph("Blockers & Verification Findings:", { font: writer.bold, size: 9.5, indent: 6 });
    for (const f of data.readinessFactors) {
      const sevLabel = f.severity === "blocker" ? "BLOCKER" : "WARNING";
      writer.drawParagraph(`- [${sevLabel}] ${f.factor}: ${f.reason}`, {
        size: 9,
        indent: 14,
        color: f.severity === "blocker" ? COLOR_RED : COLOR_AMBER,
      });
      if (f.howToFix) {
        writer.drawParagraph(`Fix: ${f.howToFix}`, {
          size: 8.5,
          indent: 22,
          color: COLOR_MUTED,
        });
      }
    }
  }

  if (data.policyRiskAlerts && data.policyRiskAlerts.length > 0) {
    writer.y -= 3;
    writer.drawParagraph("Policy Admissibility Risk Alerts (Separate from Documentation):", {
      font: writer.bold,
      size: 9.2,
      indent: 6,
      color: COLOR_AMBER,
    });
    for (const r of data.policyRiskAlerts) {
      writer.drawParagraph(`- ${r.reason} (Action: ${r.howToFix})`, {
        size: 8.6,
        indent: 14,
        color: COLOR_AMBER,
      });
    }
  }

  // 2. Payout & IRDAI Deductions Estimate
  writer.drawSectionTitle("2. ESTIMATED PAYOUT & IRDAI DEDUCTION BREAKDOWN");
  writer.drawKeyValueRow("Total Hospital Billed", formatRupeesAscii(data.totalBilledPaise));
  writer.drawKeyValueRow(
    "Estimated Net Payable",
    formatRupeesAscii(data.estimatedPayablePaise),
    COLOR_EMERALD
  );
  writer.drawKeyValueRow(
    "IRDAI Non-Payables Cut",
    `- ${formatRupeesAscii(data.nonPayableDeductionPaise)}`,
    Number(data.nonPayableDeductionPaise) > 0 ? COLOR_AMBER : COLOR_MUTED
  );
  writer.drawKeyValueRow(
    "Room-Rent Proportionate Cut",
    `- ${formatRupeesAscii(data.roomRentDeductionPaise)}`,
    Number(data.roomRentDeductionPaise) > 0 ? COLOR_AMBER : COLOR_MUTED
  );
  writer.drawKeyValueRow(
    "Co-pay & Deductible Share",
    `- ${formatRupeesAscii(data.copayDeductionPaise)}`,
    Number(data.copayDeductionPaise) > 0 ? COLOR_AMBER : COLOR_MUTED
  );

  // 3. Insurer Document Checklist
  writer.drawSectionTitle("3. INSURER DOCUMENT CHECKLIST");
  if (data.checklistItems.length === 0) {
    writer.drawParagraph("No insurer checklist template matched this claim.", { indent: 6, color: COLOR_MUTED });
  } else {
    for (const item of data.checklistItems) {
      const reqLabel = item.required ? "Required" : "Optional";
      writer.drawParagraph(`[${item.status}] ${item.title} (${reqLabel})`, {
        font: writer.bold,
        size: 9.5,
        indent: 6,
        color: resolveStatusColor(item.status),
      });
      if (item.missingKeywords && item.missingKeywords.length > 0) {
        writer.drawParagraph(`Missing keywords: ${item.missingKeywords.join(", ")}`, {
          size: 8.5,
          indent: 18,
          color: COLOR_AMBER,
        });
      }
      if (item.aiMissingItems && item.aiMissingItems.length > 0) {
        writer.drawParagraph(`Flagged details: ${item.aiMissingItems.join("; ")}`, {
          size: 8.5,
          indent: 18,
          color: COLOR_RED,
        });
      }
    }
  }

  // 4. Document Verification & Visual Highlight Findings
  writer.drawSectionTitle("4. DOCUMENT INSPECTION & VISUAL HIGHLIGHT FINDINGS");
  if (data.documents.length === 0) {
    writer.drawParagraph("No documents have been uploaded to this claim yet.", { indent: 6, color: COLOR_MUTED });
  } else {
    data.documents.forEach((doc, idx) => {
      writer.ensureSpace(36);
      writer.y -= 4;
      writer.page.drawRectangle({
        x: MARGIN_X,
        y: writer.y - 14,
        width: CONTENT_WIDTH,
        height: 18,
        color: COLOR_SLATE_BG,
      });
      writer.page.drawText(
        sanitizePdfText(
          `${idx + 1}. ${doc.originalFilename}  [${doc.docType}]  |  Status: ${doc.ocrStatus}  |  Pages: ${doc.pageCount}`
        ),
        {
          x: MARGIN_X + 6,
          y: writer.y - 9,
          size: 9,
          font: writer.bold,
          color: resolveStatusColor(String(doc.ocrStatus)),
        }
      );
      writer.y -= 24;

      if (doc.rejectionReason) {
        writer.drawParagraph(`Rejection / Quality Alert: ${doc.rejectionReason}`, {
          size: 9,
          indent: 12,
          color: COLOR_RED,
        });
      }

      if (doc.checks.length === 0) {
        writer.drawParagraph("No verification checks recorded for this document.", {
          size: 8.8,
          indent: 12,
          color: COLOR_MUTED,
        });
      } else {
        for (const chk of doc.checks) {
          const checkTitle = CHECK_DISPLAY_TITLES[chk.checkKey] ?? chk.checkKey.replace(/_/g, " ");
          const confNote = chk.confidence !== null ? ` (${Math.round(chk.confidence * 100)}% conf)` : "";
          const pageNote = chk.pages.length > 0 ? ` [Pages: ${Array.from(new Set(chk.pages)).join(", ")}]` : "";
          writer.drawParagraph(`- [${String(chk.status).toUpperCase()}] ${checkTitle}${confNote}${pageNote}`, {
            font: writer.bold,
            size: 9,
            indent: 12,
            color: resolveStatusColor(String(chk.status)),
          });
          if (chk.reason) {
            writer.drawParagraph(chk.reason, {
              size: 8.6,
              indent: 22,
              color: COLOR_DARK,
            });
          }
        }
      }
    });
  }

  // 5. Flagged Non-Payables, Waiting Period Alerts & Disclaimer
  writer.drawSectionTitle("5. NON-PAYABLE ITEMS, POLICY ALERTS & IRDAI ADVISORY");
  if (data.nonPayableItems.length > 0) {
    writer.drawParagraph(`Flagged IRDAI Non-Payable Items (${data.nonPayableItems.length}):`, {
      font: writer.bold,
      size: 9.2,
      indent: 6,
    });
    for (const item of data.nonPayableItems.slice(0, 15)) {
      const label = item.description || item.itemName || "Non-payable item";
      const listTag =
        item.listNumber === 0
          ? " [AI-suggested, verify]"
          : item.listNumber && item.listNumber > 0
            ? ` [Annexure I List ${item.listNumber}]`
            : "";
      const cat = item.category ? ` [${item.category}]` : "";
      const amt = item.amountPaise ? ` - ${formatRupeesAscii(item.amountPaise)}` : "";
      writer.drawParagraph(`- ${label}${cat}${listTag}${amt}`, { size: 8.6, indent: 14 });
    }
  } else {
    writer.drawParagraph("No IRDAI Annexure-I non-payable deductions detected.", {
      size: 9,
      indent: 6,
      color: COLOR_EMERALD,
    });
  }

  if (data.waitingPeriodAlerts.length > 0) {
    writer.y -= 4;
    writer.drawParagraph("Policy Sub-Limit / Waiting Period Alerts:", {
      font: writer.bold,
      size: 9.2,
      indent: 6,
      color: COLOR_AMBER,
    });
    for (const alert of data.waitingPeriodAlerts) {
      writer.drawParagraph(`- ${alert}`, { size: 8.6, indent: 14, color: COLOR_AMBER });
    }
  }

  if (data.grievanceSummary) {
    writer.y -= 4;
    writer.drawParagraph(`Audit Note: ${data.grievanceSummary}`, {
      size: 8.8,
      indent: 6,
      color: COLOR_MUTED,
    });
  }

  writer.y -= 6;
  writer.drawParagraph(
    "IRDAI Reminder & Disclaimer: Under IRDAI Master Circular 2024, insurers must settle claims within 30 days of receiving all complete documents. ClaimSaathi provides automated pre-submission checks for informational assistance only and does not guarantee insurer approval or payout amounts.",
    { size: 8.2, indent: 4, color: COLOR_MUTED, lineGap: 11 }
  );

  writer.drawFooter();
  const pdfBytes = await writer.pdf.save();
  return Buffer.from(pdfBytes);
}

function extractPagesFromJson(boxesJson: unknown, expectedRegionJson: unknown): number[] {
  const pages: number[] = [];
  if (Array.isArray(boxesJson)) {
    for (const b of boxesJson) {
      const page = Number((b as { page?: number })?.page);
      if (Number.isFinite(page) && page >= 1 && !pages.includes(page)) {
        pages.push(page);
      }
    }
  }
  const expPage = Number((expectedRegionJson as { page?: number } | null)?.page);
  if (pages.length === 0 && Number.isFinite(expPage) && expPage >= 1) {
    pages.push(expPage);
  }
  return pages;
}

export async function generateClaimAuditReportPdf(claimId: string): Promise<Buffer> {
  const claim = await prisma.claim.findUnique({
    where: { id: claimId },
    include: {
      documents: {
        include: { checks: true },
        orderBy: { createdAt: "asc" },
      },
      audits: {
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });

  if (!claim) {
    throw new HttpError(404, "Claim not found");
  }

  let latestAudit: (typeof claim.audits)[number] | null = claim.audits[0] ?? null;
  if (!latestAudit && claim.documents.length > 0) {
    const recomputed = await recomputeClaimAudit(claim.id);
    latestAudit = recomputed?.audit ?? null;
  }

  const waitingAlertsRaw = Array.isArray(latestAudit?.waitingPeriodAlertsJson)
    ? (latestAudit.waitingPeriodAlertsJson as unknown[])
    : [];
  const waitingPeriodAlerts = waitingAlertsRaw
    .map((item) => {
      if (typeof item === "string") return item;
      const obj = item as { message?: string; condition?: string; reason?: string } | null;
      return obj?.message || obj?.reason || obj?.condition || JSON.stringify(item);
    })
    .filter(Boolean);

  const checklist = await prisma.insurerChecklist.findUnique({
    where: {
      insurerCode_claimType: {
        insurerCode: claim.insurerCode,
        claimType: claim.claimType,
      },
    },
  });
  const requiredDocs = (checklist?.requiredDocsJson as unknown as ChecklistDocRule[]) ?? [];
  const liveChecklist = computeLiveClaimChecklist(requiredDocs, claim.documents);
  const readiness = await getClaimReadinessEvaluation(claim.id, waitingPeriodAlerts);

  const nonPayableRaw = Array.isArray(latestAudit?.nonPayableItemsJson)
    ? (latestAudit.nonPayableItemsJson as Array<{
        itemName?: string;
        description?: string;
        category?: string;
        amountPaise?: number;
      }>)
    : [];

  const documents: ReportDocumentItem[] = claim.documents.map((doc) => {
    const ext = (doc.extractedJson ?? {}) as { rejectionReason?: string };
    return {
      id: doc.id,
      docType: doc.docType,
      originalFilename: doc.originalFilename,
      ocrStatus: doc.ocrStatus,
      pageCount: doc.pageCount,
      needsReview: doc.needsReview,
      userConfirmed: doc.userConfirmed,
      errorCode: doc.errorCode,
      rejectionReason: ext.rejectionReason ?? null,
      checks: doc.checks.map((chk) => ({
        checkKey: chk.checkKey,
        status: chk.status,
        confidence: chk.confidence !== null ? Number(chk.confidence) : null,
        reason: chk.reason ?? null,
        pages: extractPagesFromJson(chk.boxes, chk.expectedRegion),
      })),
    };
  });

  return buildClaimAuditReportPdf({
    claimId: claim.id,
    insurerCode: claim.insurerCode,
    claimType: claim.claimType,
    claimStatus: claim.status,
    hospitalName: claim.hospitalName,
    diagnosis: claim.diagnosis,
    generatedAt: new Date(),
    readinessTier: readiness?.tier ?? liveChecklist.readinessTier,
    readinessScore: readiness?.readinessScore ?? liveChecklist.readinessScore,
    readinessFactors: readiness?.factors ?? liveChecklist.readinessFactors,
    policyRiskAlerts: readiness?.policyRiskAlerts ?? liveChecklist.policyRiskAlerts,
    readinessPct: liveChecklist.readinessPct,
    requiredReadyCount: liveChecklist.requiredPassed,
    requiredTotalCount: liveChecklist.requiredTotal,
    totalBilledPaise: latestAudit?.totalBilledPaise ?? BigInt(0),
    estimatedPayablePaise: latestAudit?.estimatedPayablePaise ?? BigInt(0),
    nonPayableDeductionPaise: latestAudit?.nonPayableDeductionPaise ?? BigInt(0),
    roomRentDeductionPaise: latestAudit?.roomRentDeductionPaise ?? BigInt(0),
    copayDeductionPaise: latestAudit?.copayDeductionPaise ?? BigInt(0),
    checklistItems: liveChecklist.items.map((item: LiveChecklistItem) => ({
      docType: item.docType,
      title: item.title,
      status: item.status,
      required: item.required,
      missingKeywords: item.missingKeywords,
      aiMissingItems: item.aiMissingItems,
    })),
    documents,
    nonPayableItems: nonPayableRaw,
    waitingPeriodAlerts,
    grievanceSummary: latestAudit?.grievanceSummary ?? null,
  });
}
