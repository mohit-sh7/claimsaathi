"""Persistent JSON-lines bridge. Keeps PaddleOCR and optional ONNX signature detector warm."""
import base64
import contextlib
import io
import json
import os
import sys
import time
from pathlib import Path

from PIL import Image

# Allow running both as `python services/ocr/paddle_worker.py` and imported as a module.
_here = Path(__file__).resolve().parent
if str(_here) not in sys.path:
    sys.path.insert(0, str(_here))

from signature_detector import get_signature_detector

# OCR text can contain Unicode characters that Windows cp1252 cannot encode.
# stdout is the JSON-lines protocol channel, so keep it UTF-8 regardless of
# the active console code page; route any encoding edge cases safely.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")

engine = None


def _env_flag(name: str, default: bool = False) -> bool:
    return os.getenv(name, str(default)).strip().lower() == "true"


def _cpu_threads() -> int:
    fallback = min(8, os.cpu_count() or 8)
    raw = os.getenv("PADDLE_CPU_THREADS")
    if not raw:
        return fallback
    try:
        return max(1, int(raw))
    except ValueError:
        return fallback


def _extract_bbox(index: int, rec_boxes, rec_polys):
    if rec_boxes is not None and index < len(rec_boxes):
        box = rec_boxes[index]
        if hasattr(box, "tolist"):
            box = box.tolist()
        if isinstance(box, (list, tuple)) and len(box) == 4:
            return {"x0": round(float(box[0]), 2), "y0": round(float(box[1]), 2), "x1": round(float(box[2]), 2), "y1": round(float(box[3]), 2)}
    if rec_polys is not None and index < len(rec_polys):
        poly = rec_polys[index]
        if hasattr(poly, "tolist"):
            poly = poly.tolist()
        if isinstance(poly, (list, tuple)) and poly:
            xs = [float(pt[0]) for pt in poly]
            ys = [float(pt[1]) for pt in poly]
            return {"x0": round(min(xs), 2), "y0": round(min(ys), 2), "x1": round(max(xs), 2), "y1": round(max(ys), 2)}
    return None


def recognize(image_path: str, include_bbox: bool = False) -> dict:
    global engine
    if not os.path.isfile(image_path):
        raise FileNotFoundError(f"Image not found: {image_path}")

    # Some Paddle versions log to stdout; reserve stdout for protocol JSON.
    with contextlib.redirect_stdout(sys.stderr):
        if engine is None:
            from paddleocr import PaddleOCR

            profile = os.getenv("PADDLE_MODEL_PROFILE", "fast").strip().lower()
            lang = os.getenv("PADDLE_LANG", "en").strip() or "en"
            cpu_threads = _cpu_threads()
            config = {
                "device": "cpu",
                "enable_mkldnn": _env_flag("PADDLE_ENABLE_MKLDNN", False),
                "cpu_threads": cpu_threads,
                "use_doc_orientation_classify": _env_flag("PADDLE_USE_DOC_ORIENTATION", False),
                "use_doc_unwarping": False,
                "use_textline_orientation": _env_flag("PADDLE_USE_TEXTLINE_ORIENTATION", False),
            }
            if profile == "fast" and lang == "en":
                # Lightweight English models; switch to "default" or another PADDLE_LANG to override.
                config.update(
                    text_detection_model_name="PP-OCRv5_mobile_det",
                    text_recognition_model_name="en_PP-OCRv5_mobile_rec",
                )
            else:
                config["lang"] = lang
            model_started = time.perf_counter()
            engine = PaddleOCR(**config)
            print(
                f"Model ready in {time.perf_counter() - model_started:.2f}s (profile={profile}, lang={lang}, cpu_threads={cpu_threads})",
                file=sys.stderr,
                flush=True,
            )
        inference_started = time.perf_counter()
        pages = engine.predict(image_path)
        print(f"Inference completed in {time.perf_counter() - inference_started:.2f}s", file=sys.stderr, flush=True)

    lines = []
    for page in pages:
        data = page.json.get("res", {})
        texts = data.get("rec_texts", [])
        scores = data.get("rec_scores", [])
        rec_boxes = data.get("rec_boxes") if include_bbox else None
        rec_polys = data.get("rec_polys") if include_bbox else None
        for i, text in enumerate(texts):
            if not str(text).strip():
                continue
            entry = {
                "text": text,
                "confidence": float(scores[i]) if i < len(scores) else None,
            }
            if include_bbox:
                entry["bbox"] = _extract_bbox(i, rec_boxes, rec_polys)
            lines.append(entry)

    known = [line["confidence"] for line in lines if line["confidence"] is not None]
    return {
        "text": "\n".join(line["text"] for line in lines),
        "lines": lines,
        "confidence": sum(known) / len(known) if known else None,
    }


