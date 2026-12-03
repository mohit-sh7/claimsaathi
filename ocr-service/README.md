# ClaimSaathi OCR

Standalone HTTP microservice for document OCR: extracts raw text, line-level entries, and normalized confidence scores (`0..1` or `null`) from uploaded images and PDFs. This service **only** performs text extraction—it does not parse, interpret, or validate insurance claims.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for internal module contracts, worker lifecycle details, and quality triage behavior, and [docs/ClaimSaathi_OCR_Backend_Integration_Guide.pdf](docs/ClaimSaathi_OCR_Backend_Integration_Guide.pdf) for the step-by-step Main Backend integration specification.

---

## Prerequisites & Setup

- **Node.js** `>= 20` (tested on `v22.16.0`)
- **Python** `3.12` (with a virtual environment at `.venv/` for local PaddleOCR)

1. Install Node.js dependencies:
   ```sh
   npm install
   ```

2. Create the Python virtual environment and install PaddleOCR dependencies:
   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   ```
   *(On Linux/macOS, use `.venv/bin/python -m pip install -r requirements.txt`.)*

3. Copy `.env.example` to `.env` and adjust settings as needed:
   ```sh
   cp .env.example .env
   ```

4. *(Optional)* To enable **Google Cloud Vision** fallback, set `OCR_ENABLE_GOOGLE_VISION=true` and provide a billing-enabled service account JSON at `credentials/google-credentials.json` or via `GOOGLE_APPLICATION_CREDENTIALS`.

---

## Running the Service

### Local

```sh
npm start
```

The server listens on `PORT` (default `3000`), logs live OCR stage progress and elapsed time to the terminal, and shuts down the persistent PaddleOCR and Tesseract workers cleanly on `SIGINT` / `SIGTERM`.

Open **`http://localhost:3000/`** (or `/tester`) in your browser for the built-in drag-and-drop tester UI to upload images/PDFs, toggle `?includeBbox=true`, inspect extracted text, line confidences, bounding boxes, and raw JSON. Set `OCR_ENABLE_TESTER=false` in production if you want to disable the UI route.

### Docker

Build and start the containerized service (includes Node 22, Python `.venv` with PaddleOCR, and offline Tesseract `eng.traineddata`):

```sh
docker compose up --build
```

PaddleOCR models downloaded on first inference are persisted across restarts in the `paddle_models` Docker volume (`/home/appuser/.paddlex`).

---

## API Reference

### `GET /health`

Liveness check for the Express process.

**Response (`200 OK`):**
```json
{
  "status": "ok",
  "service": "claimsaathi-ocr"
}
```

### `POST /api/ocr`

Extracts text from a single uploaded document sent as `multipart/form-data` under the **`file`** field.

- **Supported formats:** PDF (`application/pdf`), PNG (`image/png`), JPEG (`image/jpeg`), TIFF (`image/tiff`), WebP (`image/webp`)
- **Default size limit:** `25 MB` (`OCR_MAX_UPLOAD_BYTES`)
- **Default PDF page limit:** `100` pages (`OCR_MAX_PDF_PAGES`)
- **Optional bounding boxes:** Pass `?includeBbox=true` (or form field `includeBbox=true`, or `OCR_INCLUDE_BBOX=true`) to include pixel-coordinate `bbox: { x0, y0, x1, y1 }` (or `null` if unavailable) on each entry in `lines` for table/column reconstruction.
- **Optional signature detection:** Pass `?detectSignatures=true` (or form field `detectSignatures=true`; default `false`) when `OCR_ENABLE_SIGNATURE_DETECTOR=true` to run offline CPU ONNX signature detection (`services/ocr/signature_detector.py`) inside the persistent Python worker. When omitted or `false`, the response payload is unchanged. See [`MODEL_CARD.md`](MODEL_CARD.md) and [`docs/SIGNATURE_INTEGRATION.md`](docs/SIGNATURE_INTEGRATION.md).

#### Image Response (`200 OK`)

```json
{
  "text": "Policy number: CS-2048-7316\nMember name: Asha Mehta",
  "lines": [
    { "text": "Policy number: CS-2048-7316", "confidence": 0.981 },
    { "text": "Member name: Asha Mehta", "confidence": 0.974 }
  ],
  "confidence": 0.9775,
  "source": "paddle",
  "needsReview": false,
  "reviewReasons": []
}
```

With `?includeBbox=true`:
```json
{
  "text": "Policy number: CS-2048-7316",
  "lines": [
    {
      "text": "Policy number: CS-2048-7316",
      "confidence": 0.981,
      "bbox": { "x0": 118, "y0": 244, "x1": 612, "y1": 284 }
    }
  ],
  "confidence": 0.981,
  "source": "paddle",
  "needsReview": false,
  "reviewReasons": []
}
```

