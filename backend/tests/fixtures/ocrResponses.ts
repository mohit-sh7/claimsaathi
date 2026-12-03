import { OcrResponse } from "../../src/services/ocr.client";

/** W10 Fixture 1: Legacy OCR response (no signature fields) */
export const OLD_OCR_RESPONSE_FIXTURE = {
  text: "SAMPLE HOSPITAL - ITEMIZED BILL\nRoom charges: INR 12000\nTotal amount: INR 12000",
  lines: [
    {
      text: "SAMPLE HOSPITAL - ITEMIZED BILL",
      confidence: 0.985,
      bbox: { x0: 110, y0: 120, x1: 890, y1: 162 },
    },
    {
      text: "Room charges: INR 12000",
      confidence: 0.972,
      bbox: { x0: 120, y0: 340, x1: 580, y1: 376 },
    },
  ],
  confidence: 0.9785,
  source: "paddle",
  needsReview: false,
  reviewReasons: [],
};

/** W10 Fixture 2: New multi-page response with strong signature detection on page 2 */
export const NEW_OCR_SIGNATURE_FOUND_FIXTURE: OcrResponse = {
  text: "Page 1 Admission\n\nPage 2 Doctor's Signature",
  lines: [
    {
      text: "Discharge Summary",
      confidence: 0.99,
      bbox: { x0: 100, y0: 100, x1: 500, y1: 140 },
      page: 1,
    },
    {
      text: "Doctor's Signature",
      confidence: 0.96,
      bbox: { x0: 560, y0: 880, x1: 800, y1: 910 },
      page: 2,
    },
  ],
  confidence: 0.975,
  source: "mixed",
  needsReview: false,
  reviewReasons: [],
  pageCount: 2,
  pages: [
    {
      page: 1,
      text: "Discharge Summary",
      lines: [],
      confidence: 1,
      source: "pdf-text",
      needsReview: false,
      reviewReasons: [],
      pageWidth: 1000,
      pageHeight: 1000,
      signatures: [],
    },
    {
      page: 2,
      text: "Doctor's Signature",
      lines: [
        {
          text: "Doctor's Signature",
          confidence: 0.96,
          bbox: { x0: 560, y0: 880, x1: 800, y1: 910 },
          page: 2,
        },
      ],
      confidence: 0.95,
      source: "paddle",
      needsReview: false,
      reviewReasons: [],
      pageWidth: 1000,
      pageHeight: 1000,
      signatures: [{ page: 2, bbox: { x0: 580, y0: 820, x1: 800, y1: 880 }, confidence: 0.91 }],
    },
  ],
  signatures: [{ page: 2, bbox: { x0: 580, y0: 820, x1: 800, y1: 880 }, confidence: 0.91 }],
  signalsRan: {
    signatures: true,
    signaturePagesSkipped: [],
    signatureModel: "sig-yolov8n-v1",
    signatureMinConfidence: 0.5,
  },
};

/** W10 Fixture 3: Detector ran, printed label exists, NO signature box -> missing (W6) */
export const LABEL_ONLY_NO_SIGNATURE_FIXTURE: OcrResponse = {
  text: "Discharge Summary\nAttending Physician's Signature: ___________",
  lines: [
    {
      text: "Attending Physician's Signature:",
      confidence: 0.98,
      bbox: { x0: 450, y0: 820, x1: 850, y1: 850 },
      page: 1,
    },
  ],
  confidence: 0.98,
  source: "paddle",
  needsReview: false,
  reviewReasons: [],
  pageCount: 1,
  imageWidth: 1000,
  imageHeight: 1000,
  signatures: [],
  signalsRan: {
    signatures: true,
    signaturePagesSkipped: [],
    signatureModel: "sig-yolov8n-v1",
    signatureMinConfidence: 0.5,
  },
};

/** W10 Fixture 4: Detector off / unavailable */
export const DETECTOR_OFF_FIXTURE: OcrResponse = {
  text: "Discharge Summary",
  lines: [],
  confidence: 0.95,
  source: "paddle",
  needsReview: false,
  reviewReasons: ["signature_detector_unavailable"],
  pageCount: 1,
  imageWidth: 1000,
  imageHeight: 1000,
  signatures: [],
  signalsRan: {
    signatures: false,
    signaturePagesSkipped: [],
  },
};

/** W10 Fixture 5: Checked page skipped by page cap */
export const SKIPPED_PAGE_FIXTURE: OcrResponse = {
  text: "Page 1...\n\nPage 2...",
  lines: [],
  confidence: 0.95,
  source: "paddle",
  needsReview: false,
  reviewReasons: [],
  pageCount: 2,
  pages: [
    {
      page: 1,
      text: "Page 1",
      lines: [],
      confidence: 0.95,
      source: "paddle",
      needsReview: false,
      reviewReasons: [],
      pageWidth: 1000,
      pageHeight: 1000,
      signatures: [],
    },
    {
      page: 2,
      text: "Page 2",
      lines: [],
      confidence: 0.95,
      source: "paddle",
      needsReview: false,
      reviewReasons: [],
      pageWidth: 1000,
      pageHeight: 1000,
      signatures: [],
    },
  ],
  signalsRan: {
    signatures: true,
    signaturePagesSkipped: [2],
    signatureModel: "sig-yolov8n-v1",
    signatureMinConfidence: 0.5,
  },
};
