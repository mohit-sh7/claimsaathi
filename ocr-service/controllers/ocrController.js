import { promises as fs } from "node:fs";
import { extractDocument } from "../services/ocr/ocrService.js";
import { createTerminalProgress } from "../services/ocr/terminalProgress.js";

function parseBooleanFlag(value) {
  return String(value ?? "").trim().toLowerCase() === "true";
}

function toPublicResponse(result) {
  const payload = {
    text: result.text,
    lines: result.lines,
    confidence: result.confidence,
    source: result.source,
    needsReview: Boolean(result.needsReview),
    reviewReasons: Array.isArray(result.reviewReasons) ? result.reviewReasons : [],
  };
  if (result.imageWidth !== undefined) payload.imageWidth = result.imageWidth;
  if (result.imageHeight !== undefined) payload.imageHeight = result.imageHeight;
  if (result.signatures !== undefined) payload.signatures = result.signatures;
  if (result.signalsRan !== undefined) payload.signalsRan = result.signalsRan;

  if (Array.isArray(result.pages)) {
    payload.pages = result.pages.map(
      ({ page, text, lines, confidence, source, needsReview, reviewReasons, pageWidth, pageHeight, signatures }) => {
        const entry = {
          page,
          text,
          lines,
          confidence,
          source,
          needsReview: Boolean(needsReview),
          reviewReasons: Array.isArray(reviewReasons) ? reviewReasons : [],
        };
        if (pageWidth !== undefined) entry.pageWidth = pageWidth;
        if (pageHeight !== undefined) entry.pageHeight = pageHeight;
        if (signatures !== undefined) entry.signatures = signatures;
        return entry;
      },
    );
    payload.pageCount = result.pageCount;
  }
  return payload;
}

export async function handleOCR(req, res, next) {
  if (!req.file) return res.status(400).json({ error: "Upload a document using the 'file' field." });
  try {
    const includeBbox =
      parseBooleanFlag(req.query?.includeBbox) ||
      parseBooleanFlag(req.body?.includeBbox) ||
      parseBooleanFlag(process.env.OCR_INCLUDE_BBOX);
    const detectSignatures =
      parseBooleanFlag(req.query?.detectSignatures) ||
      parseBooleanFlag(req.body?.detectSignatures);
    const fastScreen =
      parseBooleanFlag(req.query?.fastScreen) ||
      parseBooleanFlag(req.body?.fastScreen);
    const domainPrecheck = String(req.query?.domainPrecheck ?? req.body?.domainPrecheck ?? "").trim() || undefined;
    const maxPagesRaw = req.query?.maxPages ?? req.body?.maxPages;
    const maxPages = maxPagesRaw ? Number(maxPagesRaw) : undefined;

    const result = await extractDocument(req.file.path, {
      onProgress: createTerminalProgress(),
      includeBbox,
      detectSignatures,
      fastScreen,
      domainPrecheck,
      ...(Number.isFinite(maxPages) && maxPages > 0 ? { endPage: Math.floor(maxPages) } : {}),
    });
    const publicResult = toPublicResponse(result);
    if (!publicResult.text) {
      return res.status(422).json({ error: "No readable text was extracted.", ...publicResult });
    }
    return res.json(publicResult);
  } catch (error) {
    return next(error);
  } finally {
    await fs.rm(req.file.path, { force: true }).catch(() => {});
  }
}

export function handleOCRError(error, _req, res, _next) {
  if (error?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "Uploaded document is too large." });
  if (error?.name === "MulterError") return res.status(400).json({ error: error.message });
  if (error?.code === "UNSUPPORTED_FILE_TYPE" || error?.message?.startsWith("Upload a PDF")) {
    return res.status(400).json({ error: error.message });
  }
  const message = error?.message ?? "";
  if (/PDF exceeds|PDF contains no pages/i.test(message)) {
    return res.status(422).json({ error: message });
  }
  if (/pixel limit/i.test(message)) {
    return res.status(422).json({ error: "Uploaded image exceeds the maximum supported pixel dimensions." });
  }
  if (/unsupported image format|premature end|corrupt|invalid image|input file is missing|bad seek|invalid pdf|password|encrypted/i.test(message)) {
    return res.status(422).json({ error: "Uploaded document could not be decoded as a valid image or PDF." });
  }
  return res.status(500).json({ error: "OCR processing failed." });
}
