import { NextFunction, Request, Response } from "express";
import { getRedisConnection } from "../queues/ocr.queue";

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: {
  windowMs: number;
  max: number;
  message?: string;
  skipInTest?: boolean;
}) {
  const buckets = new Map<string, RateLimitBucket>();
  const skipInTest = options.skipInTest ?? true;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (skipInTest && process.env.NODE_ENV === "test") {
      next();
      return;
    }

    const now = Date.now();
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const key = `${ip}:${req.baseUrl}`;

    if (process.env.NODE_ENV !== "test") {
      try {
        const redis = getRedisConnection();
        const redisKey = `claimsaathi:rl:${req.baseUrl}:${ip}`;
        const count = await redis.incr(redisKey);
        if (count === 1) {
          await redis.pexpire(redisKey, options.windowMs);
        }
        let ttlMs = await redis.pttl(redisKey);
        if (ttlMs < 0) ttlMs = options.windowMs;

        const remaining = Math.max(0, options.max - count);
        res.setHeader("X-RateLimit-Limit", String(options.max));
        res.setHeader("X-RateLimit-Remaining", String(remaining));

        if (count > options.max) {
          const retryAfterSec = Math.max(1, Math.ceil(ttlMs / 1000));
          res.setHeader("Retry-After", String(retryAfterSec));
          res.status(429).json({
            error: options.message ?? "Too many requests. Please wait a moment and try again.",
          });
          return;
        }

        next();
        return;
      } catch {
        // Fall through to in-memory bucket store if Redis is unreachable
      }
    }

    // Prune expired buckets opportunistically to avoid unbounded memory growth
    if (buckets.size > 5000) {
      for (const [k, b] of buckets.entries()) {
        if (b.resetAt <= now) buckets.delete(k);
      }
    }

    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      res.setHeader("X-RateLimit-Limit", String(options.max));
      res.setHeader("X-RateLimit-Remaining", String(Math.max(0, options.max - 1)));
      next();
      return;
    }

    existing.count += 1;
    const remaining = Math.max(0, options.max - existing.count);
    res.setHeader("X-RateLimit-Limit", String(options.max));
    res.setHeader("X-RateLimit-Remaining", String(remaining));

    if (existing.count > options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        error: options.message ?? "Too many requests. Please wait a moment and try again.",
      });
      return;
    }

    next();
  };
}
