<div align="center">

# ClaimSaathi

**Pre-Submission Health Insurance Claim Verification, Document OCR & IRDAI Audit Platform**

[![Frontend](https://img.shields.io/badge/Frontend-React_19_%2B_Vite-61DAFB?logo=react&logoColor=000000)](./frontend)
[![Backend](https://img.shields.io/badge/Backend-Cloudflare_Workers_Hono_%2B_Express-F38020?logo=cloudflare&logoColor=white)](./cloudflare-backend)
[![OCR Service](https://img.shields.io/badge/OCR-PaddleOCR_%2B_ONNX_Signature-FF6F00?logo=python&logoColor=white)](./ocr-service)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](./docker-compose.yml)
[![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)](./docker-compose.yml)
[![Docker Compose](https://img.shields.io/badge/Docker-Full_Stack_Compose-2496ED?logo=docker&logoColor=white)](./docker-compose.yml)

</div>

---

**ClaimSaathi** helps Indian policyholders verify hospital bills, discharge summaries, prescriptions, and claim forms **before** submission to an insurer or TPA — surfacing missing signatures, IRDAI Annexure I non-payable deductions, bill total mismatches, room-rent cap cuts, document readiness tiers (`READY`, `FIX_FIRST`, `NOT_READY`), and separate policy risk alerts directly on top of the scanned document.

## Monorepo Architecture

```text
claimsaathi/
├── frontend/           # React 19 + Vite web app + Nginx proxy Dockerfile (Port 5173)
├── cloudflare-backend/ # Hono Cloudflare Workers API + Queues consumer + Hyperdrive + KV backend
├── backend/            # Express + Prisma + PostgreSQL + BullMQ API & worker Dockerfile (Port 4000)
├── ocr-service/        # Decoupled OCR + ONNX signature detection microservice Dockerfile (Port 3000)
├── eval/           # Signature detection & non-payable accuracy evaluation harness (synthetic smoke + git-ignored real/)
├── docs/           # Cross-service technical & privacy architecture docs
├── docker-compose.yml  # Full-stack 5-container orchestration (one-command startup)
├── render.yaml         # Render Blueprint for cloud deployment
└── package.json        # Root orchestration & Docker helper scripts
```

```mermaid
flowchart LR
    Browser["Web App<br/>frontend/ (Render Static / Nginx)"] -->|"/api REST + Bearer JWT"| Worker["Cloudflare Workers API<br/>cloudflare-backend/ (Hono)"]
    Worker -->|"Hyperdrive"| PG[("PostgreSQL 18<br/>claimsaathi-db + encrypted_objects")]
    Worker --> KV[("Workers KV<br/>OTPs + Rate Limits")]
    Worker -->|"Cloudflare Queues<br/>domainPrecheck=medical"| OCR["OCR Microservice<br/>ocr-service/ (Render)"]
    OCR -->|"PaddleOCR / Tesseract / Vision<br/>+ ONNX Signature"| Worker
    Worker -->|"Redacted Prompts (Email, PAN, Aadhaar, Phone,<br/>Labelled Name/DOB/Address, Policy ID)"| Gemini["Google Gemini API"]
```

---

## Services at a Glance

| Service | Tech Stack | Port / Endpoint | Docs |
| :--- | :--- | :--- | :--- |
| **[`frontend/`](./frontend)** | React 19, TypeScript, Vite 6, Tailwind CSS, `pdfjs-dist`, Motion | `5173` / Static Site | — |
| **[`cloudflare-backend/`](./cloudflare-backend)** | Cloudflare Workers, Hono, Hyperdrive (`pg`), Workers KV, Cloudflare Queues, `jose`, `pdf-lib` | `claimsaathi-api.authx-mohit.workers.dev` | [cloudflare-backend/README.md](./cloudflare-backend/README.md) |
| **[`backend/`](./backend)** | Node 22, TypeScript, Express, Prisma ORM, PostgreSQL 16, Redis/BullMQ, `pdf-lib`, Nodemailer | `4000` (Docker/Local) | [backend/README.md](./backend/README.md) |
| **[`ocr-service/`](./ocr-service)** | Node 22, Express 5, PaddleOCR, Tesseract, PDFium (`pdf-to-img`), Google Vision fallback, ONNX Signature Model | `3000` | [ocr-service/README.md](./ocr-service/README.md) |

---

## Key Features Across the Stack

- **Real Authentication & Abuse Controls:** Mobile OTP (Twilio / MSG91 / `devOtp` in dev), Email OTP (Resend / SMTP Nodemailer), **Firebase Auth (`POST /api/auth/firebase`: Google Sign-In + Passwordless Email Link for Gmail)**, Email & Password signup/login, and OTP Password Reset with separate `OTP_HMAC_SECRET` HMAC-SHA256 hashed Redis storage (5-minute TTL, 5-attempt lockout), per-target request cooldowns/daily caps, Redis-backed IP rate limiting, Zod-validated `typ: "access"` bearer JWTs, and distinct `PREVIEW_TOKEN_SECRET` preview links.
- **Persistent Background Scan Experience (`ScanSessionContext`):** Navigating between **Bill Scanner**, **Checklist**, **History Logs**, **Payout Calculator**, or refreshing mid-scan reconnects seamlessly to the running backend BullMQ job.
- **Fast Domain Pre-Check Gatekeeper:** Unrelated files (food bills, utility invoices, resumes, bank statements) exit early at Page 1 via `domainPrecheck=medical` and deterministic rules before running heavy ONNX signature inference or multi-page OCR.
- **Visual Mistake & Signature Highlights:** Normalized `0..1` color-coded bounding boxes rendered interactively on images and multi-page PDFs inside `frontend/`.
- **Real Insurer Checklists, Readiness Tiers & IRDAI Engine:** Live insurer rule templates (`GET /api/checklists`), deterministic integer-paise deductions (`IRDAI Annexure I`, proportionate room-rent cuts, co-pay; AI fallback items marked `listNumber: 0` / `"AI-suggested, verify"`), shared server/client payout estimation (`POST /api/payout-estimate`), hard-blocker vs warning readiness tiers (`READY` | `FIX_FIRST` | `NOT_READY`) with separate policy risk alerts, and non-PII outcome logging (`POST /api/claims/:claimId/outcome`).
- **Redacted LLM Prompts & Zero-PII Log History:** `piiMasker.service.ts` reversibly masks emails, PAN, Aadhaar, Indian phone numbers, labelled patient names, dates of birth, labelled addresses, and policy/UHID/claim IDs before Gemini calls. `GET /api/claims/history` preserves operational scan & alert logs stripped of personal identifiers and raw filenames.

---

## Quick Start — One-Command Full-Stack Docker (Recommended)

The entire ClaimSaathi stack (`frontend`, `backend`, `ocr-service`, `postgres`, and `redis`) is containerized in [`docker-compose.yml`](./docker-compose.yml):

```bash
# Optional: copy env template first if you want Gemini / Twilio / Resend / webhook integrations
cp backend/.env.example backend/.env

# Build and start all 5 containers with one command
docker compose up --build -d
# (or: npm run docker:up)
```

Once healthy:
- **Web App (Frontend + Nginx `/api` proxy):** `http://localhost:5173`
- **Backend API & Health Check:** `http://localhost:4000/health`
- **OCR Microservice:** Internal Docker network only (`http://ocr-service:3000`)
- **Stop / Tail Logs:** `npm run docker:down` / `npm run docker:logs`

> **Container Persistence & Keys:** Prisma migrations and reference insurer checklists run automatically on backend startup. Uploaded documents are encrypted with AES-256-GCM inside the `vault_data` Docker volume, PaddleOCR weights cache in `paddle_models`, and optional API keys in `backend/.env` (`GEMINI_API_KEY`, `RESEND_API_KEY`, `TWILIO_*`, `MSG91_AUTH_KEY`, `ALERT_WEBHOOK_URL`) are loaded automatically without overriding internal Docker networking.

---

## Manual Local Development (Without Full-Stack Containers)

### 1. Start Databases Only (PostgreSQL & Redis)
```bash
docker compose up -d postgres redis
```

### 2. Configure & Install Services
```bash
# Backend
cp backend/.env.example backend/.env
npm --prefix backend install
npm run prisma:generate
npx --prefix backend prisma migrate deploy
npm run prisma:seed

# Frontend
npm --prefix frontend install

# OCR Service (Node + Python virtualenv for PaddleOCR & ONNX signature detection)
cp ocr-service/.env.example ocr-service/.env
npm --prefix ocr-service install
python -m venv ocr-service/.venv
ocr-service/.venv/Scripts/pip install -r ocr-service/requirements.txt   # Linux/macOS: ocr-service/.venv/bin/pip
```

> **Note on ONNX Signature Model (`236 MB`):** `ocr-service/models/signature-detector/model.onnx` exceeds GitHub's 100 MB file size limit and is excluded by `.gitignore`. Generate or place the ONNX model using [`ocr-service/scripts/export_signature_model.py`](./ocr-service/scripts/export_signature_model.py) (or set `OCR_ENABLE_SIGNATURE_DETECTOR=false` in `ocr-service/.env` if running text OCR only).

### 3. Start All Three Services (3 Terminals)
```bash
# Terminal 1 — OCR Microservice (:3000)
npm run dev:ocr

# Terminal 2 — Main Backend API & BullMQ Worker (:4000)
npm run dev:backend

# Terminal 3 — React Vite Frontend (:5173)
npm run dev:frontend
```

Open `http://localhost:5173`. Demo credentials seeded by `prisma:seed`:
- **Patient:** `sharma.family@claimsaathi.local` (`+919876543210`) / `Patient@ClaimSaathi123`
- **Admin:** `admin@claimsaathi.local` / `Admin@ClaimSaathi123`

---

## Full-Stack Verification Commands

Run all tests and production builds from the repository root:

```bash
# Build backend + lint frontend + build frontend
npm run build:all

# Run backend + OCR unit/contract suites
npm run test:all

# Run synthetic evaluation smoke tests (supply eval/real/manifest.json for real benchmarks)
npm run eval:signature
npm run eval:nonpayable
```

### Cloud Deployment (Cloudflare Workers + Render Hybrid)

- **API & Async Queue Worker:** [`cloudflare-backend/`](./cloudflare-backend) runs on Cloudflare Workers (`https://claimsaathi-api.authx-mohit.workers.dev`) using **Hyperdrive** (`claimsaathi-hyperdrive`) to connect to `claimsaathi-db` on Render, **Workers KV** (`CLAIMSAATHI_KV`) for OTP/rate-limit state, **Cloudflare Queues** (`claimsaathi-ocr-queue`) for async OCR orchestration, and AES-256-GCM encrypted document blobs in PostgreSQL `encrypted_objects` (or R2 if enabled).
- **Frontend & OCR Microservice (`render.yaml`):** `claimsaathi-web-mohit` (Render Static Site configured with `VITE_API_BASE_URL=https://claimsaathi-api.authx-mohit.workers.dev`), `claimsaathi-ocr-mohit` (Node + PDFium + signature detection), and `claimsaathi-db` (PostgreSQL).

---

## Security & GitHub Hygiene

- All `.env` files, `ocr-service/credentials/google-credentials.json`, encrypted local uploads (`backend/.local-encrypted-storage/`), `ocr-service/uploads/*`, `ocr-service/processed/*`, `eval/real/*` (except `.gitkeep`), Python `.venv/`, and `*.onnx` weights are excluded by the root [`.gitignore`](./.gitignore).
- Never commit real API keys or patient documents. See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for privacy redaction boundaries.
