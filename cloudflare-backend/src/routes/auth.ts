import { Hono } from "hono";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { AppBindings } from "../types";
import { requireAuth } from "../middleware/auth";
import { queryOne, withDb } from "../lib/db";
import { HttpError } from "../lib/errors";
import { signAccessJwt, verifyFirebaseIdTokenWorker } from "../lib/crypto";
import {
  OtpChannel,
  checkIpRateLimit,
  enforceOtpRequestQuota,
  generateSecureOtpCode,
  maskOtpTarget,
  normalizeEmail,
  normalizeIndianPhone,
  saveOtpRecord,
  sendEmailOtp,
  sendPhoneOtp,
  verifyAndConsumeOtp,
} from "../lib/kvStore";
import { mapUserPublic } from "../lib/mappers";

export const authRoutes = new Hono<AppBindings>();

const registerSchema = z
  .object({
    name: z.string().min(2).max(100),
    email: z.string().email().optional(),
    phone: z.string().min(10).max(16).optional(),
    password: z.string().min(6).max(128),
  })
  .refine((v) => v.email || v.phone, { message: "Either email or phone is required" });

const loginSchema = z
  .object({
    email: z.string().email().optional(),
    phone: z.string().min(10).max(16).optional(),
    password: z.string().min(1),
  })
  .refine((v) => v.email || v.phone, { message: "Either email or phone is required" });

const otpRequestSchema = z
  .object({
    phone: z.string().min(10).max(16).optional(),
    email: z.string().email().optional(),
    purpose: z.enum(["auth", "reset"]).default("auth"),
  })
  .refine((v) => v.phone || v.email, { message: "Either phone or email is required" });

const otpVerifySchema = z
  .object({
    phone: z.string().min(10).max(16).optional(),
    email: z.string().email().optional(),
    otp: z.string().regex(/^\d{6}$/, "OTP must be 6 digits"),
    name: z.string().min(2).max(100).optional(),
  })
  .refine((v) => v.phone || v.email, { message: "Either phone or email is required" });

const resetPasswordSchema = z
  .object({
    phone: z.string().min(10).max(16).optional(),
    email: z.string().email().optional(),
    otp: z.string().regex(/^\d{6}$/, "OTP must be 6 digits"),
    newPassword: z.string().min(6).max(128),
  })
  .refine((v) => v.phone || v.email, { message: "Either phone or email is required" });

