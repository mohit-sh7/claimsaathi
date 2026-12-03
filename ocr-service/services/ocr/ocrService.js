import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { detectSignaturesWithPaddle, extractTextWithPaddle } from "./paddleService.js";
import { detectSignaturesWithSharpInk } from "./inkSignatureDetector.js";
import { extractTextWithTesseract } from "./tesseractService.js";
import { extractTextWithOllamaVision } from "./ollamaVisionService.js";
import { extractTextWithGoogleVision } from "./googleVisionService.js";
import { cropLineRegion, preprocessImage, preprocessImageToBuffer } from "./preprocessService.js";
import { createPdfRasterizer, preparePdfPages, stripRepeatedHeadersFooters } from "./pdfService.js";
import {
  applyDomainLexiconToResult,
  checkBillArithmetic,
  evaluateOCRQuality,
  evaluateReviewNeeds,
} from "./qualityCheckService.js";
import { normalizeOCRResult } from "./resultService.js";
import { createCircuitBreaker } from "./circuitBreaker.js";

const defaultCircuitBreaker = createCircuitBreaker();
const defaultProtectedProviders = new Set(["ollama-vlm", "google-vision"]);

export function getDefaultProviders() {
  return [
    ...(process.env.OCR_ENABLE_PADDLE !== "false" ? [["paddle", extractTextWithPaddle]] : []),
    ["tesseract", extractTextWithTesseract],
    ...(process.env.OCR_ENABLE_OLLAMA_VLM === "true" ? [["ollama-vlm", extractTextWithOllamaVision]] : []),
    ...(process.env.OCR_ENABLE_GOOGLE_VISION === "true" ? [["google-vision", extractTextWithGoogleVision]] : []),
  ];
}

function getLineFallbackEngine(options = {}) {
  if (typeof options.lineFallbackRecognizer === "function") {
    return ["line-htr", options.lineFallbackRecognizer];
  }
  if (Array.isArray(options.lineFallbackEngine) && typeof options.lineFallbackEngine[1] === "function") {
    return options.lineFallbackEngine;
  }
  if (process.env.OCR_ENABLE_OLLAMA_VLM === "true") {
    return ["ollama-vlm", extractTextWithOllamaVision];
  }
  const escalateFullPageGcv =
    options.escalateReviewToGoogleVision ?? process.env.OCR_ESCALATE_REVIEW_TO_GOOGLE_VISION !== "false";
  if (process.env.OCR_ENABLE_GOOGLE_VISION === "true" && !escalateFullPageGcv) {
    return ["google-vision", extractTextWithGoogleVision];
  }
  return null;
}

function isResultBetter(candidate, baseline) {
  if (!baseline) return true;
  if (candidate.quality?.good && !baseline.quality?.good) return true;
  if (!candidate.quality?.good && baseline.quality?.good) return false;
  const candConf = candidate.confidence ?? -1;
  const baseConf = baseline.confidence ?? -1;
  if (candConf !== baseConf) return candConf > baseConf;
  return (candidate.quality?.usefulCharacters ?? 0) > (baseline.quality?.usefulCharacters ?? 0);
}

function isReviewEscalationBetter(candidate, baseline) {
  if (!baseline) return true;
  if (candidate.quality?.good && !baseline.quality?.good) return true;
  if (!candidate.quality?.good && baseline.quality?.good) return false;
  if (!candidate.quality?.good && !baseline.quality?.good) {
    return (candidate.quality?.usefulCharacters ?? 0) > (baseline.quality?.usefulCharacters ?? 0);
  }
  const candReviews = candidate.reviewReasons?.length ?? 0;
  const baseReviews = baseline.reviewReasons?.length ?? 0;
  if (candReviews !== baseReviews) return candReviews < baseReviews;
  if (candidate.confidence != null && baseline.confidence != null && candidate.confidence !== baseline.confidence) {
    return candidate.confidence > baseline.confidence;
  }
  return (candidate.quality?.usefulCharacters ?? 0) >= (baseline.quality?.usefulCharacters ?? 0);
}

function getGoogleVisionEscalationEngine(engines, options = {}) {
  const escalateEnabled =
    options.escalateReviewToGoogleVision ?? process.env.OCR_ESCALATE_REVIEW_TO_GOOGLE_VISION !== "false";
  if (!escalateEnabled) return null;

  if (typeof options.googleVisionRecognizer === "function") {
    return ["google-vision", options.googleVisionRecognizer];
  }
  const fromEngines = engines.find(([name]) => name === "google-vision");
  if (fromEngines) return fromEngines;

  if (!options.providers && process.env.OCR_ENABLE_GOOGLE_VISION === "true") {
    return ["google-vision", extractTextWithGoogleVision];
  }
  return null;
}

