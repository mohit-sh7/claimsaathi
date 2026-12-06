import crypto from "crypto";
import nodemailer from "nodemailer";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { HttpError } from "../middleware/errorHandler";
import { getRedisConnection } from "../queues/ocr.queue";
import { dispatchSmsText } from "./alert.service";

export type OtpChannel = "phone" | "email";
export type OtpDeliveryChannel = "twilio" | "msg91" | "resend" | "smtp" | "dev_fallback";

interface StoredOtpRecord {
  codeHash: string;
  attempts: number;
  expiresAt: number;
}

const OTP_TTL_SECONDS = 300;
const MAX_OTP_ATTEMPTS = 5;
const OTP_COOLDOWN_SECONDS = 60;
const OTP_DAILY_CAP = 5;
const OTP_DAILY_WINDOW_SECONDS = 24 * 60 * 60;

const otpFallbackStore = new Map<string, StoredOtpRecord>();
const otpCooldownFallback = new Map<string, number>();
const otpDailyFallback = new Map<string, { count: number; resetAt: number }>();
let warnedOtpSecretFallback = false;

export function resetOtpQuotaStore(): void {
  otpCooldownFallback.clear();
  otpDailyFallback.clear();
}

function getOtpHmacSecret(): string {
  const configured = env.OTP_HMAC_SECRET?.trim();
  if (configured) return configured;
  if (!warnedOtpSecretFallback) {
    warnedOtpSecretFallback = true;
    logger.warn(
      { env: env.NODE_ENV },
      "otp_hmac_secret_unset_falling_back_to_jwt_secret"
    );
  }
  return env.JWT_SECRET;
}

export async function enforceOtpRequestQuota(
  channel: OtpChannel,
  target: string,
  nowMs = Date.now()
): Promise<void> {
  const cooldownKey = `claimsaathi:otp_cd:${channel}:${target}`;
  const dailyKey = `claimsaathi:otp_daily:${channel}:${target}`;

  if (process.env.NODE_ENV !== "test") {
    try {
      const redis = getRedisConnection();
      const cdTtl = await redis.ttl(cooldownKey);
      if (cdTtl > 0) {
        throw new HttpError(
          429,
          `Please wait ${cdTtl}s before requesting another OTP for this ${channel}.`
        );
      }

      const dailyCount = await redis.incr(dailyKey);
      if (dailyCount === 1) {
        await redis.expire(dailyKey, OTP_DAILY_WINDOW_SECONDS);
      }
      if (dailyCount > OTP_DAILY_CAP) {
        throw new HttpError(
          429,
          `Daily OTP limit (${OTP_DAILY_CAP}/day) reached for this ${channel}. Please try again tomorrow.`
        );
      }

      await redis.set(cooldownKey, "1", "EX", OTP_COOLDOWN_SECONDS);
      return;
    } catch (err) {
      if (err instanceof HttpError) throw err;
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "otp_quota_redis_fallback"
      );
    }
  }

  const cdUntil = otpCooldownFallback.get(cooldownKey) ?? 0;
  if (cdUntil > nowMs) {
    const waitSec = Math.max(1, Math.ceil((cdUntil - nowMs) / 1000));
    throw new HttpError(
      429,
      `Please wait ${waitSec}s before requesting another OTP for this ${channel}.`
    );
  }

  const daily = otpDailyFallback.get(dailyKey);
  if (!daily || daily.resetAt <= nowMs) {
    otpDailyFallback.set(dailyKey, {
      count: 1,
      resetAt: nowMs + OTP_DAILY_WINDOW_SECONDS * 1000,
    });
  } else {
    if (daily.count >= OTP_DAILY_CAP) {
      throw new HttpError(
        429,
        `Daily OTP limit (${OTP_DAILY_CAP}/day) reached for this ${channel}. Please try again tomorrow.`
      );
    }
    daily.count += 1;
  }

  otpCooldownFallback.set(cooldownKey, nowMs + OTP_COOLDOWN_SECONDS * 1000);
}

export function normalizeIndianPhone(raw: string): string | null {
  const digits = raw.replace(/[^\d]/g, "");
  if (digits.length === 10 && /^[6-9]/.test(digits)) {
    return `+91${digits}`;
  }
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
  return String(crypto.randomInt(100000, 1000000));
}

function hashOtpCode(channel: OtpChannel, target: string, code: string): string {
  return crypto
    .createHmac("sha256", getOtpHmacSecret())
    .update(`${channel}:${target}:${code}`)
    .digest("hex");
}

function constantTimeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function buildRedisKey(channel: OtpChannel, target: string): string {
  return `claimsaathi:otp:${channel}:${target}`;
}

export async function saveOtpRecord(
  channel: OtpChannel,
  target: string,
  code: string,
  ttlSeconds = OTP_TTL_SECONDS
): Promise<void> {
  const record: StoredOtpRecord = {
    codeHash: hashOtpCode(channel, target, code),
    attempts: 0,
    expiresAt: Date.now() + ttlSeconds * 1000,
  };

  if (process.env.NODE_ENV !== "test") {
    try {
      const redis = getRedisConnection();
      await redis.set(buildRedisKey(channel, target), JSON.stringify(record), "EX", ttlSeconds);
      return;
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "otp_redis_save_fallback");
    }
  }

  otpFallbackStore.set(buildRedisKey(channel, target), record);
}

