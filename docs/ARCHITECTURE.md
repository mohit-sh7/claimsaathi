# ClaimSaathi Monorepo — Cross-Service Architecture

This document outlines how `frontend/`, `backend/`, and `ocr-service/` communicate inside the unified repository.

---

## 1. Request & Job Lifecycle

1. **Authentication (`frontend` -> `backend`):**
   - `AuthModal.tsx` calls `/api/auth/otp-request`, `/api/auth/otp-verify`, `/api/auth/login`, `/api/auth/register`, or `/api/auth/reset-password`.
   - OTPs are cryptographically generated (`crypto.randomInt`), stored HMAC-SHA256 hashed in Redis (`claimsaathi:otp:<channel>:<target>`, 300s TTL, 5-attempt lockout), and dispatched via Twilio/MSG91 or Resend/SMTP (with non-production `devOtp` fallback when provider keys are unset).
2. **Encrypted Upload (`frontend` -> `backend` -> `Vault`):**
   - Client selects/crops file (`AuditPage.tsx` / `AuditModal.tsx`) -> `POST /api/claims/:claimId/documents`.
   - `backend/` encrypts file bytes (`AES-256-GCM` locally or S3 `AES256`) and enqueues a BullMQ job (`ocr.queue.ts`), returning `202 Accepted` immediately.
3. **Async OCR & Fast Gatekeeper (`backend` worker -> `ocr-service`):**
   - `ocr.worker.ts` calls `POST http://127.0.0.1:3000/api/ocr?includeBbox=true&detectSignatures=true&domainPrecheck=medical`.
   - `ocr-service` short-circuits clearly non-medical uploads after Page-1 text extraction (`domainPrecheck=medical`), avoiding expensive multi-page rasterization and ONNX signature detection.
   - If `ocr-service` is temporarily down, `backend/` opens its circuit breaker and defers the BullMQ job (`DelayedError`) without losing queued user documents.
4. **Deterministic Audit & Visual Boxes (`backend` -> `frontend`):**
   - `backend/` stores normalized `0..1` overlay boxes in `DocumentCheck`, runs integer-paise IRDAI Annexure I rules (`rulesEngine.service.ts`), computes acceptance probability capped at `99%` (`acceptanceScore.service.ts`), creates versioned `Alert` rows, and recomputes `ClaimAudit`.
   - `ScanSessionContext.tsx` keeps polling across frontend route changes and page refreshes and synchronizes live checklist results (`InteractiveAuditWidget.tsx`), history logs (`GET /api/claims/history`), and unread notifications (`Navbar.tsx`).

---

## 2. Internal Details Per Package

- **[`backend/docs/ARCHITECTURE.md`](./backend/docs/ARCHITECTURE.md)** — Prisma database tables, BullMQ concurrency/retry policies, PII redaction, and API routes.
- **[`ocr-service/docs/ARCHITECTURE.md`](./ocr-service/docs/ARCHITECTURE.md)** & **[`ocr-service/docs/SIGNATURE_INTEGRATION.md`](./ocr-service/docs/SIGNATURE_INTEGRATION.md)** — PaddleOCR worker isolation, hybrid PDF native-text extraction, and ONNX signature model contracts.