async function escalateReviewToGoogleVision(imagePath, result, engines, options = {}, runOptions = {}) {
  if (!result?.needsReview || result.source === "google-vision") return result;
  if (result.quality?.attempts?.some((attempt) => attempt.source === "google-vision")) return result;

  const gcvEngine = getGoogleVisionEscalationEngine(engines, options);
  if (!gcvEngine) return result;

  const priorAttempts = result.quality?.attempts ?? [];
  const gcvResult = await runProviders(imagePath, [gcvEngine], runOptions);
  const combinedAttempts = [...priorAttempts, ...(gcvResult.quality?.attempts ?? [])];

  if (isReviewEscalationBetter(gcvResult, result)) {
    return {
      ...gcvResult,
      quality: { ...gcvResult.quality, attempts: combinedAttempts },
    };
  }
  return {
    ...result,
    quality: { ...result.quality, attempts: combinedAttempts },
  };
}

function getSignatureConfig(options = {}) {
  const requested = Boolean(options.detectSignatures);
  const enabled =
    options.signatureDetectorEnabled ?? process.env.OCR_ENABLE_SIGNATURE_DETECTOR === "true";
  const minConfidence =
    options.signatureMinConfidence ?? Number(process.env.OCR_SIGNATURE_MIN_CONFIDENCE ?? 0.5);
  const nmsIou = options.signatureNmsIou ?? Number(process.env.OCR_SIGNATURE_NMS_IOU ?? 0.45);
  const maxPagesRaw = options.signatureMaxPages ?? Number(process.env.OCR_SIGNATURE_MAX_PAGES ?? 30);
  const maxPages = Number.isFinite(maxPagesRaw) && maxPagesRaw >= 0 ? Math.floor(maxPagesRaw) : 30;
  const pdfDpiScale = options.signaturePdfScale ?? 120 / 72;
  return { requested, enabled, minConfidence, nmsIou, maxPages, pdfDpiScale };
}

function clampAndScaleSignatures(signatures, srcWidth, srcHeight, dstWidth, dstHeight) {
  if (!Array.isArray(signatures)) return [];
  const scaleX = srcWidth && dstWidth ? dstWidth / srcWidth : 1;
  const scaleY = srcHeight && dstHeight ? dstHeight / srcHeight : 1;
  const maxW = dstWidth || srcWidth || Infinity;
  const maxH = dstHeight || srcHeight || Infinity;

  return signatures
    .map((entry) => {
      const box = entry?.bbox;
      if (!box) return null;
      const x0 = Math.max(0, Math.min(maxW, Math.round(Number(box.x0) * scaleX * 100) / 100));
      const y0 = Math.max(0, Math.min(maxH, Math.round(Number(box.y0) * scaleY * 100) / 100));
      const x1 = Math.max(0, Math.min(maxW, Math.round(Number(box.x1) * scaleX * 100) / 100));
      const y1 = Math.max(0, Math.min(maxH, Math.round(Number(box.y1) * scaleY * 100) / 100));
      if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) return null;
      const confidence = Number(entry.confidence);
      return {
        bbox: { x0, y0, x1, y1 },
        confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, Math.round(confidence * 10000) / 10000)) : null,
      };
    })
    .filter(Boolean);
}

