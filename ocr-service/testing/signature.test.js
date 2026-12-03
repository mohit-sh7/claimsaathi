import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { extractDocument, extractText } from "../services/ocr/ocrService.js";
import { detectSignaturesWithSharpInk } from "../services/ocr/inkSignatureDetector.js";
import { detectSignaturesWithPaddle, shutdownPaddleWorker } from "../services/ocr/paddleService.js";
import {
  buildHybridSignaturePdf,
  computeBoxIoU,
  createNegativeFixture,
  createPositiveSignatureFixture,
} from "./signatureFixtures.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const defaultPython =
  process.platform === "win32"
    ? path.join(projectRoot, ".venv", "Scripts", "python.exe")
    : path.join(projectRoot, ".venv", "bin", "python");
const localModelPath = process.env.OCR_SIGNATURE_MODEL_PATH || path.join(projectRoot, "models", "signature-detector", "model.onnx");

test("Python signature_detector letterbox round-trip, NMS, and output decoders", async () => {
  const pythonScript = `
import unittest
import numpy as np
from PIL import Image
import sys
sys.path.insert(0, r"${path.join(projectRoot, "services", "ocr").replaceAll("\\", "\\\\")}")
from signature_detector import (
    letterbox_image,
    unletterbox_box,
    compute_iou,
    drop_merged_superboxes,
    filter_redundant_tile_detections,
    non_max_suppression,
    decode_yolos_outputs,
    decode_yolo_outputs,
)

class TestSignatureDetector(unittest.TestCase):
    def test_letterbox_round_trip_various_aspects(self):
        for orig_w, orig_h in [(800, 1200), (1600, 900), (640, 640)]:
            img = Image.new("RGB", (orig_w, orig_h), "white")
            canvas, meta = letterbox_image(img, (640, 640))
            self.assertEqual(canvas.size, (640, 640))

            # Map original box -> letterbox -> original
            orig_box = (orig_w * 0.25, orig_h * 0.6, orig_w * 0.75, orig_h * 0.8)
            lx0 = orig_box[0] * meta["scale_x"] + meta["pad_x"]
            ly0 = orig_box[1] * meta["scale_y"] + meta["pad_y"]
            lx1 = orig_box[2] * meta["scale_x"] + meta["pad_x"]
            ly1 = orig_box[3] * meta["scale_y"] + meta["pad_y"]
            recovered = unletterbox_box((lx0, ly0, lx1, ly1), meta)
            self.assertIsNotNone(recovered)
            self.assertAlmostEqual(recovered["x0"], orig_box[0], delta=1.5)
            self.assertAlmostEqual(recovered["y0"], orig_box[1], delta=1.5)
            self.assertAlmostEqual(recovered["x1"], orig_box[2], delta=1.5)
            self.assertAlmostEqual(recovered["y1"], orig_box[3], delta=1.5)

    def test_nms_suppresses_overlaps_and_keeps_distinct(self):
        detections = [
            {"bbox": {"x0": 100, "y0": 100, "x1": 300, "y1": 200}, "confidence": 0.92},
            {"bbox": {"x0": 110, "y0": 105, "x1": 305, "y1": 205}, "confidence": 0.85},
            {"bbox": {"x0": 105, "y0": 108, "x1": 185, "y1": 195}, "confidence": 0.55},  # clipped sub-box inside first
            {"bbox": {"x0": 450, "y0": 500, "x1": 650, "y1": 600}, "confidence": 0.78},
        ]
        kept = non_max_suppression(detections, iou_threshold=0.45)
        self.assertEqual(len(kept), 2)
        self.assertEqual(kept[0]["confidence"], 0.92)
        self.assertEqual(kept[1]["confidence"], 0.78)
        self.assertGreater(compute_iou(detections[0]["bbox"], detections[1]["bbox"]), 0.45)

    def test_drop_merged_superboxes_splits_touching_signatures(self):
        detections = [
            {"bbox": {"x0": 95, "y0": 480, "x1": 360, "y1": 665}, "confidence": 0.99},  # merged superbox
            {"bbox": {"x0": 103, "y0": 490, "x1": 310, "y1": 595}, "confidence": 0.97}, # upper signature
            {"bbox": {"x0": 125, "y0": 570, "x1": 355, "y1": 660}, "confidence": 0.62}, # lower signature
        ]
        filtered = drop_merged_superboxes(detections)
        self.assertEqual(len(filtered), 2)
        self.assertEqual(filtered[0]["confidence"], 0.97)
        self.assertEqual(filtered[1]["confidence"], 0.62)

    def test_filter_redundant_tile_detections_drops_cut_slices_and_keeps_missed(self):
        full = [
            {"bbox": {"x0": 245, "y0": 122, "x1": 322, "y1": 172}, "confidence": 0.68},
        ]
        tiled = [
            {"bbox": {"x0": 296, "y0": 128, "x1": 332, "y1": 168}, "confidence": 0.95, "_touches_internal_cut": True},
            {"bbox": {"x0": 124, "y0": 304, "x1": 336, "y1": 355}, "confidence": 0.97, "_touches_internal_cut": False},
        ]
        merged = filter_redundant_tile_detections(full, tiled)
        self.assertEqual(len(merged), 2)
        self.assertEqual(merged[0]["bbox"]["x0"], 245)
        self.assertEqual(merged[1]["bbox"]["x0"], 124)

    def test_decode_yolos_and_yolo_outputs(self):
        img = Image.new("RGB", (800, 1000), "white")
        _, meta = letterbox_image(img, (640, 640))
        # Query 0: high prob for class 0; Query 1: background
        logits = np.array([[[4.0, -4.0], [-4.0, 4.0]]], dtype=np.float32)
        pred_boxes = np.array([[[0.5, 0.75, 0.25, 0.1], [0.2, 0.2, 0.1, 0.1]]], dtype=np.float32)
        yolos_dets = decode_yolos_outputs(logits, pred_boxes, meta, min_confidence=0.5)
        self.assertEqual(len(yolos_dets), 1)
        self.assertGreater(yolos_dets[0]["confidence"], 0.99)

        yolo_out = np.array([[[320.0, 480.0, 160.0, 64.0, 0.88], [100.0, 100.0, 40.0, 20.0, 0.20]]], dtype=np.float32)
        yolo_dets = decode_yolo_outputs(yolo_out, meta, min_confidence=0.5)
        self.assertEqual(len(yolo_dets), 1)
        self.assertAlmostEqual(yolo_dets[0]["confidence"], 0.88, places=2)

if __name__ == "__main__":
    unittest.main(verbosity=2)
`;
  const { stdout, stderr } = await execFileAsync(defaultPython, ["-c", pythonScript], { timeout: 20000 });
  assert.match(`${stdout}\n${stderr}`, /test_letterbox_round_trip_various_aspects/);
});

