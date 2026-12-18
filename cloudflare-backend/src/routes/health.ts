import { Hono } from "hono";
import { AppBindings } from "../types";
import { withDb } from "../lib/db";

export const healthRoutes = new Hono<AppBindings>();

healthRoutes.get("/health", async (c) => {
  let dbStatus: "up" | "down" = "down";
  try {
    await withDb(c.env, c.executionCtx, async (db) => {
      await db.query("SELECT 1");
    });
    dbStatus = "up";
  } catch {
    dbStatus = "down";
  }

  let ocrStatus = "down";
  let ocrBody: Record<string, unknown> | null = null;
  try {
    const baseUrl = (c.env.OCR_SERVICE_URL || "").trim().replace(/\/+$/, "");
    if (baseUrl) {
      const res = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        ocrStatus = "up";
        ocrBody = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      }
    }
  } catch {
    ocrStatus = "down";
  }

  return c.json({
    status: dbStatus === "up" ? "ok" : "degraded",
    runtime: "cloudflare-workers",
    timestamp: new Date().toISOString(),
    services: {
      database: dbStatus,
      ocrService: ocrStatus,
      ocrDetails: ocrBody,
    },
  });
});
