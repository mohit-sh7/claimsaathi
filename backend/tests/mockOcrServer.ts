/**
 * Lightweight mock `claimsaathi-ocr` server for local integration testing
 * before connecting your friend's real Dockerized OCR container.
 * Run: npm run mock:ocr
 */
import "dotenv/config";
import express from "express";
import multer from "multer";
import { NEW_OCR_SIGNATURE_FOUND_FIXTURE } from "./fixtures/ocrResponses";

const app = express();
const upload = multer({ storage: multer.memoryStorage() });
const PORT = Number(process.env.MOCK_OCR_PORT ?? 3000);
const EXPECTED_KEY = process.env.OCR_API_KEY ?? "";

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "claimsaathi-ocr-mock" });
});

app.post("/api/ocr", upload.single("file"), (req, res) => {
  if (EXPECTED_KEY) {
    const key = req.headers["x-api-key"] || req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (key !== EXPECTED_KEY) {
      res.status(401).json({ error: "Invalid OCR_API_KEY" });
      return;
    }
  }
  if (!req.file) {
    res.status(400).json({ error: "Missing file field" });
    return;
  }

  const detectSignatures = req.query.detectSignatures === "true";
  const baseResponse = {
    ...NEW_OCR_SIGNATURE_FOUND_FIXTURE,
    text: [
      "CITY CARE HOSPITAL - ITEMIZED BILL",
      "Date of Admission: 01/11/2026",
      "Date of Discharge: 05/11/2026",
      "Diagnosis: Acute Appendicitis",
      "Room Charges (Deluxe) | 4 | 8000 | 32000",
      "Surgeon Fee | 1 | 50000 | 50000",
      "Surgical Gloves & Syringe | 1 | 2000 | 2000",
      "Grand Total: INR 84000",
      "Doctor's Signature",
    ].join("\n"),
    lines: [
      { text: "Room Charges", confidence: 0.98, bbox: { x0: 50, y0: 200, x1: 220, y1: 225 }, page: 1 },
      { text: "4", confidence: 0.99, bbox: { x0: 320, y0: 200, x1: 340, y1: 225 }, page: 1 },
      { text: "8000", confidence: 0.98, bbox: { x0: 420, y0: 200, x1: 490, y1: 225 }, page: 1 },
      { text: "32000", confidence: 0.98, bbox: { x0: 580, y0: 200, x1: 660, y1: 225 }, page: 1 },
      { text: "Surgeon Fee", confidence: 0.97, bbox: { x0: 50, y0: 250, x1: 220, y1: 275 }, page: 1 },
      { text: "50000", confidence: 0.97, bbox: { x0: 580, y0: 250, x1: 660, y1: 275 }, page: 1 },
      { text: "Surgical Gloves & Syringe", confidence: 0.95, bbox: { x0: 50, y0: 300, x1: 290, y1: 325 }, page: 1 },
      { text: "2000", confidence: 0.95, bbox: { x0: 580, y0: 300, x1: 660, y1: 325 }, page: 1 },
      { text: "Grand Total", confidence: 0.99, bbox: { x0: 50, y0: 360, x1: 220, y1: 385 }, page: 1 },
      { text: "84000", confidence: 0.99, bbox: { x0: 580, y0: 360, x1: 660, y1: 385 }, page: 1 },
      { text: "Doctor's Signature", confidence: 0.96, bbox: { x0: 560, y0: 880, x1: 800, y1: 910 }, page: 2 },
    ],
  };

  if (!detectSignatures) {
    const { signatures: _s, signalsRan: _sr, ...legacy } = baseResponse;
    res.json(legacy);
    return;
  }

  res.json(baseResponse);
});

app.listen(PORT, () => {
  console.log(`Mock claimsaathi-ocr listening on http://127.0.0.1:${PORT}`);
});
