# ClaimSaathi Backend — Architecture & Technical Reference

This document summarizes the internal design, data model, background job guarantees, and privacy boundaries implemented in `claimsaathi-backend`.

---

## 1. Data Model (`prisma/schema.prisma`)

- **`User`**: Stores account identity (`email`, normalized E.164 `phone`, `passwordHash`, `role`: `PATIENT` | `ADMIN`). Both password auth and passwordless Phone/Email OTP resolve to the same `User` table.
- **`Policy`**: User policy parameters in **integer paise** (`sumInsuredPaise`, `roomRentCapPaise`, `deductiblePaise`) plus `copayPct`, `inceptionDate`, `subLimitsJson`, and `waitingPeriodsJson`.
- **`InsurerChecklist`**: Versioned per-`(insurerCode, claimType)` JSON rule definitions specifying mandatory doc types, keyword requirements, signature confidence thresholds (`foundMinConfidence`), and `expectedRegion` coordinates.
- **`IrdaiNonPayable`**: Catalog of IRDAI Annexure I (Lists I–IV) non-payable items with keyword arrays and optional regex patterns.
- **`Claim` & `ClaimDocument`**: Tracks claim status (`DRAFT`, `OCR_PROCESSING`, `ACTION_REQUIRED`, `READY_TO_SUBMIT`), encrypted storage object key (`s3ObjectKey`), document version, OCR status (`PENDING`, `PROCESSING`, `COMPLETED`, `REUPLOAD_REQUIRED`, `FAILED`), `ocrSignals`, `extractedJson`, and `userConfirmed`.
- **`DocumentCheck`**: Persists normalized `0..1` visual overlay boxes (`{ page, x, y, w, h }`, `expectedRegion`) for `signature`, `signature_placeholder`, `non_medical_document`, IRDAI non-payables, bill total mismatch, `missing_claim_details`, and low-confidence lines.
- **`ClaimAudit`**: Deterministic audit snapshot storing integer-paise financial breakdown (`totalBilledPaise`, `nonPayableDeductionPaise`, `roomRentDeductionPaise`, `copayDeductionPaise`, `estimatedPayablePaise`), missing checklist items, and legibility alerts.
- **`Alert`**: Deduplicated per `(claimDocumentId, documentVersion, alertKey)` notifications supporting server-persisted read state (`readAt`).

---

## 2. Async Worker & Microservice Resilience (`src/queues/ocr.worker.ts`)

1. **Sequential Container Protection:** `OCR_QUEUE_CONCURRENCY=1` ensures a single `claimsaathi-ocr` instance is not overwhelmed by concurrent heavy PaddleOCR/ONNX jobs.
2. **Error Classification (`src/services/ocr.client.ts`):**
   - `400` / `413` / `422` errors mark the document `REUPLOAD_REQUIRED` immediately with zero retry.
   - `502` / `503` / `504` / connection failures trip the in-memory circuit breaker (`OCR_CIRCUIT_THRESHOLD`) and call `job.moveToDelayed(...)` (`DelayedError`), keeping the document `PENDING` while `claimsaathi-ocr` restarts or upgrades up to `OCR_MAX_UNAVAILABLE_DEFERS`.
   - Other transient errors retry with exponential backoff.
3. **Fast Domain Precheck:** Requests pass `domainPrecheck=medical` to `claimsaathi-ocr` so clearly non-medical uploads skip full multi-page rasterization, secondary vision retries, and ONNX signature inference before being rejected as `NON_MEDICAL_OR_IRRELEVANT_DOCUMENT`.

---

## 3. Privacy & Zero-PII Design

- **Encrypted At Rest:** Uploaded documents are encrypted with `AES-256-GCM` locally (or `AES256` SSE in S3/MinIO) and previewed only with short-lived JWT-signed URLs (`Cache-Control: no-store`).
- **Logging (`src/config/logger.ts`):** Pino redaction rules scrub `text`, `ocrText`, `patientName`, `aadhaar`, `pan`, `phone`, `email`, `password`, and `authorization` headers. Structured OCR events emit IDs, timings, status codes, and box counts only.
- **Pre-LLM Masking (`src/services/piiMasker.service.ts`):** Before optional Gemini requests, `maskPii()` swaps Aadhaar, PAN, phones, emails, patient names, and policy/UHID numbers for reversible `[TOKEN_N]` placeholders wrapped inside `<UNTRUSTED_OCR_DATA>` tags.
- **Anonymized History Logs (`src/services/history.service.ts`):** `GET /api/claims/history` returns operational claim/document/alert timeline events without user profile details, diagnoses, or raw patient filenames.
