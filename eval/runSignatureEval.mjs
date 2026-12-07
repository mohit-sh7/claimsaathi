import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractDocument } from "../ocr-service/services/ocr/ocrService.js";
import { shutdownPaddleWorker } from "../ocr-service/services/ocr/paddleService.js";
import { updateEvalResults } from "./resultsWriter.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function computeIoU(a, b) {
  const ix0 = Math.max(a.x0, b.x0);
  const iy0 = Math.max(a.y0, b.y0);
  const ix1 = Math.min(a.x1, b.x1);
  const iy1 = Math.min(a.y1, b.y1);
  const inter = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.x1 - a.x0) * Math.max(0, a.y1 - a.y0);
  const areaB = Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function calcPRF1(tp, fp, fn) {
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
  };
}

function normalizeBox(bbox, coordinateSpace, pageWidth, pageHeight) {
  if (coordinateSpace === "normalized") {
    return bbox;
  }
  const w = Math.max(1, pageWidth || 1);
  const h = Math.max(1, pageHeight || 1);
  return {
    x0: bbox.x0 / w,
    y0: bbox.y0 / h,
    x1: bbox.x1 / w,
    y1: bbox.y1 / h,
  };
}

async function evaluateManifest(manifestPath, label) {
  const raw = await fs.readFile(manifestPath, "utf8");
  const manifest = JSON.parse(raw);
  const docs = Array.isArray(manifest.documents) ? manifest.documents : [];
  if (docs.length === 0) {
    return null;
  }

  const baseDir = path.dirname(manifestPath);
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-sig-eval-"));
  let pageTp = 0;
  let pageFp = 0;
  let pageFn = 0;
  let pageTn = 0;
  let pageCount = 0;

  let boxTp = 0;
  let boxFp = 0;
  let boxFn = 0;
  let boxedPageCount = 0;
  let detectorMissingCount = 0;

  try {
    for (const doc of docs) {
      const absDocPath = path.resolve(baseDir, doc.filePath);
      if (!existsSync(absDocPath)) {
        throw new Error(`Missing document file referenced by ${manifestPath}: ${doc.filePath}`);
      }
      const coordSpace = doc.coordinateSpace === "pixels" ? "pixels" : "normalized";
      const ocrResult = await extractDocument(absDocPath, {
        tempRoot,
        detectSignatures: true,
        signatureDetectorEnabled: true,
        includeBbox: false,
      });

      if (!ocrResult.signalsRan?.signatures) {
        detectorMissingCount += 1;
      }

      const pageEntries = Array.isArray(ocrResult.pages)
        ? ocrResult.pages
        : [
            {
              page: 1,
              pageWidth: ocrResult.imageWidth,
              pageHeight: ocrResult.imageHeight,
              signatures: ocrResult.signatures,
            },
          ];
      const ocrPages = new Map(pageEntries.map((p) => [p.page, p]));

      for (const gtPage of doc.pages || []) {
        pageCount += 1;
        const ocrPage = ocrPages.get(gtPage.page);
        const preds = Array.isArray(ocrPage?.signatures) ? ocrPage.signatures : [];
        const predHasSig = preds.length > 0;
        const gtHasSig = Boolean(gtPage.hasSignature);

        if (gtHasSig && predHasSig) pageTp += 1;
        else if (!gtHasSig && predHasSig) pageFp += 1;
        else if (gtHasSig && !predHasSig) pageFn += 1;
        else pageTn += 1;

        if (Array.isArray(gtPage.boxes)) {
          if (gtPage.boxes.length > 0 || preds.length > 0) {
            boxedPageCount += 1;
          }
          const pageW = ocrPage?.pageWidth || 800;
          const pageH = ocrPage?.pageHeight || 1000;
          const normGtBoxes = gtPage.boxes.map((b) =>
            normalizeBox(b, coordSpace, pageW, pageH)
          );
          const normPredBoxes = preds.map((p) =>
            normalizeBox(p.bbox, "pixels", pageW, pageH)
          );

          const matchedGt = new Set();
          for (const predBox of normPredBoxes) {
            let bestIdx = -1;
            let bestIoU = 0;
            for (let i = 0; i < normGtBoxes.length; i++) {
              if (matchedGt.has(i)) continue;
              const iou = computeIoU(predBox, normGtBoxes[i]);
              if (iou >= 0.5 && iou > bestIoU) {
                bestIoU = iou;
                bestIdx = i;
              }
            }
            if (bestIdx >= 0) {
              matchedGt.add(bestIdx);
              boxTp += 1;
            } else {
              boxFp += 1;
            }
          }
          boxFn += normGtBoxes.length - matchedGt.size;
        }
      }
    }
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }

  const pageScores = calcPRF1(pageTp, pageFp, pageFn);
  const boxScores = boxedPageCount > 0 ? calcPRF1(boxTp, boxFp, boxFn) : null;

  console.log(`\n[${label}] Evaluated ${pageCount} page(s) across ${docs.length} document(s).`);
  console.log(
    `  Page presence: TP=${pageTp} FP=${pageFp} FN=${pageFn} TN=${pageTn} | P=${pageScores.precision} R=${pageScores.recall} F1=${pageScores.f1}`
  );
  if (boxScores) {
    console.log(
      `  Box IoU>=0.5 : TP=${boxTp} FP=${boxFp} FN=${boxFn} | P=${boxScores.precision} R=${boxScores.recall} F1=${boxScores.f1}`
    );
  }

  const detectorNote =
    detectorMissingCount > 0
      ? `Signature ONNX detector reported unavailable/disabled on ${detectorMissingCount}/${docs.length} document(s). Set OCR_SIGNATURE_MODEL_PATH cleanly for full ONNX inference.`
      : undefined;

  return {
    docCount: docs.length,
    pageCount,
    boxedPageCount,
    pageMetrics: { tp: pageTp, fp: pageFp, fn: pageFn, tn: pageTn, ...pageScores },
    boxMetrics: boxScores ? { tp: boxTp, fp: boxFp, fn: boxFn, ...boxScores } : null,
    detectorNote,
  };
}

