import test from "node:test";
import assert from "node:assert/strict";
import { extractHospitalName, groupLinesIntoTableRows, parseDocumentFields } from "../src/services/billParser.service";
import { OcrResponse } from "../src/services/ocr.client";

test("groupLinesIntoTableRows clusters cells by yMid and sorts left-to-right by x0", () => {
  const rows = groupLinesIntoTableRows(
    [
      // Row 1 out of x0 order
      { text: "12000.00", confidence: 0.95, bbox: { x0: 620, y0: 202, x1: 720, y1: 224 } },
      { text: "Room Rent (Deluxe)", confidence: 0.97, bbox: { x0: 50, y0: 200, x1: 300, y1: 225 } },
      { text: "4", confidence: 0.99, bbox: { x0: 360, y0: 201, x1: 380, y1: 223 } },
      { text: "3000.00", confidence: 0.96, bbox: { x0: 440, y0: 200, x1: 520, y1: 224 } },
      // Row 2
      { text: "Surgical Gloves", confidence: 0.92, bbox: { x0: 50, y0: 250, x1: 260, y1: 274 } },
      { text: "500.00", confidence: 0.94, bbox: { x0: 620, y0: 252, x1: 700, y1: 274 } },
    ],
    1
  );

  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].columns, ["Room Rent (Deluxe)", "4", "3000.00", "12000.00"]);
  assert.equal(rows[0].rowText, "Room Rent (Deluxe) | 4 | 3000.00 | 12000.00");
  assert.equal(rows[0].minConfidence, 0.95);
  assert.deepEqual(rows[1].columns, ["Surgical Gloves", "500.00"]);
});

test("parseDocumentFields extracts deterministic paise totals, dates, room rate, and mismatch flag", () => {
  const ocr: OcrResponse = {
    text: "CITY CARE HOSPITAL\nDate of Admission: 01/11/2026\nDate of Discharge: 05/11/2026\nDiagnosis: Acute Appendicitis",
    lines: [
      { text: "Room Rent", confidence: 0.98, bbox: { x0: 50, y0: 200, x1: 200, y1: 220 } },
      { text: "4", confidence: 0.98, bbox: { x0: 300, y0: 200, x1: 320, y1: 220 } },
      { text: "8000", confidence: 0.98, bbox: { x0: 400, y0: 200, x1: 460, y1: 220 } },
      { text: "32000", confidence: 0.98, bbox: { x0: 550, y0: 200, x1: 620, y1: 220 } },
      { text: "Syringe & Gloves", confidence: 0.95, bbox: { x0: 50, y0: 240, x1: 220, y1: 260 } },
      { text: "1500", confidence: 0.95, bbox: { x0: 550, y0: 240, x1: 620, y1: 260 } },
      { text: "Grand Total", confidence: 0.99, bbox: { x0: 50, y0: 300, x1: 200, y1: 320 } },
      { text: "33500", confidence: 0.99, bbox: { x0: 550, y0: 300, x1: 620, y1: 320 } },
    ],
    confidence: 0.97,
    source: "paddle",
    needsReview: false,
    reviewReasons: [],
  };

  const parsed = parseDocumentFields(ocr);
  assert.equal(parsed.hospitalName, "CITY CARE HOSPITAL");
  assert.equal(parsed.admissionDate, "2026-11-01");
  assert.equal(parsed.dischargeDate, "2026-11-05");
  assert.equal(parsed.stayDays, 4);
  assert.equal(parsed.diagnosis, "Acute Appendicitis");
  assert.equal(parsed.billedRoomRatePerDayPaise, 800000);
  assert.equal(parsed.printedTotalPaise, 3350000);
  assert.equal(parsed.computedItemsSumPaise, 3350000);
  assert.equal(parsed.billTotalMismatch, false);
});

test("extractHospitalName detects labelled claim-form hospitals, institutes, and clinics while ignoring insurers", () => {
  assert.equal(
    extractHospitalName("STAR HEALTH AND ALLIED INSURANCE\nCLAIM FORM PART B\nName of Hospital: Medanta - The Medicity\nPolicy No: SH-123"),
    "Medanta - The Medicity",
  );
  assert.equal(
    extractHospitalName("Fortis Escorts Heart Institute\nPatient Name: Asha Mehta\nFinal Bill: Rs. 25000"),
    "Fortis Escorts Heart Institute",
  );
  assert.equal(
    extractHospitalName("Star Health TPA Processing Letter\nPolicy No: SH-991"),
    null,
  );
});
