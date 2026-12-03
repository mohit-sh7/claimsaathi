import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractDocument } from "../services/ocr/ocrService.js";
import { shutdownPaddleWorker } from "../services/ocr/paddleService.js";
import { shutdownTesseractWorker } from "../services/ocr/tesseractService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const filePath = path.resolve(__dirname, "../uploads/IMG_20260810_112926802.jpg");

try {
  const result = await extractDocument(filePath);
  console.log("\n========== FINAL OCR RESULT ==========\n");
  console.log(result.text);
  console.log("\nOCR Source:", result.source);
} finally {
  shutdownPaddleWorker();
  await shutdownTesseractWorker().catch(() => {});
}
