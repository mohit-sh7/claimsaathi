import { Env } from "../types";

export interface OcrBoxLine {
  page: number;
  lineIndex: number;
  text: string;
  confidence: number | null;
  bbox: { x0: number; y0: number; x1: number; y1: number } | null;
}

export interface NormalizedOcrResponse {
  text: string;
  source: string;
  confidence: number | null;
  pageCount: number;
  needsReview: boolean;
  reviewReasons: string[];
  pages: Array<{
    page: number;
    text: string;
    confidence: number | null;
    pageWidth: number | null;
    pageHeight: number | null;
    lines: OcrBoxLine[];
    signatures: Array<{
      page: number;
      confidence: number;
      bbox: { x0: number; y0: number; x1: number; y1: number };
    }>;
  }>;
  signalsRan?: {
    signatures?: boolean;
    signaturePagesSkipped?: number[];
    signatureModel?: string | null;
    signatureMinConfidence?: number | null;
  };
}

export class OcrServiceError extends Error {
  status: number;
  retryable: boolean;

  constructor(status: number, message: string, retryable = true) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

function stripNul(val: string): string {
  return val.replace(/\u0000/g, "");
}

function cleanBbox(raw: unknown): { x0: number; y0: number; x1: number; y1: number } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const nums = [r.x0, r.y0, r.x1, r.y1].map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return { x0: nums[0], y0: nums[1], x1: nums[2], y1: nums[3] };
}

export async function callClaimSaathiOcrService(
  env: Env,
  fileBytes: Uint8Array,
  filename: string,
  mimeType: string,
  options: { includeBbox?: boolean; detectSignatures?: boolean; domainPrecheck?: string } = {}
): Promise<NormalizedOcrResponse> {
  const baseUrl = env.OCR_SERVICE_URL.trim().replace(/\/+$/, "");
  const query = new URLSearchParams();
  query.set("includeBbox", String(options.includeBbox ?? true));
  query.set("detectSignatures", String(options.detectSignatures ?? true));
  if (options.domainPrecheck) query.set("domainPrecheck", options.domainPrecheck);

  const form = new FormData();
  const copy = new Uint8Array(fileBytes.length);
  copy.set(fileBytes);
  form.append("file", new Blob([copy.buffer as ArrayBuffer], { type: mimeType }), filename);

  const timeoutMs = Number(env.OCR_REQUEST_TIMEOUT_MS || "180000");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/ocr?${query.toString()}`, {
      method: "POST",
      headers: {
        ...(env.OCR_API_KEY ? { "x-api-key": env.OCR_API_KEY } : {}),
      },
      body: form,
      signal: controller.signal,
    });
  } catch (err) {
    throw new OcrServiceError(
      503,
      `OCR microservice unreachable: ${err instanceof Error ? err.message : String(err)}`,
      true
    );
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    const retryable = res.status >= 500 || res.status === 429;
    throw new OcrServiceError(res.status, `OCR HTTP ${res.status}: ${bodyText.slice(0, 180)}`, retryable);
  }

  const raw = (await res.json()) as Record<string, unknown>;
  const rawPages = Array.isArray(raw.pages) ? (raw.pages as Array<Record<string, unknown>>) : [];

  const pages =
    rawPages.length > 0
      ? rawPages.map((p, idx) => {
          const pageNo = Number(p.page ?? idx + 1);
          const rawLines = Array.isArray(p.lines) ? (p.lines as Array<Record<string, unknown>>) : [];
          const rawSigs = Array.isArray(p.signatures) ? (p.signatures as Array<Record<string, unknown>>) : [];
          return {
            page: pageNo,
            text: stripNul(String(p.text ?? "")),
            confidence: p.confidence === null || p.confidence === undefined ? null : Number(p.confidence),
            pageWidth: p.pageWidth === null || p.pageWidth === undefined ? null : Number(p.pageWidth),
            pageHeight: p.pageHeight === null || p.pageHeight === undefined ? null : Number(p.pageHeight),
            lines: rawLines.map((l, li) => ({
              page: pageNo,
              lineIndex: Number(l.lineIndex ?? li),
              text: stripNul(String(l.text ?? "")),
              confidence: l.confidence === null || l.confidence === undefined ? null : Number(l.confidence),
              bbox: cleanBbox(l.bbox),
            })),
            signatures: rawSigs
              .map((s) => {
                const bbox = cleanBbox(s.bbox);
                if (!bbox) return null;
                return { page: pageNo, confidence: Number(s.confidence ?? 0), bbox };
              })
              .filter((x): x is NonNullable<typeof x> => Boolean(x)),
          };
        })
      : [
          {
            page: 1,
            text: stripNul(String(raw.text ?? "")),
            confidence: raw.confidence === null || raw.confidence === undefined ? null : Number(raw.confidence),
            pageWidth: raw.imageWidth === null || raw.imageWidth === undefined ? null : Number(raw.imageWidth),
            pageHeight: raw.imageHeight === null || raw.imageHeight === undefined ? null : Number(raw.imageHeight),
            lines: (Array.isArray(raw.lines) ? (raw.lines as Array<Record<string, unknown>>) : []).map((l, li) => ({
              page: 1,
              lineIndex: Number(l.lineIndex ?? li),
              text: stripNul(String(l.text ?? "")),
              confidence: l.confidence === null || l.confidence === undefined ? null : Number(l.confidence),
              bbox: cleanBbox(l.bbox),
            })),
            signatures: (Array.isArray(raw.signatures) ? (raw.signatures as Array<Record<string, unknown>>) : [])
              .map((s) => {
                const bbox = cleanBbox(s.bbox);
                if (!bbox) return null;
                return { page: Number(s.page ?? 1), confidence: Number(s.confidence ?? 0), bbox };
              })
              .filter((x): x is NonNullable<typeof x> => Boolean(x)),
          },
        ];

  return {
    text: stripNul(String(raw.text ?? pages.map((p) => p.text).join("\n"))),
    source: String(raw.source ?? "unknown"),
    confidence: raw.confidence === null || raw.confidence === undefined ? null : Number(raw.confidence),
    pageCount: Number(raw.pageCount ?? pages.length ?? 1),
    needsReview: Boolean(raw.needsReview),
    reviewReasons: Array.isArray(raw.reviewReasons) ? raw.reviewReasons.map(String) : [],
    pages,
    signalsRan: (raw.signalsRan as NormalizedOcrResponse["signalsRan"]) ?? undefined,
  };
}
