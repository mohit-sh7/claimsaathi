import pino from "pino";

/**
 * Zero-PII logger: never log raw OCR text, extracted patient records,
 * phone numbers, emails, Aadhaar/PAN, or file contents.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"),
  redact: {
    paths: [
      "text",
      "ocrText",
      "extractedText",
      "patientName",
      "aadhaar",
      "pan",
      "phone",
      "email",
      "password",
      "passwordHash",
      "authorization",
      "headers.authorization",
      "headers['x-api-key']",
      "*.text",
      "*.ocrText",
    ],
    censor: "[REDACTED]",
  },
});

export interface SafeOcrAuditLog {
  claim_id: string;
  doc_id: string;
  http_status?: number;
  status?: string;
  source?: string;
  elapsed_ms: number;
  signature_detector_ran?: boolean;
  signature_count?: number;
  skipped_pages?: number;
  code?: string;
}

export function logOcrEvent(event: string, payload: SafeOcrAuditLog): void {
  logger.info({ event, ...payload }, event);
}
