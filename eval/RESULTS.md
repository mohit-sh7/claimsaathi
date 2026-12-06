# ClaimSaathi Evaluation Results

- **Last Updated:** 2026-12-06T17:57:17.355Z
- **Synthetic Signature Dataset Size:** 4 page(s) across 4 doc(s) (**SYNTHETIC DATA — CI SMOKE TEST ONLY**)
- **Real Signature Dataset Size:** 0 (not supplied yet — see eval/README.md)
- **Synthetic Non-Payable Dataset Size:** 12 bill line(s) (**SYNTHETIC DATA — CI SMOKE TEST ONLY**)
- **Real Non-Payable Dataset Size:** 0 (not supplied yet — see eval/README.md)

---

## 1. Signature Detection (`npm run eval:signature`)

### Synthetic Smoke Dataset (**SYNTHETIC DATA — CI SMOKE TEST ONLY**)

Run date: `2026-12-06T17:57:09.278Z` | Pages evaluated: **4** | Box-labelled positive pages: **3**

| Split | Metric Scope | TP | FP | FN | TN | Precision | Recall | F1 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SYNTHETIC | Page presence (`hasSignature`) | 2 | 1 | 0 | 1 | 0.6667 | 1 | 0.8 |
| SYNTHETIC | Box detection (`IoU >= 0.5`) | 2 | 1 | 0 | - | 0.6667 | 1 | 0.8 |

### Real Redacted Dataset (`eval/real/`)

No real dataset present at `eval/real/manifest.json`. Supply 50–100 redacted, permission-cleared documents per `eval/README.md` before quoting real-world signature metrics.

## 2. Non-Payable Classification (`npm run eval:nonpayable`)

### Synthetic Smoke Dataset (**SYNTHETIC DATA — CI SMOKE TEST ONLY**)

Run date: `2026-12-06T17:57:17.348Z` | Bill lines evaluated: **12**

| Split | Pipeline Mode | TP | FP | FN | TN | Precision | Recall | F1 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| SYNTHETIC | Deterministic Rules Only (`matchNonPayableRule`) | 4 | 0 | 3 | 5 | 1 | 0.5714 | 0.7273 |
| SYNTHETIC | Rules + LLM Fallback | 4 | 0 | 3 | 5 | 1 | 0.5714 | 0.7273 |

**False Positives (Rules Only):** None

**False Negatives (Rules Only):** `Disposable Sryinge 5ml (Typo OCR Line)`, `Bio-Medical Waste Charges`, `Dietary Nutritionist Assessment Fee`

**False Positives (Rules + LLM):** None

**False Negatives (Rules + LLM):** `Disposable Sryinge 5ml (Typo OCR Line)`, `Bio-Medical Waste Charges`, `Dietary Nutritionist Assessment Fee`

### Real Redacted Dataset (`eval/real/`)

No real dataset present at `eval/real/manifest.json`. Supply 50–100 redacted, permission-cleared documents per `eval/README.md` before quoting real-world non-payable accuracy.