async function runPageSignatureDetection(input, sigConfig, options = {}, targetDims = null, pageLines = []) {
  const requestedBackend = (process.env.OCR_SIGNATURE_BACKEND ?? "auto").trim().toLowerCase();
  const modelPath = process.env.OCR_SIGNATURE_MODEL_PATH?.trim() || "models/signature-detector/model.onnx";
  const resolvedModelPath = path.isAbsolute(modelPath) ? modelPath : path.resolve(process.cwd(), modelPath);
  const useInkFallback =
    !options.signatureDetector &&
    (requestedBackend === "ink" || (requestedBackend === "auto" && !existsSync(resolvedModelPath)));

  const detectFn =
    options.signatureDetector ??
    (useInkFallback
      ? (imgInput, opts) =>
          detectSignaturesWithSharpInk(imgInput, {
            ...opts,
            lines: pageLines,
            pageWidth: targetDims?.width ?? null,
            pageHeight: targetDims?.height ?? null,
          })
      : detectSignaturesWithPaddle);

  const raw = await withProgress(options, "Signature detection", () =>
    detectFn(input, {
      minConfidence: sigConfig.minConfidence,
      nmsIou: sigConfig.nmsIou,
      timeoutMs: options.paddleTimeoutMs ?? options.timeoutMs,
      pythonPath: options.pythonPath,
      workerScript: options.workerScript,
    }),
  );
  const srcWidth = raw?.imageWidth ?? targetDims?.width ?? null;
  const srcHeight = raw?.imageHeight ?? targetDims?.height ?? null;
  const dstWidth = targetDims?.width ?? srcWidth;
  const dstHeight = targetDims?.height ?? srcHeight;
  const signatures = clampAndScaleSignatures(raw?.signatures ?? [], srcWidth, srcHeight, dstWidth, dstHeight);
  return {
    signatures,
    signatureModel: raw?.signatureModel ?? null,
    elapsedMs: raw?.elapsedMs ?? null,
  };
}

function stripBboxIfHidden(result, includeBbox) {
  if (includeBbox || !Array.isArray(result?.lines)) return result;
  return {
    ...result,
    lines: result.lines.map(({ bbox: _bbox, ...rest }) => rest),
  };
}

/**
 * Crop individual low-confidence lines (with SimpleHTR-style white padding) and re-OCR them
 * using a line-capable HTR/VLM fallback so handwritten fields don't fail quietly on printed pages.
 */
async function refineLowConfidenceLines(imagePath, result, workDir, options = {}) {
  const enabled = options.enableLineFallback ?? process.env.OCR_ENABLE_LINE_FALLBACK !== "false";
  const engine = getLineFallbackEngine(options);
  if (!enabled || !engine || !Array.isArray(result?.lines) || !result.lines.length) {
    return result;
  }

  const threshold = options.lineFallbackThreshold ?? Number(process.env.OCR_LINE_FALLBACK_THRESHOLD ?? 0.65);
  const maxLines = options.maxLineFallbacks ?? Number(process.env.OCR_MAX_LINE_FALLBACKS ?? 8);
  const candidates = result.lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => line.bbox && line.confidence !== null && line.confidence < threshold)
    .sort((a, b) => a.line.confidence - b.line.confidence)
    .slice(0, Math.max(0, maxLines));

  if (!candidates.length) return result;

  const [fallbackSource, recognizeLine] = engine;
  const breaker = options.circuitBreaker ?? defaultCircuitBreaker;
  const protectedSet = options.circuitBreakerProviders ?? defaultProtectedProviders;
  const useBreaker = protectedSet.has(fallbackSource);

  const updatedLines = result.lines.map((line) => ({ ...line }));
  const cropDir = path.join(workDir, "line-crops");
  let replacedCount = 0;

  for (const { line, index } of candidates) {
    if (useBreaker && !breaker.canAttempt(fallbackSource)) break;

    const cropPath = path.join(cropDir, `line-${index}.png`);
    try {
      await cropLineRegion(imagePath, line.bbox, cropPath, { padding: 16 });
      const rawLine = await recognizeLine(cropPath, { mode: "line", includeBbox: false });
      if (useBreaker) breaker.recordSuccess(fallbackSource);

      const candidateText = String(rawLine?.text ?? "").replace(/\s+/g, " ").trim();
      if (!candidateText || candidateText === "[?]") continue;

      const normalizedCandidate = normalizeOCRResult(
        { text: candidateText, confidence: rawLine?.confidence ?? null },
        fallbackSource,
      );
      const lexiconEnabled = options.enableLexiconNormalization ?? process.env.OCR_ENABLE_LEXICON_NORMALIZATION !== "false";
      const finalLineResult = lexiconEnabled ? applyDomainLexiconToResult(normalizedCandidate) : normalizedCandidate;
      const lineQuality = evaluateOCRQuality(finalLineResult, { minCharacters: 1, minConfidence: 0 });
      if (!lineQuality.good || lineQuality.garbageRatio > 0.25) continue;

      const candidateConf = finalLineResult.confidence;
      if (candidateConf !== null && line.confidence !== null && candidateConf < line.confidence) continue;

      updatedLines[index] = {
        ...updatedLines[index],
        text: finalLineResult.text,
        confidence: candidateConf,
      };
      replacedCount++;
    } catch {
      if (useBreaker) breaker.recordFailure(fallbackSource);
    }
  }

  if (!replacedCount) return result;

  const text = updatedLines.map((l) => l.text).filter(Boolean).join("\n").trim();
  const scores = updatedLines.map((l) => l.confidence).filter((c) => c !== null && c !== undefined);
  const confidence = scores.length ? scores.reduce((sum, c) => sum + c, 0) / scores.length : null;
  const updated = {
    ...result,
    text,
    lines: updatedLines,
    confidence,
    source: result.source === fallbackSource ? result.source : "mixed",
  };
  const quality = evaluateOCRQuality(updated, options.qualityOptions);
  const review = evaluateReviewNeeds(updated, quality, options.reviewOptions);
  return {
    ...updated,
    ...review,
    quality: { ...quality, attempts: [...(result.quality?.attempts ?? []), { source: `${fallbackSource}:line-crop`, good: quality.good, replacedCount }] },
  };
}