#### PDF Response (`200 OK`)

PDF uploads first check each page for embedded native text (`pdf-text`) before selectively rasterizing only scanned pages for OCR. Responses return combined `text` (joined with `\n\n`), flattened `lines` (each annotated with `page`), average `confidence`, `source` (`"pdf-text"`, provider name, or `"mixed"`), `needsReview`, `reviewReasons`, `pages`, and `pageCount`:

```json
{
  "text": "Page 1 text...\n\nPage 2 text...",
  "lines": [
    { "text": "Page 1 text...", "confidence": 1, "page": 1 },
    { "text": "Page 2 text...", "confidence": 0.94, "page": 2 }
  ],
  "confidence": 0.97,
  "source": "mixed",
  "needsReview": false,
  "reviewReasons": [],
  "pages": [
    { "page": 1, "text": "Page 1 text...", "lines": [...], "confidence": 1, "source": "pdf-text", "needsReview": false, "reviewReasons": [] },
    { "page": 2, "text": "Page 2 text...", "lines": [...], "confidence": 0.94, "source": "paddle", "needsReview": false, "reviewReasons": [] }
  ],
  "pageCount": 2
}
```

Confidence is always normalized to `0..1`, or `null` when a provider does not report confidence (e.g., Google Cloud Vision or Ollama VLM). On single images, `source` is the winning provider name—or `"mixed"` when line-crop HTR fallback refines individual low-confidence lines via another provider. `reviewReasons` may contain `quality_check_failed`, `borderline_confidence`, `low_confidence_lines`, `sparse_text`, `bill_total_mismatch`, or `signature_detector_unavailable` (only when `detectSignatures=true` is requested while the detector is disabled or errors).

#### Signature Detection Response Fields (only when `?detectSignatures=true`)

When `detectSignatures=true` is requested, additive coordinate-space and signal metadata are included without modifying existing OCR fields:

- **Single images** add `imageWidth`, `imageHeight`, `signatures: [{ page: 1, bbox: { x0, y0, x1, y1 }, confidence }]`, and `signalsRan`.
- **PDFs** add `pageWidth` and `pageHeight` to each `pages[i]` (matching the coordinate space of `lines[].bbox` on that page), `pages[i].signatures`, flattened top-level `signatures`, and `signalsRan`. Digital (`pdf-text`) pages are rasterized in memory at ~120 DPI only up to `OCR_SIGNATURE_MAX_PAGES` (default `30`), then discarded; any pages beyond the cap are listed in `signalsRan.signaturePagesSkipped`.
- **`signalsRan`:** `{ "signatures": true|false, "signaturePagesSkipped": [...], "signatureModel": "<name>"|null, "signatureMinConfidence": 0.5 }`. If the detector is disabled (`OCR_ENABLE_SIGNATURE_DETECTOR=false`), fails to load, or errors on a page, `signalsRan.signatures` is `false`, `reviewReasons` includes `"signature_detector_unavailable"`, and `signatures` is omitted (never returned as `[]` so the Main Backend cannot confuse failure with "no signature"). Missing signatures never add a `reviewReason`.

#### Error Responses

| Status | Condition | Example Payload |
| :--- | :--- | :--- |
| `400` | Missing `file` field, `MulterError`, or unsupported extension/MIME type | `{ "error": "Upload a PDF, PNG, JPEG, TIFF, or WebP document." }` |
| `413` | File exceeds `OCR_MAX_UPLOAD_BYTES` | `{ "error": "Uploaded document is too large." }` |
| `422` | No readable text extracted | `{ "error": "No readable text was extracted.", "text": "", "lines": [], "confidence": null, "source": "none", "needsReview": true, "reviewReasons": ["quality_check_failed"] }` |
| `422` | PDF exceeds `OCR_MAX_PDF_PAGES` or contains 0 pages | `{ "error": "PDF exceeds the maximum limit of 100 pages (120 pages)." }` |
| `422` | Image exceeds `OCR_MAX_INPUT_PIXELS` | `{ "error": "Uploaded image exceeds the maximum supported pixel dimensions." }` |
| `422` | Corrupt or undecodable image/PDF payload | `{ "error": "Uploaded document could not be decoded as a valid image or PDF." }` |
| `500` | Unexpected internal processing error | `{ "error": "OCR processing failed." }` |

---

## OCR Providers & Fallback Order

