import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const boolFromEnv = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === "boolean") return val;
    return val.toLowerCase() === "true" || val === "1";
  });

export const DEFAULT_JWT_SECRET = "dev-change-this-to-a-long-random-secret-in-prod";
export const DEFAULT_LOCAL_ENC_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),

  DATABASE_URL: z
    .string()
    .default("postgresql://claimsaathi:claimsaathi_dev_pw@localhost:5433/claimsaathi?schema=public"),
  REDIS_URL: z.string().default("redis://localhost:6379"),

  JWT_SECRET: z.string().min(8).default(DEFAULT_JWT_SECRET),
  JWT_EXPIRES_IN: z.string().default("7d"),
  OTP_HMAC_SECRET: z.string().optional(),
  PREVIEW_TOKEN_SECRET: z.string().optional(),

  OCR_SERVICE_URL: z
    .string()
    .default("http://127.0.0.1:3000")
    .transform((raw) => {
      const trimmed = raw.trim();
      if (/^https?:\/\//i.test(trimmed)) return trimmed;
      return trimmed.includes(":") ? `http://${trimmed}` : `https://${trimmed}`;
    }),
  OCR_API_KEY: z.string().default(""),
  OCR_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(5000).default(180000),
  OCR_QUEUE_CONCURRENCY: z.coerce.number().int().min(1).default(1),
  OCR_CIRCUIT_THRESHOLD: z.coerce.number().int().min(1).default(3),
  OCR_CIRCUIT_COOLDOWN_MS: z.coerce.number().int().min(1000).default(15000),
  OCR_UNAVAILABLE_RETRY_DELAY_MS: z.coerce.number().int().min(1000).default(15000),
  OCR_MAX_UNAVAILABLE_DEFERS: z.coerce.number().int().min(1).default(20),

  // W9 Kill Switch
  SIGNATURE_CHECK_ENABLED: boolFromEnv.default(true),

  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  LOCAL_STORAGE_DIR: z.string().default("./.local-encrypted-storage"),
  LOCAL_STORAGE_ENC_KEY: z
    .string()
    .default(DEFAULT_LOCAL_ENC_KEY),
  SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),

  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default("ap-south-1"),
  S3_BUCKET: z.string().default("claimsaathi-private"),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: boolFromEnv.default(true),

  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default("gemini-flash-lite-latest"),

  ALERT_WEBHOOK_URL: z.string().optional(),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM_NUMBER: z.string().optional(),
  MSG91_AUTH_KEY: z.string().optional(),
  MSG91_TEMPLATE_ID: z.string().optional(),

  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM: z.string().default("ClaimSaathi <onboarding@resend.dev>"),
  FIREBASE_PROJECT_ID: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: boolFromEnv.default(false),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
});

export function validateRuntimeEnv(target: z.infer<typeof envSchema>): void {
  if (target.NODE_ENV !== "production") return;

  const issues: string[] = [];
  if (!target.JWT_SECRET || target.JWT_SECRET === DEFAULT_JWT_SECRET || target.JWT_SECRET.length < 32) {
    issues.push("JWT_SECRET must be at least 32 characters and not the default placeholder in production.");
  }
  if (
    target.STORAGE_DRIVER === "local" &&
    (target.LOCAL_STORAGE_ENC_KEY === DEFAULT_LOCAL_ENC_KEY ||
      !/^[0-9a-fA-F]{64}$/.test(target.LOCAL_STORAGE_ENC_KEY))
  ) {
    issues.push(
      "LOCAL_STORAGE_ENC_KEY must be a non-default 64-character hex string when STORAGE_DRIVER=local in production."
    );
  }
  if (!target.OCR_API_KEY.trim()) {
    issues.push("OCR_API_KEY must be set in production.");
  }
  if (issues.length > 0) {
    throw new Error(`Unsafe production configuration:\n- ${issues.join("\n- ")}`);
  }
}

export const env = envSchema.parse(process.env);
validateRuntimeEnv(env);
