import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vision from "@google-cloud/vision";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultCredentialsPath = path.resolve(__dirname, "../../credentials/google-credentials.json");

let cachedClient = null;

function getVisionClient() {
  if (cachedClient) return cachedClient;
  const keyFilename = process.env.GOOGLE_APPLICATION_CREDENTIALS || defaultCredentialsPath;
  const options = fs.existsSync(keyFilename) ? { keyFilename } : {};
  cachedClient = new vision.ImageAnnotatorClient(options);
  return cachedClient;
}

export async function extractTextWithGoogleVision(imagePath, _options = {}) {
  const client = getVisionClient();
  const [result] = await client.documentTextDetection(imagePath);
  const text = result.fullTextAnnotation?.text || "";
  const lines = extractLinesFromAnnotation(result.fullTextAnnotation);
  return {
    text,
    ...(lines.length ? { lines } : {}),
    confidence: null,
    source: "google-vision",
  };
}

function extractLinesFromAnnotation(annotation) {
  const pages = annotation?.pages;
  if (!Array.isArray(pages)) return [];

  const lines = [];
  for (const page of pages) {
    for (const block of page.blocks ?? []) {
      for (const paragraph of block.paragraphs ?? []) {
        let currentWords = [];
        for (const word of paragraph.words ?? []) {
          const symbols = word.symbols ?? [];
          const wordText = symbols.map((s) => s.text ?? "").join("");
          const box = verticesToBbox(word.boundingBox?.vertices);
          if (wordText) currentWords.push({ text: wordText, box, confidence: word.confidence ?? null });

          const breakType = symbols.at(-1)?.property?.detectedBreak?.type;
          if (breakType === "EOL_SURE_SPACE" || breakType === "LINE_BREAK") {
            pushLine(lines, currentWords);
            currentWords = [];
          }
        }
        pushLine(lines, currentWords);
      }
    }
  }
  return lines;
}

function pushLine(lines, words) {
  if (!words.length) return;
  const text = words.map((w) => w.text).join(" ").trim();
  if (!text) return;
  const boxes = words.map((w) => w.box).filter(Boolean);
  const bbox = boxes.length
    ? {
        x0: Math.min(...boxes.map((b) => b.x0)),
        y0: Math.min(...boxes.map((b) => b.y0)),
        x1: Math.max(...boxes.map((b) => b.x1)),
        y1: Math.max(...boxes.map((b) => b.y1)),
      }
    : null;
  const confidences = words.map((w) => w.confidence).filter((c) => typeof c === "number");
  const confidence = confidences.length ? confidences.reduce((s, c) => s + c, 0) / confidences.length : null;
  lines.push({ text, confidence, bbox });
}

function verticesToBbox(vertices) {
  if (!Array.isArray(vertices) || !vertices.length) return null;
  const xs = vertices.map((v) => Number(v.x ?? 0));
  const ys = vertices.map((v) => Number(v.y ?? 0));
  return {
    x0: Math.min(...xs),
    y0: Math.min(...ys),
    x1: Math.max(...xs),
    y1: Math.max(...ys),
  };
}