function clientIp(req: Request): string {
  return (
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

function resolveOtpTarget(input: { phone?: string; email?: string }): { channel: OtpChannel; target: string } {
  if (input.email) {
    return { channel: "email", target: normalizeEmail(input.email) };
  }
  const normalizedPhone = normalizeIndianPhone(input.phone ?? "");
  if (!normalizedPhone) {
    throw new HttpError(400, "Enter a valid 10-digit Indian mobile number or international +country number");
  }
  return { channel: "phone", target: normalizedPhone };
}

authRoutes.post("/register", async (c) => {
  await checkIpRateLimit(c.env.CLAIMSAATHI_KV, "auth", clientIp(c.req.raw), 60, 20);
  const body = registerSchema.parse(await c.req.json());
  const normalizedEmail = body.email ? normalizeEmail(body.email) : undefined;
  const normalizedPhone = body.phone ? normalizeIndianPhone(body.phone) : undefined;
  if (body.phone && !normalizedPhone) {
    throw new HttpError(400, "Invalid mobile number format");
  }

  const passwordHash = await bcrypt.hash(body.password, 10);

  const userRow = await withDb(c.env, c.executionCtx, async (db) => {
    const existing = await queryOne<{ id: string }>(
      db,
      `SELECT id FROM users
       WHERE ($1::text IS NOT NULL AND email = $1) OR ($2::text IS NOT NULL AND phone = $2)
       LIMIT 1`,
      [normalizedEmail ?? null, normalizedPhone ?? null]
    );
    if (existing) {
      throw new HttpError(409, "Account already exists with this email or phone");
    }

    return queryOne<Record<string, unknown>>(
      db,
      `INSERT INTO users (id, email, phone, name, password_hash, role, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,'PATIENT',NOW(),NOW())
       RETURNING id, email, phone, name, role`,
      [crypto.randomUUID(), normalizedEmail ?? null, normalizedPhone ?? null, body.name.trim(), passwordHash]
    );
  });

  const user = mapUserPublic(userRow!);
  const token = await signAccessJwt({ userId: user.id, role: "PATIENT", name: user.name }, c.env);
  return c.json({ token, user }, 201);
});

authRoutes.post("/login", async (c) => {
  await checkIpRateLimit(c.env.CLAIMSAATHI_KV, "auth", clientIp(c.req.raw), 60, 20);
  const body = loginSchema.parse(await c.req.json());
  const email = body.email ? normalizeEmail(body.email) : null;
  const phone = body.phone ? normalizeIndianPhone(body.phone) ?? body.phone : null;

  const userRow = await withDb(c.env, c.executionCtx, (db) =>
    queryOne<Record<string, unknown>>(
      db,
      `SELECT id, email, phone, name, role, password_hash
       FROM users
       WHERE ($1::text IS NOT NULL AND email = $1) OR ($2::text IS NOT NULL AND phone = $2)
       LIMIT 1`,
      [email, phone]
    )
  );
  if (!userRow) {
    throw new HttpError(401, "Invalid credentials");
  }

  const valid = await bcrypt.compare(body.password, String(userRow.password_hash ?? ""));
  if (!valid) {
    throw new HttpError(401, "Invalid credentials");
  }

  const user = mapUserPublic(userRow);
  const token = await signAccessJwt(
    { userId: user.id, role: user.role === "ADMIN" ? "ADMIN" : "PATIENT", name: user.name },
    c.env
  );
  return c.json({ token, user });
});

authRoutes.post("/otp-request", async (c) => {
  await checkIpRateLimit(c.env.CLAIMSAATHI_KV, "otp", clientIp(c.req.raw), 60, 20);
  const body = otpRequestSchema.parse(await c.req.json());
  const { channel, target } = resolveOtpTarget(body);

  if (body.purpose === "reset") {
    const existing = await withDb(c.env, c.executionCtx, (db) =>
      queryOne<{ id: string }>(
        db,
        channel === "email" ? `SELECT id FROM users WHERE email = $1` : `SELECT id FROM users WHERE phone = $1`,
        [target]
      )
    );
    if (!existing) {
      throw new HttpError(404, `No ClaimSaathi account found for this ${channel}.`);
    }
  }

  await enforceOtpRequestQuota(c.env.CLAIMSAATHI_KV, channel, target);

  const code = generateSecureOtpCode();
  await saveOtpRecord(c.env, channel, target, code);

  const delivery =
    channel === "email"
      ? await sendEmailOtp(c.env, target, code, body.purpose)
      : await sendPhoneOtp(c.env, target, code);

  return c.json({
    message: delivery.sent
      ? `Verification code sent via ${delivery.deliveredVia} to ${maskOtpTarget(channel, target)}.`
      : `Verification code generated for ${maskOtpTarget(channel, target)} (dev fallback — configure SMS/SMTP env keys for live dispatch).`,
    channel,
    targetMasked: maskOtpTarget(channel, target),
    deliveredVia: delivery.deliveredVia,
    expiresInSeconds: 300,
    ...(delivery.deliveredVia === "dev_fallback" && (c.env.NODE_ENV || "production") !== "production"
      ? { devOtp: code }
      : {}),
  });
});

authRoutes.post("/otp-verify", async (c) => {
  await checkIpRateLimit(c.env.CLAIMSAATHI_KV, "otp_verify", clientIp(c.req.raw), 60, 25);
  const body = otpVerifySchema.parse(await c.req.json());
  const { channel, target } = resolveOtpTarget(body);

  const validOtp = await verifyAndConsumeOtp(c.env, channel, target, body.otp);
  if (!validOtp) {
    throw new HttpError(401, "Invalid or expired OTP");
  }

  const fallbackHash = await bcrypt.hash(crypto.randomUUID(), 10);
  const fallbackName = body.name?.trim() || (channel === "email" ? target.split("@")[0] : "ClaimSaathi User");

  const userRow = await withDb(c.env, c.executionCtx, async (db) => {
    const existing = await queryOne<Record<string, unknown>>(
      db,
      channel === "email"
        ? `SELECT id, email, phone, name, role FROM users WHERE email = $1`
        : `SELECT id, email, phone, name, role FROM users WHERE phone = $1`,
      [target]
    );
    if (existing) return existing;

    return queryOne<Record<string, unknown>>(
      db,
      `INSERT INTO users (id, email, phone, name, password_hash, role, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,'PATIENT',NOW(),NOW())
       RETURNING id, email, phone, name, role`,
      [
        crypto.randomUUID(),
        channel === "email" ? target : null,
        channel === "phone" ? target : null,
        fallbackName,
        fallbackHash,
      ]
    );
  });

  const user = mapUserPublic(userRow!);
  const token = await signAccessJwt(
    { userId: user.id, role: user.role === "ADMIN" ? "ADMIN" : "PATIENT", name: user.name },
    c.env
  );
  return c.json({ token, user });
});

authRoutes.post("/reset-password", async (c) => {
  await checkIpRateLimit(c.env.CLAIMSAATHI_KV, "otp_reset", clientIp(c.req.raw), 60, 15);
  const body = resetPasswordSchema.parse(await c.req.json());
  const { channel, target } = resolveOtpTarget(body);

  const validOtp = await verifyAndConsumeOtp(c.env, channel, target, body.otp);
  if (!validOtp) {
    throw new HttpError(401, "Invalid or expired OTP");
  }

  const passwordHash = await bcrypt.hash(body.newPassword, 10);
  const userRow = await withDb(c.env, c.executionCtx, async (db) => {
    const existing = await queryOne<{ id: string }>(
      db,
      channel === "email" ? `SELECT id FROM users WHERE email = $1` : `SELECT id FROM users WHERE phone = $1`,
      [target]
    );
    if (!existing) throw new HttpError(404, "Account not found");

    return queryOne<Record<string, unknown>>(
      db,
      `UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1
       RETURNING id, email, phone, name, role`,
      [existing.id, passwordHash]
    );
  });

  const user = mapUserPublic(userRow!);
  const token = await signAccessJwt(
    { userId: user.id, role: user.role === "ADMIN" ? "ADMIN" : "PATIENT", name: user.name },
    c.env
  );
  return c.json({ message: "Password updated successfully.", token, user });
});

authRoutes.post("/firebase", async (c) => {
  await checkIpRateLimit(c.env.CLAIMSAATHI_KV, "auth_firebase", clientIp(c.req.raw), 60, 25);
  const body = z
    .object({
      idToken: z.string().min(20),
      name: z.string().trim().min(1).max(100).optional(),
    })
    .parse(await c.req.json());

  const firebaseUser = await verifyFirebaseIdTokenWorker(body.idToken, c.env.FIREBASE_PROJECT_ID || "");
  const fallbackHash = await bcrypt.hash(crypto.randomUUID(), 10);

  const userRow = await withDb(c.env, c.executionCtx, async (db) => {
    const existing = await queryOne<Record<string, unknown>>(
      db,
      `SELECT id, email, phone, name, role FROM users WHERE email = $1 LIMIT 1`,
      [firebaseUser.email]
    );
    if (existing) return existing;

    return queryOne<Record<string, unknown>>(
      db,
      `INSERT INTO users (id, email, name, password_hash, role, created_at, updated_at)
       VALUES ($1,$2,$3,$4,'PATIENT',NOW(),NOW())
       RETURNING id, email, phone, name, role`,
      [
        crypto.randomUUID(),
        firebaseUser.email,
        body.name || firebaseUser.name || firebaseUser.email.split("@")[0],
        fallbackHash,
      ]
    );
  });

  const user = mapUserPublic(userRow!);
  const token = await signAccessJwt(
    { userId: user.id, role: user.role === "ADMIN" ? "ADMIN" : "PATIENT", name: user.name },
    c.env
  );
  return c.json({ token, authProvider: "firebase", user });
});

authRoutes.get("/me", requireAuth, async (c) => {
  const authUser = c.get("user");
  const userRow = await withDb(c.env, c.executionCtx, (db) =>
    queryOne<Record<string, unknown>>(
      db,
      `SELECT id, name, email, phone, role, created_at FROM users WHERE id = $1`,
      [authUser.userId]
    )
  );
  if (!userRow) throw new HttpError(404, "User not found");
  return c.json({ user: mapUserPublic(userRow) });
});
