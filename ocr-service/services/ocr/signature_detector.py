"""
Swappable ONNX Runtime signature detector behind `detect(page_image) -> [{bbox, confidence}]`.

Supports Apache-2.0 YOLOS (`mdefrance/yolos-base-signature-detection` / `onnx-community/yolos-base-signature-detection-ONNX`)
as well as standard YOLO single-tensor ONNX outputs, using CPU ONNX Runtime with zero network calls at runtime.
"""

from __future__ import annotations

import io
import json
import os
from pathlib import Path
from typing import Any, Sequence

import numpy as np
from PIL import Image

IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)
DEFAULT_INPUT_SIZE = (640, 640)


def _env_float(name: str, default: float) -> float:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def _load_pil_image(page_image: Any) -> Image.Image:
    if isinstance(page_image, Image.Image):
        return page_image.convert("RGB")
    if isinstance(page_image, (bytes, bytearray, memoryview)):
        with Image.open(io.BytesIO(bytes(page_image))) as img:
            return img.convert("RGB")
    if isinstance(page_image, np.ndarray):
        arr = page_image
        if arr.ndim == 2:
            return Image.fromarray(arr.astype(np.uint8), mode="L").convert("RGB")
        if arr.ndim == 3 and arr.shape[2] >= 3:
            return Image.fromarray(arr[:, :, :3].astype(np.uint8), mode="RGB")
        raise ValueError(f"Unsupported ndarray shape for signature detection: {arr.shape}")
    if isinstance(page_image, (str, Path)):
        path = Path(page_image)
        if not path.is_file():
            raise FileNotFoundError(f"Image not found: {path}")
        with Image.open(path) as img:
            return img.convert("RGB")
    raise TypeError(f"Unsupported page_image type: {type(page_image).__name__}")


def letterbox_image(
    image: Image.Image,
    target_size: tuple[int, int] = DEFAULT_INPUT_SIZE,
    fill_color: tuple[int, int, int] = (255, 255, 255),
) -> tuple[Image.Image, dict[str, Any]]:
    """Resize `image` preserving aspect ratio and pad onto a `target_size` (W, H) canvas."""
    orig_w, orig_h = image.size
    target_w, target_h = int(target_size[0]), int(target_size[1])
    if orig_w <= 0 or orig_h <= 0:
        raise ValueError("Input image has zero dimensions.")
    if target_w <= 0 or target_h <= 0:
        raise ValueError("Target letterbox size must be positive.")

    scale = min(target_w / orig_w, target_h / orig_h)
    new_w = max(1, int(round(orig_w * scale)))
    new_h = max(1, int(round(orig_h * scale)))

    resized = image.resize((new_w, new_h), Image.Resampling.BILINEAR)
    canvas = Image.new("RGB", (target_w, target_h), fill_color)
    pad_x = (target_w - new_w) // 2
    pad_y = (target_h - new_h) // 2
    canvas.paste(resized, (pad_x, pad_y))

    meta = {
        "orig_w": orig_w,
        "orig_h": orig_h,
        "target_w": target_w,
        "target_h": target_h,
        "scale_x": new_w / orig_w,
        "scale_y": new_h / orig_h,
        "pad_x": pad_x,
        "pad_y": pad_y,
    }
    return canvas, meta


def unletterbox_box(
    box: Sequence[float],
    meta: dict[str, Any],
) -> dict[str, float] | None:
    """Map `[x0, y0, x1, y1]` from letterboxed pixel coordinates back to original page pixels."""
    lx0, ly0, lx1, ly1 = [float(v) for v in box]
    pad_x = float(meta["pad_x"])
    pad_y = float(meta["pad_y"])
    scale_x = float(meta["scale_x"])
    scale_y = float(meta["scale_y"])
    orig_w = float(meta["orig_w"])
    orig_h = float(meta["orig_h"])

    x0 = max(0.0, min(orig_w, (lx0 - pad_x) / scale_x))
    y0 = max(0.0, min(orig_h, (ly0 - pad_y) / scale_y))
    x1 = max(0.0, min(orig_w, (lx1 - pad_x) / scale_x))
    y1 = max(0.0, min(orig_h, (ly1 - pad_y) / scale_y))

    if x1 - x0 < 1.0 or y1 - y0 < 1.0:
        return None
    return {
        "x0": round(x0, 2),
        "y0": round(y0, 2),
        "x1": round(x1, 2),
        "y1": round(y1, 2),
    }


