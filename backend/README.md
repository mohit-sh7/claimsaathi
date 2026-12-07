<div align="center">

# ClaimSaathi Backend

**Pre-Submission Indian Health Insurance Claim Verification, Audit & IRDAI Compliance Engine**

[![Node.js](https://img.shields.io/badge/Node.js-22+-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Express](https://img.shields.io/badge/Express-4.21-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![Prisma](https://img.shields.io/badge/Prisma-6.2-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Redis + BullMQ](https://img.shields.io/badge/BullMQ-Redis_7-DC382D?logo=redis&logoColor=white)](https://docs.bullmq.io/)

</div>

---

**ClaimSaathi Backend** powers pre-submission verification for Indian reimbursement and cashless health insurance claims. It orchestrates encrypted medical document uploads, asynchronous OCR inspection (`claimsaathi-ocr`), visual mistake & signature highlight boxes (`0..1` normalized coordinates), deterministic IRDAI Annexure I non-payable & room-rent rules, blocker-capped document readiness tiers (`READY`, `FIX_FIRST`, `NOT_READY`) with separate policy risk alerts, non-PII claim outcome logging, insurer-ordered PDF packet generation, and privacy-preserving scan history logs.

> For a deep dive into database design, worker resilience, and privacy boundaries, see [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).

---

## Table of Contents

- [Core Capabilities](#core-capabilities)
- [System Architecture](#system-architecture)
- [5-Stage Claim Processing Pipeline](#5-stage-claim-processing-pipeline)
- [Quick Start (Local Development)](#quick-start-local-development)
- [Environment Configuration](#environment-configuration)
- [Docker Compose (Full Stack)](#docker-compose-full-stack)
- [API Reference](#api-reference)
- [Project Structure](#project-structure)
- [Testing & Verification](#testing--verification)

---

## Core Capabilities

| Area | Highlights |
| :--- | :--- |
| **Real Multi-Channel Auth** | JWT authentication (`PATIENT` / `ADMIN`, Zod-validated `typ: "access"`), Firebase Auth (`POST /api/auth/firebase` for Google Sign-In & Passwordless Email Link verified via Google certs), Email & Password signup/login (`bcrypt`), Indian phone normalization (`+91XXXXXXXXXX`), Phone OTP (Twilio / MSG91 + non-prod `devOtp`), Email OTP (Resend API / Nodemailer SMTP), per-target OTP quotas, Redis IP rate limits, and OTP-verified Password Reset (`claimsaathi:otp:*` HMAC-SHA256 hashed in Redis via `OTP_HMAC_SECRET`). |
| **Encrypted Document Storage** | Local `AES-256-GCM` encrypted-at-rest storage for development and S3 / MinIO `AES256` SSE for production, served exclusively via short-lived ownership-verified preview URLs (`Cache-Control: no-store`). |
| **Fast Domain Gatekeeper** | Multi-layer relevance check filters out unrelated uploads (food receipts, utility bills, travel tickets, resumes, bank statements, general PDFs) via fast deterministic rules, early OCR pre-screen flags (`domainPrecheck=medical`), and PII-masked Gemini verification with a circuit-breaker cooldown. |
| **Visual Mistake & Signature Boxes** | Returns normalized `0..1` coordinate overlays + color-coded severity (`#22C55E` / `#F59E0B` / `#EF4444`) for missing signatures (`expectedRegion`), signature placeholders, IRDAI non-payable rows, bill total mismatches, and low-confidence lines. |
| **Deterministic IRDAI Engine** | Exact integer **paise** arithmetic (never floats inside financial rules) computing IRDAI Annexure I Lists I–IV deductions, proportionate room-rent deductions, waiting period checks, sub-limits, co-pay percentages, and deductibles. |
| **Readiness Tiers & Policy Risk Alerts** | Deterministic blocker vs warning claim readiness evaluation (`READY`, `FIX_FIRST`, `NOT_READY`) with actionable fix guidance and separate waiting-period/sub-limit policy risk alerts (`policyRiskAlerts`), plus non-PII outcome tracking (`ClaimOutcome`). |
| **Resilient Async OCR Worker** | BullMQ (`Redis`) worker with `concurrency=1` per OCR container, exponential retry backoff, and an automatic circuit breaker + delayed deferral queue when `claimsaathi-ocr` restarts. |
| **Zero-PII Logs & Alert History** | Structured Pino logger redacts Aadhaar, PAN, phone, email, OCR text, and patient names; `GET /api/claims/history` returns operational scan/audit event logs stripped of personal user info; alerts support per-item and bulk read-state tracking (`readAt`). |

---

## System Architecture

```mermaid
flowchart LR
    Client["React Client<br/>(Port 5173)"] -->|"HTTPS / REST + JWT"| API["ClaimSaathi Express API<br/>(Port 4000)"]
    API -->|"User, Policy, Claim, Check, Audit, Alert"| PG[("PostgreSQL 16<br/>Prisma ORM")]
    API -->|"OTP Hashes + Enqueue OCR Job"| Redis[("Redis 7<br/>BullMQ")]
    API -->|"AES-256 Encrypted Bytes"| Store[("S3 / MinIO<br/>or Local Vault")]
    Redis --> Worker["BullMQ OCR Worker<br/>(src/queues/ocr.worker.ts)"]
    Worker -->|"Decrypt File"| Store
    Worker -->|"POST /api/ocr<br/>(Circuit Breaker + Domain Precheck)"| OCR["claimsaathi-ocr Service<br/>(Port 3000)"]
    Worker -->|"PII-Masked Prompts Only"| Gemini["Google Gemini API<br/>(Optional Assist / Q&A)"]
    Worker -->|"Persist Checks, Audits & Alerts"| PG
    Worker -->|"Optional SMS / Webhook"| Notify["Twilio / MSG91 / Webhook"]
```

---

## 5-Stage Claim Processing Pipeline

Every uploaded bill, discharge summary, prescription, lab report, or claim form flows through a deterministic-first pipeline in [`src/queues/ocr.worker.ts`](./src/queues/ocr.worker.ts):

1. **Stage 1 — Fast Gatekeeper & Classification (`classification.service.ts`):**
   - Rejects non-medical / irrelevant files early (`REUPLOAD_REQUIRED`, zero retry) before expensive multi-page extraction or signature ONNX analysis when non-medical content is detected.
   - Auto-classifies valid claim files (`discharge_summary`, `itemized_bill`, `pharmacy_receipt`, `claim_form_part_a_b`, `payment_receipts`, `lab_reports`, `id_card`) and evaluates insurer checklist keywords.
2. **Stage 2 — Bill Line-Item Parser (`billParser.service.ts`):**
   - Clusters bounding-box cells by vertical midpoint (`yMid`) sorted left-to-right (`x0`), extracting itemized rows, room rent rates, admission/discharge dates, printed totals, and bill arithmetic mismatches in paise.
3. **Stage 3 — PII Masking & Optional Semantic Assist (`piiMasker.service.ts`, `llmAssist.service.ts`):**
   - Reversibly masks Aadhaar, PAN, mobile numbers, emails, labelled patient names, dates of birth, labelled addresses, and policy/UHID IDs inside `<UNTRUSTED_OCR_DATA>` delimiters prior to any optional Gemini call. LLM output never performs financial math, and LLM-suggested non-payables are labelled `listNumber: 0` (`AI-suggested, verify`).
4. **Stage 4 — Signature, Mistake Boxes & IRDAI Rules (`signature.service.ts`, `highlightBoxes.service.ts`, `rulesEngine.service.ts`):**
   - Evaluates signature status (`not_applicable`, `not_checked`, `missing`, `uncertain`, `found`) and generates normalized `0..1` highlight boxes for frontend PDF/image overlays.
   - Runs integer-paise deductions across IRDAI Annexure I Lists I–IV, room-rent proportionate cuts, co-pay, and deductible rules, then evaluates blocker-capped readiness tiers (`acceptanceScore.service.ts`) and separates policy admissibility alerts.
5. **Stage 5 — Packet Assembly & Alerting (`packet.service.ts`, `alert.service.ts`, `audit.service.ts`):**
   - Compiles decrypted claim documents into insurer submission order via `pdf-lib`, recomputes `ClaimAudit`, and writes version-deduplicated `Alert` notifications (`W8`).

---

## Quick Start (Local Development)

### Prerequisites
- **Node.js 22+** and **npm**
- **Docker** (for PostgreSQL 16, Redis 7, and optional MinIO)
- Running instance of `claimsaathi-ocr` (or the included mock OCR server for standalone backend development)

### Setup Steps

```bash
# 1. Configure environment
cp .env.example .env

# 2. Start infrastructure services
docker compose up -d postgres redis minio

# 3. Install dependencies, generate Prisma client, migrate & seed IRDAI/insurer rules
npm install
npx prisma generate
npx prisma migrate deploy
npm run prisma:seed

# 4. Run unit test suite (standalone — no DB/Redis required)
npx tsx --test --test-concurrency=1 tests/*.test.ts

# 5. Start mock OCR (optional, if running without claimsaathi-ocr)
npm run mock:ocr

# 6. Start Main Backend API + BullMQ Worker
npm run dev
```

Verify server health at `http://localhost:4000/health`.

### Default Seeded Accounts (`prisma/seed.ts`)
- **Patient:** `sharma.family@claimsaathi.local` (`+919876543210`) / `Patient@ClaimSaathi123`
- **Admin:** `admin@claimsaathi.local` / `Admin@ClaimSaathi123`

---

## Environment Configuration

Copy `.env.example` to `.env` and configure what you need. Never commit `.env` to version control.

| Variable Group | Variables | Notes |
| :--- | :--- | :--- |
| **Core Server** | `NODE_ENV`, `PORT` (`4000`), `CORS_ORIGIN` (`http://localhost:5173`) | Express server port and allowed frontend origin(s). |
| **Data Stores** | `DATABASE_URL`, `REDIS_URL` | Defaults map Docker Postgres to host `5433` and Redis to `6379`. |
| **Auth** | `JWT_SECRET`, `JWT_EXPIRES_IN` (`7d`) | Change `JWT_SECRET` to a strong random secret before production deploy. |
| **OCR Integration** | `OCR_SERVICE_URL`, `OCR_API_KEY`, `OCR_REQUEST_TIMEOUT_MS`, `OCR_QUEUE_CONCURRENCY`, `OCR_CIRCUIT_THRESHOLD`, `OCR_CIRCUIT_COOLDOWN_MS`, `OCR_UNAVAILABLE_RETRY_DELAY_MS`, `OCR_MAX_UNAVAILABLE_DEFERS`, `SIGNATURE_CHECK_ENABLED` | Leave `OCR_API_KEY=` blank locally if `claimsaathi-ocr` has auth disabled; toggle `SIGNATURE_CHECK_ENABLED=false` as kill switch (`W9`). |
| **Encrypted Storage** | `STORAGE_DRIVER` (`local` / `s3`), `LOCAL_STORAGE_DIR`, `LOCAL_STORAGE_ENC_KEY`, `SIGNED_URL_TTL_SECONDS`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | Use `local` AES-256-GCM vault in dev, `s3` (AWS S3 / MinIO) in production. |
| **Optional LLM** | `GEMINI_API_KEY`, `GEMINI_MODEL` | Enables semantic keyword assist, unmatched non-payable lookup, `/qa`, and grievance letter enhancement (PII-masked first). |
| **Optional SMS / Alerts** | `ALERT_WEBHOOK_URL`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` | If unset in non-production, OTP flows return `devOtp` cleanly; in production missing SMS/Email config returns `503`. |
| **Optional Email OTP** | `RESEND_API_KEY`, `RESEND_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Supports Resend HTTP API or any SMTP server via Nodemailer. |

---

## Docker Compose (Full Stack)

[`docker-compose.yml`](./docker-compose.yml) orchestrates `postgres`, `redis`, `minio`, `main-backend`, and an internal-only `claimsaathi-ocr` container:

- Set `OCR_BUILD_CONTEXT` in `.env` if `claimsaathi-ocr` is not adjacent at `../claimsaathi-ocr`.
- `claimsaathi-ocr` intentionally omits public `ports` so it is reachable only inside the Docker bridge network.
- `main-backend` does not lock startup on `claimsaathi-ocr`, so OCR restarts never bring down the API.

```bash
docker compose up --build
```

---

## API Reference

### Health & Public Reference
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Database status, OCR dependency status (`up` / `circuit_open` / `unreachable`), circuit state, feature flags. |
| `GET` | `/api/checklists` | Supported insurers (`STAR_HEALTH`, `HDFC_ERGO`, `ICICI_LOMBARD`, `NIVA_BUPA`, `NEW_INDIA`) and required doc rules. |
| `GET` | `/api/checklists/:insurerCode/:claimType` | Rule config for a specific insurer and claim type (`REIMBURSEMENT` / `CASHLESS`). |
| `GET` | `/api/irdai/rights` | 5 statutory IRDAI Master Circular 2024 policyholder rights. |
| `GET` | `/api/irdai/non-payables` | Searchable Annexure I Lists I–IV catalog (`?listNumber=&q=`). |
| `POST` | `/api/irdai/grievance-draft` | Deterministic + optional AI-enhanced Bima Bharosa / Ombudsman letter + Bank Rate + 2% penalty calculation. |
| `POST` | `/api/payout-estimate` | Stateless payout estimator calculating room-rent proportionate cuts, non-payables, co-pay, and net payable rupees. |

### Authentication & Policies
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/auth/register` | Create user account (normalizes email and Indian mobile numbers). |
| `POST` | `/api/auth/login` | Email or normalized phone + password login -> JWT. |
| `POST` | `/api/auth/otp-request` | Send 6-digit Phone OTP (`phone`) or Email OTP (`email`) for `purpose: "auth" \| "reset"`. |
| `POST` | `/api/auth/otp-verify` | Verify hashed Redis OTP (5-attempt lockout, single-use) and sign in / auto-provision account. |
| `POST` | `/api/auth/reset-password` | Verify reset OTP and update `passwordHash` cleanly. |
| `GET` | `/api/auth/me` | Return authenticated user profile & policies. |
| `GET` / `POST` / `DELETE` | `/api/policies` | Manage user health insurance policies (Room Rent Cap, Sum Insured, Co-pay, Deductible). |

### Claims, OCR Scanning, Checks, History & Packet
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` / `GET` | `/api/claims` | Create or list claims owned by the authenticated user. |
| `GET` | `/api/claims/history` | **Zero-PII** operational scan & alert log history (stripped of user names, emails, phones, policy IDs, diagnoses, and raw filenames). |
| `GET` | `/api/claims/:claimId` | Detailed claim record including documents, checks, and latest audit. |
| `POST` | `/api/claims/:claimId/documents` | Upload document (`multipart/form-data` `file` field, optional `docType`) -> encrypts & enqueues BullMQ OCR job (`202 Accepted`). |
| `POST` | `/api/claims/:claimId/documents/:docId/reupload` | Increment document version, re-encrypt, and re-trigger OCR + fresh versioned alerts. |
| `GET` | `/api/claims/:claimId/documents/:docId/checks` | Signature & mistake highlight boxes (color-coded severity + `0..1` `{ page, x, y, w, h }`). |
| `GET` | `/api/claims/:claimId/documents/:docId/preview-url` | Generate short-lived signed preview URL (`GET /api/documents/preview?token=...`). |
| `POST` | `/api/claims/:claimId/documents/:docId/confirm` | Confirm user review on uncertain/flagged document fields and recompute audit. |
| `GET` | `/api/claims/:claimId/checklist` | Live checklist completeness %, passed/missing/action-required docs, readiness tier (`READY` / `FIX_FIRST` / `NOT_READY`), factors, and policy risk alerts. |
| `GET` / `POST` | `/api/claims/:claimId/audit` / `/audit/run` | Fetch or recompute `ClaimAudit` totals, readiness tier evaluation, and policy risk alerts. |
| `POST` | `/api/claims/:claimId/outcome` | Owner-only recording of real insurer `ClaimOutcome` (`APPROVED` / `QUERIED` / `REJECTED` / `PARTIAL`) with non-PII readiness snapshot. |
| `POST` | `/api/claims/:claimId/qa` | Ask ClaimSaathi AI questions grounded in masked claim OCR context (with deterministic fallback). |
| `POST` | `/api/payout-estimate` | Shared server/client payout calculator breakdown (`payoutEstimate.service.ts`). |
| `GET` | `/api/claims/:claimId/packet` | Download insurer-ordered merged claim PDF packet (`pdf-lib`). |

### Notifications & Admin (`ADMIN` role)
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/notifications` | Fetch deduplicated alerts (`?unreadOnly=true` optional) with `read`, `isRead`, `readAt`, and `unreadCount`. |
| `PATCH` | `/api/notifications/:id/read` | Persist `readAt` timestamp for a single notification. |
| `PATCH` | `/api/notifications/read-all` | Mark all unread notifications for the authenticated user as read. |
| `GET` / `PUT` | `/api/admin/checklists` | Inspect or hot-update insurer checklist rules and signature confidence thresholds. |
| `GET` / `POST` | `/api/admin/non-payables` | View or upsert IRDAI Annexure I rules. |
| `GET` | `/api/admin/metrics` | Zero-PII signature detector coverage & confidence summary (`W9`). |

---

## Project Structure

```text
claimsaathi-backend/
├── docs/
│   └── ARCHITECTURE.md          # Detailed system design, DB schema & privacy contracts
├── prisma/
│   ├── schema.prisma            # PostgreSQL schema (User, Policy, Claim, ClaimDocument, DocumentCheck, ClaimAudit, Alert)
│   ├── seed.ts                  # Seed script (5 insurers, IRDAI Annexure I items, demo patient & admin)
│   └── migrations/              # Committed Prisma SQL migrations
├── src/
│   ├── app.ts                   # Express app setup (Helmet, CORS, rate limiters, no-store headers, routes)
│   ├── server.ts                # HTTP server & BullMQ OCR worker bootstrap
│   ├── config/                  # Validated env loader & Zero-PII Pino logger
│   ├── db/                      # Prisma client & default rule seed helpers
│   ├── middleware/              # JWT auth, RBAC, Multer file upload validation, error handler
│   ├── queues/                  # BullMQ queue & 5-stage OCR worker
│   ├── routes/                  # Auth, Policies, Checklists, Claims, Notifications, IRDAI, Admin, Health
│   ├── services/                # OTP, Storage vault, OCR client, Signature, Highlights, Bill parser, Rules engine, LLM assist, Packet, History, Alerts
│   └── utils/                   # BigInt-safe JSON serializer
├── tests/                       # Standalone unit & contract test suite (tsx --test)
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── package.json
└── tsconfig.json
```

---

## Testing & Verification

All unit and contract tests run standalone with zero external DB/Redis dependency:

```bash
# TypeScript compile check & build
npm run build

# Full test suite (recommended sequential execution on Windows)
npx tsx --test --test-concurrency=1 tests/*.test.ts

# Or standard npm test script
npm test
```

### Covered Test Suites (`tests/`)
- `auth.test.ts` — Phone/email OTP normalization, single-use OTP consumption, per-target quotas, Redis rate limiting, Firebase token verification, JWT token confusion regression, owner-only `/outcome`, and Resend/Twilio dispatch.
- `billParser.test.ts` — Bbox row grouping, paise arithmetic, mismatch flags, hospital name extraction.
- `checklist.test.ts` — Live checklist readiness completeness and blocker-capped `READY` / `FIX_FIRST` / `NOT_READY` evaluation.
- `historyAndNotifications.test.ts` — Zero-PII log sanitization and alert history formatting.
- `irdai.test.ts` — IRDAI rights catalog & Bank Rate + 2% statutory grievance letter calculations.
- `llmAssist.test.ts` — Gatekeeper relevance screening, prompt-injection isolation, PII redaction prior to Gemini calls, and `/qa` fallback.
- `ocrResilience.test.ts` — Nullable OCR payloads, NUL-byte sanitization, circuit breaker open/recovery.
- `packetAndChecks.test.ts` — Signature + mistake highlight box formatting (`0..1`), audit PDF reports, & encrypted PDF merging.
- `payoutEstimate.test.ts` — Contract tests aligning `/api/payout-estimate` with local frontend `PayoutCalculator` math across defaults & edge cases.
- `piiMasker.test.ts` — Reversible redaction of Aadhaar, PAN, phone, email, patient name, DOB, labelled addresses, and policy IDs.
- `rulesEngine.test.ts` — IRDAI Annexure I non-payables, proportionate room-rent cuts, and co-pay calculations.
- `signature.test.ts` — `W1–W7` signature normalization, proximity heuristics, and 5-state classification.