async function main() {
  process.env.OCR_ENABLE_SIGNATURE_DETECTOR ??= "true";
  const localOnnxModel = path.resolve(
    __dirname,
    "..",
    "ocr-service",
    "models",
    "signature-detector",
    "model.onnx"
  );
  if (!process.env.OCR_SIGNATURE_MODEL_PATH && existsSync(localOnnxModel)) {
    process.env.OCR_SIGNATURE_MODEL_PATH = localOnnxModel;
  }

  const realOnly = process.argv.includes("--real-only");
  const syntheticManifest = path.join(__dirname, "synthetic", "manifest.json");
  const realManifest = path.join(__dirname, "real", "manifest.json");

  let syntheticResult = null;
  let realResult = null;

  if (!realOnly && existsSync(syntheticManifest)) {
    syntheticResult = await evaluateManifest(
      syntheticManifest,
      "SYNTHETIC DATA — CI SMOKE TEST ONLY"
    );
  }

  if (existsSync(realManifest)) {
    realResult = await evaluateManifest(realManifest, "REAL DATASET");
  }

  if (!realResult) {
    console.log(
      "\n[eval:signature] No real dataset found at eval/real/manifest.json (supply 50-100 redacted, permission-cleared documents per eval/README.md). Exiting cleanly without fabricating real-data results."
    );
  }

  if (!realOnly || realResult) {
    await updateEvalResults("signature", {
      synthetic: syntheticResult,
      real: realResult,
    });
    console.log("Updated eval/RESULTS.md");
  }

  await shutdownPaddleWorker();
  process.exit(0);
}

main().catch(async (err) => {
  console.error("Signature evaluation failed:", err);
  await shutdownPaddleWorker();
  process.exit(1);
});
