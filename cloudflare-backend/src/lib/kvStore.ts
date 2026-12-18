import { Env } from "../types";
import { constantTimeEqualHex, getOtpHmacSecret, hmacSha256Hex } from "./crypto";
import { HttpError } from "./errors";

const OTP_TTL_SECONDS = 300;
const OTP_COOLDOWN_SECONDS = 60;
const OTP_DAILY_CAP = 5;
const OTP_DAILY_WINDOW_SECONDS = 86_400;
const MAX_OTP_ATTEMPTS = 5;

export type OtpChannel = "phone" | "email";

interface StoredOtpRecord {
  codeHash: string;
  attempts: number;
  expiresAt: number;
}

export function normalizeIndianPhone(raw: string): string | null {
  const digits = raw.replace(/[^\d]/g, "");
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91${digits}`;
  if (digits.length === 11 && digits.startsWith("0") && /^[6-9]/.test(digits.slice(1))) {
    return `+91${digits.slice(1)}`;
  }
  if (digits.length === 12 && digits.startsWith("91") && /^[6-9]/.test(digits.slice(2))) {
    return `+${digits}`;
  }
  if (raw.trim().startsWith("+") && digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`;
  }
  return null;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function maskOtpTarget(channel: OtpChannel, target: string): string {
  if (channel === "phone") {
    return target.length >= 6 ? `${target.slice(0, 3)}****${target.slice(-4)}` : "****";
  }
  const [local, domain = ""] = target.split("@");
  const safeLocal = local.length <= 2 ? `${local[0] ?? "*"}*` : `${local.slice(0, 2)}***`;
  return domain ? `${safeLocal}@${domain}` : safeLocal;
}

export function generateSecureOtpCode(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(100000 + (buf[0] % 900000));
}

export async function checkIpRateLimit(
  kv: KVNamespace | undefined,
  bucket: string,
  ip: string,
  windowSeconds: number,
  maxRequests: number
): Promise<void> {
  if (!kv) return;
  const bucketSlot = Math.floor(Date.now() / (windowSeconds * 1000));
  const key = `rl:${bucket}:${ip}:${bucketSlot}`;
  const current = Number((await kv.get(key)) || "0");
  if (current >= maxRequests) {
    throw new HttpError(429, "Too many requests. Please wait before trying again.");
  }
  await kv.put(key, String(current + 1), {
    expirationTtl: Math.max(60, windowSeconds + 30),
  });
}

export async function enforceOtpRequestQuota(
  kv: KVNamespace | undefined,
  channel: OtpChannel,
  target: string
): Promise<void> {
  if (!kv) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const cooldownKey = `otp_cd:${channel}:${target}`;
  const dailyKey = `otp_day:${channel}:${target}`;

  const rawCooldown = await kv.get(cooldownKey);
  if (rawCooldown) {
    const waitSec = Math.max(1, Number(rawCooldown) - nowSec);
    throw new HttpError(429, `Please wait ${waitSec}s before requesting another verification code.`);
  }

  const rawDaily = await kv.get(dailyKey);
  let dailyCount = 0;
  let dailyResetAt = nowSec + OTP_DAILY_WINDOW_SECONDS;
  if (rawDaily) {
    try {
      const parsed = JSON.parse(rawDaily) as { count: number; resetAt: number };
      if (parsed.resetAt > nowSec) {
        dailyCount = parsed.count;
        dailyResetAt = parsed.resetAt;
      }
    } catch {
      dailyCount = 0;
    }
  }

  if (dailyCount >= OTP_DAILY_CAP) {
    throw new HttpError(
      429,
      `Daily OTP limit (${OTP_DAILY_CAP}/day) reached for this ${channel}. Please try again tomorrow.`
    );
  }

  await Promise.all([
    kv.put(cooldownKey, String(nowSec + OTP_COOLDOWN_SECONDS), {
      expirationTtl: OTP_COOLDOWN_SECONDS,
    }),
    kv.put(dailyKey, JSON.stringify({ count: dailyCount + 1, resetAt: dailyResetAt }), {
      expirationTtl: Math.max(60, dailyResetAt - nowSec),
    }),
  ]);
}

export async function saveOtpRecord(
  env: Env,
  channel: OtpChannel,
  target: string,
  code: string
): Promise<void> {
  const codeHash = await hmacSha256Hex(getOtpHmacSecret(env), `${channel}:${target}:${code}`);
  const record: StoredOtpRecord = {
    codeHash,
    attempts: 0,
    expiresAt: Date.now() + OTP_TTL_SECONDS * 1000,
  };
  await env.CLAIMSAATHI_KV.put(`otp:${channel}:${target}`, JSON.stringify(record), {
    expirationTtl: OTP_TTL_SECONDS,
  });
}

