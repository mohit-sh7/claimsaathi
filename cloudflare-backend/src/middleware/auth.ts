import { MiddlewareHandler } from "hono";
import { AppBindings, UserRole } from "../types";
import { verifyAccessJwt } from "../lib/crypto";
import { HttpError } from "../lib/errors";

export const requireAuth: MiddlewareHandler<AppBindings> = async (c, next) => {
  const header = c.req.header("authorization") || "";
  if (!header.startsWith("Bearer ")) {
    throw new HttpError(401, "Missing Bearer authorization token");
  }
  const token = header.slice(7).trim();
  const user = await verifyAccessJwt(token, c.env);
  c.set("user", user);
  await next();
};

export function requireRole(...roles: UserRole[]): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const user = c.get("user");
    if (!user || !roles.includes(user.role)) {
      throw new HttpError(403, "Forbidden: insufficient role");
    }
    await next();
  };
}
