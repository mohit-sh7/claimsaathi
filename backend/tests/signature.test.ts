import test from "node:test";
import assert from "node:assert/strict";
import { CheckStatus } from "@prisma/client";
import { callClaimSaathiOCR, parseOcrResponse } from "../src/services/ocr.client";
import { getSignatureRuleForDocType } from "../src/services/classification.service";
import {
  evaluateSignatureSignal,
  normalizeSignatureSignals,
} from "../src/services/signature.service";
import {
  DETECTOR_OFF_FIXTURE,
  LABEL_ONLY_NO_SIGNATURE_FIXTURE,
  NEW_OCR_SIGNATURE_FOUND_FIXTURE,
  OLD_OCR_RESPONSE_FIXTURE,
  SKIPPED_PAGE_FIXTURE,
} from "./fixtures/ocrResponses";

test("W1: parseOcrResponse handles both legacy and new OCR responses without throwing", () => {
  const legacy = parseOcrResponse(OLD_OCR_RESPONSE_FIXTURE);
  assert.equal(legacy.source, "paddle");
  assert.equal(legacy.signatures, undefined);

  const modern = parseOcrResponse(NEW_OCR_SIGNATURE_FOUND_FIXTURE);
  assert.equal(modern.signatures?.length, 1);
  assert.equal(modern.signalsRan?.signatures, true);
});

