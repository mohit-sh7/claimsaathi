import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorker } from "tesseract.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

let activeLang = null;
let workerPromise = null;
let jobQueue = Promise.resolve();

async function getTesseractWorker(lang) {
  if (workerPromise && activeLang === lang) return workerPromise;

  if (workerPromise) {
    const previous = await workerPromise.catch(() => null);
    await previous?.terminate().catch(() => {});
  }

  activeLang = lang;
  const cachePath = process.env.TESSERACT_CACHE_PATH ?? projectRoot;
  workerPromise = createWorker(lang, undefined, { cachePath }).catch((error) => {
    workerPromise = null;
    activeLang = null;
    throw error;
  });

  return workerPromise;
}

/** Run Tesseract OCR using a persistent, serialized worker configured via TESSERACT_LANG. */
export async function extractTextWithTesseract(imagePath, options = {}) {
  const lang = options.lang ?? (process.env.TESSERACT_LANG?.trim() || "eng");

  const run = async () => {
    const worker = await getTesseractWorker(lang);
    const { data } = await worker.recognize(imagePath, {}, { text: true, blocks: true });
    const lines = extractLines(data);
    return {
      text: data.text ?? "",
      lines: lines.length ? lines : undefined,
      confidence: data.confidence ?? null,
    };
  };

  // Serialize calls on the single worker instance to avoid concurrent recognize races.
  const task = jobQueue.then(run, run);
  jobQueue = task.catch(() => {});
  return task;
}

export async function shutdownTesseractWorker() {
  const pending = workerPromise;
  workerPromise = null;
  activeLang = null;
  if (!pending) return;
  const worker = await pending.catch(() => null);
  await worker?.terminate().catch(() => {});
}

function extractLines(data) {
  if (!Array.isArray(data?.blocks)) return [];
  const lines = [];
  for (const block of data.blocks) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        const text = String(line.text ?? "").trim();
        if (text) {
          lines.push({
            text,
            confidence: line.confidence ?? data.confidence ?? null,
            bbox: line.bbox ?? null,
          });
        }
      }
    }
  }
  return lines;
}
