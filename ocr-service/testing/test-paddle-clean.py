#testing/test-paddle-clean.py

from paddleocr import PaddleOCR
from PIL import Image
import os
import time

IMAGE_PATH = "uploads/IMG_20260810_112926802.jpg"
RESIZED_PATH = "processed/paddle-input.jpg"

# ---------- PREPARE IMAGE ----------

image = Image.open(IMAGE_PATH)

MAX_WIDTH = 1800

if image.width > MAX_WIDTH:
    ratio = MAX_WIDTH / image.width
    new_height = int(image.height * ratio)

    image = image.resize(
        (MAX_WIDTH, new_height),
        Image.Resampling.LANCZOS
    )

os.makedirs("processed", exist_ok=True)

image.save(
    RESIZED_PATH,
    quality=90
)

print(f"Input size: {image.size}")


# ---------- LOAD MODEL ONCE ----------

start_model = time.time()

ocr = PaddleOCR(
    lang="en",
    device="cpu",
    enable_mkldnn=False,

    use_doc_orientation_classify=False,
    use_doc_unwarping=False,
    use_textline_orientation=False,

    cpu_threads=8
)

print(
    f"Model loaded in {time.time() - start_model:.2f}s"
)


# ---------- OCR ----------

start_ocr = time.time()

result = ocr.predict(RESIZED_PATH)

ocr_time = time.time() - start_ocr


# ---------- EXTRACT RESULTS ----------

texts = []
scores = []

for page in result:

    data = page.json["res"]

    texts.extend(data["rec_texts"])
    scores.extend(data["rec_scores"])


# ---------- OUTPUT ----------

print("\n========== OCR RESULT ==========\n")

for text, score in zip(texts, scores):

    print(f"{score:.3f} | {text}")


if scores:

    average = sum(scores) / len(scores)

    print("\n================================")
    print(f"Lines: {len(scores)}")
    print(f"Average confidence: {average:.3f}")
    print(f"OCR time: {ocr_time:.2f}s")
    print("================================")