def compute_iou(box_a: dict[str, float], box_b: dict[str, float]) -> float:
    ix0 = max(box_a["x0"], box_b["x0"])
    iy0 = max(box_a["y0"], box_b["y0"])
    ix1 = min(box_a["x1"], box_b["x1"])
    iy1 = min(box_a["y1"], box_b["y1"])
    inter = max(0.0, ix1 - ix0) * max(0.0, iy1 - iy0)
    if inter <= 0.0:
        return 0.0
    area_a = max(0.0, box_a["x1"] - box_a["x0"]) * max(0.0, box_a["y1"] - box_a["y0"])
    area_b = max(0.0, box_b["x1"] - box_b["x0"]) * max(0.0, box_b["y1"] - box_b["y0"])
    union = area_a + area_b - inter
    return inter / union if union > 0.0 else 0.0


def compute_ios(box_a: dict[str, float], box_b: dict[str, float]) -> float:
    """Intersection over Smaller box area (catches clipped half-signature boxes inside full detections)."""
    ix0 = max(box_a["x0"], box_b["x0"])
    iy0 = max(box_a["y0"], box_b["y0"])
    ix1 = min(box_a["x1"], box_b["x1"])
    iy1 = min(box_a["y1"], box_b["y1"])
    inter = max(0.0, ix1 - ix0) * max(0.0, iy1 - iy0)
    if inter <= 0.0:
        return 0.0
    smaller = min(
        max(0.0, box_a["x1"] - box_a["x0"]) * max(0.0, box_a["y1"] - box_a["y0"]),
        max(0.0, box_b["x1"] - box_b["x0"]) * max(0.0, box_b["y1"] - box_b["y0"]),
    )
    return inter / smaller if smaller > 0.0 else 0.0


def _box_area(box: dict[str, float]) -> float:
    return max(0.0, box["x1"] - box["x0"]) * max(0.0, box["y1"] - box["y0"])


def _containment(outer: dict[str, float], inner: dict[str, float]) -> float:
    inner_area = _box_area(inner)
    if inner_area <= 0.0:
        return 0.0
    ix0 = max(outer["x0"], inner["x0"])
    iy0 = max(outer["y0"], inner["y0"])
    ix1 = min(outer["x1"], inner["x1"])
    iy1 = min(outer["y1"], inner["y1"])
    inter = max(0.0, ix1 - ix0) * max(0.0, iy1 - iy0)
    return inter / inner_area


def drop_oversized_watermark_boxes(
    detections: list[dict[str, Any]],
    img_width: int,
    img_height: int,
) -> list[dict[str, Any]]:
    """Drop oversized boxes (>10% page area with height >20%, or >35% height) caused by watermarks."""
    page_area = float(max(1, img_width * img_height))
    kept: list[dict[str, Any]] = []
    for det in detections:
        bbox = det.get("bbox")
        if not isinstance(bbox, dict):
            continue
        bw = max(0.0, float(bbox["x1"]) - float(bbox["x0"]))
        bh = max(0.0, float(bbox["y1"]) - float(bbox["y0"]))
        h_ratio = bh / max(1.0, float(img_height))
        area_ratio = (bw * bh) / page_area
        if (area_ratio > 0.10 and h_ratio > 0.20) or h_ratio > 0.35:
            continue
        kept.append(det)
    return kept