1. **Native PDF Text** (`pdf-text`) — Extracts embedded text and line coordinates directly via `pdfjs-dist` on digital PDF pages without rasterizing.
2. **PaddleOCR** (`paddle`) — Persistent Python child process (`services/ocr/paddle_worker.py`) over JSON-lines stdio. Keeps the CPU model warm across pages and requests. Defaults to `PADDLE_MODEL_PROFILE=fast` (`PP-OCRv5_mobile_det` + `en_PP-OCRv5_mobile_rec`).
3. **Tesseract.js** (`tesseract`) — Persistent serialized WASM worker (`services/ocr/tesseractService.js`). Reuses `eng.traineddata` from `TESSERACT_CACHE_PATH` (default: project root).
4. **Ollama VLM** (`ollama-vlm`) — Opt-in (`OCR_ENABLE_OLLAMA_VLM=true`). Sends degraded/handwritten page images to a local Ollama vision model (default `qwen3-vl:4b`), guarded by a circuit breaker.
5. **Google Cloud Vision** (`google-vision`) — Opt-in (`OCR_ENABLE_GOOGLE_VISION=true`). Sends the preprocessed image to Google Cloud Vision `documentTextDetection`, guarded by a circuit breaker. When `OCR_ESCALATE_REVIEW_TO_GOOGLE_VISION=true` (the default whenever Google Vision is enabled), any local OCR result flagged `needsReview: true` (`quality_check_failed`, `borderline_confidence`, `low_confidence_lines`, `sparse_text`, or `bill_total_mismatch`) is automatically escalated to Google Cloud Vision even if the basic quality gate passed.

Each provider result is normalized to `0..1` confidence, optionally cleaned for strict digit-in-word header lookalikes (`OCR_ENABLE_LEXICON_NORMALIZATION=true`, preserving IDs and numeric values), and checked by `evaluateOCRQuality()`. Fallback stops at the first provider passing the quality gate; if local providers fail, `extractText()` retries local OCR with CLAHE local-contrast preprocessing (`OCR_ENABLE_PREPROCESS_RETRY=true`) before escalating to enabled remote/VLM providers. When `ollama-vlm` or `google-vision` is enabled (`OCR_ENABLE_LINE_FALLBACK=true`), low-confidence lines (`< OCR_LINE_FALLBACK_THRESHOLD`) are cropped with white padding and re-OCRed individually so localized handwritten fields are refined without re-running full-page VLM/GCV OCR.

---

## Security & Privacy Hygiene

- **Service-to-service auth:** Set `OCR_API_KEY` to require `Authorization: Bearer <key>` or `x-api-key: <key>` (validated in constant time before file upload) on `POST /api/ocr` while leaving `GET /health` open for liveness probes.
- **Transport & proxy headers:** Enforce TLS 1.2+ at your reverse proxy/ingress, and optionally set `OCR_TRUST_PROXY=true`, `OCR_REQUIRE_HTTPS=true`, and `OCR_ENABLE_HSTS=true` to reject non-HTTPS `/api/ocr` traffic (`403`) and emit `Strict-Transport-Security`. API responses also set `Cache-Control: no-store, private` and `X-Content-Type-Options: nosniff`.
- **Ephemeral storage & crash cleanup:** Uploads and intermediate page PNGs are never exposed over HTTP (`app.js` mounts no static file routes), are deleted in `finally` blocks on every request, and are swept by `tempCleanupService.js` on startup and every `OCR_TEMP_CLEANUP_INTERVAL_MS`. In Docker Compose, `/tmp` is mounted as a RAM-backed `tmpfs` (`noexec,nosuid`).
- **Minimal external exposure:** All external AI/cloud providers (`OCR_ENABLE_OLLAMA_VLM`, `OCR_ENABLE_GOOGLE_VISION`) are off by default, and extracted text is never written to server progress logs.

---

## Microservice Integration (Main Backend)

`claimsaathi-ocr` runs as an **independent stateless HTTP microservice** behind the Main Backend (`claimsaathi-backend`):

- **Process isolation:** Restarting, rebuilding, or editing `claimsaathi-ocr` does not crash or block Main Backend startup (`main-backend` has no `depends_on` lock on `claimsaathi-ocr` in `docker-compose.yml`). When `claimsaathi-ocr` is temporarily unreachable (`ECONNREFUSED` / `503`), the Main Backend opens a short circuit breaker and defers queued BullMQ OCR jobs until `/health` and `/api/ocr` recover.
- **Endpoints consumed by Main Backend:**
  - `GET /health` → liveness probe (`{ "status": "ok", "service": "claimsaathi-ocr" }`). Docker healthchecks use Node `fetch` (`node -e "fetch(...)"`), because the container image does not bundle `wget`/`curl`.
  - `POST /api/ocr?includeBbox=true&detectSignatures=true` → returns raw text, lines (with nullable `confidence` / `bbox`), optional page dimensions (`imageWidth`/`imageHeight` or `pages[].pageWidth`/`pageHeight`), `signatures`, and `signalsRan`.
