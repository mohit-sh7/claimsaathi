# ClaimSaathi Main Backend — Friend Handoff Guide

Everything for the Main Backend (Auth, Encrypted Storage, Async OCR Worker, Signature Signal `W1–W9`, Gemini PII-Masked LLM Layer, IRDAI Engine, Insurer Checklists, PDF Packet Assembly, and Alerts) is built and unit-tested (`npm test`).

---

## 1. Quick Setup on Your Machine

```bash
cd claimsaathi-backend
cp .env.example .env
npm install
docker compose up -d postgres redis
npx prisma generate
npx prisma migrate deploy
npm run prisma:seed
npm test
```

> **Note:** Postgres is mapped to host port **`5433`** in `docker-compose.yml` & `.env.example` to avoid conflicts with any local Mac Postgres on `5432`.

### Run Locally (Development)
- **Independent Microservice Isolation:** `main-backend` and `claimsaathi-ocr` run as decoupled services. You can stop, edit, rebuild, or restart `claimsaathi-ocr` at any time without stopping `main-backend` or losing queued documents (jobs automatically defer via BullMQ delayed retries until `claimsaathi-ocr` comes back online).
- **If `claimsaathi-ocr` is running on port `3000` (with `OCR_API_KEY` unset locally, keep `OCR_API_KEY=` blank in `.env`):**
  ```bash
  npm run dev
  ```
- **Or test immediately with the built-in mock OCR server:**
  ```bash
  # Terminal 1
  npm run mock:ocr
  # Terminal 2
  npm run dev
  ```
- Check `GET http://localhost:4000/health` → shows `database`, `dependencies.ocrService` (`"up" | "circuit_open" | "unreachable"`), `ocrCircuit`, `signatureCheckEnabled`, and `geminiEnabled`. The backend stays up even if `claimsaathi-ocr` is stopped or rebuilding.

---

## 2. Environment Variables You Should Set in `.env`

1. **`GEMINI_API_KEY`**: Paste your Google AI Studio key (`https://aistudio.google.com/apikey`) to enable:
   - Stage 1/3 Semantic Checklist & Metadata Assist (`src/services/llmAssist.service.ts`)
   - Stage 4 Unmatched Bill Item Classification (`classifyUnmatchedNonPayablesWithLlm`)
   - Claim Q&A (`POST /api/claims/:claimId/qa`)
   - AI-polished IRDAI Grievance Letter (`POST /api/irdai/grievance-draft` with `enhanceWithAi: true`)
   *(All Gemini calls automatically mask Aadhaar, PAN, phone, email, patient name, and policy IDs beforehand.)*
2. **`OCR_SERVICE_URL` & `OCR_API_KEY`**: Point to your `claimsaathi-ocr` instance (default `http://127.0.0.1:3000`).
3. **`CORS_ORIGIN`**: Set to your React Frontend URL (e.g. `http://localhost:5173`).

---

## 3. Seeded Demo Accounts

- **Patient:** `sharma.family@claimsaathi.local` / `Patient@ClaimSaathi123` (or `POST /api/auth/otp-request` -> returns cryptographic `devOtp` in dev mode when no SMS/Email gateway is configured)
- **Admin:** `admin@claimsaathi.local` / `Admin@ClaimSaathi123`

---

## 4. API Map for Frontend Integration

### Auth & Policies
- `POST /api/auth/register` | `POST /api/auth/login` | `POST /api/auth/otp-request` | `POST /api/auth/otp-verify` | `GET /api/auth/me`
- `GET /api/policies` | `POST /api/policies` | `DELETE /api/policies/:policyId`

### Insurer Checklists & IRDAI (Public Reference + Live Claim Audit)
- `GET /api/checklists` — List all supported insurers & claim types (`STAR_HEALTH`, `HDFC_ERGO`, `ICICI_LOMBARD`, `NIVA_BUPA`, `NEW_INDIA`)
- `GET /api/checklists/:insurerCode/:claimType` — Required docs + signature rules for dropdown/wizard
- `GET /api/claims/:claimId/checklist` — Live checklist progress (`readinessPct`, `PASSED` / `ACTION_REQUIRED` / `PROCESSING` / `MISSING`)
- `GET /api/irdai/rights` — 5 IRDAI Master Circular 2024 policyholder rights
- `GET /api/irdai/non-payables?listNumber=2&q=gloves` — Searchable IRDAI Annexure I Lists I–IV catalog
- `POST /api/irdai/grievance-draft` — Bima Bharosa / Ombudsman letter + Bank Rate + 2% penalty calculator

### Claims, Upload, Signature Overlay & Packet
- `POST /api/claims` | `GET /api/claims` | `GET /api/claims/:claimId`
- `POST /api/claims/:claimId/documents` (`multipart/form-data`, field `file`, optional `docType`) → `202 Accepted`
- `POST /api/claims/:claimId/documents/:docId/reupload` → Increments `version` and re-queues OCR
- `GET /api/claims/:claimId/documents/:docId/checks` → Normalized `0..1` `boxes[]` & `expectedRegion` (`W7`)
- `GET /api/claims/:claimId/documents/:docId/preview-url` → Short-lived signed preview URL
- `POST /api/claims/:claimId/documents/:docId/confirm` → Confirm flagged/uncertain document
- `GET /api/claims/:claimId/audit` | `POST /api/claims/:claimId/audit/run`
- `GET /api/claims/:claimId/packet` → Download merged insurer-ordered PDF (`pdf-lib`)
- `POST /api/payout-estimate` — Standalone Payout Calculator endpoint
- `POST /api/claims/:claimId/qa` — PII-masked Gemini Q&A
- `GET /api/notifications` | `PATCH /api/notifications/:id/read`

### Admin (`ADMIN` role)
- `GET /api/admin/checklists` | `PUT /api/admin/checklists/:insurerCode/:claimType`
- `GET /api/admin/non-payables` | `POST /api/admin/non-payables`
- `GET /api/admin/metrics` — Zero-PII signature detector stats (`W9`)

---

## 5. Remaining Work for You (Friend) to Finish Integration

1. **Connect React Frontend to the endpoints above** (and render signature overlay boxes using `left = x * displayedWidth`, `top = y * displayedHeight`, `width = w * displayedWidth`, `height = h * displayedHeight` on mobile & desktop previews).
2. **Add client-side Laplacian blur check** in the React upload component if desired before upload.
3. **Microservice isolation & `claimsaathi-ocr` container:** `docker-compose.yml` wires `../claimsaathi-ocr` cleanly without a startup `depends_on` lock on `main-backend`, uses a Node `fetch` healthcheck (no `wget` needed), and uses circuit-breaker + BullMQ delayed deferral so `claimsaathi-ocr` edits/restarts never take down the backend.
4. **W10 Integration Test & Calibration:** Run 15–30 PII-redacted real hospital bills/discharge summaries through the live `claimsaathi-ocr` + Main Backend to verify and tune `foundMinConfidence` / `pagesToCheck` in `insurer_checklists`.
5. *(Optional for production)*: Wire MSG91 DLT SMS in `src/services/alert.service.ts` if using Indian SMS gateways, expand `irdai_non_payables` further if needed, and deploy behind HTTPS/TLS.