def drop_merged_superboxes(detections: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    Drop coarse multi-signature boxes that wrap >= 2 distinct, mostly non-overlapping
    smaller signature detections (e.g. vertically touching signatures on dense forms).
    """
    if len(detections) < 3:
        return detections

    keep: list[dict[str, Any]] = []
    for i, outer in enumerate(detections):
        outer_area = _box_area(outer["bbox"])
        if outer_area <= 0.0:
            continue
        children = []
        for j, inner in enumerate(detections):
            if i == j:
                continue
            inner_area = _box_area(inner["bbox"])
            if inner_area <= 0.0 or inner_area > 0.78 * outer_area:
                continue
            if _containment(outer["bbox"], inner["bbox"]) >= 0.70:
                children.append(inner)

        is_superbox = False
        for a_idx in range(len(children)):
            for b_idx in range(a_idx + 1, len(children)):
                if compute_iou(children[a_idx]["bbox"], children[b_idx]["bbox"]) < 0.30:
                    is_superbox = True
                    break
            if is_superbox:
                break

        if not is_superbox:
            keep.append(outer)
    return keep


def filter_redundant_tile_detections(
    full_candidates: list[dict[str, Any]],
    tiled_candidates: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """
    Merge full-page and tiled candidates:
    1. Run super-box splitting first so multi-signature full boxes yield to individual tile boxes.
    2. Drop tile detections clipped at an internal cut boundary if they overlap a surviving full box.
    3. Drop remaining tile duplicates that are already >= 40% covered by surviving full-page boxes.
    """
    tagged = [({**f, "_origin": "full"}) for f in full_candidates] + [({**t, "_origin": "tile"}) for t in tiled_candidates]
    unmerged = drop_merged_superboxes(tagged)

    surviving_full = [d for d in unmerged if d.get("_origin") == "full"]
    result: list[dict[str, Any]] = [
        {k: v for k, v in f.items() if not k.startswith("_")} for f in surviving_full
    ]

    for t in unmerged:
        if t.get("_origin") != "tile":
            continue
        if t.get("_touches_internal_cut") and any(
            compute_iou(t["bbox"], f["bbox"]) >= 0.25 or compute_ios(t["bbox"], f["bbox"]) >= 0.45
            for f in surviving_full
        ):
            continue
        t_area = _box_area(t["bbox"])
        if t_area <= 0.0:
            continue
        covered_by_full = 0.0
        for f in surviving_full:
            ix0 = max(t["bbox"]["x0"], f["bbox"]["x0"])
            iy0 = max(t["bbox"]["y0"], f["bbox"]["y0"])
            ix1 = min(t["bbox"]["x1"], f["bbox"]["x1"])
            iy1 = min(t["bbox"]["y1"], f["bbox"]["y1"])
            covered_by_full += max(0.0, ix1 - ix0) * max(0.0, iy1 - iy0)
        if covered_by_full / t_area >= 0.40:
            continue
        if any(
            compute_iou(t["bbox"], f["bbox"]) >= 0.30 or compute_ios(t["bbox"], f["bbox"]) >= 0.40
            for f in surviving_full
        ):
            continue
        result.append({k: v for k, v in t.items() if not k.startswith("_")})

    return result


def non_max_suppression(
    detections: list[dict[str, Any]],
    iou_threshold: float = 0.45,
    ios_threshold: float = 0.65,
) -> list[dict[str, Any]]:
    """Greedy IoU + IoS Non-Maximum Suppression over `[{'bbox': {...}, 'confidence': float}]`."""
    if not detections:
        return []
    ordered = sorted(detections, key=lambda d: float(d["confidence"]), reverse=True)
    kept: list[dict[str, Any]] = []
    for candidate in ordered:
        if all(
            compute_iou(candidate["bbox"], existing["bbox"]) <= iou_threshold
            and compute_ios(candidate["bbox"], existing["bbox"]) <= ios_threshold
            for existing in kept
        ):
            kept.append(candidate)
    return kept


def _softmax(x: np.ndarray, axis: int = -1) -> np.ndarray:
    shifted = x - np.max(x, axis=axis, keepdims=True)
    exp = np.exp(shifted)
    return exp / np.sum(exp, axis=axis, keepdims=True)


def decode_yolos_outputs(
    logits: np.ndarray,
    pred_boxes: np.ndarray,
    meta: dict[str, Any],
    min_confidence: float = 0.5,
    signature_class_id: int = 0,
) -> list[dict[str, Any]]:
    """Decode DETR/YOLOS `(logits, pred_boxes)` tensors into unletterboxed detections."""
    logits_arr = np.asarray(logits, dtype=np.float32)
    boxes_arr = np.asarray(pred_boxes, dtype=np.float32)
    if logits_arr.ndim == 3:
        logits_arr = logits_arr[0]
    if boxes_arr.ndim == 3:
        boxes_arr = boxes_arr[0]

    probs = _softmax(logits_arr, axis=-1)
    scores = probs[:, signature_class_id]
    target_w = float(meta["target_w"])
    target_h = float(meta["target_h"])

    detections: list[dict[str, Any]] = []
    for idx in range(len(scores)):
        conf = float(scores[idx])
        if conf < min_confidence:
            continue
        cx, cy, w, h = [float(v) for v in boxes_arr[idx]]
        lx0 = (cx - w / 2.0) * target_w
        ly0 = (cy - h / 2.0) * target_h
        lx1 = (cx + w / 2.0) * target_w
        ly1 = (cy + h / 2.0) * target_h
        bbox = unletterbox_box((lx0, ly0, lx1, ly1), meta)
        if bbox is not None:
            detections.append({"bbox": bbox, "confidence": round(conf, 4)})
    return detections


def decode_yolo_outputs(
    output: np.ndarray,
    meta: dict[str, Any],
    min_confidence: float = 0.5,
    signature_class_id: int = 0,
) -> list[dict[str, Any]]:
    """Decode single-tensor YOLO ONNX outputs (`[1, 5, N]`, `[1, N, 5]`, or `[1, N, 6]`)."""
    arr = np.asarray(output, dtype=np.float32)
    if arr.ndim == 3:
        arr = arr[0]
    if arr.ndim != 2:
        raise ValueError(f"Unsupported YOLO output rank: {arr.ndim}")
    if arr.shape[0] in (5, 6) and arr.shape[1] > arr.shape[0]:
        arr = arr.T

    cols = arr.shape[1]
    target_w = float(meta["target_w"])
    target_h = float(meta["target_h"])
    detections: list[dict[str, Any]] = []

    for row in arr:
        if cols == 6:
            # Post-NMS Ultralytics export style: [x0, y0, x1, y1, conf, cls]
            x0, y0, x1, y1, conf, cls_id = [float(v) for v in row[:6]]
            if int(round(cls_id)) != signature_class_id or conf < min_confidence:
                continue
            if max(x0, y0, x1, y1) <= 1.5:
                x0, y0, x1, y1 = x0 * target_w, y0 * target_h, x1 * target_w, y1 * target_h
            bbox = unletterbox_box((x0, y0, x1, y1), meta)
        elif cols >= 5:
            cx, cy, w, h = [float(v) for v in row[:4]]
            cls_scores = row[4:]
            conf = float(cls_scores[signature_class_id]) if signature_class_id < len(cls_scores) else float(cls_scores[0])
            if conf < min_confidence:
                continue
            if max(cx, cy, w, h) <= 1.5:
                cx, cy, w, h = cx * target_w, cy * target_h, w * target_w, h * target_h
            bbox = unletterbox_box((cx - w / 2.0, cy - h / 2.0, cx + w / 2.0, cy + h / 2.0), meta)
        else:
            continue

        if bbox is not None:
            detections.append({"bbox": bbox, "confidence": round(conf, 4)})
    return detections


class SignatureDetector:
    """Lazy-loading CPU ONNX Runtime signature detector."""

    def __init__(
        self,
        model_path: str | Path | None = None,
        min_confidence: float | None = None,
        nms_iou: float | None = None,
        cpu_threads: int | None = None,
    ) -> None:
        raw_path = model_path if model_path is not None else os.getenv("OCR_SIGNATURE_MODEL_PATH", "").strip()
        self.model_path = Path(raw_path) if raw_path else None
        self.min_confidence = (
            float(min_confidence)
            if min_confidence is not None
            else _env_float("OCR_SIGNATURE_MIN_CONFIDENCE", 0.5)
        )
        self.nms_iou = float(nms_iou) if nms_iou is not None else _env_float("OCR_SIGNATURE_NMS_IOU", 0.45)
        self.cpu_threads = cpu_threads
        self._session = None
        self._input_name = None
        self._output_names: list[str] = []
        self._input_size = DEFAULT_INPUT_SIZE
        self._mean = IMAGENET_MEAN
        self._std = IMAGENET_STD
        self._use_imagenet_norm = True
        self._signature_class_id = 0
        self._model_label = "yolos-base-signature-detection-ONNX"

    @property
    def model_name(self) -> str:
        self._ensure_loaded()
        return self._model_label

    def _load_sidecar_metadata(self, model_path: Path) -> None:
        parent = model_path.parent
        info_path = parent / "model_info.json"
        if info_path.is_file():
            try:
                info = json.loads(info_path.read_text(encoding="utf-8"))
                repo_id = info.get("repoId") or "signature-detector"
                variant = info.get("variant")
                self._model_label = f"{repo_id.split('/')[-1]} ({variant})" if variant else repo_id.split("/")[-1]
            except Exception:
                pass

        config_path = parent / "config.json"
        if config_path.is_file():
            try:
                cfg = json.loads(config_path.read_text(encoding="utf-8"))
                label2id = cfg.get("label2id") or {}
                if "signature" in label2id:
                    self._signature_class_id = int(label2id["signature"])
                model_type = cfg.get("model_type")
                if model_type and model_type != "yolos":
                    self._use_imagenet_norm = False
            except Exception:
                pass

        preproc_path = parent / "preprocessor_config.json"
        if preproc_path.is_file():
            try:
                pre = json.loads(preproc_path.read_text(encoding="utf-8"))
                size = pre.get("size") or {}
                if isinstance(size, dict) and size.get("width") and size.get("height"):
                    self._input_size = (int(size["width"]), int(size["height"]))
                if pre.get("image_mean") and pre.get("image_std"):
                    self._mean = np.array(pre["image_mean"], dtype=np.float32)
                    self._std = np.array(pre["image_std"], dtype=np.float32)
                    self._use_imagenet_norm = bool(pre.get("do_normalize", True))
            except Exception:
                pass

    def _ensure_loaded(self) -> None:
        if self._session is not None:
            return
        if self.model_path is None or not str(self.model_path):
            raise RuntimeError("OCR_SIGNATURE_MODEL_PATH is not configured.")
        if not self.model_path.is_file():
            raise FileNotFoundError(f"Signature ONNX model not found at {self.model_path}")

        import onnxruntime as ort

        self._load_sidecar_metadata(self.model_path)
        sess_opts = ort.SessionOptions()
        if self.cpu_threads and self.cpu_threads > 0:
            sess_opts.intra_op_num_threads = self.cpu_threads

        session = ort.InferenceSession(
            str(self.model_path),
            sess_options=sess_opts,
            providers=["CPUExecutionProvider"],
        )
        inputs = session.get_inputs()
        if not inputs:
            raise RuntimeError("Signature ONNX model defines no inputs.")
        self._input_name = inputs[0].name
        shape = inputs[0].shape
        if len(shape) == 4 and isinstance(shape[2], int) and isinstance(shape[3], int):
            self._input_size = (int(shape[3]), int(shape[2]))
        self._output_names = [o.name for o in session.get_outputs()]
        self._session = session

    def _preprocess(self, image: Image.Image) -> tuple[np.ndarray, dict[str, Any]]:
        canvas, meta = letterbox_image(image, self._input_size, fill_color=(255, 255, 255))
        arr = np.asarray(canvas, dtype=np.float32) / 255.0
        if self._use_imagenet_norm:
            arr = (arr - self._mean) / self._std
        tensor = np.transpose(arr, (2, 0, 1))[None, :, :, :].astype(np.float32)
        return tensor, meta

    def _detect_single(
        self,
        pil_image: Image.Image,
        conf_thresh: float,
    ) -> list[dict[str, Any]]:
        tensor, meta = self._preprocess(pil_image)
        raw_outputs = self._session.run(self._output_names, {self._input_name: tensor})
        output_map = dict(zip(self._output_names, raw_outputs))

        if "logits" in output_map and "pred_boxes" in output_map:
            return decode_yolos_outputs(
                output_map["logits"],
                output_map["pred_boxes"],
                meta,
                min_confidence=conf_thresh,
                signature_class_id=self._signature_class_id,
            )
        if len(raw_outputs) >= 2 and raw_outputs[0].shape[-1] <= 10 and raw_outputs[1].shape[-1] == 4:
            return decode_yolos_outputs(
                raw_outputs[0],
                raw_outputs[1],
                meta,
                min_confidence=conf_thresh,
                signature_class_id=self._signature_class_id,
            )
        return decode_yolo_outputs(
            raw_outputs[0],
            meta,
            min_confidence=conf_thresh,
            signature_class_id=self._signature_class_id,
        )

    def _detect_tiles(
        self,
        pil_image: Image.Image,
        conf_thresh: float,
    ) -> list[dict[str, Any]]:
        w, h = pil_image.size
        if w < 100 or h < 100:
            return []
        tiled: list[dict[str, Any]] = []
        if h >= w:
            splits = [
                (0, 0, w, int(round(h * 0.58))),
                (0, int(round(h * 0.45)), w, h),
            ]
        else:
            splits = [
                (0, 0, int(round(w * 0.58)), h),
                (int(round(w * 0.45)), 0, w, h),
            ]

        for x_off, y_off, x_end, y_end in splits:
            crop = pil_image.crop((x_off, y_off, x_end, y_end))
            crop_w = x_end - x_off
            crop_h = y_end - y_off
            for det in self._detect_single(crop, conf_thresh):
                box = det["bbox"]
                touches_internal_cut = (
                    (x_off > 0 and box["x0"] <= 4.0)
                    or (x_end < w and box["x1"] >= crop_w - 4.0)
                    or (y_off > 0 and box["y0"] <= 4.0)
                    or (y_end < h and box["y1"] >= crop_h - 4.0)
                )
                tiled.append({
                    "bbox": {
                        "x0": round(box["x0"] + x_off, 2),
                        "y0": round(box["y0"] + y_off, 2),
                        "x1": round(box["x1"] + x_off, 2),
                        "y1": round(box["y1"] + y_off, 2),
                    },
                    "confidence": det["confidence"],
                    "_touches_internal_cut": touches_internal_cut,
                })
        return tiled

    def detect(
        self,
        page_image: Any,
        min_confidence: float | None = None,
        nms_iou: float | None = None,
        tiling: str | None = None,
    ) -> list[dict[str, Any]]:
        self._ensure_loaded()
        conf_thresh = self.min_confidence if min_confidence is None else float(min_confidence)
        iou_thresh = self.nms_iou if nms_iou is None else float(nms_iou)
        tiling_mode = (tiling or os.getenv("OCR_SIGNATURE_TILING", "auto")).strip().lower()

        pil_image = _load_pil_image(page_image)
        img_w, img_h = pil_image.size
        full_candidates = drop_oversized_watermark_boxes(
            self._detect_single(pil_image, conf_thresh),
            img_w,
            img_h,
        )

        if tiling_mode == "always" or (tiling_mode == "auto" and len(full_candidates) >= 4):
            tiled_candidates = drop_oversized_watermark_boxes(
                self._detect_tiles(pil_image, conf_thresh),
                img_w,
                img_h,
            )
            candidates = filter_redundant_tile_detections(full_candidates, tiled_candidates)
        else:
            candidates = drop_merged_superboxes(full_candidates)

        return drop_oversized_watermark_boxes(
            non_max_suppression(candidates, iou_threshold=iou_thresh),
            img_w,
            img_h,
        )


_default_detector: SignatureDetector | None = None


def get_signature_detector() -> SignatureDetector:
    global _default_detector
    if _default_detector is None:
        _default_detector = SignatureDetector(cpu_threads=min(8, os.cpu_count() or 8))
    return _default_detector


def reset_signature_detector() -> None:
    global _default_detector
    _default_detector = None


def detect(page_image: Any) -> list[dict[str, Any]]:
    """Module-level swappable signature detector entry point: detect(page_image) -> [{bbox, confidence}]."""
    return get_signature_detector().detect(page_image)
