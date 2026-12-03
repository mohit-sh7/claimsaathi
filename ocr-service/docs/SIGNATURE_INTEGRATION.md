# Main Backend Integration Addendum: Handwritten Signature Detection

This addendum extends [`ClaimSaathi_OCR_Backend_Integration_Guide.pdf`](ClaimSaathi_OCR_Backend_Integration_Guide.pdf) with the optional `?detectSignatures=true` signal on `POST /api/ocr`.

## Design Boundary

- `claimsaathi-ocr` **only reports** visual signature bounding boxes and confidence scores (`0..1`).
- It **never** decides whether a signature is required, whose signature it is, or whether a claim is complete. All claim completeness and signer rules stay in the Main Backend.
- When `detectSignatures` is omitted or `false`, the response schema is **identical** to prior versions.

---

## Request

- **Endpoint:** `POST /api/ocr?detectSignatures=true` (or multipart form field `detectSignatures=true`; default `false`).
- Can be combined with `?includeBbox=true`.

---

## Response Contract (Additive Fields When `detectSignatures=true`)

### Single Image (`200 OK`)

```json
{
  "text": "Policy number: CS-2048-7316\nSignature:",
  "lines": [
    { "text": "Policy number: CS-2048-7316", "confidence": 0.981, "bbox": { "x0": 48, "y0": 40, "x1": 420, "y1": 74 } }
  ],
  "confidence": 0.981,
  "source": "paddle",
  "needsReview": false,
  "reviewReasons": [],
  "imageWidth": 832,
  "imageHeight": 1032,
  "signatures": [
    {
      "page": 1,
      "bbox": { "x0": 444.1, "y0": 771.48, "x1": 700.47, "y1": 851.14 },
      "confidence": 0.8059
    }
  ],
  "signalsRan": {
    "signatures": true,
    "signaturePagesSkipped": [],
    "signatureModel": "yolos-base-signature-detection-ONNX (uint8)",
    "signatureMinConfidence": 0.5
  }
}
```

### Multi-Page PDF (`200 OK`)

Each `pages[i]` adds `pageWidth`, `pageHeight` (the pixel coordinate space of `lines[].bbox` on that page), and `signatures` (for analyzed pages). The top level includes flattened `signatures` and `signalsRan`:

```json
{
  "text": "...",
  "lines": [...],
  "confidence": 0.96,
  "source": "mixed",
  "needsReview": false,
  "reviewReasons": [],
  "pages": [
    {
      "page": 1,
      "text": "...",
      "lines": [...],
      "confidence": 1,
      "source": "pdf-text",
      "needsReview": false,
      "reviewReasons": [],
      "pageWidth": 1191,
      "pageHeight": 1684,
      "signatures": [
        { "bbox": { "x0": 710.5, "y0": 1390.2, "x1": 1020.4, "y1": 1485.0 }, "confidence": 0.89 }
      ]
    }
  ],
  "pageCount": 1,
  "signatures": [
    { "page": 1, "bbox": { "x0": 710.5, "y0": 1390.2, "x1": 1020.4, "y1": 1485.0 }, "confidence": 0.89 }
  ],
  "signalsRan": {
    "signatures": true,
    "signaturePagesSkipped": [],
    "signatureModel": "yolos-base-signature-detection-ONNX (uint8)",
    "signatureMinConfidence": 0.5
  }
}
```

---

## Main Backend Handling Rules

1. **Always check `signalsRan.signatures` first:**
   - `signalsRan.signatures === true` and `signatures.length === 0`: detection ran cleanly and found no signature.
   - `signalsRan.signatures === false`: detector was disabled (`OCR_ENABLE_SIGNATURE_DETECTOR=false`), failed to load, or errored on a page. `signatures` is **omitted**, and `reviewReasons` contains `"signature_detector_unavailable"`. Treat signature presence as **unknown**, not absent.
2. **Check `signalsRan.signaturePagesSkipped`:**
   - Any PDF page number `> OCR_SIGNATURE_MAX_PAGES` (default `30`) is skipped for signature detection and listed here.
3. **Never infer claim rejection from `reviewReasons`:**
   - Missing signatures (`signatures: []`) do **not** emit any `reviewReasons`.
4. **Coordinate alignment:**
   - `signatures[].bbox` (`{ x0, y0, x1, y1 }`) is always in the exact same pixel coordinate space as `lines[].bbox` on that page (`imageWidth × imageHeight` for images, `pages[i].pageWidth × pages[i].pageHeight` for PDFs).
5. **Nullable fields & microservice outages:**
   - `confidence`, `bbox`, `imageWidth`/`imageHeight`, `pages[i].pageWidth`/`pageHeight`, and `signalsRan.signatureModel` can be `null` depending on provider/detector availability; Main Backend parsers must accept `null` instead of failing schema validation.
   - If `claimsaathi-ocr` is restarting or temporarily unreachable (`ECONNREFUSED` / `503`), the Main Backend should open a circuit breaker and defer the BullMQ OCR job rather than marking the claim failed or stopping the API server.
