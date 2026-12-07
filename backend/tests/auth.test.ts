process.env.NODE_ENV = "test";

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { UserRole } from "@prisma/client";
import { createApp } from "../src/app";
import { DEFAULT_JWT_SECRET, DEFAULT_LOCAL_ENC_KEY, env, validateRuntimeEnv } from "../src/config/env";
import { prisma } from "../src/db/prisma";
import { signJwt } from "../src/middleware/auth";
import { createRateLimiter } from "../src/middleware/rateLimit";
import { verifyFirebaseIdToken } from "../src/services/firebaseAuth.service";
import { createSignedPreviewUrl } from "../src/services/storage.service";
import {
  enforceOtpRequestQuota,
  generateSecureOtpCode,
  maskOtpTarget,
  normalizeEmail,
  normalizeIndianPhone,
  resetOtpQuotaStore,
  saveOtpRecord,
  sendEmailOtp,
  sendPhoneOtp,
  verifyAndConsumeOtp,
} from "../src/services/otp.service";

test("normalizeIndianPhone, normalizeEmail, and maskOtpTarget normalize and redact targets", () => {
  assert.equal(normalizeIndianPhone("9876543210"), "+919876543210");
  assert.equal(normalizeIndianPhone("09876543210"), "+919876543210");
  assert.equal(normalizeIndianPhone("91 98765 43210"), "+919876543210");
  assert.equal(normalizeIndianPhone("+91-9876543210"), "+919876543210");
  assert.equal(normalizeIndianPhone("12345"), null);
  assert.equal(normalizeIndianPhone("1234567890"), null);

  assert.equal(normalizeEmail("  Sharma.Family@Example.COM "), "sharma.family@example.com");
  assert.equal(maskOtpTarget("phone", "+919876543210"), "+91****3210");
  assert.equal(maskOtpTarget("email", "sharma@example.com"), "sh***@example.com");
});

test("generateSecureOtpCode returns a 6-digit numeric string", () => {
  for (let i = 0; i < 20; i += 1) {
    const code = generateSecureOtpCode();
    assert.match(code, /^\d{6}$/);
  }
});

test("saveOtpRecord and verifyAndConsumeOtp enforce single-use consumption on phone and email", async () => {
  const phone = "+919876543210";
  const email = "patient@example.com";

  await saveOtpRecord("phone", phone, "654321");
  assert.equal(await verifyAndConsumeOtp("phone", phone, "111111"), false);
  assert.equal(await verifyAndConsumeOtp("phone", phone, "654321"), true);
  assert.equal(await verifyAndConsumeOtp("phone", phone, "654321"), false);

  await saveOtpRecord("email", email, "246810");
  assert.equal(await verifyAndConsumeOtp("email", email, "246810"), true);
  assert.equal(await verifyAndConsumeOtp("email", email, "246810"), false);
});

test("verifyAndConsumeOtp locks out after 5 invalid attempts", async () => {
  const email = "lockout@example.com";
  await saveOtpRecord("email", email, "998877");

  for (let i = 0; i < 5; i += 1) {
    assert.equal(await verifyAndConsumeOtp("email", email, "000000"), false);
  }

  assert.equal(await verifyAndConsumeOtp("email", email, "998877"), false);
});