export async function verifyAndConsumeOtp(
  channel: OtpChannel,
  target: string,
  submittedCode: string
): Promise<boolean> {
  const key = buildRedisKey(channel, target);
  let record: StoredOtpRecord | null = null;
  let usingRedis = false;

  if (process.env.NODE_ENV !== "test") {
    try {
      const redis = getRedisConnection();
      const raw = await redis.get(key);
      if (raw) {
        record = JSON.parse(raw) as StoredOtpRecord;
        usingRedis = true;
      }
    } catch {
      usingRedis = false;
    }
  }

  if (!record) {
    record = otpFallbackStore.get(key) ?? null;
  }

  if (!record || record.expiresAt < Date.now() || record.attempts >= MAX_OTP_ATTEMPTS) {
    return false;
  }

  const submittedHash = hashOtpCode(channel, target, submittedCode);
  if (constantTimeHexEqual(record.codeHash, submittedHash)) {
    if (usingRedis) {
      await getRedisConnection().del(key).catch(() => {});
    }
    otpFallbackStore.delete(key);
    return true;
  }

  const nextAttempts = record.attempts + 1;
  if (nextAttempts >= MAX_OTP_ATTEMPTS) {
    if (usingRedis) {
      await getRedisConnection().del(key).catch(() => {});
    }
    otpFallbackStore.delete(key);
    return false;
  }

  const updated: StoredOtpRecord = { ...record, attempts: nextAttempts };
  const remainingSec = Math.max(1, Math.ceil((record.expiresAt - Date.now()) / 1000));
  if (usingRedis) {
    await getRedisConnection()
      .set(key, JSON.stringify(updated), "EX", remainingSec)
      .catch(() => {});
  } else {
    otpFallbackStore.set(key, updated);
  }
  return false;
}

export async function sendEmailOtp(
  email: string,
  code: string,
  purpose: "auth" | "reset",
  fetchImpl: typeof fetch = fetch
): Promise<{ deliveredVia: OtpDeliveryChannel; sent: boolean }> {
  const subject =
    purpose === "reset"
      ? "ClaimSaathi Password Reset Code"
      : "Your ClaimSaathi Verification Code";
  const textBody = `Your ClaimSaathi 6-digit verification code is ${code}. It expires in 5 minutes. Never share this code with anyone.`;
  const htmlBody = `<div style="font-family:Arial,sans-serif;padding:16px;color:#0f172a">
    <h2 style="margin:0 0 12px;color:#065f46">ClaimSaathi Verification</h2>
    <p style="margin:0 0 12px">${purpose === "reset" ? "Use this code to reset your ClaimSaathi password:" : "Use this code to sign in to ClaimSaathi:"}</p>
    <p style="font-size:28px;font-weight:bold;letter-spacing:6px;margin:16px 0;color:#064e3b">${code}</p>
    <p style="font-size:12px;color:#475569">Valid for 5 minutes. If you did not request this, you can safely ignore this email.</p>
  </div>`;

  const resendApiKey = env.RESEND_API_KEY?.trim().replace(/^["']|["']$/g, "");
  const resendFrom = (env.RESEND_FROM || "ClaimSaathi <onboarding@resend.dev>")
    .trim()
    .replace(/^["']|["']$/g, "");

  if (resendApiKey) {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: resendFrom,
        to: [email],
        subject,
        text: textBody,
        html: htmlBody,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      return { deliveredVia: "resend", sent: true };
    }

    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    let resendMsg = "";
    try {
      const parsed = JSON.parse(errText) as { message?: string; error?: string };
      resendMsg = (parsed.message || parsed.error || "").trim();
    } catch {
      resendMsg = errText.trim();
    }
    logger.warn({ status: res.status, err: (resendMsg || errText).slice(0, 180) }, "resend_email_otp_failed");

    const isTestingDomainLimit =
      res.status === 403 &&
      /only send testing emails|verify a domain/i.test(resendMsg);

    if (isTestingDomainLimit) {
      // Automatically fall back to SMTP if configured
      if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
        logger.info("resend_testing_limit_falling_back_to_smtp");
      } else {
        throw new HttpError(
          400,
          "Resend test mode only delivers OTPs to your own Resend account email while using onboarding@resend.dev. Verify a domain on Resend (and set RESEND_FROM), configure SMTP, or sign in with Email + Password."
        );
      }
    } else if (res.status === 401 || res.status === 403) {
      throw new HttpError(502, "Resend API authentication failed. Check RESEND_API_KEY configuration.");
    } else {
      const safeDetail = resendMsg ? resendMsg.slice(0, 140) : `HTTP ${res.status}`;
      throw new HttpError(502, `Email OTP failed via Resend: ${safeDetail}`);
    }
  }

  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
    const transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE || env.SMTP_PORT === 465,
      auth: {
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
      },
    });
    await transporter.sendMail({
      from: env.SMTP_FROM || env.SMTP_USER,
      to: email,
      subject,
      text: textBody,
      html: htmlBody,
    });
    return { deliveredVia: "smtp", sent: true };
  }

  if (env.NODE_ENV === "production") {
    throw new HttpError(503, "Email OTP delivery is not configured on the server.");
  }

  return { deliveredVia: "dev_fallback", sent: false };
}

export async function sendPhoneOtp(
  normalizedPhone: string,
  code: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ deliveredVia: OtpDeliveryChannel; sent: boolean }> {
  const result = await dispatchSmsText(
    normalizedPhone,
    `Your ClaimSaathi verification OTP is ${code}. Valid for 5 minutes.`,
    { otp: code },
    fetchImpl
  );

  if (result.sent && result.provider) {
    return { deliveredVia: result.provider, sent: true };
  }

  if (result.provider) {
    throw new HttpError(
      502,
      result.error || `Failed to send SMS OTP via ${result.provider.toUpperCase()}.`
    );
  }

  if (env.NODE_ENV === "production") {
    throw new HttpError(503, "SMS OTP delivery is not configured on the server.");
  }

  return { deliveredVia: "dev_fallback", sent: false };
}
