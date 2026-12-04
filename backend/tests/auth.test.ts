process.env.NODE_ENV = "test";

import test from "node:test";
import assert from "node:assert/strict";
import { env } from "../src/config/env";
import {
  generateSecureOtpCode,
  maskOtpTarget,
  normalizeEmail,
  normalizeIndianPhone,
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

