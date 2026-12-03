process.env.NODE_ENV = "test";

import test from "node:test";
import assert from "node:assert/strict";
import { ClaimStatus, ClaimType, OcrStatus } from "@prisma/client";
import { buildSanitizedClaimHistory, sanitizeLogText } from "../src/services/history.service";

test("sanitizeLogText strips email, phone, PAN, Aadhaar, and patient names from log history", () => {
  const dirty =
    "Patient Name: Rajesh Kumar\nUploaded 9876543210 rajesh@example.com PAN ABCDE1234F Aadhaar 2345 6789 0123";
  const cleaned = sanitizeLogText(dirty);

  assert.doesNotMatch(cleaned, /Rajesh Kumar/);
  assert.doesNotMatch(cleaned, /9876543210/);
  assert.doesNotMatch(cleaned, /rajesh@example\.com/);
  assert.doesNotMatch(cleaned, /ABCDE1234F/);
  assert.doesNotMatch(cleaned, /2345 6789 0123/);
  assert.match(cleaned, /\[EMAIL_REDACTED\]/);
  assert.match(cleaned, /\[PHONE_REDACTED\]/);
});

test("buildSanitizedClaimHistory preserves operational logs and strips personal user info", () => {
  const now = new Date("2026-12-03T10:00:00.000Z");
  const history = buildSanitizedClaimHistory([
    {
      id: "claim-1",
      userId: "secret-user-id",
      policyId: "secret-policy-id",
      insurerCode: "STAR_HEALTH",
      claimType: ClaimType.REIMBURSEMENT,
      status: ClaimStatus.ACTION_REQUIRED,
      hospitalName: "Apollo Hospital",
      admissionDate: now,
      dischargeDate: now,
      diagnosis: "Sensitive Diagnosis",
      createdAt: now,
      updatedAt: now,
      documents: [
        {
          id: "doc-1",
          docType: "itemized_bill",
          originalFilename: "Rajesh_Sharma_9876543210_bill.pdf",
          ocrStatus: OcrStatus.COMPLETED,
          version: 1,
          needsReview: true,
          errorCode: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
      audits: [
        {
          id: "audit-1",
          totalBilledPaise: BigInt(1250000),
          estimatedPayablePaise: BigInt(1100000),
          nonPayableDeductionPaise: BigInt(150000),
          roomRentDeductionPaise: BigInt(0),
          copayDeductionPaise: BigInt(0),
          createdAt: now,
        },
      ],
      alerts: [
        {
          id: "alert-1",
          alertKey: "signature_missing",
          severity: "ACTION_REQUIRED",
          title: "Signature Missing on Document",
          message: "Rajesh_9876543210_bill.pdf appears to be missing a signature.",
          readAt: now,
          createdAt: now,
        },
      ],
    },
  ]);

  assert.equal(history.length, 1);
  const entry = history[0];
  const serialized = JSON.stringify(entry);

  assert.equal(entry.claimId, "claim-1");
  assert.equal(entry.documents[0]?.fileExt, "pdf");
  assert.equal(entry.auditSummary?.estimatedPayablePaise, 1100000);
  assert.equal(entry.logs.length, 2);
  assert.equal(entry.logs.find((l) => l.id === "alert-1")?.read, true);

  assert.doesNotMatch(serialized, /secret-user-id/);
  assert.doesNotMatch(serialized, /secret-policy-id/);
  assert.doesNotMatch(serialized, /Sensitive Diagnosis/);
  assert.doesNotMatch(serialized, /Rajesh_Sharma/);
  assert.doesNotMatch(serialized, /9876543210/);
});
