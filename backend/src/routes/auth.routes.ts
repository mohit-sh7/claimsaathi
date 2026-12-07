import crypto from "crypto";
import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { UserRole } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { requireAuth, signJwt } from "../middleware/auth";
import { HttpError } from "../middleware/errorHandler";
import { verifyFirebaseIdToken } from "../services/firebaseAuth.service";
import {
  OtpChannel,
  enforceOtpRequestQuota,
  generateSecureOtpCode,
  maskOtpTarget,
  normalizeEmail,
  normalizeIndianPhone,
  saveOtpRecord,
  sendEmailOtp,
  sendPhoneOtp,
  verifyAndConsumeOtp,
} from "../services/otp.service";

export const authRouter = Router();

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

authRouter.post("/register", async (req, res, next) => {
  try {
    const body = registerSchema.parse(req.body);
    const normalizedEmail = body.email ? normalizeEmail(body.email) : undefined;
    const normalizedPhone = body.phone ? normalizeIndianPhone(body.phone) : undefined;
    if (body.phone && !normalizedPhone) {
      throw new HttpError(400, "Invalid mobile number format");
    }

    const existing = await prisma.user.findFirst({
      where: {
        OR: [
          ...(normalizedEmail ? [{ email: normalizedEmail }] : []),
          ...(normalizedPhone ? [{ phone: normalizedPhone }] : []),
        ],
      },
    });
    if (existing) {
      throw new HttpError(409, "Account already exists with this email or phone");
    }

    const passwordHash = await bcrypt.hash(body.password, 10);
    const user = await prisma.user.create({
      data: {
        name: body.name.trim(),
        email: normalizedEmail ?? null,
        phone: normalizedPhone ?? null,
        passwordHash,
        role: UserRole.PATIENT,
      },
    });

    const token = signJwt({ userId: user.id, role: user.role, name: user.name });
    res.status(201).json({
      token,
      user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/login", async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const whereClause = body.email
      ? { email: normalizeEmail(body.email) }
      : { phone: normalizeIndianPhone(body.phone ?? "") ?? body.phone };

    const user = await prisma.user.findFirst({ where: whereClause });
    if (!user) {
      throw new HttpError(401, "Invalid credentials");
    }

    const valid = await bcrypt.compare(body.password, user.passwordHash);
    if (!valid) {
      throw new HttpError(401, "Invalid credentials");
    }

    const token = signJwt({ userId: user.id, role: user.role, name: user.name });
    res.json({
      token,
      user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/otp-request", async (req, res, next) => {
  try {
    const body = otpRequestSchema.parse(req.body);
    const { channel, target } = resolveOtpTarget(body);

    if (body.purpose === "reset") {
      const existing = await prisma.user.findFirst({
        where: channel === "email" ? { email: target } : { phone: target },
      });
      if (!existing) {
        throw new HttpError(404, `No ClaimSaathi account found for this ${channel}.`);
      }
    }

    await enforceOtpRequestQuota(channel, target);

    const code = generateSecureOtpCode();
    await saveOtpRecord(channel, target, code, 300);

    const delivery =
      channel === "email"
        ? await sendEmailOtp(target, code, body.purpose)
        : await sendPhoneOtp(target, code);

    res.json({
      message:
        delivery.sent
          ? `Verification code sent via ${delivery.deliveredVia} to ${maskOtpTarget(channel, target)}.`
          : `Verification code generated for ${maskOtpTarget(channel, target)} (dev fallback — configure SMS/SMTP env keys for live dispatch).`,
      channel,
      targetMasked: maskOtpTarget(channel, target),
      deliveredVia: delivery.deliveredVia,
      expiresInSeconds: 300,
      ...(delivery.deliveredVia === "dev_fallback" && env.NODE_ENV !== "production" ? { devOtp: code } : {}),
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/otp-verify", async (req, res, next) => {
  try {
    const body = otpVerifySchema.parse(req.body);
    const { channel, target } = resolveOtpTarget(body);

    const validOtp = await verifyAndConsumeOtp(channel, target, body.otp);
    if (!validOtp) {
      throw new HttpError(401, "Invalid or expired OTP");
    }

    let user = await prisma.user.findFirst({
      where: channel === "email" ? { email: target } : { phone: target },
    });

    if (!user) {
      const randomHash = await bcrypt.hash(crypto.randomUUID(), 10);
      const fallbackName =
        body.name?.trim() ||
        (channel === "email" ? target.split("@")[0] : "ClaimSaathi User");

      user = await prisma.user.create({
        data: {
          ...(channel === "email" ? { email: target } : { phone: target }),
          name: fallbackName,
          passwordHash: randomHash,
          role: UserRole.PATIENT,
        },
      });
    }

    const token = signJwt({ userId: user.id, role: user.role, name: user.name });
    res.json({
      token,
      user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/reset-password", async (req, res, next) => {
  try {
    const body = resetPasswordSchema.parse(req.body);
    const { channel, target } = resolveOtpTarget(body);

    const validOtp = await verifyAndConsumeOtp(channel, target, body.otp);
    if (!validOtp) {
      throw new HttpError(401, "Invalid or expired OTP");
    }

    const user = await prisma.user.findFirst({
      where: channel === "email" ? { email: target } : { phone: target },
    });
    if (!user) {
      throw new HttpError(404, "Account not found");
    }

    const passwordHash = await bcrypt.hash(body.newPassword, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash },
    });

    const token = signJwt({ userId: user.id, role: user.role, name: user.name });
    res.json({
      message: "Password updated successfully.",
      token,
      user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/firebase", async (req, res, next) => {
  try {
    const body = z
      .object({
        idToken: z.string().min(20),
        name: z.string().trim().min(1).max(100).optional(),
      })
      .parse(req.body);

    const firebaseUser = await verifyFirebaseIdToken(body.idToken);
    let user = await prisma.user.findFirst({ where: { email: firebaseUser.email } });
    if (!user) {
      const randomHash = await bcrypt.hash(crypto.randomUUID(), 10);
      user = await prisma.user.create({
        data: {
          email: firebaseUser.email,
          name: body.name || firebaseUser.name || firebaseUser.email.split("@")[0],
          passwordHash: randomHash,
          role: UserRole.PATIENT,
        },
      });
    }

    const token = signJwt({ userId: user.id, role: user.role, name: user.name });
    res.json({
      token,
      authProvider: "firebase",
      user: { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.get("/me", requireAuth, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { id: true, name: true, email: true, phone: true, role: true, createdAt: true },
    });
    if (!user) throw new HttpError(404, "User not found");
    res.json({ user });
  } catch (err) {
    next(err);
  }
});
