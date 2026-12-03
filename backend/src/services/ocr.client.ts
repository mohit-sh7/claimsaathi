import { z } from "zod";
import { env } from "../config/env";

export interface OcrBbox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrLine {
  text: string;
  confidence: number | null;
  bbox?: OcrBbox | null;
  page?: number;
}

export interface OcrSignatureDetection {
  page?: number;
  bbox: OcrBbox;
  confidence: number | null;
}

export interface OcrSignalsRan {
  signatures?: boolean;
  signaturePagesSkipped?: number[];
  signatureModel?: string | null;
  signatureMinConfidence?: number | null;
}

export interface OcrPageResult {
  page: number;
  text: string;
  lines: OcrLine[];
  confidence: number | null;
  source: string;
  needsReview: boolean;
  reviewReasons: string[];
  pageWidth?: number | null;
  pageHeight?: number | null;
  signatures?: OcrSignatureDetection[];
}

export interface OcrResponse {
  text: string;
  lines: OcrLine[];
  confidence: number | null;
  source: string;
  needsReview: boolean;
  reviewReasons: string[];
  pages?: OcrPageResult[];
  pageCount?: number;
  imageWidth?: number | null;
  imageHeight?: number | null;
  pageWidth?: number | null;
  pageHeight?: number | null;
  signatures?: OcrSignatureDetection[];
  signalsRan?: OcrSignalsRan;
}

export class OcrClientError extends Error {
  status: number;
  retryable: boolean;
  serviceUnavailable: boolean;
  constructor(message: string, status: number, retryable: boolean, serviceUnavailable = false) {
    super(message);
    this.name = "OcrClientError";
    this.status = status;
    this.retryable = retryable;
    this.serviceUnavailable = serviceUnavailable;
  }
}

const bboxSchema = z.object({
  x0: z.number(),
  y0: z.number(),
  x1: z.number(),
  y1: z.number(),
});

const lineSchema = z.object({
  text: z.string(),
  confidence: z.number().nullable().optional().default(1),
  bbox: bboxSchema.nullable().optional(),
  page: z.number().int().positive().optional(),
});

const signatureSchema = z.object({
  page: z.number().int().positive().optional(),
  bbox: bboxSchema,
  confidence: z.number().min(0).max(1).nullable().default(null),
});

const signalsRanSchema = z
  .object({
    signatures: z.boolean().optional(),
    signaturePagesSkipped: z.array(z.number().int().positive()).optional(),
    signatureModel: z.string().nullable().optional(),
    signatureMinConfidence: z.number().nullable().optional(),
  })
  .passthrough();

const pageSchema = z.object({
  page: z.number().int().positive(),
  text: z.string().default(""),
  lines: z.array(lineSchema).default([]),
  confidence: z.number().nullable().default(null),
  source: z.string().default("unknown"),
  needsReview: z.boolean().default(false),
  reviewReasons: z.array(z.string()).default([]),
  pageWidth: z.number().positive().nullable().optional(),
  pageHeight: z.number().positive().nullable().optional(),
  signatures: z.array(signatureSchema).optional(),
});

const ocrResponseSchema = z
  .object({
    text: z.string().default(""),
    lines: z.array(lineSchema).default([]),
    confidence: z.number().nullable().default(null),
    source: z.string().default("unknown"),
    needsReview: z.boolean().default(false),
    reviewReasons: z.array(z.string()).default([]),
    pages: z.array(pageSchema).optional(),
    pageCount: z.number().int().positive().optional(),
    imageWidth: z.number().positive().nullable().optional(),
    imageHeight: z.number().positive().nullable().optional(),
    pageWidth: z.number().positive().nullable().optional(),
    pageHeight: z.number().positive().nullable().optional(),
    signatures: z.array(signatureSchema).optional(),
    signalsRan: signalsRanSchema.optional(),
  })
  .passthrough();

function sanitizeNullBytes(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(/\u0000/g, "");
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNullBytes(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeNullBytes(v);
    }
    return out;
  }
  return value;
}

/**
 * W1: Parse both legacy OCR responses (without signature fields)
 * and new OCR responses (with signatures[], signalsRan, pageWidth/pageHeight, and nullable confidences).
 * Missing/nullable new fields must never throw.
 */
