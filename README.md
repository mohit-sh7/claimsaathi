<div align="center">

# ClaimSaathi

**Pre-Submission Health Insurance Claim Verification, Document OCR & IRDAI Audit Platform**

[![Frontend](https://img.shields.io/badge/Frontend-React_19_%2B_Vite-61DAFB?logo=react&logoColor=000000)](./frontend)
[![Backend](https://img.shields.io/badge/Backend-Express_%2B_Prisma_%2B_BullMQ-339933?logo=nodedotjs&logoColor=white)](./backend)
[![OCR Service](https://img.shields.io/badge/OCR-PaddleOCR_%2B_ONNX_Signature-FF6F00?logo=python&logoColor=white)](./ocr-service)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](./docker-compose.yml)
[![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)](./docker-compose.yml)

</div>

---

**ClaimSaathi** helps Indian policyholders verify hospital bills, discharge summaries, prescriptions, and claim forms **before** submission to an insurer or TPA — surfacing missing signatures, IRDAI Annexure I non-payable deductions, bill total mismatches, room-rent cap cuts, and real-time acceptance probability (`<= 99%`) directly on top of the scanned document.

## Monorepo Architecture

```text
claimsaathi/
├── frontend/       # React 19 + TypeScript + Vite web application (Port 5173)
├── backend/        # Express + Prisma + PostgreSQL + BullMQ API & worker (Port 4000)
├── ocr-service/    # Decoupled OCR + ONNX signature detection microservice (Port 3000)
├── docs/           # Cross-service technical & privacy architecture docs
├── docker-compose.yml
└── package.json    # Root orchestration scripts
```

```mermaid
flowchart LR
    Browser["Web App<br/>frontend/ (:5173)"] -->|"Vite Proxy / REST + JWT"| API["Main Backend<br/>backend/ (:4000)"]
    API --> PG[("PostgreSQL 16")]
    API --> Redis[("Redis 7<br/>OTPs + BullMQ")]
    API --> Vault[("AES-256 Storage<br/>Local Vault / MinIO")]
    API -->|"BullMQ Async Job<br/>domainPrecheck=medical"| OCR["OCR Microservice<br/>ocr-service/ (:3000)"]
    OCR -->|"PaddleOCR / Tesseract / Vision<br/>+ ONNX Signature"| API
    API -->|"PII-Masked Prompts Only"| Gemini["Google Gemini API"]
```

---

## Services at a Glance

| Service | Tech Stack | Port | Docs |
| :--- | :--- | :--- | :--- |
| **[`frontend/`](./frontend)** | React 19, TypeScript, Vite 6, Tailwind CSS, `pdfjs-dist`, Motion | `5173` | — |
| **[`backend/`](./backend)** | Node 22, TypeScript, Express, Prisma ORM, PostgreSQL 16, Redis/BullMQ, `pdf-lib`, Nodemailer | `4000` | [backend/README.md](./backend/README.md) |
| **[`ocr-service/`](./ocr-service)** | Node 22, Express 5, PaddleOCR, Tesseract, PDFium (`pdf-to-img`), Google Vision fallback, ONNX Signature Model | `3000` | [ocr-service/README.md](./ocr-service/README.md) |

---

## Key Features Across the Stack

- **Real Authentication:** Mobile OTP (Twilio / MSG91 / `devOtp` in dev), Email OTP (Resend / SMTP Nodemailer), Email & Password signup/login, and OTP Password Reset with HMAC-SHA256 hashed Redis storage (5-minute TTL, 5-attempt lockout).
- **Persistent Background Scan Experience (`ScanSessionContext`):** Navigating between **Bill Scanner**, **Checklist**, **History Logs**, **Payout Calculator**, or refreshing mid-scan reconnects seamlessly to the running backend BullMQ job.
- **Fast Domain Pre-Check Gatekeeper:** Unrelated files (food bills, utility invoices, resumes, bank statements) exit early at Page 1 via `domainPrecheck=medical` and deterministic rules before running heavy ONNX signature inference or multi-page OCR.
- **Visual Mistake & Signature Highlights:** Normalized `0..1` color-coded bounding boxes rendered interactively on images and multi-page PDFs inside `frontend/`.
- **Real Insurer Checklists & IRDAI Engine:** Live insurer rule templates (`GET /api/checklists`), deterministic integer-paise deductions (`IRDAI Annexure I`, proportionate room-rent cuts, co-pay), payout estimation (`POST /api/payout-estimate`), and acceptance probability capped at `99%`.
- **Zero-PII Log History & Persistent Read Notifications:** `GET /api/claims/history` preserves operational scan & alert logs stripped of patient names, emails, phones, policy IDs, and raw filenames; `GET/PATCH /api/notifications` persists read state via `readAt` and supports bulk mark-all-read.

---

## Quick Start (Local Development)

### 1. Start Infrastructure (PostgreSQL & Redis)
```bash
docker compose up -d postgres redis minio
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

# Run backend unit suite (37 tests) + OCR unit/contract suite (32 tests)
npm run test:all
```

Or run the backend stack via Docker Compose:

```bash
docker compose up --build
```

---

## Security & GitHub Hygiene

- All `.env` files, `ocr-service/credentials/google-credentials.json`, encrypted local uploads (`backend/.local-encrypted-storage/`), `ocr-service/uploads/*`, `ocr-service/processed/*`, Python `.venv/`, and `*.onnx` weights are excluded by the root [`.gitignore`](./.gitignore).
- Never commit real API keys or patient documents. See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for privacy redaction boundaries.