test("W1: callClaimSaathiOCR passes detectSignatures and preserves retryable flags", async () => {
  let capturedUrl = "";
  const mockFetch = (async (input: RequestInfo | URL) => {
    capturedUrl = String(input);
    return new Response(JSON.stringify(NEW_OCR_SIGNATURE_FOUND_FIXTURE), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const res = await callClaimSaathiOCR(Buffer.from("pdf"), "bill.pdf", "application/pdf", {
    detectSignatures: true,
    baseUrl: "http://ocr.local:3000",
    apiKey: "secret",
    fetchImpl: mockFetch,
  });

  assert.match(capturedUrl, /detectSignatures=true/);
  assert.equal(res.signalsRan?.signatures, true);

  // 422 must NOT be retryable
  const mock422 = (async () =>
    new Response(JSON.stringify({ error: "Blurry" }), { status: 422 })) as typeof fetch;
  await assert.rejects(
    () =>
      callClaimSaathiOCR(Buffer.from("x"), "blur.jpg", "image/jpeg", {
        fetchImpl: mock422,
      }),
    (err: { status?: number; retryable?: boolean }) => err.status === 422 && err.retryable === false
  );

  // 503 MUST be retryable
  const mock503 = (async () =>
    new Response(JSON.stringify({ error: "Worker busy" }), { status: 503 })) as typeof fetch;
  await assert.rejects(
    () =>
      callClaimSaathiOCR(Buffer.from("x"), "bill.pdf", "application/pdf", {
        fetchImpl: mock503,
      }),
    (err: { status?: number; retryable?: boolean }) => err.status === 503 && err.retryable === true
  );
});

test("W2: normalizeSignatureSignals clamps boxes, drops zero-area/off-page boxes, tracks missing page sizes", () => {
  const normalized = normalizeSignatureSignals({
    text: "",
    lines: [],
    confidence: 0.9,
    source: "paddle",
    needsReview: false,
    reviewReasons: [],
    pageCount: 1,
    imageWidth: 1000,
    imageHeight: 2000,
    signatures: [
      { page: 1, bbox: { x0: -50, y0: 1000, x1: 500, y1: 2200 }, confidence: 0.85 }, // partial out-of-range -> clamped
      { page: 1, bbox: { x0: 1200, y0: 100, x1: 1400, y1: 300 }, confidence: 0.9 }, // completely off-page -> dropped
      { page: 1, bbox: { x0: 200, y0: 200, x1: 200, y1: 400 }, confidence: 0.9 }, // zero-width -> dropped
    ],
    signalsRan: { signatures: true },
  });

  assert.equal(normalized.signatures.length, 1);
  assert.deepEqual(normalized.signatures[0], {
    page: 1,
    x: 0,
    y: 0.5,
    w: 0.5,
    h: 0.5,
    confidence: 0.85,
  });
});

test("W5 Row 1: not_applicable when signature not required", () => {
  const res = evaluateSignatureSignal(LABEL_ONLY_NO_SIGNATURE_FIXTURE, {
    requireSignature: false,
    pagesToCheck: "any",
    foundMinConfidence: 0.6,
  });
  assert.equal(res.status, CheckStatus.not_applicable);
});

test("W5 Row 2: not_checked when detector off, legacy response, skipped page, missing pageSize, or kill switch off", () => {
  // Detector off
  const offRes = evaluateSignatureSignal(DETECTOR_OFF_FIXTURE, {
    requireSignature: true,
    pagesToCheck: "any",
    foundMinConfidence: 0.6,
  });
  assert.equal(offRes.status, CheckStatus.not_checked);

  // Legacy response without signalsRan
  const legacyRes = evaluateSignatureSignal(parseOcrResponse(OLD_OCR_RESPONSE_FIXTURE), {
    requireSignature: true,
    pagesToCheck: "any",
    foundMinConfidence: 0.6,
  });
  assert.equal(legacyRes.status, CheckStatus.not_checked);

  // Last page skipped when rule checks 'last'
  const skippedRes = evaluateSignatureSignal(SKIPPED_PAGE_FIXTURE, {
    requireSignature: true,
    pagesToCheck: "last",
    foundMinConfidence: 0.6,
  });
  assert.equal(skippedRes.status, CheckStatus.not_checked);

  // Page 1 checked while page 2 skipped -> page 1 WAS checked, so should be 'missing', not 'not_checked'
  const firstCheckedRes = evaluateSignatureSignal(SKIPPED_PAGE_FIXTURE, {
    requireSignature: true,
    pagesToCheck: "first",
    foundMinConfidence: 0.6,
  });
  assert.equal(firstCheckedRes.status, CheckStatus.missing);

  // Missing page dimensions -> not_checked
  const noDimRes = evaluateSignatureSignal(
    {
      ...LABEL_ONLY_NO_SIGNATURE_FIXTURE,
      imageWidth: undefined,
      imageHeight: undefined,
    },
    { requireSignature: true, pagesToCheck: "any", foundMinConfidence: 0.6 }
  );
  assert.equal(noDimRes.status, CheckStatus.not_checked);

  // W9 Kill switch disabled -> not_checked
  const killSwitchRes = evaluateSignatureSignal(
    NEW_OCR_SIGNATURE_FOUND_FIXTURE,
    { requireSignature: true, pagesToCheck: "last", foundMinConfidence: 0.6 },
    { signatureCheckEnabled: false }
  );
  assert.equal(killSwitchRes.status, CheckStatus.not_checked);
});

test("W5 Row 3 & W6: Printed 'Signature' label without box detection returns missing + expectedRegion", () => {
  const res = evaluateSignatureSignal(LABEL_ONLY_NO_SIGNATURE_FIXTURE, {
    requireSignature: true,
    pagesToCheck: "last",
    foundMinConfidence: 0.6,
    expectedRegion: { page: 1, x: 0.45, y: 0.78, w: 0.5, h: 0.19 },
  });
  assert.equal(res.status, CheckStatus.missing);
  assert.equal(res.boxes.length, 0);
  assert.deepEqual(res.expectedRegion, {
    page: 1,
    x: 0.45,
    y: 0.78,
    w: 0.5,
    h: 0.19,
    isDetection: false,
  });
});

test("W5 Row 4: Best confidence below foundMinConfidence returns uncertain", () => {
  const res = evaluateSignatureSignal(NEW_OCR_SIGNATURE_FOUND_FIXTURE, {
    requireSignature: true,
    pagesToCheck: "last",
    foundMinConfidence: 0.95, // detection is 0.91 < 0.95
  });
  assert.equal(res.status, CheckStatus.uncertain);
  assert.equal(res.confidence, 0.91);
  assert.equal(res.boxes.length, 1);
});

test("W5 Row 5 & W6 proximity: Best confidence >= foundMinConfidence returns found with normalized boxes", () => {
  const res = evaluateSignatureSignal(NEW_OCR_SIGNATURE_FOUND_FIXTURE, {
    requireSignature: true,
    pagesToCheck: "last",
    foundMinConfidence: 0.6,
  });
  assert.equal(res.status, CheckStatus.found);
  assert.equal(res.confidence, 0.91);
  assert.deepEqual(res.boxes, [
    { page: 2, x: 0.58, y: 0.82, w: 0.22, h: 0.06, confidence: 0.91 },
  ]);
  assert.match(res.reason, /Doctor's Signature/);
});

test("getSignatureRuleForDocType enables signature verification on unlisted medical papers and skips id_card", () => {
  const otherRule = getSignatureRuleForDocType("other", []);
  assert.equal(otherRule.requireSignature, true);
  assert.equal(otherRule.pagesToCheck, "any");

  const idCardRule = getSignatureRuleForDocType("id_card", []);
  assert.equal(idCardRule.requireSignature, false);
});
