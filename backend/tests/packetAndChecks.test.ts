import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { CheckStatus } from "@prisma/client";
import { PDFDocument } from "pdf-lib";
import { env } from "../src/config/env";
import { formatDocumentChecksResponse } from "../src/services/signature.service";
import { buildMistakeHighlightChecks } from "../src/services/highlightBoxes.service";
import { compileClaimPacketPdf } from "../src/services/packet.service";
import { sanitizePdfText } from "../src/services/pdfText.util";
import { buildClaimAuditReportPdf } from "../src/services/report.service";
import { uploadEncryptedObject } from "../src/services/storage.service";

test("W7: formatDocumentChecksResponse returns normalized boxes and expectedRegion cleanly", () => {
  const formatted = formatDocumentChecksResponse("doc_123", "discharge_summary", [
    {
      checkKey: "signature",
      status: CheckStatus.found,
      confidence: 0.91,
      reason: "Handwritten signature detected on page 2",
      boxes: [{ page: 2, x: 0.58, y: 0.82, w: 0.22, h: 0.06 }],
      expectedRegion: null,
    },
    {
      checkKey: "signature",
      status: CheckStatus.missing,
      confidence: null,
      reason: "Nothing detected on the pages checked",
      boxes: [],
      expectedRegion: { page: 2, x: 0.45, y: 0.78, w: 0.5, h: 0.19, isDetection: false },
    },
  ]);

  assert.equal(formatted.documentId, "doc_123");
  assert.equal(formatted.docType, "discharge_summary");
  assert.equal(formatted.checks.length, 2);
  assert.equal(formatted.checks[0].confidence, 0.91);
  assert.equal(formatted.checks[1].confidence, null);
  assert.deepEqual(formatted.checks[1].expectedRegion, {
    page: 2,
    x: 0.45,
    y: 0.78,
    w: 0.5,
    h: 0.19,
    isDetection: false,
  });
});

