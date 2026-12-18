import test from "node:test";
import assert from "node:assert/strict";
import * as jose from "jose";
import { createApp } from "../src/index";
import { Env } from "../src/types";
import {
  decryptVaultBytes,
  encryptVaultBytes,
  signAccessJwt,
  signPreviewJwt,
  verifyAccessJwt,
  verifyFirebaseIdTokenWorker,
  verifyPreviewJwt,
} from "../src/lib/crypto";
import { buildUntrustedOcrPrompt, maskPii, restorePii } from "../src/services/piiAndLlm";
import { evaluateClaimReadiness } from "../src/services/checksAndReadiness";

function makeTestEnv(overrides: Partial<Env> = {}): Env {
  return {
    HYPERDRIVE: { connectionString: "postgres://invalid:5432/none" } as unknown as Hyperdrive,
    CLAIMSAATHI_KV: {
      get: async () => null,
      put: async () => {},
      delete: async () => {},
    } as unknown as KVNamespace,
    OCR_QUEUE: {
      send: async () => {},
    } as unknown as Queue<any>,
    NODE_ENV: "test",
    JWT_SECRET: "test-jwt-secret-with-at-least-32-characters-1234",
    OTP_HMAC_SECRET: "test-otp-hmac-secret-at-least-32-characters",
    PREVIEW_TOKEN_SECRET: "test-preview-token-secret-at-least-32-chars",
    LOCAL_STORAGE_ENC_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    OCR_SERVICE_URL: "http://127.0.0.1:9",
    OCR_API_KEY: "test-ocr-key",
    CORS_ORIGIN: "https://claimsaathi-web-mohit.onrender.com,http://localhost:5173",
    FIREBASE_PROJECT_ID: "claimsaathi-edaa5",
    ...overrides,
  };
}

test("POST /api/payout-estimate matches canonical server math & edge cases", async () => {
  const app = createApp();
  const env = makeTestEnv();

  const res = await app.fetch(
    new Request("https://worker.test/api/payout-estimate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        totalHospitalBillRupees: 250000,
        sumInsuredRupees: 500000,
        policyRoomCapPerDayRupees: 5000,
        actualRoomRentPerDayRupees: 8000,
        hospitalStayDays: 4,
        copayPct: 10,
        consumablesRupees: 18000,
        deductibleRupees: 0,
      }),
    }),
    env
  );
  assert.equal(res.status, 200);
  const data = (await res.json()) as Record<string, number>;
  assert.equal(data.netApprovedPayoutRupees, 130500);
  assert.equal(data.totalOutOfPocketRupees, 119500);
  assert.equal(data.coveragePercent, 52);

  // Zero cap & deductible exceeding bill
  const resEdge = await app.fetch(
    new Request("https://worker.test/api/payout-estimate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        totalHospitalBillRupees: 50000,
        sumInsuredRupees: 500000,
        policyRoomCapPerDayRupees: 0,
        actualRoomRentPerDayRupees: 8000,
        hospitalStayDays: 0,
        copayPct: 0,
        consumablesRupees: 0,
        deductibleRupees: 100000,
      }),
    }),
    env
  );
  assert.equal(resEdge.status, 200);
  const edgeData = (await resEdge.json()) as Record<string, number>;
  assert.equal(edgeData.netApprovedPayoutRupees, 0);
  assert.equal(edgeData.coveragePercent, 0);
});

test("Security: preview token cannot access authenticated /api/claims or /api/auth/me routes", async () => {
  const app = createApp();
  const env = makeTestEnv();

  const previewToken = await signPreviewJwt(
    { objectKey: "claims/x/doc.pdf", docId: "doc-1", mimeType: "application/pdf" },
    env
  );
  const verifiedPreview = await verifyPreviewJwt(previewToken, env);
  assert.equal(verifiedPreview.objectKey, "claims/x/doc.pdf");

  for (const path of ["/api/claims", "/api/claims/history", "/api/auth/me"]) {
    const res = await app.fetch(
      new Request(`https://worker.test${path}`, {
        headers: { Authorization: `Bearer ${previewToken}` },
      }),
      env
    );
    assert.equal(res.status, 401, `Expected 401 on ${path} when preview token used`);
  }

  // Token signed without typ=access or missing UUID userId fails verifyAccessJwt
  const badJwt = await new jose.SignJWT({ userId: "not-a-uuid", role: "PATIENT", name: "Mohit" })
    .setProtectedHeader({ alg: "HS256" })
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  await assert.rejects(() => verifyAccessJwt(badJwt, env));

  const goodJwt = await signAccessJwt(
    { userId: "11111111-1111-4111-8111-111111111111", role: "PATIENT", name: "Mohit" },
    env
  );
  const parsed = await verifyAccessJwt(goodJwt, env);
  assert.equal(parsed.userId, "11111111-1111-4111-8111-111111111111");
});

