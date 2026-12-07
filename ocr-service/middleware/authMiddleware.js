import { createHash, timingSafeEqual } from "node:crypto";

function sha256(value) {
  return createHash("sha256").update(String(value), "utf8").digest();
}

function extractToken(req) {
  const headerKey = req.get("x-api-key");
  if (headerKey) return headerKey.trim();
  const auth = req.get("authorization") ?? "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

/** Enforce constant-time shared secret verification; fail-closed in production when OCR_API_KEY is unset. */
export function requireInternalApiKey(req, res, next) {
  const configured = process.env.OCR_API_KEY?.trim();
  if (!configured) {
    if (process.env.NODE_ENV === "production") {
      return res.status(503).json({ error: "OCR service authentication is not configured." });
    }
    return next();
  }

  const provided = extractToken(req);
  if (!provided || !timingSafeEqual(sha256(provided), sha256(configured))) {
    return res.status(401).json({ error: "Unauthorized." });
  }
  return next();
}
