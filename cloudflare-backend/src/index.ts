import { Hono } from "hono";
import { cors } from "hono/cors";
import { ZodError } from "zod";
import { AppBindings, Env, OcrQueuePayload } from "./types";
import { HttpError, logStructured } from "./lib/errors";
import { healthRoutes } from "./routes/health";
import { authRoutes } from "./routes/auth";
import { policiesRoutes } from "./routes/policies";
import { checklistsRoutes } from "./routes/checklists";
import { irdaiRoutes } from "./routes/irdai";
import { notificationsRoutes } from "./routes/notifications";
import { adminRoutes } from "./routes/admin";
import { claimsRoutes } from "./routes/claims";
import { handleOcrQueueBatch } from "./queues/ocrConsumer";

export function createApp() {
  const app = new Hono<AppBindings>();

  app.use(
    "*",
    cors({
      origin: (origin, c) => {
        const raw = (c.env.CORS_ORIGIN || "http://localhost:5173").trim();
        const allowed = raw
          .split(",")
          .map((s: string) => s.trim().replace(/\/+$/, ""))
          .filter(Boolean);
        if (!origin) return allowed[0] ?? "*";
        const normalized = origin.replace(/\/+$/, "");
        if (allowed.includes("*") || allowed.includes(normalized)) {
          return origin;
        }
        if ((c.env.NODE_ENV || "production") !== "production" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized)) {
          return origin;
        }
        return allowed[0] ?? "";
      },
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization"],
      credentials: true,
      maxAge: 86400,
    })
  );

  app.use("/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.route("/", healthRoutes);
  app.route("/api", healthRoutes);
  app.route("/api/auth", authRoutes);
  app.route("/api/policies", policiesRoutes);
  app.route("/api/checklists", checklistsRoutes);
  app.route("/api/irdai", irdaiRoutes);
  app.route("/api/notifications", notificationsRoutes);
  app.route("/api/admin", adminRoutes);
  app.route("/api", claimsRoutes);

  app.notFound((c) => c.json({ error: "Not found" }, 404));

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(
        { error: err.message, ...(err.code ? { code: err.code } : {}) },
        err.status as 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 502 | 503
      );
    }
    if (err instanceof ZodError) {
      return c.json(
        {
          error: "Validation failed",
          details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
        400
      );
    }
    if (err instanceof SyntaxError && /json/i.test(err.message)) {
      return c.json({ error: "Malformed JSON payload" }, 400);
    }

    logStructured("error", "unhandled_worker_error", {
      path: c.req.path,
      method: c.req.method,
      err: err instanceof Error ? err.message : String(err),
    });

    const isProd = (c.env.NODE_ENV || "production") === "production";
    return c.json(
      {
        error: isProd ? "Internal server error" : err instanceof Error ? err.message : "Unknown error",
      },
      500
    );
  });

  return app;
}

const app = createApp();

export default {
  fetch: app.fetch,
  queue: handleOcrQueueBatch,
} satisfies ExportedHandler<Env, OcrQueuePayload>;
