import { Router } from "express";
import { env } from "../config/env";
import { prisma } from "../db/prisma";
import { getOcrCircuitStatus } from "../services/ocr.client";

export const healthRouter = Router();

healthRouter.get("/health", async (_req, res) => {
  let dbOk = false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbOk = true;
  } catch {
    dbOk = false;
  }

  let ocrOk = false;
  try {
    const ocrRes = await fetch(`${env.OCR_SERVICE_URL.replace(/\/+$/, "")}/health`, {
      signal: AbortSignal.timeout(2000),
    });
    ocrOk = ocrRes.ok;
  } catch {
    ocrOk = false;
  }

  const ocrCircuit = getOcrCircuitStatus();
  const ocrService = ocrOk ? "up" : ocrCircuit.open ? "circuit_open" : "unreachable";

  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? "ok" : "degraded",
    service: "claimsaathi-main-backend",
    dependencies: {
      database: dbOk ? "up" : "down",
      ocrService,
    },
    ocrCircuit,
    signatureCheckEnabled: env.SIGNATURE_CHECK_ENABLED,
    geminiEnabled: Boolean(env.GEMINI_API_KEY),
  });
});
