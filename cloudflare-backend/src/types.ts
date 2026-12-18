export interface OcrQueuePayload {
  claimId: string;
  claimDocumentId: string;
  userId: string;
  documentVersion: number;
  explicitDocType?: string;
}

export interface Env {
  HYPERDRIVE: Hyperdrive;
  CLAIMSAATHI_KV: KVNamespace;
  OCR_QUEUE: Queue<OcrQueuePayload>;
  VAULT_R2?: R2Bucket;

  NODE_ENV?: string;
  CORS_ORIGIN?: string;
  WORKER_PUBLIC_URL?: string;
  JWT_SECRET: string;
  JWT_EXPIRES_IN?: string;
  OTP_HMAC_SECRET?: string;
  PREVIEW_TOKEN_SECRET?: string;
  LOCAL_STORAGE_ENC_KEY: string;
  OCR_SERVICE_URL: string;
  OCR_API_KEY: string;
  OCR_REQUEST_TIMEOUT_MS?: string;
  SIGNATURE_CHECK_ENABLED?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
  FIREBASE_PROJECT_ID?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM_NUMBER?: string;
  MSG91_AUTH_KEY?: string;
  MSG91_TEMPLATE_ID?: string;
  ALERT_WEBHOOK_URL?: string;
}

export type UserRole = "PATIENT" | "ADMIN";

export interface AuthUser {
  userId: string;
  role: UserRole;
  name: string;
}

export type AppBindings = {
  Bindings: Env;
  Variables: {
    user: AuthUser;
    requestOrigin: string;
  };
};
