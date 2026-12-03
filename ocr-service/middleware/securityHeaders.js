/** Apply defensive HTTP headers and optional HTTPS / HSTS enforcement. */
export function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");

  if (process.env.OCR_ENABLE_HSTS === "true") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  if (req.path.startsWith("/api/")) {
    res.setHeader("Cache-Control", "no-store, private");
    res.setHeader("Pragma", "no-cache");

    if (process.env.OCR_REQUIRE_HTTPS === "true" && !req.secure) {
      return res.status(403).json({ error: "HTTPS is required." });
    }
  }

  return next();
}