test("extractText preserves legacy response when detectSignatures is false and handles detector-load failure gracefully", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-sig-unit-"));
  const imgPath = path.join(root, "doc.png");
  await sharp({ create: { width: 500, height: 300, channels: 3, background: "white" } }).png().toFile(imgPath);

  const mockProvider = [["mock", async () => ({ text: "Policy number CS-2048-7316", confidence: 0.95 })]];

  try {
    const offRes = await extractText(imgPath, { tempRoot: root, providers: mockProvider });
    assert.equal("imageWidth" in offRes, false);
    assert.equal("imageHeight" in offRes, false);
    assert.equal("signatures" in offRes, false);
    assert.equal("signalsRan" in offRes, false);

    // Master switch disabled + detectSignatures=true
    const disabledRes = await extractText(imgPath, {
      tempRoot: root,
      providers: mockProvider,
      detectSignatures: true,
      signatureDetectorEnabled: false,
    });
    assert.equal(disabledRes.signalsRan.signatures, false);
    assert.equal("signatures" in disabledRes, false);
    assert.ok(disabledRes.reviewReasons.includes("signature_detector_unavailable"));

    // Enabled, but detector throws (e.g. missing ONNX file) -> OCR still succeeds
    const prevPath = process.env.OCR_SIGNATURE_MODEL_PATH;
    process.env.OCR_SIGNATURE_MODEL_PATH = path.join(root, "does-not-exist.onnx");
    try {
      const failedRes = await extractText(imgPath, {
        tempRoot: root,
        providers: mockProvider,
        detectSignatures: true,
        signatureDetectorEnabled: true,
        signatureDetector: async () => {
          throw new Error("FileNotFoundError: Signature ONNX model not found");
        },
      });
      assert.equal(failedRes.text, "Policy number CS-2048-7316");
      assert.equal(failedRes.signalsRan.signatures, false);
      assert.equal("signatures" in failedRes, false);
      assert.ok(failedRes.reviewReasons.includes("signature_detector_unavailable"));
    } finally {
      if (prevPath === undefined) delete process.env.OCR_SIGNATURE_MODEL_PATH;
      else process.env.OCR_SIGNATURE_MODEL_PATH = prevPath;
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("extractDocument caps signature analysis at OCR_SIGNATURE_MAX_PAGES and scales native PDF boxes to pageWidth/pageHeight", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-sig-pdf-cap-"));
  const pdfPath = path.join(root, "four-pages.pdf");
  await fs.writeFile(
    pdfPath,
    buildHybridSignaturePdf([
      { textLines: ["ClaimSaathi Policy CS-2048-7316 Page 1 Member Asha Mehta"], signatureBoxPdf: { x0: 300, y0Top: 500, x1: 480, y1Top: 580 } },
      { textLines: ["ClaimSaathi Policy CS-2048-7316 Page 2 Member Asha Mehta"] },
      { textLines: ["ClaimSaathi Policy CS-2048-7316 Page 3 Member Asha Mehta"] },
      { textLines: ["ClaimSaathi Policy CS-2048-7316 Page 4 Member Asha Mehta"] },
    ]),
  );

  let detectorCalls = 0;
  try {
    const res = await extractDocument(pdfPath, {
      tempRoot: root,
      includeBbox: true,
      detectSignatures: true,
      signatureDetectorEnabled: true,
      signatureMaxPages: 2,
      nativeMinCharacters: 20,
      signatureDetector: async (input) => {
        detectorCalls++;
        assert.equal(Buffer.isBuffer(input), true);
        const meta = await sharp(input).metadata();
        if (detectorCalls === 1) {
          // Return box in 120-DPI raster coordinates (half-page right side)
          return {
            signatures: [
              {
                bbox: {
                  x0: meta.width * 0.5,
                  y0: meta.height * 0.625,
                  x1: meta.width * 0.8,
                  y1: meta.height * 0.725,
                },
                confidence: 0.91,
              },
            ],
            imageWidth: meta.width,
            imageHeight: meta.height,
            signatureModel: "mock-sig-v1",
          };
        }
        return {
          signatures: [],
          imageWidth: meta.width,
          imageHeight: meta.height,
          signatureModel: "mock-sig-v1",
        };
      },
    });

    assert.equal(detectorCalls, 2);
    assert.equal(res.pageCount, 4);
    assert.equal(res.signalsRan.signatures, true);
    assert.deepEqual(res.signalsRan.signaturePagesSkipped, [3, 4]);
    assert.equal(res.pages[0].pageWidth, 1200);
    assert.equal(res.pages[0].pageHeight, 1600);
    // Scaled from 120 DPI raster to 144 DPI (1200x1600) pdf-text coordinate space
    assert.deepEqual(res.pages[0].signatures[0].bbox, { x0: 600, y0: 1000, x1: 960, y1: 1160 });
    assert.deepEqual(res.pages[1].signatures, []);
    assert.equal("signatures" in res.pages[2], false);
    assert.equal("signatures" in res.pages[3], false);
    assert.equal(res.signatures.length, 1);
    assert.equal(res.signatures[0].page, 1);
    // Missing signatures on page 2 must NOT add any reviewReasons
    assert.deepEqual(res.reviewReasons, []);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test(
  "real ONNX signature detector detects synthetic signatures (IoU >= 0.5), yields 0 on negatives, and aligns on 3-page PDF",
  { skip: !existsSync(localModelPath) },
  async () => {
    const prevEnable = process.env.OCR_ENABLE_SIGNATURE_DETECTOR;
    const prevModel = process.env.OCR_SIGNATURE_MODEL_PATH;
    process.env.OCR_ENABLE_SIGNATURE_DETECTOR = "true";
    process.env.OCR_SIGNATURE_MODEL_PATH = localModelPath;

    const root = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-sig-real-"));
    try {
      // 1. Positive fixture
      const pos = await createPositiveSignatureFixture(path.join(root, "positive.png"));
      const posRes = await detectSignaturesWithPaddle(pos.path);
      assert.ok(posRes.signatures.length >= 1, "Expected at least 1 signature on positive fixture");
      const bestIou = Math.max(...posRes.signatures.map((s) => computeBoxIoU(s.bbox, pos.expectedSignatures[0])));
      assert.ok(bestIou >= 0.5, `Expected IoU >= 0.5 on positive fixture, got ${bestIou.toFixed(3)}`);

      // 2. Negative fixtures: text-only, stamp ring, ruled table
      for (const kind of ["text-only", "stamp-ring", "ruled-table"]) {
        const neg = await createNegativeFixture(path.join(root, `neg-${kind}.png`), kind);
        const negRes = await detectSignaturesWithPaddle(neg.path);
        assert.equal(
          negRes.signatures.length,
          0,
          `Expected 0 detections on negative fixture ${kind}, got ${JSON.stringify(negRes.signatures)}`,
        );
      }

      // 3. 3-page PDF coordinate alignment & latency measurement
      const sig1Pdf = { x0: 320, y0Top: 580, x1: 520, y1Top: 660 };
      const sig3Pdf = { x0: 300, y0Top: 560, x1: 510, y1Top: 640 };
      const pdfPath = path.join(root, "three-page-acceptance.pdf");
      await fs.writeFile(
        pdfPath,
        buildHybridSignaturePdf([
          { textLines: ["ClaimSaathi Policy CS-2048-7316", "Page 1 Signed Claim Form", "Member: Asha Mehta"], signatureBoxPdf: sig1Pdf },
          { textLines: ["ClaimSaathi Policy CS-2048-7316", "Page 2 Terms and Conditions", "Unsigned reference page"] },
          { textLines: ["ClaimSaathi Policy CS-2048-7316", "Page 3 Declaration", "Member Signature Below"], signatureBoxPdf: sig3Pdf },
        ]),
      );

      const t0 = performance.now();
      const ocrOnly = await extractDocument(pdfPath, { tempRoot: root, includeBbox: true, detectSignatures: false });
      const ocrOnlyMs = performance.now() - t0;

      const t1 = performance.now();
      const withSig = await extractDocument(pdfPath, { tempRoot: root, includeBbox: true, detectSignatures: true });
      const withSigMs = performance.now() - t1;
      const addedPerPageMs = (withSigMs - ocrOnlyMs) / withSig.pageCount;

      assert.equal(withSig.pageCount, 3);
      assert.equal(withSig.signalsRan.signatures, true);
      assert.deepEqual(withSig.signalsRan.signaturePagesSkipped, []);
      assert.equal(withSig.pages[0].pageWidth, 1200);
      assert.equal(withSig.pages[0].pageHeight, 1600);
      assert.ok(withSig.pages[0].signatures.length >= 1, "Expected signature on PDF page 1");
      assert.equal(withSig.pages[1].signatures.length, 0, "Expected 0 signatures on unsigned PDF page 2");
      assert.ok(withSig.pages[2].signatures.length >= 1, "Expected signature on PDF page 3");

      // Expected boxes in scale=2 (1200x1600) coordinate space:
      const expectedP1 = { x0: sig1Pdf.x0 * 2, y0: sig1Pdf.y0Top * 2, x1: sig1Pdf.x1 * 2, y1: sig1Pdf.y1Top * 2 };
      const expectedP3 = { x0: sig3Pdf.x0 * 2, y0: sig3Pdf.y0Top * 2, x1: sig3Pdf.x1 * 2, y1: sig3Pdf.y1Top * 2 };
      const iou1 = Math.max(...withSig.pages[0].signatures.map((s) => computeBoxIoU(s.bbox, expectedP1)));
      const iou3 = Math.max(...withSig.pages[2].signatures.map((s) => computeBoxIoU(s.bbox, expectedP3)));
      assert.ok(iou1 >= 0.5, `Expected PDF page 1 signature IoU >= 0.5, got ${iou1.toFixed(3)}`);
      assert.ok(iou3 >= 0.5, `Expected PDF page 3 signature IoU >= 0.5, got ${iou3.toFixed(3)}`);

      console.log(
        `[Acceptance 3-page PDF] ocrOnlyMs=${ocrOnlyMs.toFixed(1)} withSigMs=${withSigMs.toFixed(1)} addedPerPageMs=${addedPerPageMs.toFixed(1)} iouP1=${iou1.toFixed(3)} iouP3=${iou3.toFixed(3)}`,
      );
    } finally {
      shutdownPaddleWorker();
      await fs.rm(root, { recursive: true, force: true });
      if (prevEnable === undefined) delete process.env.OCR_ENABLE_SIGNATURE_DETECTOR;
      else process.env.OCR_ENABLE_SIGNATURE_DETECTOR = prevEnable;
      if (prevModel === undefined) delete process.env.OCR_SIGNATURE_MODEL_PATH;
      else process.env.OCR_SIGNATURE_MODEL_PATH = prevModel;
    }
  },
);

test("Sharp ink contour fallback detects blue handwritten strokes and rejects blank horizontal underlines", async () => {
  const signedSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="800" height="1100">
      <rect width="800" height="1100" fill="#ffffff"/>
      <path d="M 480 860 C 510 815, 535 895, 570 830 C 595 795, 625 890, 670 835 C 690 815, 710 865, 735 845"
            fill="none" stroke="#1e3a8a" stroke-width="5" stroke-linecap="round"/>
      <line x1="460" y1="905" x2="740" y2="905" stroke="#111827" stroke-width="2"/>
    </svg>`;
  const signedBuf = await sharp(Buffer.from(signedSvg)).png().toBuffer();

  const positive = await detectSignaturesWithSharpInk(signedBuf, {
    minConfidence: 0.5,
    lines: [
      { text: "Doctor Signature:", bbox: { x0: 470, y0: 912, x1: 680, y1: 936 } },
    ],
    pageWidth: 800,
    pageHeight: 1100,
  });

  assert.equal(positive.signatureModel, "sharp-ink-contour-v1");
  assert.ok(positive.signatures.length >= 1, `Expected ink signature detection, got ${JSON.stringify(positive)}`);
  assert.ok(positive.signatures[0].confidence >= 0.5);
  assert.ok(positive.signatures[0].bbox.x0 >= 440 && positive.signatures[0].bbox.y0 >= 780);

  const blankSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="800" height="1100">
      <rect width="800" height="1100" fill="#ffffff"/>
      <line x1="460" y1="905" x2="740" y2="905" stroke="#111827" stroke-width="2"/>
    </svg>`;
  const blankBuf = await sharp(Buffer.from(blankSvg)).png().toBuffer();

  const negative = await detectSignaturesWithSharpInk(blankBuf, {
    minConfidence: 0.5,
    lines: [
      { text: "Doctor Signature:", bbox: { x0: 470, y0: 912, x1: 680, y1: 936 } },
    ],
    pageWidth: 800,
    pageHeight: 1100,
  });

  assert.equal(negative.signatureModel, "sharp-ink-contour-v1");
  assert.equal(negative.signatures.length, 0);
});
