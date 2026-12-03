# Architecture & Internals

## Pipeline Overview

```mermaid
flowchart LR
    Client["HTTP Client"] -->|"POST /api/ocr (multipart file)"| Multer["uploadMiddleware.js"]
    Multer -->|"Disk temp file (UUID)"| Ctrl["ocrController.js"]
    Ctrl -->|"extractDocument()"| Orch["ocrService.js"]

    Orch -->|".pdf"| PDF["pdfService.js (pdfjs + pdf-to-img)"]
    PDF -->|"native text"| Norm["resultService.js"]
    PDF -->|"scanned page-*.png"| Pre["preprocessService.js (Sharp + padding)"]
    Orch -->|"Image"| Pre

    Pre -->|"prepared.png"| Fallback["runProviders()"]
    Fallback -->|"1. Local"| Paddle["paddleService.js <-> paddle_worker.py"]
    Fallback -->|"2. Local"| Tess["tesseractService.js"]
    Fallback -->|"if local fails"| Retry["preprocessService (CLAHE retry)"]
    Retry -->|"re-run local"| Fallback
    Fallback -->|"3. Opt-in + Circuit Breaker"| Ollama["ollamaVisionService.js"]
    Fallback -->|"4. Opt-in + Circuit Breaker"| GCV["googleVisionService.js"]

    Paddle --> Norm
    Tess --> Norm
    Ollama --> Norm
    GCV --> Norm
    Norm --> QC["qualityCheckService.js (lexicon + triage)"]
    QC -->|"low-conf lines + VLM/GCV enabled"| LineCrop["cropLineRegion() -> line HTR"]
    LineCrop --> QC
    QC -->|"pass or exhausted"| Ctrl
```

---

## Module Responsibilities

### 1. HTTP & Upload Layer
- **[`app.js`](../app.js)** — Configures Express 5 (`x-powered-by` disabled), exposes `GET /health`, optionally serves [`tester/index.html`](../tester/index.html) at `/` and `/tester` (`OCR_ENABLE_TESTER !== "false"`), mounts `/api/ocr`, and attaches `handleOCRError`.
- **[`middleware/uploadMiddleware.js`](../middleware/uploadMiddleware.js)** — Uses `multer.diskStorage` under `os.tmpdir()/claimsaathi-uploads` with UUID filenames. Validates both file extension and MIME type against an explicit allowlist and tags invalid uploads with `error.code = "UNSUPPORTED_FILE_TYPE"`.
- **[`controllers/ocrController.js`](../controllers/ocrController.js)** — Invokes `extractDocument()` with `createTerminalProgress()`, removes the uploaded temp file in `finally`, strips internal `quality.attempts` diagnostic data via `toPublicResponse()`, and maps upload, page-limit, and image/PDF decode failures to `400` / `413` / `422` / `500`.

### 2. Document Preparation
- **[`services/ocr/pdfService.js`](../services/ocr/pdfService.js)** — `preparePdfPages()` inspects PDF pages via `pdfjs-dist` (`OCR_PDF_NATIVE_TEXT=true`), extracting embedded text and optional scaled line `bbox` directly for digital pages while selectively rasterizing only scanned pages via `pdf-to-img`. Also provides `stripRepeatedHeadersFooters()` for 3+ page PDFs while preserving financial/clinical claim lines.
- **[`services/ocr/preprocessService.js`](../services/ocr/preprocessService.js)** — Applies a `40M` pixel decompression-bomb limit (`OCR_MAX_INPUT_PIXELS`), Sharp EXIF auto-rotation (`.rotate()`), `.grayscale()`, `.resize({ width: OCR_PREPROCESS_WIDTH, withoutEnlargement: true })`, contrast normalization (plus a `clahe` retry variant on failed local OCR), white border padding (`OCR_PREPROCESS_PADDING`), and `cropLineRegion()` for line-level fallback strips.