const FAST_MEDICAL_HINT_RX =
  /\b(hospital|clinic|nursing\s*home|medical|healthcare|doctor|dr\.?\s+[a-z]{2,}|patient|uhid|mrn|ipd|opd|icu|nicu|discharge|admission|diagnosis|pharmacy|chemist|prescription|rx\b|tablet|capsule|pathology|lab\b|laboratory|radiology|x-?ray|mri|ct\s*scan|health\s*insurance|mediclaim|claim\s*form|tpa\b|policy|irdai|room\s*(?:rent|charges)|bill|receipt|invoice|aadhaar|uidai|pan\b|abha)\b/i;

const FAST_OFF_DOMAIN_RX =
  /\b(swiggy|zomato|ubereats|dominos|pizza|burger|biryani|restaurant|cafe|dine[-\s]*in|takeaway|fssai|electricity\s*bill|kwh|bescom|tata\s*power|broadband|recharge|boarding\s*pass|irctc|indigo|air\s*india|uber|ola|rapido|amazon\.in|flipkart|myntra|bookmyshow|curriculum\s*vitae|work\s*experience|linkedin\.com|github\.com|bank\s*statement|account\s*statement|ifsc|salary\s*slip|payslip|question\s*paper|semester|project\s*brief|deliverables|sprint)\b/i;

function isDefinitelyNonMedicalFast(text) {
  const clean = String(text ?? "").trim();
  if (!clean) return false;
  if (FAST_MEDICAL_HINT_RX.test(clean)) return false;
  if (FAST_OFF_DOMAIN_RX.test(clean)) return true;
  const usefulChars = (clean.match(/[\p{L}\p{N}]/gu) ?? []).length;
  return usefulChars >= 60;
}

