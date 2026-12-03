# Add real benchmark pages

Put only privacy-cleared pages here. Before sharing or checking them into the project, permanently redact patient/member names, addresses, phone numbers, dates of birth, policy/claim numbers, signatures, QR/barcodes, and any other identifying details. Verify the exported image itself has the redactions flattened into the pixels; a visual overlay in an editor is not enough.

For a useful first real-world set, add 3–5 single pages:

- at least one clean scan
- at least one phone photo (include realistic skew or uneven lighting)
- different insurance-related page types, such as a bill, discharge summary, or claim form
- English pages only for this first comparison, since the current configured benchmark is English-only

For each image, carefully type all visible printed text as its `truth` entry in `testing/benchmark-manifest.json`. Keep line breaks where practical; the `CER` and `wordAcc` normalizers collapse whitespace differences. If you include handwritten fields or pages (for example, `"kind": "handwritten"`), note whether handwritten text is in-scope in the entry's `notes` so printed vs. handwritten accuracy can be tracked separately.

Suggested manifest entry:

```json
{
  "name": "redacted-hospital-bill-scan.png",
  "kind": "clean scan",
  "image": "benchmark-documents/redacted-hospital-bill-scan.png",
  "language": "English",
  "truth": "HOSPITAL BILL\nPatient: REDACTED\n..."
}
```

Run from the project root with the OCR virtual environment active:

```powershell
node .\testing\benchmark-ocr.js .\testing\benchmark-manifest.json
```

Keep the synthetic samples too, but label synthetic and real documents distinctly when reviewing results. Never put unredacted medical/insurance records in this benchmark.