test("sendEmailOtp dispatches through Resend when RESEND_API_KEY is configured", async () => {
  const prevKey = env.RESEND_API_KEY;
  env.RESEND_API_KEY = "re_test_key_123";

  let capturedUrl = "";
  let capturedAuth = "";
  let capturedBody = "";

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    capturedAuth = headers.Authorization ?? "";
    capturedBody = String(init?.body ?? "");
    return new Response(JSON.stringify({ id: "email_123" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const result = await sendEmailOtp("verify@example.com", "512345", "reset", mockFetch);
    assert.deepEqual(result, { deliveredVia: "resend", sent: true });
    assert.equal(capturedUrl, "https://api.resend.com/emails");
    assert.equal(capturedAuth, "Bearer re_test_key_123");
    assert.match(capturedBody, /512345/);
    assert.match(capturedBody, /Password Reset Code/);
  } finally {
    env.RESEND_API_KEY = prevKey;
  }
});

test("sendPhoneOtp dispatches through Twilio when TWILIO_* env vars are configured", async () => {
  const prevSid = env.TWILIO_ACCOUNT_SID;
  const prevToken = env.TWILIO_AUTH_TOKEN;
  const prevFrom = env.TWILIO_FROM_NUMBER;
  env.TWILIO_ACCOUNT_SID = "ACtest123";
  env.TWILIO_AUTH_TOKEN = "token_test_456";
  env.TWILIO_FROM_NUMBER = "+14155550100";

  let capturedUrl = "";
  let capturedAuth = "";
  let capturedBody = "";

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    capturedAuth = headers.Authorization ?? "";
    capturedBody = String(init?.body ?? "");
    return new Response(JSON.stringify({ sid: "SM123" }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const result = await sendPhoneOtp("+919876543210", "654321", mockFetch);
    assert.deepEqual(result, { deliveredVia: "twilio", sent: true });
    assert.equal(capturedUrl, "https://api.twilio.com/2010-04-01/Accounts/ACtest123/Messages.json");
    assert.match(capturedAuth, /^Basic /);
    assert.match(capturedBody, /To=%2B919876543210/);
    assert.match(capturedBody, /From=%2B14155550100/);
    assert.match(capturedBody, /654321/);
  } finally {
    env.TWILIO_ACCOUNT_SID = prevSid;
    env.TWILIO_AUTH_TOKEN = prevToken;
    env.TWILIO_FROM_NUMBER = prevFrom;
  }
});

test("Preview tokens and non-access JWTs cannot be used as Bearer tokens on /api/claims routes", async () => {
  const prevDriver = env.STORAGE_DRIVER;
  env.STORAGE_DRIVER = "local";
  try {
    const preview = await createSignedPreviewUrl("claims/c1/doc.pdf", "doc-1", "application/pdf");
    const previewToken = decodeURIComponent(preview.url.split("token=")[1] ?? "");
    assert.ok(previewToken.length > 10);

    // Token signed with JWT_SECRET but lacking typ="access" (simulating token confusion)
    const missingTypToken = jwt.sign(
      { userId: "11111111-1111-4111-8111-111111111111", role: UserRole.PATIENT, name: "Test" },
      env.JWT_SECRET
    );
    // Token carrying purpose claim must also be rejected even if typ="access"
    const withPurposeToken = jwt.sign(
      {
        typ: "access",
        purpose: "doc_preview",
        userId: "11111111-1111-4111-8111-111111111111",
        role: UserRole.PATIENT,
        name: "Test",
      },
      env.JWT_SECRET
    );

    const app = createApp();
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    const { port } = server.address() as AddressInfo;

    try {
      for (const badToken of [previewToken, missingTypToken, withPurposeToken]) {
        const claimsRes = await fetch(`http://127.0.0.1:${port}/api/claims`, {
          headers: { Authorization: `Bearer ${badToken}` },
        });
        assert.equal(claimsRes.status, 401);

        const histRes = await fetch(`http://127.0.0.1:${port}/api/claims/history`, {
          headers: { Authorization: `Bearer ${badToken}` },
        });
        assert.equal(histRes.status, 401);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    env.STORAGE_DRIVER = prevDriver;
  }
});

test("validateRuntimeEnv rejects unsafe defaults and missing production secrets", () => {
  const validProd = {
    ...env,
    NODE_ENV: "production" as const,
    JWT_SECRET: "super-long-production-jwt-secret-key-at-least-32-chars",
    STORAGE_DRIVER: "local" as const,
    LOCAL_STORAGE_ENC_KEY: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
    OCR_API_KEY: "prod-shared-ocr-key",
  };
  assert.doesNotThrow(() => validateRuntimeEnv(validProd));

  assert.throws(() => validateRuntimeEnv({ ...validProd, JWT_SECRET: DEFAULT_JWT_SECRET }));
  assert.throws(() => validateRuntimeEnv({ ...validProd, JWT_SECRET: "too-short-secret" }));
  assert.throws(() => validateRuntimeEnv({ ...validProd, LOCAL_STORAGE_ENC_KEY: DEFAULT_LOCAL_ENC_KEY }));
  assert.throws(() => validateRuntimeEnv({ ...validProd, LOCAL_STORAGE_ENC_KEY: "not-64-hex" }));
  assert.throws(() => validateRuntimeEnv({ ...validProd, OCR_API_KEY: "" }));
});

test("enforceOtpRequestQuota enforces per-target cooldown and daily cap, and createRateLimiter caps IP bursts", async () => {
  resetOtpQuotaStore();
  const baseMs = 1_700_000_000_000;
  try {
    await enforceOtpRequestQuota("email", "quota@example.com", baseMs);
    await assert.rejects(
      () => enforceOtpRequestQuota("email", "quota@example.com", baseMs + 5_000),
      (err: { status?: number }) => err.status === 429
    );

    // Advance past 60s cooldown for requests 2..5
    for (let i = 1; i < 5; i += 1) {
      await enforceOtpRequestQuota("email", "quota@example.com", baseMs + i * 70_000);
    }

    // 6th request within 24h hits daily cap
    await assert.rejects(
      () => enforceOtpRequestQuota("email", "quota@example.com", baseMs + 6 * 70_000),
      (err: { status?: number }) => err.status === 429
    );
  } finally {
    resetOtpQuotaStore();
  }

  const rlApp = express();
  rlApp.get("/ping", createRateLimiter({ windowMs: 60_000, max: 2, skipInTest: false }), (_req, res) => {
    res.json({ ok: true });
  });
  const srv = rlApp.listen(0);
  await new Promise<void>((resolve) => srv.once("listening", () => resolve()));
  const { port } = srv.address() as AddressInfo;
  try {
    assert.equal((await fetch(`http://127.0.0.1:${port}/ping`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/ping`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/ping`)).status, 429);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test("sendEmailOtp surfaces clear Resend domain testing error and trims quotes from RESEND_API_KEY", async () => {
  const prevKey = env.RESEND_API_KEY;
  const prevFrom = env.RESEND_FROM;
  const prevSmtp = env.SMTP_HOST;
  env.RESEND_API_KEY = '  "re_test_key_trimmed"  ';
  env.RESEND_FROM = '"ClaimSaathi <onboarding@resend.dev>"';
  env.SMTP_HOST = undefined;

  let capturedAuth = "";
  let capturedFrom = "";
  const mockTestingErrorFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    capturedAuth = headers.Authorization ?? "";
    const parsed = JSON.parse(String(init?.body ?? "{}")) as { from?: string };
    capturedFrom = parsed.from ?? "";
    return new Response(
      JSON.stringify({
        statusCode: 403,
        name: "validation_error",
        message:
          "You can only send testing emails to your own email address (owner@example.com). To send emails to other recipients, please verify a domain at resend.com/domains.",
      }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    await assert.rejects(
      () => sendEmailOtp("other@example.com", "123456", "auth", mockTestingErrorFetch),
      (err: { status?: number; message?: string }) => {
        assert.equal(err.status, 400);
        assert.match(err.message ?? "", /onboarding@resend\.dev/i);
        assert.match(err.message ?? "", /Verify a domain on Resend/i);
        return true;
      }
    );
    assert.equal(capturedAuth, "Bearer re_test_key_trimmed");
    assert.equal(capturedFrom, "ClaimSaathi <onboarding@resend.dev>");
  } finally {
    env.RESEND_API_KEY = prevKey;
    env.RESEND_FROM = prevFrom;
    env.SMTP_HOST = prevSmtp;
  }
});

test("POST /api/claims/:claimId/outcome is strictly owner-only (non-owner and admin rejected with 403)", async () => {
  const ownerId = "11111111-1111-4111-8111-111111111111";
  const otherId = "22222222-2222-4222-8222-222222222222";
  const adminToken = signJwt({ userId: otherId, role: UserRole.ADMIN, name: "Admin User" });
  const ownerToken = signJwt({ userId: ownerId, role: UserRole.PATIENT, name: "Owner User" });

  const claimModel = prisma.claim as unknown as { findUnique: Function };
  const auditModel = prisma.claimAudit as unknown as { findFirst: Function };
  const checklistModel = prisma.insurerChecklist as unknown as { findUnique: Function };
  const outcomeModel = prisma.claimOutcome as unknown as { create: Function };

  const origClaimFind = claimModel.findUnique;
  const origAuditFind = auditModel.findFirst;
  const origChecklistFind = checklistModel.findUnique;
  const origOutcomeCreate = outcomeModel.create;

  let capturedCreate: Record<string, unknown> | null = null;
  claimModel.findUnique = async () => ({
    id: "claim-outcome-1",
    userId: ownerId,
    insurerCode: "HDFC_ERGO",
    claimType: "REIMBURSEMENT",
    documents: [],
  });
  auditModel.findFirst = async () => ({ waitingPeriodAlertsJson: [] });
  checklistModel.findUnique = async () => ({ requiredDocsJson: [] });
  outcomeModel.create = async (args: { data: Record<string, unknown> }) => {
    capturedCreate = args.data;
    return {
      id: "outcome-1",
      ...args.data,
      createdAt: new Date(),
    };
  };

  const app = createApp();
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;

  try {
    const nonOwnerRes = await fetch(`http://127.0.0.1:${port}/api/claims/claim-outcome-1/outcome`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ outcome: "APPROVED" }),
    });
    assert.equal(nonOwnerRes.status, 403);

    const ownerRes = await fetch(`http://127.0.0.1:${port}/api/claims/claim-outcome-1/outcome`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ outcome: "QUERIED", reasonCode: "DOC_SIGN_MISSING" }),
    });
    assert.equal(ownerRes.status, 201);
    assert.equal(capturedCreate?.outcome, "QUERIED");
    assert.equal(capturedCreate?.reasonCode, "DOC_SIGN_MISSING");
    assert.equal(capturedCreate?.readinessTier, "NOT_READY");
    assert.ok(Array.isArray(capturedCreate?.factorKeysJson));
  } finally {
    claimModel.findUnique = origClaimFind;
    auditModel.findFirst = origAuditFind;
    checklistModel.findUnique = origChecklistFind;
    outcomeModel.create = origOutcomeCreate;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("verifyFirebaseIdToken validates RS256 signature, project audience/issuer, and email_verified claim", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const projectId = "claimsaathi-test-proj";
  const kid = "test-kid-1";
  const nowSec = Math.floor(Date.now() / 1000);

  const validToken = jwt.sign(
    {
      sub: "firebase-uid-123",
      email: "Patient.Gmail@GMAIL.com",
      email_verified: true,
      name: "Mohit Sharma",
      auth_time: nowSec - 10,
      firebase: { sign_in_provider: "google.com" },
    },
    privateKey,
    {
      algorithm: "RS256",
      keyid: kid,
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
      expiresIn: 300,
    }
  );

  const verified = await verifyFirebaseIdToken(validToken, {
    projectId,
    certsOverride: { [kid]: publicPem },
  });
  assert.equal(verified.uid, "firebase-uid-123");
  assert.equal(verified.email, "patient.gmail@gmail.com");
  assert.equal(verified.name, "Mohit Sharma");
  assert.equal(verified.signInProvider, "google.com");

  const unverifiedEmailToken = jwt.sign(
    {
      sub: "firebase-uid-456",
      email: "unverified@gmail.com",
      email_verified: false,
      auth_time: nowSec - 10,
    },
    privateKey,
    {
      algorithm: "RS256",
      keyid: kid,
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
      expiresIn: 300,
    }
  );
  await assert.rejects(
    () =>
      verifyFirebaseIdToken(unverifiedEmailToken, {
        projectId,
        certsOverride: { [kid]: publicPem },
      }),
    (err: { status?: number }) => err.status === 401
  );

  const wrongAudienceToken = jwt.sign(
    {
      sub: "firebase-uid-789",
      email: "patient@gmail.com",
      email_verified: true,
      auth_time: nowSec - 10,
    },
    privateKey,
    {
      algorithm: "RS256",
      keyid: kid,
      audience: "other-project",
      issuer: "https://securetoken.google.com/other-project",
      expiresIn: 300,
    }
  );
  await assert.rejects(
    () =>
      verifyFirebaseIdToken(wrongAudienceToken, {
        projectId,
        certsOverride: { [kid]: publicPem },
      }),
    (err: { status?: number }) => err.status === 401
  );

  // Confirm issued app JWT uses typ:"access" cleanly
  const accessToken = signJwt({ userId: "11111111-1111-4111-8111-111111111111", role: UserRole.PATIENT, name: verified.name });
  const decoded = jwt.verify(accessToken, env.JWT_SECRET) as { typ?: string };
  assert.equal(decoded.typ, "access");
});


