import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { normalizeOCRResult } from "../services/ocr/resultService.js";
import {
  checkBillArithmetic,
  evaluateOCRQuality,
  evaluateReviewNeeds,
  normalizeDomainLexiconText,
} from "../services/ocr/qualityCheckService.js";
import { extractDocument, extractText, runProviders } from "../services/ocr/ocrService.js";
import { convertPdfToImages, stripRepeatedHeadersFooters } from "../services/ocr/pdfService.js";
import { cropLineRegion, preprocessImage } from "../services/ocr/preprocessService.js";
import { createCircuitBreaker } from "../services/ocr/circuitBreaker.js";
import { cleanupStaleTempFiles } from "../services/ocr/tempCleanupService.js";
import { extractTextWithPaddle, shutdownPaddleWorker } from "../services/ocr/paddleService.js";
import { evaluateFieldAccuracy, evaluateWordAccuracy } from "./fieldAccuracy.js";

function buildMinimalPdf(pageContents = ["", ""]) {
  const pageCount = pageContents.length;
  const objects = [];
  const kids = [];
  const fontObjId = 3;
  const firstPageId = 4;

  for (let i = 0; i < pageCount; i++) {
    const pageId = firstPageId + i * 2;
    const contentId = pageId + 1;
    kids.push(`${pageId} 0 R`);
    const textLine = pageContents[i];
    const stream = textLine
      ? `BT /F1 12 Tf 40 70 Td (${textLine.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)")}) Tj ET`
      : "";
    objects.push({
      id: pageId,
      body: `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 ${fontObjId} 0 R >> >> /MediaBox [0 0 400 100] /Contents ${contentId} 0 R >>`,
    });
    objects.push({
      id: contentId,
      body: `<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream`,
    });
  }

  const allObjects = [
    { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    { id: 2, body: `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageCount} >>` },
    { id: fontObjId, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
    ...objects,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of allObjects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${allObjects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${allObjects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

test("normalizes confidence and lines into a stable 0..1 contract", () => {
  assert.deepEqual(
    normalizeOCRResult(
      {
        text: "Member ID: A123456",
        confidence: 93,
        lines: [{ text: "Member ID: A123456", confidence: 0.93 }],
      },
      "paddle",
    ),
    {
      text: "Member ID: A123456",
      lines: [{ text: "Member ID: A123456", confidence: 0.93 }],
      confidence: 0.93,
      source: "paddle",
    },
  );
});

test("quality check rejects empty, too-short, and low-confidence text", () => {
  assert.equal(evaluateOCRQuality({ text: "" }).good, false);
  assert.equal(evaluateOCRQuality({ text: "Name" }).reason, "Too little text detected");
  assert.equal(evaluateOCRQuality({ text: "Patient policy number 123456", confidence: 0.2 }).good, false);
});

test("provider fallback stops at the first acceptable result", async () => {
  const calls = [];
  const result = await runProviders("ignored", [
    ["paddle", async () => { calls.push("paddle"); return { text: "??", confidence: 0.1 }; }],
    ["tesseract", async () => { calls.push("tesseract"); return { text: "Patient policy number ABC123456", confidence: 0.9 }; }],
    ["google-vision", async () => { calls.push("google"); throw new Error("should not run"); }],
  ]);
  assert.equal(result.source, "tesseract");
  assert.equal(result.quality.good, true);
  assert.deepEqual(calls, ["paddle", "tesseract"]);
});

test("provider errors fall through and are reported in quality attempts", async () => {
  const result = await runProviders("ignored", [
    ["paddle", async () => { throw new Error("not installed"); }],
    ["google-vision", async () => ({ text: "Policy number ABC123456 and hospital admission details", confidence: null })],
  ]);
  assert.equal(result.source, "google-vision");
  assert.equal(result.quality.good, true);
  assert.match(result.quality.attempts[0].reason, /not installed/);
});

test("image pipeline preprocesses input and removes request temporary files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-test-"));
  const image = path.join(root, "synthetic.png");
  await sharp({ create: { width: 400, height: 100, channels: 3, background: "white" } }).png().toFile(image);
  try {
    const progress = [];
    const result = await extractText(image, {
      tempRoot: root,
      onProgress: (event) => progress.push(event),
      providers: [
        [
          "mock",
          async (prepared) => {
            assert.equal((await fs.stat(prepared)).isFile(), true);
            return { text: "Policy Number ABC123456", confidence: 0.98 };
          },
        ],
      ],
    });
    assert.equal(result.source, "mock");
    assert.equal(result.quality.good, true);
    assert.ok(progress.some((event) => event.stage === "Preparing image" && event.status === "completed"));
    assert.ok(progress.some((event) => event.stage === "mock OCR" && event.status === "completed"));
    assert.deepEqual((await fs.readdir(root)).sort(), ["synthetic.png"]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("convertPdfToImages creates outputDir, renders pages, and enforces maxPages", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-pdf-test-"));
  const pdfPath = path.join(root, "two-pages.pdf");
  const pagesDir = path.join(root, "nested", "pages");
  await fs.writeFile(pdfPath, buildMinimalPdf(["", ""]));

  try {
    const images = await convertPdfToImages(pdfPath, pagesDir, 5);
    assert.equal(images.length, 2);
    for (const img of images) {
      assert.equal((await fs.stat(img)).isFile(), true);
    }

    await assert.rejects(() => convertPdfToImages(pdfPath, path.join(root, "over-limit"), 1), /PDF exceeds/);

    const docResult = await extractDocument(pdfPath, {
      tempRoot: root,
      maxPdfPages: 5,
      providers: [["mock", async () => ({ text: "Policy Number ABC123456", confidence: 0.95 })]],
    });
    assert.equal(docResult.pageCount, 2);
    assert.equal(docResult.pages.length, 2);
    assert.equal(docResult.lines[0].page, 1);
    assert.equal(docResult.lines[1].page, 2);
    assert.equal(docResult.quality.good, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("paddleService isolates worker state across timeout and immediate respawn", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-paddle-race-"));
  const workerScript = path.join(root, "mock_worker.py");
  await fs.writeFile(
    workerScript,
    [
      "import json, sys, time",
      "for raw in sys.stdin:",
      "    req = json.loads(raw)",
      "    if req['imagePath'].endswith('hang.png'):",
      "        time.sleep(2.0)",
      "    print(json.dumps({'id': req['id'], 'result': {'text': 'Policy ABC123456', 'lines': [{'text': 'Policy ABC123456', 'confidence': 0.99}], 'confidence': 0.99}}), flush=True)",
    ].join("\n"),
  );

  try {
    await assert.rejects(
      () => extractTextWithPaddle("hang.png", { timeoutMs: 120, workerScript }),
      /timed out after 120 ms/,
    );
    const recovered = await extractTextWithPaddle("ok.png", { timeoutMs: 5000, workerScript });
    assert.equal(recovered.source, "paddle");
    assert.equal(recovered.text, "Policy ABC123456");
    // Ensure late close of old worker did not clobber the active worker
    const second = await extractTextWithPaddle("ok2.png", { timeoutMs: 5000, workerScript });
    assert.equal(second.text, "Policy ABC123456");
  } finally {
    shutdownPaddleWorker();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("normalizeOCRResult and runProviders include bbox only when includeBbox is true", async () => {
  const sample = {
    text: "Total amount: INR 25630",
    lines: [{ text: "Total amount: INR 25630", confidence: 0.96, bbox: [10, 20, 300, 55] }],
    confidence: 0.96,
  };

  const withoutBbox = normalizeOCRResult(sample, "paddle", { includeBbox: false });
  assert.equal("bbox" in withoutBbox.lines[0], false);

  const withBbox = normalizeOCRResult(sample, "paddle", { includeBbox: true });
  assert.deepEqual(withBbox.lines[0].bbox, { x0: 10, y0: 20, x1: 300, y1: 55 });

  const providerRes = await runProviders(
    "ignored",
    [["mock", async (_img, opts) => {
      assert.equal(opts.includeBbox, true);
      return sample;
    }]],
    { includeBbox: true },
  );
  assert.deepEqual(providerRes.lines[0].bbox, { x0: 10, y0: 20, x1: 300, y1: 55 });
});

test("evaluateFieldAccuracy scores explicit fields and auto-extracted critical tokens", () => {
  const truth = "Policy number: CS-2048-7316\nTotal amount: INR 25630\nAdmission: 12 August 2026";
  const ocrGood = "Policy number: CS-2048-7316\nTotal amount: INR 25,630\nAdmission: 12 August 2026";
  const ocrPartial = "Policy number: CS-2048-7316\nTotal amount: INR 25639\nAdmission: 12 August 2026";

  const explicitPass = evaluateFieldAccuracy(ocrGood, truth, {
    policyNumber: "CS-2048-7316",
    totalAmount: "INR 25630",
  });
  assert.equal(explicitPass.matched, 2);
  assert.equal(explicitPass.total, 2);
  assert.equal(explicitPass.accuracy, 1);

  const explicitMiss = evaluateFieldAccuracy(ocrPartial, truth, {
    policyNumber: "CS-2048-7316",
    totalAmount: "INR 25630",
  });
  assert.equal(explicitMiss.matched, 1);
  assert.equal(explicitMiss.total, 2);
  assert.equal(explicitMiss.missed[0].field, "totalAmount");

  const autoScore = evaluateFieldAccuracy(ocrGood, truth);
  assert.equal(autoScore.matched, 3);
  assert.equal(autoScore.total, 3);
});

test("hybrid PDF extracts native text with bbox and falls back to OCR only for scanned pages", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-hybrid-pdf-"));
  const pdfPath = path.join(root, "hybrid.pdf");
  await fs.writeFile(
    pdfPath,
    buildMinimalPdf(["ClaimSaathi Policy Number CS-2048-7316 Member Asha Mehta", ""]),
  );

  let ocrCalls = 0;
  try {
    const result = await extractDocument(pdfPath, {
      tempRoot: root,
      includeBbox: true,
      nativeMinCharacters: 20,
      providers: [
        [
          "mock",
          async () => {
            ocrCalls++;
            return { text: "Scanned Hospital Bill Total INR 25630", confidence: 0.91 };
          },
        ],
      ],
    });
    assert.equal(ocrCalls, 1);
    assert.equal(result.pageCount, 2);
    assert.equal(result.pages[0].source, "pdf-text");
    assert.equal(result.pages[1].source, "mock");
    assert.equal(result.source, "mixed");
    assert.ok(result.pages[0].lines[0].bbox);
    assert.match(result.text, /CS-2048-7316/);
    assert.match(result.text, /25630/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("stripRepeatedHeadersFooters removes repeating headers/footers but keeps claim/amount lines", () => {
  const pages = [
    { page: 1, text: "", lines: [{ text: "Sample Hospital Header", confidence: 1 }, { text: "Room charges: INR 5000", confidence: 1 }, { text: "Page 1 of 3", confidence: 1 }] },
    { page: 2, text: "", lines: [{ text: "Sample Hospital Header", confidence: 1 }, { text: "Consultation: INR 2000", confidence: 1 }, { text: "Page 2 of 3", confidence: 1 }] },
    { page: 3, text: "", lines: [{ text: "Sample Hospital Header", confidence: 1 }, { text: "Total amount: INR 7000", confidence: 1 }, { text: "Page 3 of 3", confidence: 1 }] },
  ];
  const cleaned = stripRepeatedHeadersFooters(pages);
  assert.deepEqual(cleaned.map((p) => p.text), [
    "Room charges: INR 5000",
    "Consultation: INR 2000",
    "Total amount: INR 7000",
  ]);
});

test("quality check allows Devanagari combining marks and flags bill mismatches or borderline confidence", () => {
  const hindi = evaluateOCRQuality({ text: "कमरे का किराया: ₹5000, कुल राशि: ₹15000", confidence: 0.92 });
  assert.equal(hindi.good, true);

  const matchingBill = "Room charges: INR 12000\nMedicines: INR 3000\nTotal amount: INR 15000";
  assert.equal(checkBillArithmetic(matchingBill).matches, true);
  assert.equal(evaluateReviewNeeds({ text: matchingBill }, { good: true, confidence: 0.92, usefulCharacters: 50 }).needsReview, false);

  const mismatchBill = "Room charges: INR 12000\nMedicines: INR 3000\nTotal amount: INR 19500";
  const review = evaluateReviewNeeds({ text: mismatchBill }, { good: true, confidence: 0.65, usefulCharacters: 50 });
  assert.equal(review.needsReview, true);
  assert.deepEqual(review.reviewReasons.sort(), ["bill_total_mismatch", "borderline_confidence"]);
});

test("preprocessImage enforces pixel limit and circuitBreaker skips failing remote providers", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-guard-"));
  const image = path.join(root, "big.png");
  await sharp({ create: { width: 200, height: 200, channels: 3, background: "white" } }).png().toFile(image);

  try {
    await assert.rejects(
      () => preprocessImage(image, path.join(root, "out.png"), { limitInputPixels: 1000 }),
      /pixel limit/i,
    );

    const breaker = createCircuitBreaker({ threshold: 2, cooldownMs: 60000 });
    let remoteCalls = 0;
    const engines = [
      ["ollama-vlm", async () => { remoteCalls++; throw new Error("connection refused"); }],
      ["fallback", async () => ({ text: "Policy ABC123456 fallback ok", confidence: 0.95 })],
    ];
    const opts = { circuitBreaker: breaker, circuitBreakerProviders: new Set(["ollama-vlm"]) };

    await runProviders("ignored", engines, opts);
    await runProviders("ignored", engines, opts);
    assert.equal(remoteCalls, 2);

    const third = await runProviders("ignored", engines, opts);
    assert.equal(remoteCalls, 2);
    assert.match(third.quality.attempts[0].reason, /Circuit open/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("cleanupStaleTempFiles removes expired temp uploads/workdirs and keeps fresh ones", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-cleanup-test-"));
  const uploadDir = path.join(root, "claimsaathi-uploads");
  const staleWorkDir = path.join(root, "claimsaathi-ocr-old");
  const freshWorkDir = path.join(root, "claimsaathi-ocr-new");
  const staleUpload = path.join(uploadDir, "old.png");
  const freshUpload = path.join(uploadDir, "new.png");

  try {
    await fs.mkdir(uploadDir, { recursive: true });
    await fs.mkdir(staleWorkDir, { recursive: true });
    await fs.mkdir(freshWorkDir, { recursive: true });
    await fs.writeFile(staleUpload, "old");
    await fs.writeFile(freshUpload, "new");
    await fs.writeFile(path.join(staleWorkDir, "prepared.png"), "old");

    const now = Date.now();
    const oldTime = new Date(now - 60 * 60 * 1000);
    await fs.utimes(staleUpload, oldTime, oldTime);
    await fs.utimes(staleWorkDir, oldTime, oldTime);

    const res = await cleanupStaleTempFiles({ tempRoot: root, maxAgeMs: 10 * 60 * 1000, now });
    assert.equal(res.removed, 2);
    assert.equal((await fs.stat(freshUpload)).isFile(), true);
    assert.equal((await fs.stat(freshWorkDir)).isDirectory(), true);
    await assert.rejects(() => fs.stat(staleUpload));
    await assert.rejects(() => fs.stat(staleWorkDir));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("preprocessImage adds white padding, supports CLAHE variant, and cropLineRegion produces padded line strips", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-preproc-"));
  const src = path.join(root, "src.png");
  const outDefault = path.join(root, "default.png");
  const outClahe = path.join(root, "clahe.png");
  const outCrop = path.join(root, "crop.png");
  await sharp({ create: { width: 300, height: 120, channels: 3, background: "#dddddd" } }).png().toFile(src);

  try {
    await preprocessImage(src, outDefault, { padding: 16 });
    const metaDefault = await sharp(outDefault).metadata();
    assert.equal(metaDefault.width, 332);
    assert.equal(metaDefault.height, 152);

    await preprocessImage(src, outClahe, { variant: "clahe", padding: 10 });
    const metaClahe = await sharp(outClahe).metadata();
    assert.equal(metaClahe.width, 320);
    assert.equal(metaClahe.height, 140);

    await cropLineRegion(outDefault, { x0: 20, y0: 30, x1: 220, y1: 60 }, outCrop, { margin: 4, padding: 16 });
    const metaCrop = await sharp(outCrop).metadata();
    assert.equal(metaCrop.width, 200 + 8 + 32);
    assert.equal(metaCrop.height, 30 + 8 + 32);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("extractText retries failed local OCR with CLAHE preprocessing before remote fallback", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-clahe-retry-"));
  const image = path.join(root, "shadowed.png");
  await sharp({ create: { width: 300, height: 100, channels: 3, background: "white" } }).png().toFile(image);

  let localCalls = 0;
  let remoteCalls = 0;
  try {
    const result = await extractText(image, {
      tempRoot: root,
      providers: [
        [
          "paddle",
          async () => {
            localCalls++;
            if (localCalls === 1) return { text: "??", confidence: 0.2 };
            return { text: "Policy number: CS-2048-7316", confidence: 0.93 };
          },
        ],
        [
          "ollama-vlm",
          async () => {
            remoteCalls++;
            return { text: "Should not be called", confidence: null };
          },
        ],
      ],
    });
    assert.equal(localCalls, 2);
    assert.equal(remoteCalls, 0);
    assert.equal(result.source, "paddle");
    assert.match(result.text, /CS-2048-7316/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("extractText crops and refines only low-confidence lines via lineFallbackRecognizer", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-line-htr-"));
  const image = path.join(root, "mixed-form.png");
  await sharp({ create: { width: 500, height: 220, channels: 3, background: "white" } }).png().toFile(image);

  const croppedPaths = [];
  try {
    const result = await extractText(image, {
      tempRoot: root,
      includeBbox: false,
      lineFallbackThreshold: 0.65,
      providers: [
        [
          "paddle",
          async (_img, opts) => {
            assert.equal(opts.includeBbox, true);
            return {
              text: "Hospital: Sunrise Sample Hospital\nDiagnosis: V1ral Fevr\nTotal amount: INR 15000",
              lines: [
                { text: "Hospital: Sunrise Sample Hospital", confidence: 0.97, bbox: { x0: 20, y0: 20, x1: 420, y1: 55 } },
                { text: "Diagnosis: V1ral Fevr", confidence: 0.42, bbox: { x0: 20, y0: 70, x1: 310, y1: 105 } },
                { text: "Total amount: INR 15000", confidence: 0.96, bbox: { x0: 20, y0: 120, x1: 340, y1: 155 } },
              ],
              confidence: 0.78,
            };
          },
        ],
      ],
      lineFallbackRecognizer: async (cropPath, opts) => {
        assert.equal(opts.mode, "line");
        const meta = await sharp(cropPath).metadata();
        assert.ok(meta.width > 200 && meta.height > 30);
        croppedPaths.push(cropPath);
        return { text: "Diagnosis: Viral Fever", confidence: 0.91 };
      },
    });

    assert.equal(croppedPaths.length, 1);
    assert.equal(result.source, "mixed");
    assert.equal(result.lines[1].text, "Diagnosis: Viral Fever");
    assert.equal("bbox" in result.lines[0], false);
    assert.match(result.text, /Diagnosis: Viral Fever/);
    assert.equal(result.needsReview, false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("evaluateReviewNeeds flags low_confidence_lines even when page mean confidence is high", () => {
  const result = {
    text: "Hospital: Sunrise\nConsultation: INR 500\nMedicines: INR 1000\nTotal amount: INR 1500",
    lines: [
      { text: "Hospital: Sunrise", confidence: 0.99 },
      { text: "Consultation: INR 500", confidence: 0.98 },
      { text: "Medicines: INR 1000", confidence: 0.97 },
      { text: "Total amount: INR 1500", confidence: 0.41 },
    ],
  };
  const quality = { good: true, confidence: 0.84, usefulCharacters: 72 };
  const review = evaluateReviewNeeds(result, quality);
  assert.equal(review.needsReview, true);
  assert.deepEqual(review.reviewReasons, ["low_confidence_lines"]);
});

test("normalizeDomainLexiconText repairs header lookalikes while preserving IDs and numbers", () => {
  const ocr = [
    "P0licy number: CS-2048-7316",
    "Member ID: A123456",
    "Hospita1: Sunrise",
    "Room charge5: 1NR 12000",
    "Med1cines: 1NR 3000",
    "T0tal Am0unt: 1NR 15000",
  ].join("\n");

  const normalized = normalizeDomainLexiconText(ocr);
  assert.match(normalized, /Policy number: CS-2048-7316/);
  assert.match(normalized, /Member ID: A123456/);
  assert.match(normalized, /Hospital: Sunrise/);
  assert.match(normalized, /Room charges: INR 12000/);
  assert.match(normalized, /Medicines: INR 3000/);
  assert.match(normalized, /Total Amount: INR 15000/);

  const billCheck = checkBillArithmetic(ocr);
  assert.equal(billCheck.checked, true);
  assert.equal(billCheck.matches, true);
});

test("evaluateWordAccuracy computes exact word match rate across whitespace/normalization", () => {
  const truth = "Policy number: CS-2048-7316\nTotal amount: INR 25630";
  const exact = evaluateWordAccuracy("Policy number: CS-2048-7316 Total amount: INR 25630", truth);
  assert.equal(exact.accuracy, 1);
  assert.equal(exact.wordErrors, 0);

  const oneWrong = evaluateWordAccuracy("Policy number: CS-2048-7316 Total amount: INR 25639", truth);
  assert.equal(oneWrong.wordErrors, 1);
  assert.equal(oneWrong.referenceWords, 7);
  assert.ok(Math.abs(oneWrong.accuracy - 6 / 7) < 1e-9);
});

test("extractText escalates to Google Cloud Vision when local OCR flags needsReview=true", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-gcv-review-"));
  const image = path.join(root, "bill.png");
  await sharp({ create: { width: 400, height: 150, channels: 3, background: "white" } }).png().toFile(image);

  try {
    // 1. Local model passes quality.good (0.64 >= 0.5) but flags needsReview (borderline_confidence + bill_total_mismatch)
    let gcvCalls = 0;
    const escalated = await extractText(image, {
      tempRoot: root,
      providers: [
        [
          "paddle",
          async () => ({
            text: "Room charges: INR 12000\nMedicines: INR 3000\nTotal amount: INR 19500",
            confidence: 0.64,
          }),
        ],
        [
          "google-vision",
          async () => {
            gcvCalls++;
            return {
              text: "Room charges: INR 12000\nMedicines: INR 3000\nTotal amount: INR 15000",
              confidence: null,
            };
          },
        ],
      ],
    });
    assert.equal(gcvCalls, 1);
    assert.equal(escalated.source, "google-vision");
    assert.equal(escalated.needsReview, false);
    assert.match(escalated.text, /INR 15000/);
    assert.deepEqual(
      escalated.quality.attempts.map((a) => a.source),
      ["paddle", "google-vision"],
    );

    // 2. Clean local result (needsReview=false) must NOT call Google Cloud Vision
    let cleanGcvCalls = 0;
    const clean = await extractText(image, {
      tempRoot: root,
      providers: [
        [
          "paddle",
          async () => ({
            text: "Policy number: CS-2048-7316\nMember name: Asha Mehta",
            confidence: 0.96,
          }),
        ],
        [
          "google-vision",
          async () => {
            cleanGcvCalls++;
            return { text: "Should not run", confidence: null };
          },
        ],
      ],
    });
    assert.equal(cleanGcvCalls, 0);
    assert.equal(clean.source, "paddle");

    // 3. Google Vision failure during review escalation preserves local result without failing
    const gcvFailed = await extractText(image, {
      tempRoot: root,
      providers: [
        [
          "paddle",
          async () => ({
            text: "Policy number: CS-2048-7316\nMember name: Asha Mehta",
            confidence: 0.66,
          }),
        ],
        [
          "google-vision",
          async () => {
            throw new Error("quota exceeded");
          },
        ],
      ],
    });
    assert.equal(gcvFailed.source, "paddle");
    assert.equal(gcvFailed.needsReview, true);

    // 4. Opting out via escalateReviewToGoogleVision=false keeps local borderline result
    let disabledCalls = 0;
    const optOut = await extractText(image, {
      tempRoot: root,
      escalateReviewToGoogleVision: false,
      providers: [
        [
          "paddle",
          async () => ({
            text: "Policy number: CS-2048-7316\nMember name: Asha Mehta",
            confidence: 0.66,
          }),
        ],
        [
          "google-vision",
          async () => {
            disabledCalls++;
            return { text: "Should not run", confidence: null };
          },
        ],
      ],
    });
    assert.equal(disabledCalls, 0);
    assert.equal(optOut.source, "paddle");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
