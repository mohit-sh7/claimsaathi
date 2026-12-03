import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { detectSignaturesWithPaddle, extractTextWithPaddle, shutdownPaddleWorker } from "../services/ocr/paddleService.js";
import { extractTextWithTesseract, shutdownTesseractWorker } from "../services/ocr/tesseractService.js";
import { preprocessImage } from "../services/ocr/preprocessService.js";
import { normalizeOCRResult } from "../services/ocr/resultService.js";
import { evaluateFieldAccuracy, evaluateWordAccuracy, levenshteinDistance, normalizeBenchmarkText } from "./fieldAccuracy.js";
import {
  computeBoxIoU,
  createNegativeFixture,
  createPositiveSignatureFixture,
} from "./signatureFixtures.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const sigFlagIndex = args.findIndex((arg) => arg === "--signatures" || arg === "signatures");

if (sigFlagIndex >= 0) {
  await runSignatureBenchmark(args[sigFlagIndex + 1]);
  process.exit(0);
}

const manifestPath = path.resolve(args[0] ?? path.join(root, "testing", "benchmark-manifest.json"));
let manifest;
try {
  manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
} catch {
  throw new Error(`Create a benchmark manifest at ${manifestPath}; see benchmark-manifest.example.json.`);
}
if (!manifest.documents?.length) throw new Error("Add labelled document image/truth pairs to the benchmark manifest.");

const engines = [
  ["paddle", extractTextWithPaddle],
  ["tesseract", extractTextWithTesseract],
];
const stats = new Map(
  engines.map(([name]) => [
    name,
    {
      errors: 0,
      referenceChars: 0,
      wordErrors: 0,
      referenceWords: 0,
      matchedFields: 0,
      totalFields: 0,
      seconds: 0,
      confidence: [],
      documents: 0,
      failures: 0,
    },
  ]),
);
const details = [];
const missedReport = [];
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-benchmark-"));

try {
  for (let index = 0; index < manifest.documents.length; index++) {
    const item = manifest.documents[index];
    const imagePath = path.resolve(path.dirname(manifestPath), item.image);
    await fs.access(imagePath);
    const prepared = path.join(tempDir, `image-${index + 1}.png`);
    await preprocessImage(imagePath, prepared);
    for (const [name, recognize] of engines) {
      const start = performance.now();
      const stat = stats.get(name);
      const docName = item.name ?? path.basename(imagePath);
      try {
        const rawResult = await recognize(prepared);
        const result = normalizeOCRResult(rawResult, name);
        const elapsed = (performance.now() - start) / 1000;
        const truth = normalizeBenchmarkText(item.truth);
        const errors = levenshteinDistance(normalizeBenchmarkText(result.text), truth);
        const wordScore = evaluateWordAccuracy(result.text, item.truth);
        const fieldScore = evaluateFieldAccuracy(result.text, item.truth, item.fields);
        const lineScores = (result.lines ?? []).map((l) => l.confidence).filter((c) => c != null);
        const minLineConf = lineScores.length ? Math.min(...lineScores) : null;

        stat.seconds += elapsed;
        stat.errors += errors;
        stat.referenceChars += truth.length;
        stat.wordErrors += wordScore.wordErrors;
        stat.referenceWords += wordScore.referenceWords;
        stat.matchedFields += fieldScore.matched;
        stat.totalFields += fieldScore.total;
        if (result.confidence != null) stat.confidence.push(result.confidence);
        stat.documents++;

        if (fieldScore.missed.length) {
          missedReport.push({ document: docName, engine: name, missed: fieldScore.missed });
        }

        details.push({
          document: docName,
          engine: name,
          CER: truth.length ? (errors / truth.length).toFixed(4) : "n/a",
          wordAcc: wordScore.accuracy != null ? `${(wordScore.accuracy * 100).toFixed(1)}%` : "n/a",
          fields: fieldScore.total ? `${fieldScore.matched}/${fieldScore.total}` : "n/a",
          fieldAcc: fieldScore.accuracy != null ? `${(fieldScore.accuracy * 100).toFixed(1)}%` : "n/a",
          confidence: result.confidence != null ? result.confidence.toFixed(3) : "n/a",
          minLineConf: minLineConf != null ? minLineConf.toFixed(3) : "n/a",
          seconds: elapsed.toFixed(2),
          status: "ok",
        });
      } catch (error) {
        const elapsed = (performance.now() - start) / 1000;
        stat.seconds += elapsed;
        stat.failures++;
        details.push({
          document: docName,
          engine: name,
          CER: "n/a",
          wordAcc: "n/a",
          fields: "n/a",
          fieldAcc: "n/a",
          confidence: "n/a",
          minLineConf: "n/a",
          seconds: elapsed.toFixed(2),
          status: `failed: ${error.message}`,
        });
      }
    }
  }
} finally {
  shutdownPaddleWorker();
  await shutdownTesseractWorker().catch(() => {});
  await fs.rm(tempDir, { recursive: true, force: true });
}

