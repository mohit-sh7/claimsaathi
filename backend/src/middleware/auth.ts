import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { UserRole } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env";

export interface AuthUser {
  userId: string;
  role: UserRole;
  name: string;
}

const accessTokenPayloadSchema = z.object({
  typ: z.literal("access"),
  userId: z.string().uuid(),
  role: z.nativeEnum(UserRole),
  name: z.string(),
});

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function signJwt(payload: AuthUser): string {
  return jwt.sign(
    {
      userId: payload.userId,
      role: payload.role,
      name: payload.name,
      typ: "access",
    },
    env.JWT_SECRET,
    {
      expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"],
    }
  );
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  const token = authHeader.slice("Bearer ".length).trim();
  try {
    const raw = jwt.verify(token, env.JWT_SECRET);
    if (!raw || typeof raw !== "object" || "purpose" in raw) {
      res.status(401).json({ error: "Invalid or expired token" });
      return;
    }
    const parsed = accessTokenPayloadSchema.safeParse(raw);
    if (!parsed.success) {
      res.status(401).json({ error: "Invalid or expired token" });
      return;
    }
    req.user = {
      userId: parsed.data.userId,
      role: parsed.data.role,
      name: parsed.data.name,
    };
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
  }
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: "Forbidden: insufficient permissions" });
      return;
    }
    next();
  };
}
