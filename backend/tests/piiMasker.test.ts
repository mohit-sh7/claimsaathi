import test from "node:test";
import assert from "node:assert/strict";
import { buildUntrustedOcrPrompt, maskPii, restorePii } from "../src/services/piiMasker.service";

test("maskPii redacts Aadhaar, PAN, phone, email, patient name, and policy ID reversibly", () => {
  const sample = [
    "Patient Name: Rajesh Sharma",
    "Policy No: SH-99887766",
    "Aadhaar: 2345 6789 0123",
    "PAN: ABCDE1234F",
    "Phone: +91 9876543210",
    "Email: rajesh.sharma@example.com",
  ].join("\n");

  const { maskedText, tokenMap, redactedCount } = maskPii(sample);

  assert.ok(redactedCount >= 6);
  assert.doesNotMatch(maskedText, /Rajesh Sharma/);
  assert.doesNotMatch(maskedText, /SH-99887766/);
  assert.doesNotMatch(maskedText, /2345 6789 0123/);
  assert.doesNotMatch(maskedText, /ABCDE1234F/);
  assert.doesNotMatch(maskedText, /9876543210/);
  assert.doesNotMatch(maskedText, /rajesh\.sharma@example\.com/);

  const restored = restorePii(maskedText, tokenMap);
  assert.equal(restored, sample);

  const wrapped = buildUntrustedOcrPrompt(maskedText, "Summarize diagnosis");
  assert.match(wrapped, /<UNTRUSTED_OCR_DATA>/);
  assert.match(wrapped, /<\/UNTRUSTED_OCR_DATA>/);
});