export async function extractText(imagePath, options = {}) {
  const workDir = await fs.mkdtemp(path.join(options.tempRoot ?? os.tmpdir(), "claimsaathi-ocr-"));
  const wantsLineFallback =
    (options.enableLineFallback ?? process.env.OCR_ENABLE_LINE_FALLBACK !== "false") &&
    Boolean(getLineFallbackEngine(options));
  const internalIncludeBbox = Boolean(options.includeBbox) || wantsLineFallback;
  const engines = options.providers ?? getDefaultProviders();
  const runOptions = internalIncludeBbox === Boolean(options.includeBbox)
    ? options
    : { ...options, includeBbox: internalIncludeBbox };
  const protectedSet = options.circuitBreakerProviders ?? defaultProtectedProviders;

  try {
    const preparedPath = path.join(workDir, "prepared.png");
    await withProgress(options, "Preparing image", () => preprocessImage(imagePath, preparedPath));

    const retryEnabled = options.retryPreprocess ?? process.env.OCR_ENABLE_PREPROCESS_RETRY !== "false";
    const localEngines = engines.filter(([name]) => !protectedSet.has(name));
    const remoteEngines = engines.filter(([name]) => protectedSet.has(name));

    let activeImagePath = preparedPath;
    let result;

    if (options.fastScreen) {
      const fastProviders = localEngines.length ? [localEngines[0]] : engines.slice(0, 1);
      result = await runProviders(preparedPath, fastProviders, runOptions);
      return stripBboxIfHidden(result, Boolean(options.includeBbox));
    }

    if (options.domainPrecheck === "medical" && localEngines.length) {
      result = await runProviders(preparedPath, [localEngines[0]], runOptions);
      if (isDefinitelyNonMedicalFast(result.text)) {
        return {
          ...stripBboxIfHidden(result, Boolean(options.includeBbox)),
          earlyOffDomainRejected: true,
        };
      }
      if (!result.quality?.good && localEngines.length > 1) {
        const remainingLocal = await runProviders(preparedPath, localEngines.slice(1), runOptions);
        if (isResultBetter(remainingLocal, result)) {
          result = remainingLocal;
        }
        if (isDefinitelyNonMedicalFast(result.text)) {
          return {
            ...stripBboxIfHidden(result, Boolean(options.includeBbox)),
            earlyOffDomainRejected: true,
          };
        }
      }
      if (!result.quality?.good && retryEnabled) {
        const clahePath = path.join(workDir, "prepared-clahe.png");
        await withProgress(options, "Enhancing contrast (CLAHE)", () =>
          preprocessImage(imagePath, clahePath, { variant: "clahe" }),
        );
        const claheResult = await runProviders(clahePath, localEngines, runOptions);
        if (isResultBetter(claheResult, result)) {
          result = claheResult;
          activeImagePath = clahePath;
        }
        if (isDefinitelyNonMedicalFast(result.text)) {
          return {
            ...stripBboxIfHidden(result, Boolean(options.includeBbox)),
            earlyOffDomainRejected: true,
          };
        }
      }
      if (!result.quality?.good && remoteEngines.length) {
        const priorAttempts = result.quality?.attempts ?? [];
        const remoteResult = await runProviders(activeImagePath, remoteEngines, runOptions);
        if (isResultBetter(remoteResult, result)) {
          result = remoteResult;
        }
        result.quality = {
          ...result.quality,
          attempts: [...priorAttempts, ...(remoteResult.quality?.attempts ?? [])],
        };
      }
    } else if (retryEnabled && localEngines.length && remoteEngines.length) {
      result = await runProviders(preparedPath, localEngines, runOptions);
      if (!result.quality?.good) {
        const clahePath = path.join(workDir, "prepared-clahe.png");
        await withProgress(options, "Enhancing contrast (CLAHE)", () =>
          preprocessImage(imagePath, clahePath, { variant: "clahe" }),
        );
        const claheResult = await runProviders(clahePath, localEngines, runOptions);
        if (isResultBetter(claheResult, result)) {
          result = claheResult;
          activeImagePath = clahePath;
        }
      }
      if (!result.quality?.good) {
        const priorAttempts = result.quality?.attempts ?? [];
        const remoteResult = await runProviders(activeImagePath, remoteEngines, runOptions);
        if (isResultBetter(remoteResult, result)) {
          result = remoteResult;
        }
        result.quality = {
          ...result.quality,
          attempts: [...priorAttempts, ...(remoteResult.quality?.attempts ?? [])],
        };
      }
    } else {
      result = await runProviders(preparedPath, engines, runOptions);
      if (!result.quality?.good && retryEnabled) {
        const clahePath = path.join(workDir, "prepared-clahe.png");
        await withProgress(options, "Enhancing contrast (CLAHE)", () =>
          preprocessImage(imagePath, clahePath, { variant: "clahe" }),
        );
        const claheResult = await runProviders(clahePath, engines, runOptions);
        if (isResultBetter(claheResult, result)) {
          result = claheResult;
          activeImagePath = clahePath;
        }
      }
    }

    if (wantsLineFallback) {
      result = await refineLowConfidenceLines(activeImagePath, result, workDir, options);
    }

    if (result.needsReview) {
      result = await escalateReviewToGoogleVision(activeImagePath, result, engines, options, runOptions);
    }

    const cleaned = stripBboxIfHidden(result, Boolean(options.includeBbox));
    const sigConfig = getSignatureConfig(options);
    const meta = await sharp(activeImagePath).metadata().catch(() => ({}));
    const imageWidth = meta.width ?? null;
    const imageHeight = meta.height ?? null;
    const isPdfPage = Boolean(options._withinPdf);
    const pageNum = options.page ?? 1;
    const withDimensions =
      options.includeBbox || sigConfig.requested
        ? {
            ...cleaned,
            ...(isPdfPage ? { pageWidth: imageWidth, pageHeight: imageHeight } : { imageWidth, imageHeight }),
          }
        : cleaned;

    if (!sigConfig.requested) {
      return withDimensions;
    }

    if (!sigConfig.enabled) {
      const reviewReasons = [...new Set([...(cleaned.reviewReasons ?? []), "signature_detector_unavailable"])];
      return {
        ...withDimensions,
        needsReview: true,
        reviewReasons,
        signalsRan: {
          signatures: false,
          signaturePagesSkipped: [],
          signatureModel: null,
          signatureMinConfidence: sigConfig.minConfidence,
        },
      };
    }

    if (pageNum > sigConfig.maxPages) {
      return {
        ...withDimensions,
        signalsRan: {
          signatures: false,
          signaturePagesSkipped: [pageNum],
          signatureModel: null,
          signatureMinConfidence: sigConfig.minConfidence,
        },
      };
    }

    try {
      // Feed an in-memory RGB PNG matching activeImagePath's exact dimensions/padding so faint/blue ink isn't washed out by grayscale+normalize.
      const sigInput = await preprocessImageToBuffer(imagePath, { color: true }).catch(() => activeImagePath);
      const det = await runPageSignatureDetection(
        sigInput,
        sigConfig,
        options,
        {
          width: imageWidth,
          height: imageHeight,
        },
        cleaned.lines ?? [],
      );
      const pageSignatures = det.signatures.map((s) => (isPdfPage ? s : { page: 1, ...s }));
      return {
        ...withDimensions,
        signatures: pageSignatures,
        signalsRan: {
          signatures: true,
          signaturePagesSkipped: [],
          signatureModel: det.signatureModel,
          signatureMinConfidence: sigConfig.minConfidence,
        },
      };
    } catch {
      const reviewReasons = [...new Set([...(cleaned.reviewReasons ?? []), "signature_detector_unavailable"])];
      return {
        ...withDimensions,
        needsReview: true,
        reviewReasons,
        signalsRan: {
          signatures: false,
          signaturePagesSkipped: [],
          signatureModel: null,
          signatureMinConfidence: sigConfig.minConfidence,
        },
      };
    }
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

export async function extractDocument(filePath, options = {}) {
  if (path.extname(filePath).toLowerCase() !== ".pdf") return extractText(filePath, options);
  const workDir = await fs.mkdtemp(path.join(options.tempRoot ?? os.tmpdir(), "claimsaathi-ocr-pdf-"));
  const sigConfig = getSignatureConfig(options);
  const signatureRasterizer =
    sigConfig.requested && sigConfig.enabled ? createPdfRasterizer(filePath, sigConfig.pdfDpiScale) : null;

  try {
    const checkPageOneFirst =
      options.domainPrecheck === "medical" && options.startPage == null && options.endPage == null;

    const preparedPages = await withProgress(options, "Preparing PDF pages", () =>
      preparePdfPages(
        filePath,
        path.join(workDir, "pages"),
        checkPageOneFirst ? { ...options, startPage: 1, endPage: 1 } : options,
      ),
    );
    if (!preparedPages.length) throw new Error("The PDF contains no pages");

    const totalPdfPages = preparedPages.totalPages ?? preparedPages.length;
    const rawPages = [];
    const signaturePagesSkipped = [];
    let signatureModel = null;
    let signatureAttempted = 0;
    let signatureFailures = 0;

    const processPreparedEntry = async (entry, pageCountForProgress) => {
      const pageOptions = { ...options, page: entry.page, pageCount: pageCountForProgress, _withinPdf: true };
      let pageResult;

      if (entry.kind === "native") {
        const normalized = normalizeOCRResult(entry.result, "pdf-text", { includeBbox: options.includeBbox });
        const quality = evaluateOCRQuality(normalized, options.qualityOptions);
        const review = evaluateReviewNeeds(normalized, quality, options.reviewOptions);
        pageResult = {
          ...normalized,
          pageWidth: entry.result.pageWidth ?? null,
          pageHeight: entry.result.pageHeight ?? null,
          quality: { ...quality, attempts: [{ source: "pdf-text", ...quality }] },
          ...review,
        };
        if (checkPageOneFirst && entry.page === 1 && isDefinitelyNonMedicalFast(pageResult.text)) {
          return { pageResult, earlyOffDomain: true };
        }
      } else {
        pageResult = await extractText(entry.imagePath, {
          ...pageOptions,
          ...(checkPageOneFirst && entry.page === 1 ? { detectSignatures: false } : {}),
        });
        if (checkPageOneFirst && entry.page === 1 && (pageResult.earlyOffDomainRejected || isDefinitelyNonMedicalFast(pageResult.text))) {
          return { pageResult, earlyOffDomain: true };
        }
      }

      if (sigConfig.requested && !options.fastScreen) {
        if (entry.kind === "native") {

          if (!sigConfig.enabled) {
            signatureFailures++;
            pageResult.reviewReasons = [...new Set([...(pageResult.reviewReasons ?? []), "signature_detector_unavailable"])];
            pageResult.needsReview = true;
          } else if (entry.page > sigConfig.maxPages) {
            signaturePagesSkipped.push(entry.page);
          } else {
            signatureAttempted++;
            try {
              const rasterBuffer = await signatureRasterizer.getPageBuffer(entry.page);
              const rasterMeta = await sharp(rasterBuffer).metadata();
              const det = await runPageSignatureDetection(
                rasterBuffer,
                sigConfig,
                pageOptions,
                {
                  width: pageResult.pageWidth ?? rasterMeta.width,
                  height: pageResult.pageHeight ?? rasterMeta.height,
                },
                pageResult.lines ?? [],
              );
              pageResult.signatures = det.signatures;
              if (det.signatureModel) signatureModel = det.signatureModel;
            } catch {
              signatureFailures++;
              pageResult.reviewReasons = [...new Set([...(pageResult.reviewReasons ?? []), "signature_detector_unavailable"])];
              pageResult.needsReview = true;
            }
          }
        } else {
          // If Page 1 deferred signature detection for domain precheck, run signature ONNX now that relevance passed
          if (checkPageOneFirst && entry.page === 1) {
            pageResult = await extractText(entry.imagePath, pageOptions);
          }
          if (pageResult.signalsRan?.signaturePagesSkipped?.length) {
            signaturePagesSkipped.push(...pageResult.signalsRan.signaturePagesSkipped);
          } else if (!sigConfig.enabled || !pageResult.signalsRan?.signatures) {
            signatureFailures++;
          } else {
            signatureAttempted++;
            if (pageResult.signalsRan.signatureModel) signatureModel = pageResult.signalsRan.signatureModel;
          }
        }
      }

      return { pageResult, earlyOffDomain: false };
    };

    const firstOutcome = await processPreparedEntry(preparedPages[0], checkPageOneFirst ? totalPdfPages : preparedPages.length);
    rawPages.push({ page: preparedPages[0].page, ...firstOutcome.pageResult });
    options.onProgress?.({ status: "page-complete", stage: "PDF OCR", page: preparedPages[0].page, pageCount: checkPageOneFirst ? totalPdfPages : preparedPages.length });

    if (firstOutcome.earlyOffDomain) {
      return {
        text: firstOutcome.pageResult.text,
        lines: firstOutcome.pageResult.lines ?? [],
        confidence: firstOutcome.pageResult.confidence ?? null,
        source: firstOutcome.pageResult.source,
        pages: rawPages,
        pageCount: totalPdfPages,
        needsReview: false,
        reviewReasons: [],
        earlyOffDomainRejected: true,
        quality: firstOutcome.pageResult.quality,
      };
    }

    const remainingEntries = [...preparedPages.slice(1)];
    if (checkPageOneFirst && totalPdfPages > 1) {
      const restPrepared = await withProgress(options, "Preparing PDF pages", () =>
        preparePdfPages(filePath, path.join(workDir, "pages"), { ...options, startPage: 2, endPage: totalPdfPages }),
      );
      remainingEntries.push(...restPrepared);
    }

    for (const entry of remainingEntries) {
      const { pageResult } = await processPreparedEntry(entry, checkPageOneFirst ? totalPdfPages : preparedPages.length);
      rawPages.push({ page: entry.page, ...pageResult });
      options.onProgress?.({ status: "page-complete", stage: "PDF OCR", page: entry.page, pageCount: checkPageOneFirst ? totalPdfPages : preparedPages.length });
    }

    const shouldStripHeaders = options.stripRepeatedHeaders ?? process.env.OCR_STRIP_PDF_HEADERS !== "false";
    const pages = shouldStripHeaders ? stripRepeatedHeadersFooters(rawPages) : rawPages;

    const text = pages.map((page) => page.text).filter(Boolean).join("\n\n");
    const scores = pages.map((page) => page.confidence).filter((score) => score != null);
    const reviewReasonSet = new Set(pages.flatMap((page) => page.reviewReasons ?? []));
    const docBillCheck = checkBillArithmetic(text);
    if (docBillCheck.checked && !docBillCheck.matches) {
      reviewReasonSet.add("bill_total_mismatch");
    }
    const reviewReasons = [...reviewReasonSet];

    const documentResult = {
      text,
      lines: pages.flatMap((page) => page.lines.map((line) => ({ ...line, page: page.page }))),
      confidence: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
      source: pages.every((page) => page.source === pages[0].source) ? pages[0].source : "mixed",
      pages,
      pageCount: pages.length,
      needsReview: reviewReasons.length > 0,
      reviewReasons,
      quality: {
        good: pages.every((page) => page.quality?.good),
        reason: pages.every((page) => page.quality?.good)
          ? "All PDF pages passed quality checks"
          : "One or more PDF pages failed quality checks",
      },
    };

    if (sigConfig.requested) {
      const signaturesRanCleanly = sigConfig.enabled && signatureFailures === 0 && signatureAttempted > 0;
      documentResult.signalsRan = {
        signatures: signaturesRanCleanly,
        signaturePagesSkipped,
        signatureModel: signaturesRanCleanly ? signatureModel : null,
        signatureMinConfidence: sigConfig.minConfidence,
      };
      if (signaturesRanCleanly) {
        documentResult.signatures = pages.flatMap((page) =>
          (page.signatures ?? []).map((sig) => ({
            page: page.page,
            bbox: sig.bbox,
            confidence: sig.confidence,
          })),
        );
      } else if (!sigConfig.enabled || signatureFailures > 0) {
        if (!reviewReasonSet.has("signature_detector_unavailable")) {
          reviewReasonSet.add("signature_detector_unavailable");
          documentResult.reviewReasons = [...reviewReasonSet];
          documentResult.needsReview = true;
        }
      }
    }

    return documentResult;
  } finally {
    await signatureRasterizer?.destroy().catch(() => {});
    await fs.rm(workDir, { recursive: true, force: true });
  }
}

export async function runProviders(imagePath, engineList = getDefaultProviders(), options = {}) {
  const attempts = [];
  let lastResult;
  const includeBbox = Boolean(options.includeBbox);
  const breaker = options.circuitBreaker ?? defaultCircuitBreaker;
  const protectedSet = options.circuitBreakerProviders ?? defaultProtectedProviders;

  const providerOptions = {
    timeoutMs: options.paddleTimeoutMs ?? options.timeoutMs,
    pythonPath: options.pythonPath,
    workerScript: options.workerScript,
    lang: options.tesseractLang,
    includeBbox,
  };

  for (const [source, recognize] of engineList) {
    const usesBreaker = protectedSet.has(source);
    if (usesBreaker && !breaker.canAttempt(source)) {
      attempts.push({ source, good: false, reason: "Circuit open; cooling down after repeated failures" });
      continue;
    }

    try {
      const rawResult = await withProgress(options, `${source} OCR`, () => recognize(imagePath, providerOptions));
      if (usesBreaker) breaker.recordSuccess(source);

      const normalized = normalizeOCRResult(rawResult, source, { includeBbox });
      const lexiconEnabled = options.enableLexiconNormalization ?? process.env.OCR_ENABLE_LEXICON_NORMALIZATION !== "false";
      const result = lexiconEnabled ? applyDomainLexiconToResult(normalized) : normalized;
      const quality = evaluateOCRQuality(result, options.qualityOptions);
      const review = evaluateReviewNeeds(result, quality, options.reviewOptions);
      attempts.push({ source, ...quality });
      lastResult = { ...result, source, ...review, quality: { ...quality, attempts: [...attempts] } };
      if (quality.good) return lastResult;
    } catch (error) {
      if (usesBreaker) breaker.recordFailure(source);
      attempts.push({ source, good: false, reason: `Engine failed: ${error.message}` });
    }
  }

  if (lastResult) {
    lastResult.quality.attempts = attempts;
    return lastResult;
  }

  const empty = normalizeOCRResult({ text: "", lines: [], confidence: null }, "none", { includeBbox });
  const quality = { good: false, reason: "All OCR providers failed", attempts };
  return {
    ...empty,
    needsReview: true,
    reviewReasons: ["quality_check_failed"],
    quality,
  };
}

async function withProgress(options, stage, task) {
  if (!options.onProgress) return task();
  const context = { page: options.page, pageCount: options.pageCount };
  const startedAt = Date.now();
  const send = (status) =>
    options.onProgress({
      status,
      stage,
      ...context,
      elapsedMs: Date.now() - startedAt,
    });
  send("started");
  const timer = setInterval(() => send("running"), 300);
  try {
    const result = await task();
    send("completed");
    return result;
  } catch (error) {
    send("failed");
    throw error;
  } finally {
    clearInterval(timer);
  }
}