def _load_image_and_size(image_path: str | None, image_base64: str | None) -> tuple[Image.Image, int, int]:
    if image_base64:
        raw = base64.b64decode(image_base64)
        with Image.open(io.BytesIO(raw)) as img:
            rgb = img.convert("RGB")
            return rgb, rgb.width, rgb.height
    if image_path:
        if not os.path.isfile(image_path):
            raise FileNotFoundError(f"Image not found: {image_path}")
        with Image.open(image_path) as img:
            rgb = img.convert("RGB")
            return rgb, rgb.width, rgb.height
    raise ValueError("Request must provide 'imagePath' or 'imageBase64'.")


def detect_signatures(
    image_path: str | None = None,
    image_base64: str | None = None,
    min_confidence: float | None = None,
    nms_iou: float | None = None,
) -> dict:
    started = time.perf_counter()
    pil_image, width, height = _load_image_and_size(image_path, image_base64)
    detector = get_signature_detector()
    detections = detector.detect(pil_image, min_confidence=min_confidence, nms_iou=nms_iou)
    elapsed_ms = round((time.perf_counter() - started) * 1000.0, 2)
    print(
        f"Signature detection completed in {elapsed_ms:.1f}ms (detections={len(detections)})",
        file=sys.stderr,
        flush=True,
    )
    return {
        "signatures": detections,
        "imageWidth": width,
        "imageHeight": height,
        "signatureModel": detector.model_name,
        "elapsedMs": elapsed_ms,
    }


for raw in sys.stdin:
    request = {}
    try:
        parsed = json.loads(raw)
        if not isinstance(parsed, dict) or "id" not in parsed:
            raise ValueError("Request must be a JSON object with 'id'.")
        request = parsed
        task = request.get("task", "ocr")
        if task == "signature":
            result = detect_signatures(
                image_path=request.get("imagePath"),
                image_base64=request.get("imageBase64"),
                min_confidence=request.get("minConfidence"),
                nms_iou=request.get("nmsIou"),
            )
            response = {"id": request["id"], "result": result}
        else:
            if "imagePath" not in request:
                raise ValueError("OCR request must include 'imagePath'.")
            include_bbox = bool(request.get("includeBbox", False))
            result = recognize(request["imagePath"], include_bbox=include_bbox)
            if request.get("detectSignatures"):
                try:
                    sig_res = detect_signatures(
                        image_path=request["imagePath"],
                        min_confidence=request.get("minConfidence"),
                        nms_iou=request.get("nmsIou"),
                    )
                    result["signatures"] = sig_res["signatures"]
                    result["imageWidth"] = sig_res["imageWidth"]
                    result["imageHeight"] = sig_res["imageHeight"]
                    result["signatureModel"] = sig_res["signatureModel"]
                    result["signatureElapsedMs"] = sig_res["elapsedMs"]
                except Exception as sig_error:
                    result["signatureError"] = f"{type(sig_error).__name__}: {sig_error}"
            response = {"id": request["id"], "result": result}
    except Exception as error:  # return per-request errors and keep the worker alive
        response = {
            "id": request.get("id") if isinstance(request, dict) else None,
            "error": f"{type(error).__name__}: {error}",
        }
    print(json.dumps(response, ensure_ascii=False), flush=True)
