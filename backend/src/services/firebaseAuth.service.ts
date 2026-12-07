import jwt, { JwtHeader } from "jsonwebtoken";
import { env } from "../config/env";
import { HttpError } from "../middleware/errorHandler";
import { normalizeEmail } from "./otp.service";

const FIREBASE_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  name: string;
  emailVerified: boolean;
  signInProvider?: string;
}

interface CertCache {
  certs: Record<string, string>;
  expiresAtMs: number;
}

let certCache: CertCache | null = null;

export function resetFirebaseCertCache(): void {
  certCache = null;
}

async function fetchFirebasePublicCerts(
  fetchImpl: typeof fetch = fetch
): Promise<Record<string, string>> {
  const now = Date.now();
  if (fetchImpl === fetch && certCache && certCache.expiresAtMs > now) {
    return certCache.certs;
  }

  const res = await fetchImpl(FIREBASE_CERTS_URL, {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new HttpError(502, `Failed to load Firebase public certificates (HTTP ${res.status})`);
  }

  const certs = (await res.json()) as Record<string, string>;
  const cacheControl = res.headers.get("cache-control") ?? "";
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;

  if (fetchImpl === fetch) {
    certCache = { certs, expiresAtMs: now + ttlSec * 1000 };
  }
  return certs;
}

export async function verifyFirebaseIdToken(
  idToken: string,
  options: {
    projectId?: string;
    fetchImpl?: typeof fetch;
    certsOverride?: Record<string, string>;
  } = {}
): Promise<VerifiedFirebaseUser> {
  const projectId = (options.projectId ?? env.FIREBASE_PROJECT_ID ?? "").trim();
  if (!projectId) {
    throw new HttpError(503, "Firebase authentication is not configured on the server.");
  }

  const decodedComplete = jwt.decode(idToken, { complete: true }) as {
    header?: JwtHeader & { kid?: string };
    payload?: Record<string, unknown>;
  } | null;

  const header = decodedComplete?.header;
  if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    throw new HttpError(401, "Invalid Firebase ID token header");
  }

  const certs =
    options.certsOverride ?? (await fetchFirebasePublicCerts(options.fetchImpl ?? fetch));
  const publicCert = certs[header.kid];
  if (!publicCert) {
    throw new HttpError(401, "Unknown Firebase signing key");
  }

  let verifiedPayload: Record<string, unknown>;
  try {
    verifiedPayload = jwt.verify(idToken, publicCert, {
      algorithms: ["RS256"],
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
    }) as Record<string, unknown>;
  } catch {
    throw new HttpError(401, "Invalid or expired Firebase ID token");
  }

  const uid = typeof verifiedPayload.sub === "string" ? verifiedPayload.sub.trim() : "";
  if (!uid || uid.length > 128) {
    throw new HttpError(401, "Invalid Firebase user subject");
  }

  const rawEmail = typeof verifiedPayload.email === "string" ? verifiedPayload.email : "";
  const email = rawEmail ? normalizeEmail(rawEmail) : "";
  if (!email) {
    throw new HttpError(401, "Firebase account does not include an email address");
  }

  if (verifiedPayload.email_verified !== true) {
    throw new HttpError(401, "Email address is not verified in Firebase");
  }

  const authTime = Number(verifiedPayload.auth_time ?? 0);
  if (!Number.isFinite(authTime) || authTime <= 0 || authTime > Math.floor(Date.now() / 1000) + 300) {
    throw new HttpError(401, "Invalid Firebase auth_time claim");
  }

  const name =
    typeof verifiedPayload.name === "string" && verifiedPayload.name.trim()
      ? verifiedPayload.name.trim().slice(0, 100)
      : email.split("@")[0];

  const firebaseMeta = verifiedPayload.firebase as { sign_in_provider?: unknown } | undefined;
  const signInProvider =
    typeof firebaseMeta?.sign_in_provider === "string"
      ? firebaseMeta.sign_in_provider
      : undefined;

  return {
    uid,
    email,
    name,
    emailVerified: true,
    signInProvider,
  };
}
