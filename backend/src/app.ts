import express from "express";
import cors from "cors";
import helmet from "helmet";
import { env } from "./config/env";
import { errorHandler } from "./middleware/errorHandler";
import { createRateLimiter } from "./middleware/rateLimit";
import { adminRouter } from "./routes/admin.routes";
import { authRouter } from "./routes/auth.routes";
import { checklistsRouter } from "./routes/checklists.routes";
import { claimsRouter } from "./routes/claims.routes";
import { healthRouter } from "./routes/health.routes";
import { irdaiRouter } from "./routes/irdai.routes";
import { notificationsRouter } from "./routes/notifications.routes";
import { policiesRouter } from "./routes/policies.routes";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);

  app.use(
    helmet({
      hsts: env.NODE_ENV === "production" ? { maxAge: 31536000, includeSubDomains: true } : false,
    })
  );
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(",").map((s) => s.trim()),
      credentials: true,
    })
  );
  app.use(express.json({ limit: "2mb" }));

  // Prevent caching of sensitive health/claim API responses
  app.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.use(healthRouter);
  app.use(
    "/api/auth",
    createRateLimiter({ windowMs: 5 * 60 * 1000, max: 60, message: "Too many auth requests." }),
    authRouter
  );
  app.use("/api/checklists", checklistsRouter);
  app.use("/api/policies", policiesRouter);
  app.use(
    "/api",
    createRateLimiter({ windowMs: 60 * 1000, max: 120 }),
    claimsRouter
  );
  app.use("/api/admin", adminRouter);
  app.use("/api/irdai", irdaiRouter);
  app.use("/api/notifications", notificationsRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: "Route not found" });
  });

  app.use(errorHandler);

  return app;
}