test("AES-256-GCM vault encryption & decryption round-trip matches format", async () => {
  const env = makeTestEnv();
  const sample = new TextEncoder().encode("ClaimSaathi-PDF-Payload-Check");
  const packed = await encryptVaultBytes(sample, env);
  assert.equal(packed.split(":").length, 3);
  const recovered = await decryptVaultBytes(packed, env);
  assert.deepEqual(recovered, sample);
});

test("PII masker redacts & restores PII cleanly and frames untrusted OCR data", () => {
  const raw =
    "Patient Name: Rajesh Kumar\nDOB: 12/05/1984\nAddress: 42 MG Road, Bengaluru\nPhone: +91 9876543210\nPAN: ABCDE1234F\nPolicy No: POL-88991\nEmail: rajesh@example.com";
  const masked = maskPii(raw);
  assert.ok(!masked.maskedText.includes("rajesh@example.com"));
  assert.ok(!masked.maskedText.includes("ABCDE1234F"));
  assert.ok(!masked.maskedText.includes("9876543210"));
  assert.ok(!masked.maskedText.includes("12/05/1984"));
  assert.ok(masked.redactedCount >= 6);

  const restored = restorePii(masked.maskedText, masked.tokenMap);
  assert.equal(restored, raw);

  const prompt = buildUntrustedOcrPrompt(masked.maskedText, "Summarize bill");
  assert.ok(prompt.includes("<UNTRUSTED_OCR_DATA>"));
  assert.ok(prompt.includes("</UNTRUSTED_OCR_DATA>"));
});

test("Readiness tiers isolate blockers from policy risk alerts", () => {
  const noDocs = evaluateClaimReadiness({
    requiredTotal: 4,
    missingRequiredCount: 4,
    documents: [],
  });
  assert.equal(noDocs.tier, "NOT_READY");

  const withBlockerAndPolicyRisk = evaluateClaimReadiness({
    requiredTotal: 2,
    missingRequiredCount: 0,
    documents: [
      {
        docType: "claim_form_part_a_b",
        ocrStatus: "COMPLETED",
        needsReview: false,
        userConfirmed: false,
        extractedJson: {},
        checks: [{ checkKey: "signature", status: "missing" }],
      },
    ],
    waitingPeriodAlerts: ["30-day initial waiting period"],
  });
  assert.equal(withBlockerAndPolicyRisk.tier, "FIX_FIRST");
  assert.equal(withBlockerAndPolicyRisk.policyRiskAlerts.length, 1);
});

test("Firebase RS256 ID token verifier validates Google JWT claims via WebCrypto", async () => {
  const { publicKey, privateKey } = await jose.generateKeyPair("RS256");
  const spkiPem = await jose.exportSPKI(publicKey);

  const idToken = await new jose.SignJWT({
    email: "patient@gmail.com",
    email_verified: true,
    name: "Test Patient",
    auth_time: Math.floor(Date.now() / 1000) - 30,
  })
    .setProtectedHeader({ alg: "RS256", kid: "test-kid-1" })
    .setSubject("firebase-uid-123")
    .setAudience("claimsaathi-edaa5")
    .setIssuer("https://securetoken.google.com/claimsaathi-edaa5")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);

  const verified = await verifyFirebaseIdTokenWorker(idToken, "claimsaathi-edaa5", {
    "test-kid-1": spkiPem,
  });
  assert.equal(verified.email, "patient@gmail.com");
  assert.equal(verified.uid, "firebase-uid-123");
});