- **Auth parity:** If `OCR_API_KEY` is unset in `claimsaathi-ocr/.env`, leave `OCR_API_KEY=` blank in Main Backend `.env`; if set, configure the identical shared secret on both services (`Authorization: Bearer <key>` or `x-api-key`).

---

## Configuration Reference

All variables are optional and documented in [`.env.example`](.env.example):

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP listen port |
| `OCR_ENABLE_TESTER` | `true` | Serve the built-in tester UI at `/` and `/tester` (`"false"` disables it) |
| `OCR_API_KEY` | *(unset)* | Optional shared secret (`Bearer` or `x-api-key`) for `POST /api/ocr` |
| `OCR_TRUST_PROXY` | `false` | Trust `X-Forwarded-*` headers from a TLS-terminating reverse proxy |
| `OCR_REQUIRE_HTTPS` | `false` | Reject non-HTTPS `/api/ocr` requests with `403` |
| `OCR_ENABLE_HSTS` | `false` | Emit `Strict-Transport-Security` header (`max-age=31536000; includeSubDomains`) |
| `OCR_TEMP_MAX_AGE_MS` | `1800000` | Age threshold (30 min) before orphaned temp files in `os.tmpdir()` are swept |
| `OCR_TEMP_CLEANUP_INTERVAL_MS` | `900000` | Periodic stale-temp cleanup interval (15 min) |
| `OCR_MAX_UPLOAD_BYTES` | `26214400` | Max upload size in bytes (25 MB) |
| `OCR_MAX_PDF_PAGES` | `100` | Maximum PDF pages accepted per request |
| `OCR_PDF_SCALE` | `2` | Rasterization scale factor for `pdf-to-img` |
| `OCR_PDF_NATIVE_TEXT` | `true` | Extract embedded text directly from digital PDF pages before OCR |
| `OCR_PDF_NATIVE_MIN_CHARS` | `40` | Minimum native alphanumeric chars required to skip OCR on a PDF page |
| `OCR_STRIP_PDF_HEADERS` | `true` | Strip repeated running headers/footers across 3+ page PDFs |
| `OCR_PREPROCESS_WIDTH` | `1800` | Max width in pixels for Sharp preprocessing (`withoutEnlargement: true`) |
| `OCR_PREPROCESS_PADDING` | `16` | White border padding in pixels added around preprocessed images |
| `OCR_ENABLE_PREPROCESS_RETRY` | `true` | Retry failed OCR using CLAHE local-contrast preprocessing before remote fallback |
| `OCR_MAX_INPUT_PIXELS` | `40000000` | Sharp pixel-limit guard against decompression bombs |
| `OCR_MIN_CONFIDENCE` | `0.5` | Minimum normalized confidence (`0..1`) accepted by quality triage |
| `OCR_MIN_CHARACTERS` | `8` | Minimum alphanumeric character count accepted by quality triage |
| `OCR_REVIEW_CONFIDENCE` | `0.75` | Confidence threshold below which `needsReview` is flagged |
| `OCR_REVIEW_MIN_CHARACTERS` | `25` | Useful character threshold below which `sparse_text` review is flagged |
| `OCR_LINE_MIN_CONFIDENCE` | `0.55` | Line confidence threshold triggering `low_confidence_lines` review |
| `OCR_ENABLE_LINE_FALLBACK` | `true` | Crop and re-OCR low-confidence lines via VLM/GCV when enabled |
| `OCR_LINE_FALLBACK_THRESHOLD` | `0.65` | Line confidence threshold below which line-crop HTR fallback runs |
| `OCR_MAX_LINE_FALLBACKS` | `8` | Maximum low-confidence line crops re-OCRed per page |
| `OCR_ENABLE_LEXICON_NORMALIZATION` | `true` | Fix digit-in-word lookalikes in known claim/bill header words (preserves IDs/numbers) |
| `OCR_INCLUDE_BBOX` | `false` | Set `"true"` to include line `bbox` coordinates by default |
| `OCR_CIRCUIT_BREAKER_THRESHOLD` | `3` | Consecutive failures before cooling down remote/VLM providers |
| `OCR_CIRCUIT_BREAKER_COOLDOWN_MS` | `60000` | Cooldown window in ms when a provider circuit is open |
| `OCR_ENABLE_OLLAMA_VLM` | `false` | Set `"true"` to enable local Ollama VLM fallback |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Ollama server base URL |
| `OLLAMA_VISION_MODEL` | `qwen3-vl:4b` | Vision model name for Ollama fallback |
| `OLLAMA_TIMEOUT_MS` | `60000` | Request timeout in ms for Ollama VLM |
| `OCR_ENABLE_GOOGLE_VISION` | `false` | Set `"true"` to enable Google Cloud Vision as final fallback and review escalation target |
| `OCR_ESCALATE_REVIEW_TO_GOOGLE_VISION` | `true` | Automatically send `needsReview: true` OCR results to Google Cloud Vision when `OCR_ENABLE_GOOGLE_VISION=true` |
| `GOOGLE_APPLICATION_CREDENTIALS` | `credentials/google-credentials.json` | Path to Google Cloud service account key JSON |
| `PADDLE_PYTHON` | `.venv/Scripts/python.exe` (Win) / `.venv/bin/python` | Python executable used to spawn `paddle_worker.py` |
| `PADDLE_MODEL_PROFILE` | `fast` | `"fast"` (English mobile PP-OCRv5 models) or `"default"` |
| `PADDLE_LANG` | `en` | PaddleOCR language code (non-`"en"` switches away from mobile English weights) |
| `PADDLE_CPU_THREADS` | `min(8, cpu_count)` | CPU threads allocated to PaddleOCR |
| `PADDLE_ENABLE_MKLDNN` | `false` | Enable MKL-DNN CPU acceleration (`"true"` / `"false"`) |
| `PADDLE_USE_DOC_ORIENTATION` | `false` | Enable Paddle document orientation classification |
| `PADDLE_USE_TEXTLINE_ORIENTATION` | `false` | Enable Paddle text-line orientation classification |
| `PADDLE_TIMEOUT_MS` | `90000` | Per-page timeout in milliseconds before restarting the Paddle worker |
| `OCR_ENABLE_SIGNATURE_DETECTOR` | `false` | Master switch for `?detectSignatures=true` (when `false`, `detectSignatures=true` is not run and marks `signalsRan.signatures=false`) |
| `OCR_SIGNATURE_MODEL_PATH` | *(unset)* | Local filesystem path to offline ONNX signature detector weights (`model.onnx`) |
| `OCR_SIGNATURE_MIN_CONFIDENCE` | `0.5` | Minimum confidence (`0..1`) for reported signature detections |
| `OCR_SIGNATURE_NMS_IOU` | `0.45` | IoU threshold for Non-Maximum Suppression across candidate signature boxes |
| `OCR_SIGNATURE_TILING` | `auto` | Overlapping half-page tiling mode (`"auto"` runs when full-page sees 4+ signatures, `"always"`, or `"off"`) |
| `OCR_SIGNATURE_MAX_PAGES` | `30` | Maximum PDF pages analyzed per request for signatures; excess pages appear in `signalsRan.signaturePagesSkipped` |
| `TESSERACT_LANG` | `eng` | Language code passed to Tesseract.js `createWorker` |
| `TESSERACT_CACHE_PATH` | Project root | Directory containing/caching `*.traineddata` files |

