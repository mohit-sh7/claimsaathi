"""
One-off offline model fetcher & verifier for the Apache-2.0 YOLOS signature detector ONNX weights.

Does not require torch or ultralytics; downloads the ONNX artifact from Hugging Face
(onnx-community/yolos-base-signature-detection-ONNX) and verifies it with onnxruntime.
Do NOT commit downloaded weights to git; point OCR_SIGNATURE_MODEL_PATH at the output file.
"""

import argparse
import json
import sys
from pathlib import Path

from huggingface_hub import hf_hub_download
import onnxruntime as ort

DEFAULT_REPO_ID = "onnx-community/yolos-base-signature-detection-ONNX"
VARIANTS = {
    "fp32": "onnx/model.onnx",
    "int8": "onnx/model_int8.onnx",
    "quantized": "onnx/model_quantized.onnx",
    "uint8": "onnx/model_uint8.onnx",
    "q4": "onnx/model_q4.onnx",
    "q4f16": "onnx/model_q4f16.onnx",
}


def verify_onnx_model(model_path: Path) -> dict:
    session = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
    inputs = [{"name": i.name, "shape": i.shape, "type": i.type} for i in session.get_inputs()]
    outputs = [{"name": o.name, "shape": o.shape, "type": o.type} for o in session.get_outputs()]
    return {"inputs": inputs, "outputs": outputs}


def main() -> int:
    parser = argparse.ArgumentParser(description="Download and verify Apache-2.0 signature detection ONNX weights.")
    parser.add_argument("--repo-id", default=DEFAULT_REPO_ID, help="Hugging Face model repository id.")
    parser.add_argument(
        "--variant",
        choices=sorted(VARIANTS.keys()),
        default="fp32",
        help="ONNX precision variant to fetch (default: fp32).",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path("models/signature-detector"),
        help="Destination directory for model.onnx and metadata JSONs.",
    )
    args = parser.parse_args()

    out_dir: Path = args.output_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    remote_onnx = VARIANTS[args.variant]
    print(f"Downloading {args.repo_id}/{remote_onnx} -> {out_dir} ...")

    downloaded_onnx = Path(
        hf_hub_download(
            repo_id=args.repo_id,
            filename=remote_onnx,
            local_dir=str(out_dir),
        )
    )
    target_onnx = out_dir / "model.onnx"
    if downloaded_onnx.resolve() != target_onnx.resolve():
        target_onnx.write_bytes(downloaded_onnx.read_bytes())

    for meta_file in ("config.json", "preprocessor_config.json"):
        try:
            hf_hub_download(repo_id=args.repo_id, filename=meta_file, local_dir=str(out_dir))
        except Exception as exc:
            print(f"Warning: could not fetch {meta_file}: {exc}", file=sys.stderr)

    io_spec = verify_onnx_model(target_onnx)
    metadata = {
        "repoId": args.repo_id,
        "variant": args.variant,
        "license": "Apache-2.0",
        "modelFile": str(target_onnx),
        "io": io_spec,
    }
    (out_dir / "model_info.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(json.dumps(metadata, indent=2))
    print(f"\nReady. Set OCR_SIGNATURE_MODEL_PATH={target_onnx}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