test("Stage 5: compileClaimPacketPdf merges encrypted stored PDFs in insurer checklist order", async () => {
  const prevDir = env.LOCAL_STORAGE_DIR;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-pkt-"));
  env.LOCAL_STORAGE_DIR = tmpDir;

  try {
    const doc1 = await PDFDocument.create();
    doc1.addPage();
    const doc2 = await PDFDocument.create();
    doc2.addPage();
    doc2.addPage();

    await uploadEncryptedObject("test/bill.pdf", Buffer.from(await doc1.save()), "application/pdf");
    await uploadEncryptedObject("test/discharge.pdf", Buffer.from(await doc2.save()), "application/pdf");

    const mergedBuffer = await compileClaimPacketPdf({
      claimId: "claim-test-1",
      insurerCode: "STAR_HEALTH",
      claimType: "REIMBURSEMENT",
      packetOrder: ["discharge_summary", "itemized_bill"],
      documents: [
        {
          id: "d-bill",
          docType: "itemized_bill",
          originalFilename: "bill.pdf",
          mimeType: "application/pdf",
          s3ObjectKey: "test/bill.pdf",
          pageCount: 1,
        },
        {
          id: "d-dis",
          docType: "discharge_summary",
          originalFilename: "discharge.pdf",
          mimeType: "application/pdf",
          s3ObjectKey: "test/discharge.pdf",
          pageCount: 2,
        },
      ],
    });

    const loaded = await PDFDocument.load(mergedBuffer);
    // 1 cover page + 2 discharge pages + 1 bill page = 4 pages
    assert.equal(loaded.getPageCount(), 4);
  } finally {
    env.LOCAL_STORAGE_DIR = prevDir;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Mistake Highlight Boxes: placeholders, non-payables, mismatch, and low-confidence lines emit normalized 0..1 boxes and colors", () => {
  const checks = buildMistakeHighlightChecks({
    ocr: {
      text: "Gloves Disposable\n500\nGrand Total\n1000\nIllegible Scrawl\n[SIGNATURE PLACEHOLDER]",
      lines: [
        { text: "Gloves Disposable", confidence: 0.96, bbox: { x0: 50, y0: 200, x1: 300, y1: 230 }, page: 1 },
        { text: "500", confidence: 0.96, bbox: { x0: 700, y0: 200, x1: 800, y1: 230 }, page: 1 },
        { text: "Grand Total", confidence: 0.98, bbox: { x0: 50, y0: 500, x1: 240, y1: 530 }, page: 1 },
        { text: "1000", confidence: 0.98, bbox: { x0: 700, y0: 500, x1: 820, y1: 530 }, page: 1 },
        { text: "Illegible Scrawl", confidence: 0.38, bbox: { x0: 60, y0: 650, x1: 320, y1: 685 }, page: 1 },
        { text: "[SIGNATURE PLACEHOLDER]", confidence: 0.99, bbox: { x0: 550, y0: 1100, x1: 880, y1: 1150 }, page: 1 },
      ],
      confidence: 0.85,
      source: "paddle",
      needsReview: true,
      reviewReasons: [],
      imageWidth: 1000,
      imageHeight: 1400,
    },
    pageSizes: [{ page: 1, w: 1000, h: 1400 }],
    lineItems: [
      {
        page: 1,
        description: "Gloves Disposable",
        qty: 1,
        ratePaise: 50000,
        amountPaise: 50000,
        minConfidence: 0.96,
        rowText: "Gloves Disposable | 500",
      },
    ],
    billTotalMismatch: true,
    nonPayableRules: [
      {
        listNumber: 2,
        slNo: 1,
        itemName: "Gloves (Examination / Disposable)",
        category: "Consumables",
        keywords: ["gloves"],
      },
    ],
  });

  const keys = checks.map((c) => c.checkKey).sort();
  assert.deepEqual(keys, ["bill_total_mismatch", "low_confidence_lines", "non_payable_items", "placeholders"]);

  const formatted = formatDocumentChecksResponse(
    "doc-mistakes",
    "itemized_bill",
    [
      {
        checkKey: "signature",
        status: CheckStatus.missing,
        confidence: null,
        reason: "No handwritten signature detected",
        boxes: [],
        expectedRegion: { page: 1, x: 0.45, y: 0.78, w: 0.5, h: 0.19, isDetection: false },
      },
      ...checks,
    ],
  );

  // Error boxes sorted ahead of warning boxes; each check carries color & severity metadata
  assert.equal(formatted.checks[0].color, "red");
  assert.equal(formatted.checks[0].colorHex, "#EF4444");
  const nonPayableCheck = formatted.checks.find((c) => c.key === "non_payable_items");
  assert.equal(nonPayableCheck?.severity, "warning");
  assert.equal(nonPayableCheck?.color, "amber");
  assert.equal(nonPayableCheck?.colorHex, "#F59E0B");
  assert.equal(nonPayableCheck?.boxes.length, 1);
  // Union of Gloves (x0=50) and 500 (x1=800) across width 1000 -> x=0.05, w=0.75
  assert.deepEqual(
    { x: (nonPayableCheck?.boxes[0] as { x: number }).x, w: (nonPayableCheck?.boxes[0] as { w: number }).w },
    { x: 0.05, w: 0.75 },
  );

  assert.equal(formatted.highlightBoxes.length, 5);
  assert.equal(formatted.highlightBoxes[0].severity, "error");
});

test("Mistake Highlight Boxes: empty fields highlight yellow and unsigned signature lines highlight red", () => {
  const checks = buildMistakeHighlightChecks({
    ocr: {
      text: "Patient Name:\nRajesh Kumar\nDiagnosis: ____\nAdmission Date:\nPolicy No: N/A\nDoctor Signature: ____",
      lines: [
        { text: "Patient Name:", confidence: 0.99, bbox: { x0: 40, y0: 100, x1: 220, y1: 125 }, page: 1 },
        { text: "Rajesh Kumar", confidence: 0.99, bbox: { x0: 250, y0: 100, x1: 450, y1: 125 }, page: 1 },
        { text: "Diagnosis: ____", confidence: 0.98, bbox: { x0: 40, y0: 160, x1: 310, y1: 185 }, page: 1 },
        { text: "Admission Date:", confidence: 0.98, bbox: { x0: 40, y0: 210, x1: 240, y1: 235 }, page: 1 },
        { text: "Policy No: N/A", confidence: 0.98, bbox: { x0: 40, y0: 260, x1: 240, y1: 285 }, page: 1 },
        { text: "Doctor Signature: ____", confidence: 0.99, bbox: { x0: 520, y0: 1120, x1: 880, y1: 1150 }, page: 1 },
      ],
      confidence: 0.98,
      source: "pdf-text",
      needsReview: false,
      reviewReasons: [],
      pageCount: 1,
      pages: [
        {
          page: 1,
          text: "",
          lines: [],
          confidence: 0.98,
          source: "pdf-text",
          needsReview: false,
          reviewReasons: [],
          pageWidth: 1000,
          pageHeight: 1400,
        },
      ],
    },
    pageSizes: [{ page: 1, w: 1000, h: 1400 }],
    lineItems: [],
    billTotalMismatch: false,
    nonPayableRules: [],
    signatureStatus: CheckStatus.not_checked,
  });

  const formatted = formatDocumentChecksResponse("doc-empty", "claim_form_part_a_b", checks);
  const emptyCheck = formatted.checks.find((c) => c.key === "empty_fields");
  const sigCheck = formatted.checks.find((c) => c.key === "missing_signature");

  assert.equal(emptyCheck?.colorHex, "#F59E0B");
  assert.equal(emptyCheck?.severity, "warning");
  assert.equal(emptyCheck?.boxes.length, 3); // Diagnosis, Admission Date, Policy No (NOT Patient Name)

  assert.equal(sigCheck?.colorHex, "#EF4444");
  assert.equal(sigCheck?.severity, "error");
  assert.equal(sigCheck?.boxes.length, 1);
});

test("Multi-page unsigned signature detection flags unsigned lines across all pages and skips signed page", () => {
  const checks = buildMistakeHighlightChecks({
    ocr: {
      text: "Page 1 Doctor Signature: ____\nPage 2 Cashier Signature: ____\nPage 2 Authorised Signatory: Signed",
      lines: [
        { text: "Doctor Signature: ____", confidence: 0.99, bbox: { x0: 520, y0: 1120, x1: 880, y1: 1150 }, page: 1 },
        { text: "Cashier Signature: ____", confidence: 0.99, bbox: { x0: 80, y0: 1120, x1: 420, y1: 1150 }, page: 2 },
        { text: "Authorised Signatory:", confidence: 0.99, bbox: { x0: 560, y0: 1120, x1: 880, y1: 1150 }, page: 2 },
      ],
      confidence: 0.98,
      source: "pdf-text",
      needsReview: false,
      reviewReasons: [],
      pageCount: 2,
      pages: [
        {
          page: 1,
          text: "Doctor Signature: ____",
          lines: [
            { text: "Doctor Signature: ____", confidence: 0.99, bbox: { x0: 520, y0: 1120, x1: 880, y1: 1150 }, page: 1 },
          ],
          confidence: 0.98,
          source: "pdf-text",
          needsReview: false,
          reviewReasons: [],
          pageWidth: 1000,
          pageHeight: 1400,
        },
        {
          page: 2,
          text: "Cashier Signature: ____\nAuthorised Signatory:",
          lines: [
            { text: "Cashier Signature: ____", confidence: 0.99, bbox: { x0: 80, y0: 1120, x1: 420, y1: 1150 }, page: 2 },
            { text: "Authorised Signatory:", confidence: 0.99, bbox: { x0: 560, y0: 1120, x1: 880, y1: 1150 }, page: 2 },
          ],
          confidence: 0.98,
          source: "pdf-text",
          needsReview: false,
          reviewReasons: [],
          pageWidth: 1000,
          pageHeight: 1400,
        },
      ],
    },
    pageSizes: [
      { page: 1, w: 1000, h: 1400 },
      { page: 2, w: 1000, h: 1400 },
    ],
    lineItems: [],
    billTotalMismatch: false,
    nonPayableRules: [],
    signatureStatus: CheckStatus.found,
    signatureBoxes: [{ page: 2, x: 0.56, y: 0.78, w: 0.25, h: 0.08, confidence: 0.89 }],
  });

  const sigCheck = checks.find((c) => c.checkKey === "missing_signature");
  assert.ok(sigCheck, "Expected missing_signature check for unsigned signature lines on page 1 and page 2");
  // Page 2 Authorised Signatory is covered by signatureBoxes (y=0.78+0.04=0.82 vs line cy ~0.81), so only 2 unsigned boxes remain
  assert.equal(sigCheck.boxes.length, 2);
  assert.equal(sigCheck.boxes[0].page, 1);
  assert.equal(sigCheck.boxes[1].page, 2);
});

test("buildClaimAuditReportPdf generates valid multi-section PDF and sanitizes Rupee/Unicode text", async () => {
  assert.equal(sanitizePdfText("Pay ₹45,000 — Apex’s Bill"), "Rs. 45,000 - Apex's Bill".replace(/^/, "Pay "));

  const pdfBuffer = await buildClaimAuditReportPdf({
    claimId: "claim-rpt-001",
    insurerCode: "HDFC_ERGO",
    claimType: "REIMBURSEMENT",
    claimStatus: "ACTION_REQUIRED",
    hospitalName: "Apollo Hospitals — Bengaluru",
    diagnosis: "Acute Appendicitis ₹ Recovery",
    generatedAt: new Date("2026-12-04T05:00:00Z"),
    readinessTier: "FIX_FIRST",
    readinessScore: 48,
    readinessFactors: [
      {
        factor: "missing_or_placeholder_signature",
        severity: "blocker",
        reason: "Doctor signature missing on page 2",
        howToFix: "Obtain handwritten doctor signature and hospital stamp.",
      },
      {
        factor: "missing_required_documents",
        severity: "blocker",
        reason: "3 of 6 documents uploaded",
        howToFix: "Upload the remaining required documents.",
      },
    ],
    policyRiskAlerts: [
      {
        alert: "policy_admissibility_review",
        severity: "warning",
        reason: "Pre-existing condition clause review advised",
        howToFix: "Check policy inception date and waiting period terms.",
      },
    ],
    readinessPct: 50,
    requiredReadyCount: 3,
    requiredTotalCount: 6,
    totalBilledPaise: 12500000,
    estimatedPayablePaise: 11800000,
    nonPayableDeductionPaise: 500000,
    roomRentDeductionPaise: 200000,
    copayDeductionPaise: 0,
    checklistItems: [
      { docType: "itemized_bill", title: "Hospital Final Itemized Bill", status: "ACTION_REQUIRED", required: true, missingKeywords: ["GST"], aiMissingItems: ["Doctor Signature"] },
      { docType: "discharge_summary", title: "Discharge Summary", status: "PASSED", required: true },
    ],
    documents: [
      {
        id: "doc-1",
        docType: "itemized_bill",
        originalFilename: "final-bill-₹.pdf",
        ocrStatus: "COMPLETED",
        pageCount: 2,
        needsReview: true,
        userConfirmed: false,
        errorCode: null,
        checks: [
          {
            checkKey: "missing_signature",
            status: CheckStatus.missing,
            confidence: null,
            reason: "Unsigned signature line on page 1 and 2",
            pages: [1, 2],
          },
          {
            checkKey: "empty_fields",
            status: CheckStatus.uncertain,
            confidence: null,
            reason: "Empty Diagnosis field (₹0 placeholder)",
            pages: [1],
          },
        ],
      },
    ],
    nonPayableItems: [
      { description: "Surgical Gloves", category: "Consumables", amountPaise: 50000 },
    ],
    waitingPeriodAlerts: ["Pre-existing condition clause review advised"],
    grievanceSummary: "Non-payable consumables detected: Rs. 500.",
  });

  assert.ok(pdfBuffer.subarray(0, 5).toString("ascii") === "%PDF-", "Expected valid %PDF header");
  const parsed = await PDFDocument.load(pdfBuffer);
  assert.ok(parsed.getPageCount() >= 1);
});

test("compileClaimPacketPdf safely handles auditSummary and unsupported image/webp without throwing", async () => {
  const prevDir = env.LOCAL_STORAGE_DIR;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-pkt-webp-"));
  env.LOCAL_STORAGE_DIR = tmpDir;

  try {
    await uploadEncryptedObject("test/receipt.webp", Buffer.from("RIFF0000WEBP"), "image/webp");
    const packetBuffer = await compileClaimPacketPdf({
      claimId: "claim-pkt-webp",
      insurerCode: "STAR_HEALTH",
      claimType: "REIMBURSEMENT",
      packetOrder: ["payment_receipts"],
      documents: [
        {
          id: "d-webp",
          docType: "payment_receipts",
          originalFilename: "receipt-₹.webp",
          mimeType: "image/webp",
          s3ObjectKey: "test/receipt.webp",
          pageCount: 1,
        },
      ],
      auditSummary: {
        readinessTier: "FIX_FIRST",
        totalBilledPaise: 500000,
        estimatedPayablePaise: 450000,
        issueCount: 1,
      },
    });
    const loaded = await PDFDocument.load(packetBuffer);
    assert.equal(loaded.getPageCount(), 2); // 1 cover + 1 readable fallback page
  } finally {
    env.LOCAL_STORAGE_DIR = prevDir;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