export async function verifyAndConsumeOtp(
  env: Env,
  channel: OtpChannel,
  target: string,
  submittedCode: string
): Promise<boolean> {
  const key = `otp:${channel}:${target}`;
  const raw = await env.CLAIMSAATHI_KV.get(key);
  if (!raw) return false;

  const record = JSON.parse(raw) as StoredOtpRecord;
  if (record.expiresAt < Date.now() || record.attempts >= MAX_OTP_ATTEMPTS) {
    return false;
  }

  const submittedHash = await hmacSha256Hex(
    getOtpHmacSecret(env),
    `${channel}:${target}:${submittedCode}`
  );
  if (constantTimeEqualHex(record.codeHash, submittedHash)) {
    await env.CLAIMSAATHI_KV.delete(key);
    return true;
  }

  const nextAttempts = record.attempts + 1;
  if (nextAttempts >= MAX_OTP_ATTEMPTS) {
    await env.CLAIMSAATHI_KV.delete(key);
  } else {
    const remainingSec = Math.max(60, Math.ceil((record.expiresAt - Date.now()) / 1000));
    await env.CLAIMSAATHI_KV.put(key, JSON.stringify({ ...record, attempts: nextAttempts }), {
      expirationTtl: remainingSec,
    });
  }
  return false;
}

export async function sendEmailOtp(
  env: Env,
  email: string,
  code: string,
  purpose: "auth" | "reset"
): Promise<{ deliveredVia: "resend" | "dev_fallback"; sent: boolean }> {
  const resendApiKey = (env.RESEND_API_KEY || "").trim().replace(/^["']|["']$/g, "");
  const resendFrom = (env.RESEND_FROM || "ClaimSaathi <onboarding@resend.dev>")
    .trim()
    .replace(/^["']|["']$/g, "");

  if (!resendApiKey) {
    if ((env.NODE_ENV || "production") === "production") {
      throw new HttpError(503, "Email OTP delivery is not configured on the server. Use Firebase Gmail login or Email + Password.");
    }
    return { deliveredVia: "dev_fallback", sent: false };
  }

  const subject =
    purpose === "reset" ? "ClaimSaathi Password Reset Code" : "Your ClaimSaathi Verification Code";
  const text = `Your ClaimSaathi 6-digit verification code is ${code}. It expires in 5 minutes.`;
  const html = `<div style="font-family:Arial,sans-serif;padding:16px;color:#0f172a">
    <h2 style="margin:0 0 12px;color:#065f46">ClaimSaathi Verification</h2>
    <p style="margin:0 0 12px">${purpose === "reset" ? "Use this code to reset your ClaimSaathi password:" : "Use this code to sign in to ClaimSaathi:"}</p>
    <p style="font-size:28px;font-weight:bold;letter-spacing:6px;margin:16px 0;color:#064e3b">${code}</p>
    <p style="font-size:12px;color:#475569">Valid for 5 minutes.</p>
  </div>`;

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from: resendFrom, to: [email], subject, text, html }),
  });

  if (res.ok) return { deliveredVia: "resend", sent: true };
  const errText = await res.text().catch(() => `HTTP ${res.status}`);
  if (res.status === 403 && /only send testing emails|verify a domain/i.test(errText)) {
    throw new HttpError(
      400,
      "Resend test mode only delivers OTPs to your own Resend account email while using onboarding@resend.dev. Use Firebase Email Link / Google Sign-In or verify a Resend domain."
    );
  }
  throw new HttpError(502, `Email OTP failed via Resend: ${errText.slice(0, 140)}`);
}

export async function sendPhoneOtp(
  env: Env,
  normalizedPhone: string,
  code: string
): Promise<{ deliveredVia: "twilio" | "msg91" | "dev_fallback"; sent: boolean }> {
  const text = `Your ClaimSaathi verification OTP is ${code}. Valid for 5 minutes.`;
  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER) {
    const basic = btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`);
    const body = new URLSearchParams({
      To: normalizedPhone,
      From: env.TWILIO_FROM_NUMBER,
      Body: text,
    });
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
      }
    );
    if (res.ok) return { deliveredVia: "twilio", sent: true };
    throw new HttpError(502, `Failed to send SMS OTP via Twilio (HTTP ${res.status})`);
  }

  if (env.MSG91_AUTH_KEY && env.MSG91_TEMPLATE_ID) {
    const res = await fetch("https://control.msg91.com/api/v5/otp", {
      method: "POST",
      headers: { authkey: env.MSG91_AUTH_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        template_id: env.MSG91_TEMPLATE_ID,
        mobile: normalizedPhone.replace(/^\+/, ""),
        otp: code,
      }),
    });
    if (res.ok) return { deliveredVia: "msg91", sent: true };
    throw new HttpError(502, `Failed to send SMS OTP via MSG91 (HTTP ${res.status})`);
  }

  if ((env.NODE_ENV || "production") === "production") {
    throw new HttpError(503, "SMS OTP delivery is not configured on the server.");
  }
  return { deliveredVia: "dev_fallback", sent: false };
}