---

## Tests & Benchmarking

### Automated Tests

```sh
npm test
```

Runs `node --test testing/*.test.js` covering result normalization, safe lexicon normalization, per-line and bill-arithmetic quality checks, provider fallback, CLAHE preprocessing retry, line-crop HTR fallback, image preprocessing cleanup, PDF rasterization/page-limit enforcement, Paddle worker timeout/respawn race isolation, and HTTP API validation/error mapping.

### OCR Benchmark

A small synthetic English benchmark corpus lives in `testing/benchmark-documents/` and `testing/benchmark-manifest.json`. It compares PaddleOCR and Tesseract on identical preprocessed images and reports Character Error Rate (`CER`), Word Accuracy (`wordAcc`), critical field accuracy (`fields` / `fieldAcc`), average and minimum line confidence (`confidence` / `minLineConf`), and elapsed time:

```sh
# Regenerate synthetic benchmark images (optional)
node testing/generate-benchmark-documents.js

# Run benchmark against manifest
npm run benchmark -- testing/benchmark-manifest.json
```

> **Note:** The included corpus is synthetic and smoke-sized only. Before tuning `OCR_MIN_CONFIDENCE` or `OCR_MIN_CHARACTERS` for production, expand the corpus with redacted, permission-cleared insurance documents following [`testing/benchmark-documents/README.md`](testing/benchmark-documents/README.md).
