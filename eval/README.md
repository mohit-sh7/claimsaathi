# ClaimSaathi Evaluation Harness (`eval/`)

This harness measures the real accuracy of ClaimSaathi's two core document-audit models:
1. **Signature Detection** (`npm run eval:signature`) — runs labelled page scans/PDFs through `ocr-service`'s `extractDocument` pipeline and reports page-level Precision, Recall, and F1 for signature presence, plus optional box-level Precision, Recall, and F1 at `IoU >= 0.5`.
2. **Non-Payable Matching** (`npm run eval:nonpayable`) — runs labelled hospital bill line items through `matchNonPayableRule` (deterministic Annexure I rules only) and separately through rules + LLM (`classifyUnmatchedNonPayablesWithLlm`), reporting Precision, Recall, F1, false positives, and false negatives.

Results are written to [`RESULTS.md`](./RESULTS.md) with dataset counts, run date, and explicit `SYNTHETIC` vs `REAL` labels.

---

## Important Note on Real vs Synthetic Data

- **`eval/synthetic/`** contains a tiny, clearly labelled **SYNTHETIC DATA — CI SMOKE TEST ONLY** dataset. Numbers measured on `eval/synthetic/` prove the evaluation scripts run end-to-end; they are **never** a substitute for real-world clinical accuracy benchmarks.
- **`eval/real/`** is git-ignored (`.gitignore` ignores `eval/real/*` while keeping `eval/real/.gitkeep`).
- **You must supply 50–100 real, redacted, permission-cleared documents** in `eval/real/manifest.json` before quoting real-world Precision, Recall, or F1 metrics or calibrating readiness tiers.

---

## Redaction Checklist (Before Placing Any Document in `eval/real/`)

Before copying any real claim document or bill text into `eval/real/`:
1. Confirm written patient/hospital permission or institutional ethical clearance for offline evaluation.
2. Visually black out (permanent redaction, not translucent highlighter) and scrub from OCR text/manifests:
   - Patient full name, relative names, and signatures' associated printed names if identifiable
   - Aadhaar number, PAN, ABHA/Health ID, UHID, and Policy number
   - Mobile numbers, email addresses, and residential street addresses
   - Date of birth, hospital MRD/IPD registration numbers, and bank account/IFSC details
3. Keep files inside `eval/real/` ONLY — never commit `eval/real/` assets or move unredacted scans to tracked folders.

---

## Manifest Schema (`manifest.json`)

```json
{
  "datasetName": "claimsaathi-real-v1",
  "datasetType": "REAL",
  "documents": [
    {
      "id": "hosp-bill-001",
      "filePath": "docs/hosp-bill-001.png",
      "docType": "itemized_bill",
      "coordinateSpace": "normalized",
      "pages": [
        {
          "page": 1,
          "hasSignature": true,
          "boxes": [
            { "x0": 0.55, "y0": 0.76, "x1": 0.88, "y1": 0.86 }
          ]
        }
      ],
      "billLines": [
        {
          "description": "Disposable Examination Gloves (1 Pair)",
          "isNonPayable": true,
          "expectedListNumber": 2,
          "expectedItemName": "Gloves (Examination / Disposable)"
        },
        {
          "description": "CT Scan Brain Plain",
          "isNonPayable": false,
          "expectedListNumber": null,
          "expectedItemName": null
        }
      ]
    }
  ]
}
```

- `coordinateSpace`: `"normalized"` (`0..1` coordinates relative to page width/height, recommended) or `"pixels"`.
- `boxes` is optional per page; when omitted, `eval:signature` still computes page-level `hasSignature` Precision/Recall/F1 and reports box-level evaluation as skipped for unboxed pages.
- `billLines` may appear inside each document or in a top-level `billLines` array in `manifest.json`.

---

## Running the Harness

From the repository root:

```bash
npm run eval:signature
npm run eval:nonpayable
```

To fail-safe check only real data (`eval/real/manifest.json`):

```bash
node eval/runSignatureEval.mjs --real-only
npx --prefix backend tsx eval/runNonPayableEval.ts --real-only
```

If `eval/real/manifest.json` does not exist or has zero documents, both scripts print a clear message and exit cleanly without fabricating any results.
