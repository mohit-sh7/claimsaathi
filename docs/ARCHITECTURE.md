# ClaimSaathi Monorepo — Cross-Service Architecture

This document outlines how `frontend/`, `backend/`, and `ocr-service/` communicate inside the unified repository.

---

## 1. Request & Job Lifecycle

1. **Authentication (`frontend` -> `backend`):**
   - `AuthModal.tsx` calls `/api/auth/otp-request`, `/api/auth/otp-verify`, `/api/auth/firebase` (Firebase Google Sign-In & Passwordless Email Link verified via Google public X.509 certificates against `FIREBASE_PROJECT_ID`), `/api/auth/login`, `/api/auth/register`, or `/api/auth/reset-password`.
   - OTPs are cryptographically generated (`crypto.randomInt`), stored HMAC-SHA256 hashed in Redis (`claimsaathi:otp:<channel>:<target>`, 300s TTL, 5-attempt lockout) using `OTP_HMAC_SECRET`, gated by per-target cooldown/daily caps and Redis-backed IP rate limiting, and dispatched via Twilio/MSG91 or Resend/SMTP (with non-production `devOtp` fallback).
   - Access JWTs include `typ: "access"` and are runtime-validated with Zod; document preview tokens use `PREVIEW_TOKEN_SECRET` (`typ: "doc_preview"`, `aud: "claimsaathi-preview"`) so preview tokens cannot access `/api/claims/*`.
   - Backend startup (`validateRuntimeEnv`) and `ocr-service` (`requireInternalApiKey`) fail closed in `NODE_ENV=production` when secrets or `OCR_API_KEY` are missing or left on defaults.
2. **Encrypted Upload (`frontend` -> `backend` -> `Vault`):**
   - Client selects/crops file (`AuditPage.tsx` / `AuditModal.tsx`) -> `POST /api/claims/:claimId/documents`.
   - `backend/` encrypts file bytes (`AES-256-GCM` into the persistent `vault_data` volume / local vault or S3 `AES256`) and enqueues a BullMQ job (`ocr.queue.ts`), returning `202 Accepted` immediately.
3. **Async OCR & Fast Gatekeeper (`backend` worker -> `ocr-service`):**
   - `ocr.worker.ts` calls `POST http://ocr-service:3000/api/ocr?includeBbox=true&detectSignatures=true&domainPrecheck=medical` inside Docker Compose (or `http://127.0.0.1:3000` in bare-metal dev).
   - `ocr-service` short-circuits clearly non-medical uploads after Page-1 text extraction (`domainPrecheck=medical`), avoiding expensive multi-page rasterization and ONNX signature detection.
   - If `ocr-service` is temporarily down, `backend/` opens its circuit breaker and defers the BullMQ job (`DelayedError`) without losing queued user documents.
4. **Deterministic Audit & Visual Boxes (`backend` -> `frontend`):**
   - `backend/` stores normalized `0..1` overlay boxes in `DocumentCheck`, runs integer-paise IRDAI Annexure I rules (`rulesEngine.service.ts`; LLM-suggested fallback items tagged `listNumber: 0` / `"AI-suggested, verify"`), evaluates blocker-capped readiness tiers (`READY | FIX_FIRST | NOT_READY`) with separate `policyRiskAlerts` (`acceptanceScore.service.ts`), creates versioned `Alert` rows, recomputes `ClaimAudit`, and supports non-PII outcome logging (`POST /api/claims/:claimId/outcome`) + calibration (`backend/scripts/calibration.ts` when `>= 200` outcomes exist).
   - `POST /api/payout-estimate` (`payoutEstimate.service.ts`) shares the same deduction breakdown contract as `frontend/src/components/PayoutCalculator.tsx`.
   - `ScanSessionContext.tsx` keeps polling across frontend route changes and page refreshes and synchronizes live checklist results (`InteractiveAuditWidget.tsx`), history logs (`GET /api/claims/history`), and unread notifications (`Navbar.tsx`).

---

## 2. Containerized Runtime Topology (`docker-compose.yml`)

Running `docker compose up --build -d` (or `npm run docker:up`) starts all 5 containers on a shared Docker bridge network:

1. **`frontend` ([`frontend/Dockerfile`](../frontend/Dockerfile) + [`frontend/nginx.conf`](../frontend/nginx.conf)):** Serves the built Vite React SPA on `http://localhost:5173` and reverse-proxies `/api/` and `/health` (`32m` max body size, `180s` timeout) to `http://backend:4000`.
2. **`backend` ([`backend/Dockerfile`](../backend/Dockerfile)):** Runs `prisma migrate deploy` + Express API + BullMQ OCR worker on port `4000`, persisting encrypted files in `vault_data:/app/vault` and loading optional provider secrets from `backend/.env`.
3. **`ocr-service` ([`ocr-service/Dockerfile`](../ocr-service/Dockerfile)):** Internal-only container (`3000/tcp`, not exposed on host) with PaddleOCR, Tesseract fallback, PDF rasterization (`pdf-to-img`), and optional mounted ONNX signature weights (`paddle_models` + `./ocr-service/models/signature-detector`).
4. **`postgres` & `redis`:** PostgreSQL 16 (`pg_data`, host port `5433`) and Redis 7 (`redis_data`, host port `6379`) with container healthchecks gating backend startup.

---

## 3. Cloudflare Workers Production Runtime (`cloudflare-backend/`)

In cloud deployment, the Express API/BullMQ layer is shifted to **Cloudflare Workers** (`cloudflare-backend/`):

1. **Hono API + Hyperdrive (`src/index.ts`, `src/lib/db.ts`):** Handles all `/api/*` REST routes and `/health` on edge Workers, querying `claimsaathi-db` on Render via Cloudflare Hyperdrive (`HYPERDRIVE`) with `pg.Client` and caching disabled (`caching.disabled = true`).
2. **Workers KV (`src/lib/kvStore.ts`):** Replaces Redis for OTP storage (5-minute TTL, HMAC-SHA256 hashed with `OTP_HMAC_SECRET`, 5-attempt lockout), per-target OTP cooldowns/daily caps, and per-IP rate limiting.
3. **Cloudflare Queues (`src/queues/ocrConsumer.ts`):** Replaces BullMQ for async OCR orchestration against `claimsaathi-ocr-mohit`, retrying with backoff on transient OCR unavailability.
4. **Encrypted Document Vault (`src/lib/storage.ts`):** Encrypts uploaded documents with WebCrypto AES-256-GCM (`LOCAL_STORAGE_ENC_KEY`) and stores ciphertext payloads in PostgreSQL (`encrypted_objects` table), with optional R2 (`VAULT_R2`) support.

---

## 4. Internal Details Per Package

- **[`backend/docs/ARCHITECTURE.md`](./backend/docs/ARCHITECTURE.md)** — Prisma database tables, BullMQ concurrency/retry policies, PII redaction, and API routes.
- **[`ocr-service/docs/ARCHITECTURE.md`](./ocr-service/docs/ARCHITECTURE.md)** & **[`ocr-service/docs/SIGNATURE_INTEGRATION.md`](./ocr-service/docs/SIGNATURE_INTEGRATION.md)** — PaddleOCR worker isolation, hybrid PDF native-text extraction, and ONNX signature model contracts.
