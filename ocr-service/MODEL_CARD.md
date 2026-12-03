# Signature Detector Model Card

## Model Selection & License Review

### Evaluated Primary Candidate (Not Used)
- **Repository:** `tech4humans/yolov8s-signature-detector` (Hugging Face)
- **Gated:** **Yes** — requires Hugging Face login and acceptance of repository terms before listing or downloading weights.
- **License:** Split licensing — training/deployment scripts and dataset references are `Apache-2.0`, while the **fine-tuned model weights are `AGPL-3.0`** (inherited from Ultralytics YOLOv8).
- **Decision:** **Excluded** for commercial microservice deployment due to `AGPL-3.0` obligations on the weights/Ultralytics runtime.

### Selected Model
- **Upstream Model:** [`mdefrance/yolos-base-signature-detection`](https://huggingface.co/mdefrance/yolos-base-signature-detection)
- **ONNX Distribution:** [`onnx-community/yolos-base-signature-detection-ONNX`](https://huggingface.co/onnx-community/yolos-base-signature-detection-ONNX)
- **Gated:** **No** — publicly downloadable without gated access.
- **License:** **`Apache-2.0`** (both upstream PyTorch model and ONNX conversion), suitable for commercial deployment.
- **Training Data:** Fine-tuned from `hustvl/yolos-base` on the `tech4humans/signature-detection` dataset.

---

## Technical Specification

- **Architecture:** `YolosForObjectDetection` (Vision Transformer object detector, DETR-style bipartite queries).
- **Runtime:** CPU ONNX Runtime (`onnxruntime`, `CPUExecutionProvider`). No `torch` or `ultralytics` in the runtime image.
- **Target Class:** `0 -> "signature"` (plus background/no-object logit).
- **Expected ONNX Inputs:**
  - `pixel_values`: `float32` tensor of shape `(1, 3, H, W)` (letterboxed RGB image normalized with ImageNet mean `[0.485, 0.456, 0.406]` and std `[0.229, 0.224, 0.225]`).
- **Expected ONNX Outputs:**
  - `logits`: `float32` tensor of shape `(1, num_queries, num_classes + 1)`
  - `pred_boxes`: `float32` tensor of shape `(1, num_queries, 4)` in normalized `[cx, cy, w, h]` coordinates relative to the letterboxed input tensor.
- **Post-processing:**
  1. Softmax over `logits` along the class axis; keep queries where foreground signature probability `>= OCR_SIGNATURE_MIN_CONFIDENCE` (default `0.5`).
  2. Convert `[cx, cy, w, h]` from letterboxed space back to original page pixel coordinates `{ x0, y0, x1, y1 }` by undoing letterbox padding and scale.
  3. On dense pages (`OCR_SIGNATURE_TILING=auto`, triggering when full-page RGB pass finds `>= 4` candidates), run 2 overlapping half-page passes and drop merged multi-signature super-boxes before applying IoU + IoS Non-Maximum Suppression (`OCR_SIGNATURE_NMS_IOU`, default `0.45`).

---

## Offline Packaging & Deployment

- Weights are **not** committed to this repository.
- Download and verify the ONNX artifact once in an environment with network access using:
  ```sh
  python scripts/export_signature_model.py --output-dir models/signature-detector
  ```
- Mount or copy the resulting `.onnx` file into the runtime container and set:
  - `OCR_ENABLE_SIGNATURE_DETECTOR=true`
  - `OCR_SIGNATURE_MODEL_PATH=/app/models/signature-detector/model.onnx` (or mounted volume path)
- At runtime, the service never performs network calls or downloads weights.

---

## Scope, Intended Use & Limitations

- **Intended Use:** Detects visual handwritten-signature regions on claim forms, hospital bills, and scanned PDFs and returns pixel bounding boxes + confidence scores.
- **Out of Scope:** Does **not** verify signer identity, compare signatures, determine whether a signature is legally required, or decide claim completeness.
- **Known Limitations:** Trained primarily on document signature crops/pages (`tech4humans/signature-detection`). Heavy stamps, dense cursive paragraphs, or ruled boxes can occasionally trigger false positives if `OCR_SIGNATURE_MIN_CONFIDENCE` is set too low; calibrate thresholds using `npm run benchmark` against labelled claim documents.