export function parseOcrResponse(rawPayload: unknown): OcrResponse {
  try {
    return ocrResponseSchema.parse(sanitizeNullBytes(rawPayload));
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Invalid OCR response payload";
    throw new OcrClientError(`Malformed OCR response: ${detail}`, 502, true, false);
  }
}

// Microservice circuit breaker so restarting or updating claimsaathi-ocr never crashes or floods Main Backend.
let consecutiveUnavailable = 0;
let circuitOpenUntil = 0;

export function getOcrCircuitStatus(now = Date.now()) {
  const isOpen = circuitOpenUntil > now;
  return {
    open: isOpen,
    consecutiveFailures: consecutiveUnavailable,
    retryAfterMs: isOpen ? circuitOpenUntil - now : 0,
  };
}

export function resetOcrCircuit() {
  consecutiveUnavailable = 0;
  circuitOpenUntil = 0;
}

function recordOcrAvailable() {
  consecutiveUnavailable = 0;
  circuitOpenUntil = 0;
}

function recordOcrUnavailable(now = Date.now()) {
  consecutiveUnavailable += 1;
  if (consecutiveUnavailable >= env.OCR_CIRCUIT_THRESHOLD) {
    circuitOpenUntil = now + env.OCR_CIRCUIT_COOLDOWN_MS;
  }
}

export interface CallOcrOptions {
  includeBbox?: boolean;
  detectSignatures?: boolean;
  domainPrecheck?: "medical";
  fastScreen?: boolean;
  maxPages?: number;
  timeoutMs?: number;
  baseUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  bypassCircuitBreaker?: boolean;
}

export async function callClaimSaathiOCR(
  fileBuffer: Buffer,
  filename: string,
  mimeType: string,
  options: CallOcrOptions = {}
): Promise<OcrResponse> {
  const baseUrl = (options.baseUrl ?? env.OCR_SERVICE_URL).replace(/\/+$/, "");
  const includeBbox = options.includeBbox ?? true;
  const detectSignatures = options.detectSignatures ?? env.SIGNATURE_CHECK_ENABLED;
  const timeoutMs = options.timeoutMs ?? env.OCR_REQUEST_TIMEOUT_MS;
  const apiKey = options.apiKey ?? env.OCR_API_KEY;
  const fetchFn = options.fetchImpl ?? fetch;

  if (!options.bypassCircuitBreaker && !options.fetchImpl) {
    const circuit = getOcrCircuitStatus();
    if (circuit.open) {
      throw new OcrClientError(
        `OCR service is temporarily unavailable (retrying in ${Math.ceil(circuit.retryAfterMs / 1000)}s)`,
        503,
        true,
        true
      );
    }
  }

  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(fileBuffer)], { type: mimeType }), filename);

  const headers: Record<string, string> = {};
  if (apiKey) {
    headers["x-api-key"] = apiKey;
  }

  const query = new URLSearchParams({
    includeBbox: String(includeBbox),
    detectSignatures: String(detectSignatures),
    ...(options.domainPrecheck ? { domainPrecheck: options.domainPrecheck } : {}),
    ...(options.fastScreen ? { fastScreen: "true" } : {}),
    ...(options.maxPages ? { maxPages: String(options.maxPages) } : {}),
  });

  let res: Response;
  try {
    res = await fetchFn(`${baseUrl}/api/ocr?${query.toString()}`, {
      method: "POST",
      body: form,
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (!options.fetchImpl) recordOcrUnavailable();
    // Network / connection refused / timeout -> retryable without crashing Main Backend
    const message = err instanceof Error ? err.message : "OCR request failed or timed out";
    throw new OcrClientError(message, 503, true, true);
  }

  const payload = await res.json().catch(() => ({ error: `HTTP ${res.status}` })) as {
    error?: string;
  };

  if (!res.ok) {
    const serviceUnavailable = res.status === 502 || res.status === 503 || res.status === 504;
    if (serviceUnavailable && !options.fetchImpl) recordOcrUnavailable();
    const retryable = res.status >= 500;
    throw new OcrClientError(
      payload?.error ?? `OCR failed with HTTP ${res.status}`,
      res.status,
      retryable,
      serviceUnavailable
    );
  }

  if (!options.fetchImpl) recordOcrAvailable();
  return parseOcrResponse(payload);
}
