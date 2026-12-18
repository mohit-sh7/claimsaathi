# ClaimSaathi Cloudflare Workers Backend (`cloudflare-backend/`)

Hono REST API + Cloudflare Queues OCR consumer running on Cloudflare Workers, connected to Render PostgreSQL via **Cloudflare Hyperdrive**, **Workers KV** for OTP/rate-limit state, and **AES-256-GCM** encrypted document storage (`encrypted_objects` table in PostgreSQL, or optional R2 `VAULT_R2` binding).

## Bindings (`wrangler.jsonc`)

- **`HYPERDRIVE`** (`claimsaathi-hyperdrive`): Connects to Render PostgreSQL (`claimsaathi-db`) with pooling enabled and caching disabled (`caching.disabled = true`).
- **`CLAIMSAATHI_KV`** (`claimsaathi-kv-prod`): Stores HMAC-hashed OTPs (5-minute TTL), OTP per-target cooldowns/daily caps, and per-IP rate limits.
- **`OCR_QUEUE`** (`claimsaathi-ocr-queue`): Asynchronous queue decoupling document upload (`POST /api/claims/:claimId/documents`) from remote OCR processing on `claimsaathi-ocr-mohit`.
- **`VAULT_R2`** *(optional)*: When R2 is enabled on the Cloudflare account, binds an R2 bucket; otherwise AES-256-GCM encrypted ciphertexts are stored durably in PostgreSQL `encrypted_objects`.

## Secrets (Configured via Wrangler / Cloudflare API — never committed)

`JWT_SECRET`, `OTP_HMAC_SECRET`, `PREVIEW_TOKEN_SECRET`, `LOCAL_STORAGE_ENC_KEY`, `OCR_API_KEY`, `GEMINI_API_KEY`, `RESEND_API_KEY`, `RESEND_FROM`.

## Scripts

```bash
npm run lint     # tsc --noEmit
npm run build    # Bundle with esbuild (node build.mjs -> dist/worker.js)
npm test         # Run Worker unit & contract tests (tsx --test tests/*.test.ts)
npm run dry-run  # wrangler deploy --dry-run
npm run deploy   # Build and deploy Worker + Queue consumer
```
