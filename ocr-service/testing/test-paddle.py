#testing/test-paddle.py
import time
from paddleocr import PaddleOCR

IMAGE_PATH = "processed/paddle-input.jpg"

print("Loading model...")

start = time.time()

ocr = PaddleOCR(
    lang="en",
    device="cpu",
    enable_mkldnn=False,

    use_doc_orientation_classify=False,
    use_doc_unwarping=False,
    use_textline_orientation=False,

    cpu_threads=8
)

model_time = time.time() - start

print(f"Model loaded in {model_time:.2f}s")

print("\nRunning OCR...")

start = time.time()

result = ocr.predict(IMAGE_PATH)

ocr_time = time.time() - start

print(f"OCR completed in {ocr_time:.2f}s")

texts = []
scores = []

for page in result:

    data = page.json["res"]

    texts.extend(data["rec_texts"])
    scores.extend(data["rec_scores"])

print("\n========== RESULT ==========\n")

for text, score in zip(texts, scores):
    print(f"{score:.3f} | {text}")

if scores:
    average = sum(scores) / len(scores)

    print("\n============================")
    print(f"Average confidence: {average:.3f}")
    print(f"Model load: {model_time:.2f}s")
    print(f"OCR time: {ocr_time:.2f}s")
    print("============================")