### 3. OCR Providers, Fallback & Circuit Breaker
- **[`services/ocr/ocrService.js`](../services/ocr/ocrService.js)** — Orchestrates hybrid PDF extraction, image preprocessing + CLAHE retry before remote fallback, provider fallback (`runProviders`), line-level cropped HTR refinement (`refineLowConfidenceLines`), and review-triggered escalation (`escalateReviewToGoogleVision`) when a local OCR result has `needsReview: true` and Google Cloud Vision is enabled.
- **[`services/ocr/googleVisionService.js`](../services/ocr/googleVisionService.js)** — Lazily instantiates `@google-cloud/vision`'s `ImageAnnotatorClient` on first invocation and extracts per-line text, confidences, and optional bounding boxes from `fullTextAnnotation.pages`.
- **[`services/ocr/paddleService.js`](../services/ocr/paddleService.js), [`services/ocr/paddle_worker.py`](../services/ocr/paddle_worker.py) & [`services/ocr/signature_detector.py`](../services/ocr/signature_detector.py)** — Persistent Python subprocess communicating via newline-delimited UTF-8 JSON (`{"id", "task", ...}` → `{"id", "result" | "error"}`), serialized with `jobQueue` (`concurrency = 1`) and isolated per-process state on timeout/respawn. Also hosts the lazy-loaded CPU ONNX Runtime signature detector behind `detect(page_image) -> [{bbox, confidence}]`.
- **[`services/ocr/tesseractService.js`](../services/ocr/tesseractService.js)** — Lazily creates and reuses a `tesseract.js` worker per `TESSERACT_LANG`, serializing jobs through `jobQueue` and extracting line-level `{ text, confidence, bbox }` from `data.blocks`.
- **[`services/ocr/ollamaVisionService.js`](../services/ocr/ollamaVisionService.js)** — Optional local VLM fallback (`OCR_ENABLE_OLLAMA_VLM=true`) calling Ollama `/api/chat` with verbatim transcription instructions (with a dedicated single-line HTR prompt for `mode: "line"`).
- **[`services/ocr/circuitBreaker.js`](../services/ocr/circuitBreaker.js)** — Tracks consecutive failures on remote/VLM providers (`ollama-vlm`, `google-vision`) and short-circuits during cooldown (`OCR_CIRCUIT_BREAKER_THRESHOLD` / `OCR_CIRCUIT_BREAKER_COOLDOWN_MS`).

### 4. Normalization, Quality Triage & Review Signals
- **[`services/ocr/resultService.js`](../services/ocr/resultService.js)** — Normalizes provider outputs into `{ text, lines, confidence, source }` (with `0..1` confidence and optional `{ x0, y0, x1, y1 }` `bbox`).
- **[`services/ocr/qualityCheckService.js`](../services/ocr/qualityCheckService.js)** — Evaluates text quality (allowing Unicode combining marks `\p{M}` for Indic scripts), repairs strict digit-in-word lookalikes in known claim/bill header words (`normalizeDomainLexiconText`), detects localized `low_confidence_lines`, runs deterministic bill-total arithmetic checks (`checkBillArithmetic()`), and produces `{ needsReview, reviewReasons }` via `evaluateReviewNeeds()`.
- **[`services/ocr/terminalProgress.js`](../services/ocr/terminalProgress.js)** — Renders a live progress indicator in TTY terminals or discrete log lines in non-TTY environments without printing extracted document text (avoiding PII leakage in server logs).

---

## Operational & Security Considerations

- **Transport & Service Auth:** [`middleware/securityHeaders.js`](../middleware/securityHeaders.js) sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store, private` on `/api/*` routes, plus optional `Strict-Transport-Security` (`OCR_ENABLE_HSTS=true`) and HTTPS enforcement (`OCR_REQUIRE_HTTPS=true`, respecting `OCR_TRUST_PROXY=true`). [`middleware/authMiddleware.js`](../middleware/authMiddleware.js) enforces constant-time (`timingSafeEqual`) `OCR_API_KEY` verification before `multer` writes uploads to disk.
- **PII & Temp Storage Hygiene:** Extracted text is never logged by `terminalProgress.js`, no static file routes expose `uploads/` or `processed/`, uploaded files and temporary page PNGs are deleted in `finally` blocks, and [`services/ocr/tempCleanupService.js`](../services/ocr/tempCleanupService.js) sweeps orphaned temp artifacts on startup and periodically. [`docker-compose.yml`](../docker-compose.yml) mounts `/tmp` on `tmpfs` (`rw,noexec,nosuid`) so medical files remain in memory rather than container disk.
- **Recall vs. Precision in Quality Triage:** `evaluateOCRQuality()` validates extracted text quality (minimum length, low garbage ratio, confidence threshold) rather than layout completeness. Dense tabular bills that return a partial high-confidence header can pass the page-level gate without triggering fallback, while `evaluateReviewNeeds()` adds `low_confidence_lines` (`OCR_LINE_MIN_CONFIDENCE`) and `bill_total_mismatch` checks to catch localized handwriting/smudge failures masked by high page-mean confidence.
- **Orientation & Multi-script Documents:** `PADDLE_USE_DOC_ORIENTATION` and `PADDLE_USE_TEXTLINE_ORIENTATION` default to `false` for CPU latency; enable them if your pipeline receives rotated scans stripped of EXIF metadata. Non-English documents require setting `PADDLE_LANG` and `TESSERACT_LANG` accordingly.
- **Microservice Decoupling & Resilience:** `claimsaathi-ocr` owns no database or job queue and gracefully closes its worker subprocesses on `SIGINT`/`SIGTERM`. The Main Backend (`claimsaathi-backend`) does not block startup waiting on `claimsaathi-ocr` and uses a circuit breaker + BullMQ delayed deferral so upgrades or restarts of `claimsaathi-ocr` pause OCR execution cleanly without shutting down uploads, auth, or claim APIs.