console.table(
  [...stats].map(([engine, s]) => ({
    engine,
    documents: s.documents,
    failures: s.failures,
    CER: s.referenceChars ? (s.errors / s.referenceChars).toFixed(4) : "n/a",
    wordAcc: s.referenceWords
      ? `${(Math.max(0, 1 - s.wordErrors / s.referenceWords) * 100).toFixed(1)}%`
      : "n/a",
    fields: s.totalFields ? `${s.matchedFields}/${s.totalFields}` : "n/a",
    fieldAcc: s.totalFields ? `${((s.matchedFields / s.totalFields) * 100).toFixed(1)}%` : "n/a",
    avgConfidence: s.confidence.length
      ? (s.confidence.reduce((sum, c) => sum + c, 0) / s.confidence.length).toFixed(3)
      : "n/a",
    totalSeconds: s.seconds.toFixed(2),
    avgSecondsPerDocument: s.documents ? (s.seconds / s.documents).toFixed(2) : "n/a",
  })),
);
console.table(details);
if (missedReport.length) {
  console.log("\nMissed critical fields:");
  for (const entry of missedReport) {
    console.log(`- [${entry.engine}] ${entry.document}: ${entry.missed.map((m) => `${m.field}="${m.expected}"`).join(", ")}`);
  }
}
console.log("CER = character error rate (lower is better). wordAcc / fieldAcc = exact word and critical field match rates (higher is better).");

async function loadSignatureBenchmarkItems(targetPath, tempDir) {
  if (!targetPath) {
    const items = [];
    const pos1 = await createPositiveSignatureFixture(path.join(tempDir, "pos-bottom-right.png"), {
      signatureBox: { x0: 440, y0: 765, x1: 710, y1: 855 },
    });
    const pos2 = await createPositiveSignatureFixture(path.join(tempDir, "pos-bottom-left.png"), {
      signatureBox: { x0: 80, y0: 760, x1: 360, y1: 850 },
    });
    items.push({ name: "pos-bottom-right.png", image: pos1.path, expectedSignatures: pos1.expectedSignatures });
    items.push({ name: "pos-bottom-left.png", image: pos2.path, expectedSignatures: pos2.expectedSignatures });
    for (const kind of ["text-only", "stamp-ring", "ruled-table"]) {
      const neg = await createNegativeFixture(path.join(tempDir, `neg-${kind}.png`), kind);
      items.push({ name: `neg-${kind}.png`, image: neg.path, expectedSignatures: [] });
    }
    return items;
  }

  const resolved = path.resolve(targetPath);
  const stat = await fs.stat(resolved);
  if (stat.isFile()) {
    const manifest = JSON.parse(await fs.readFile(resolved, "utf8"));
    return (manifest.documents ?? []).map((doc) => ({
      name: doc.name ?? path.basename(doc.image),
      image: path.resolve(path.dirname(resolved), doc.image),
      expectedSignatures: doc.expectedSignatures ?? doc.signatures ?? [],
    }));
  }

  const entries = await fs.readdir(resolved, { withFileTypes: true });
  const imageExts = new Set([".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff"]);
  const items = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!imageExts.has(ext)) continue;
    const imgPath = path.join(resolved, entry.name);
    const labelPath = path.join(resolved, `${path.basename(entry.name, ext)}.json`);
    let expected = [];
    try {
      const labelData = JSON.parse(await fs.readFile(labelPath, "utf8"));
      expected = labelData.expectedSignatures ?? labelData.signatures ?? [];
    } catch {
      /* Missing sidecar defaults to negative (0 expected signatures). */
    }
    items.push({ name: entry.name, image: imgPath, expectedSignatures: expected });
  }
  return items;
}

async function runSignatureBenchmark(targetPath) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "claimsaathi-sig-bench-"));
  const minIou = 0.5;
  const rows = [];
  let totalTp = 0;
  let totalFp = 0;
  let totalFn = 0;
  let totalLatencyMs = 0;
  let measuredPages = 0;

  try {
    const items = await loadSignatureBenchmarkItems(targetPath, tempDir);
    if (!items.length) throw new Error("No labelled images found for signature benchmark.");

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const prepared = path.join(tempDir, `prepared-${i + 1}.png`);
      await preprocessImage(item.image, prepared);

      const started = performance.now();
      const det = await detectSignaturesWithPaddle(prepared);
      const addedLatencyMs = performance.now() - started;

      // Ground-truth boxes in synthetic/raw fixtures shift by preprocessing padding when raw == prepared width/height - 32.
      const pad = Number(process.env.OCR_PREPROCESS_PADDING ?? 16);
      const expected = (item.expectedSignatures ?? []).map((b) => ({
        x0: b.x0 + (targetPath ? 0 : pad),
        y0: b.y0 + (targetPath ? 0 : pad),
        x1: b.x1 + (targetPath ? 0 : pad),
        y1: b.y1 + (targetPath ? 0 : pad),
      }));
      const predicted = det.signatures ?? [];

      const matchedExpected = new Set();
      let tp = 0;
      let fp = 0;
      for (const pred of predicted) {
        let bestIdx = -1;
        let bestIou = 0;
        for (let j = 0; j < expected.length; j++) {
          if (matchedExpected.has(j)) continue;
          const iou = computeBoxIoU(pred.bbox, expected[j]);
          if (iou > bestIou) {
            bestIou = iou;
            bestIdx = j;
          }
        }
        if (bestIdx >= 0 && bestIou >= minIou) {
          tp++;
          matchedExpected.add(bestIdx);
        } else {
          fp++;
        }
      }
      const fn = expected.length - matchedExpected.size;

      totalTp += tp;
      totalFp += fp;
      totalFn += fn;
      totalLatencyMs += addedLatencyMs;
      measuredPages++;

      const maxConf = predicted.length ? Math.max(...predicted.map((p) => p.confidence ?? 0)) : null;
      rows.push({
        document: item.name,
        expected: expected.length,
        detected: predicted.length,
        TP: tp,
        FP: fp,
        FN: fn,
        maxConf: maxConf != null ? maxConf.toFixed(3) : "n/a",
        addedLatencyMs: addedLatencyMs.toFixed(1),
        model: det.signatureModel ?? "n/a",
      });
    }
  } finally {
    shutdownPaddleWorker();
    await fs.rm(tempDir, { recursive: true, force: true });
  }

  const precision = totalTp + totalFp > 0 ? totalTp / (totalTp + totalFp) : 1;
  const recall = totalTp + totalFn > 0 ? totalTp / (totalTp + totalFn) : 1;
  console.table([
    {
      documents: measuredPages,
      TP: totalTp,
      FP: totalFp,
      FN: totalFn,
      precision: `${(precision * 100).toFixed(1)}%`,
      recall: `${(recall * 100).toFixed(1)}%`,
      avgAddedLatencyPerPageMs: measuredPages ? (totalLatencyMs / measuredPages).toFixed(1) : "n/a",
    },
  ]);
  console.table(rows);
}
