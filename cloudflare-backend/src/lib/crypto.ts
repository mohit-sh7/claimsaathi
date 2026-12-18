import * as jose from "jose";
import { z } from "zod";
import { AuthUser, Env } from "../types";
import { HttpError } from "./errors";

const FIREBASE_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

const accessTokenPayloadSchema = z
  .object({
    typ: z.literal("access"),
    userId: z.string().uuid(),
    role: z.enum(["PATIENT", "ADMIN"]),
    name: z.string().min(1),
  })
  .strict();

const previewPayloadSchema = z.object({
  purpose: z.literal("doc_preview"),
  typ: z.literal("doc_preview"),
  objectKey: z.string().min(1),
  docId: z.string().min(1),
  mimeType: z.string().min(1),
});

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new HttpError(500, "LOCAL_STORAGE_ENC_KEY must be 64 hex characters");
  }
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function hmacSha256Hex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(utf8(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, toArrayBuffer(utf8(data)));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function getOtpHmacSecret(env: Env): string {
  return (env.OTP_HMAC_SECRET || "").trim() || env.JWT_SECRET;
}

async function getPreviewSigningKey(env: Env): Promise<Uint8Array> {
  const explicit = (env.PREVIEW_TOKEN_SECRET || "").trim();
  if (explicit) return utf8(explicit);
  const derivedHex = await hmacSha256Hex(env.JWT_SECRET, "claimsaathi:preview_token_key_v1");
  return utf8(derivedHex);
}

export async function signAccessJwt(user: AuthUser, env: Env): Promise<string> {
  const ttl = (env.JWT_EXPIRES_IN || "7d").trim();
  return new jose.SignJWT({
    typ: "access",
    userId: user.userId,
    role: user.role,
    name: user.name,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(utf8(env.JWT_SECRET));
}

export async function verifyAccessJwt(token: string, env: Env): Promise<AuthUser> {
  try {
    const { payload } = await jose.jwtVerify(token, utf8(env.JWT_SECRET), {
      algorithms: ["HS256"],
    });
    if ("purpose" in payload && payload.purpose !== undefined) {
      throw new HttpError(401, "Invalid authentication token type");
    }
    const parsed = accessTokenPayloadSchema.safeParse({
      typ: payload.typ,
      userId: payload.userId,
      role: payload.role,
      name: payload.name,
    });
    if (!parsed.success) {
      throw new HttpError(401, "Invalid authentication token payload");
    }
    return {
      userId: parsed.data.userId,
      role: parsed.data.role,
      name: parsed.data.name,
    };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(401, "Invalid or expired authentication token");
  }
}

export async function signPreviewJwt(
  payload: { objectKey: string; docId: string; mimeType: string },
  env: Env,
  ttlSeconds = 300
): Promise<string> {
  const key = await getPreviewSigningKey(env);
  return new jose.SignJWT({
    purpose: "doc_preview",
    typ: "doc_preview",
    objectKey: payload.objectKey,
    docId: payload.docId,
    mimeType: payload.mimeType,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("claimsaathi-preview")
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key);
}

export async function verifyPreviewJwt(token: string, env: Env): Promise<{
  objectKey: string;
  docId: string;
  mimeType: string;
}> {
  try {
    const key = await getPreviewSigningKey(env);
    const { payload } = await jose.jwtVerify(token, key, {
      algorithms: ["HS256"],
      audience: "claimsaathi-preview",
    });
    const parsed = previewPayloadSchema.parse(payload);
    return {
      objectKey: parsed.objectKey,
      docId: parsed.docId,
      mimeType: parsed.mimeType,
    };
  } catch {
    throw new HttpError(401, "Invalid or expired preview token");
  }
}

/**
 * Encrypts bytes with AES-256-GCM matching Node storage format: base64(iv):base64(authTag):base64(ciphertext)
 */
export async function encryptVaultBytes(plainBytes: Uint8Array, env: Env): Promise<string> {
  const rawKey = hexToBytes(env.LOCAL_STORAGE_ENC_KEY);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(rawKey),
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encryptedBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv), tagLength: 128 },
    cryptoKey,
    toArrayBuffer(plainBytes)
  );
  const full = new Uint8Array(encryptedBuf);
  const cipher = full.subarray(0, full.length - 16);
  const tag = full.subarray(full.length - 16);
  return `${bytesToBase64(iv)}:${bytesToBase64(tag)}:${bytesToBase64(cipher)}`;
}

export async function decryptVaultBytes(packed: string, env: Env): Promise<Uint8Array> {
  const parts = packed.split(":");
  if (parts.length !== 3) {
    throw new HttpError(500, "Corrupt encrypted object payload");
  }
  const [ivB64, tagB64, cipherB64] = parts;
  const iv = base64ToBytes(ivB64);
  const tag = base64ToBytes(tagB64);
  const cipher = base64ToBytes(cipherB64);

  const combined = new Uint8Array(cipher.length + tag.length);
  combined.set(cipher, 0);
  combined.set(tag, cipher.length);

  const rawKey = hexToBytes(env.LOCAL_STORAGE_ENC_KEY);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(rawKey),
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  );
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv), tagLength: 128 },
    cryptoKey,
    toArrayBuffer(combined)
  );
  return new Uint8Array(decrypted);
}

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

export async function verifyFirebaseIdTokenWorker(
  idToken: string,
  projectId: string,
  certsOverride?: Record<string, string>
): Promise<{ uid: string; email: string; name: string }> {
  const cleanProject = projectId.trim();
  if (!cleanProject) {
    throw new HttpError(503, "Firebase authentication is not configured on the server.");
  }

  let header: jose.ProtectedHeaderParameters;
  try {
    header = jose.decodeProtectedHeader(idToken);
  } catch {
    throw new HttpError(401, "Invalid Firebase ID token");
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    throw new HttpError(401, "Invalid Firebase ID token header");
  }

  let certs = certsOverride;
  if (!certs) {
    const now = Date.now();
    if (cachedCerts && cachedCerts.expiresAt > now) {
      certs = cachedCerts.certs;
    } else {
      const res = await fetch(FIREBASE_CERTS_URL);
      if (!res.ok) {
        throw new HttpError(502, `Failed to load Firebase certificates (HTTP ${res.status})`);
      }
      certs = (await res.json()) as Record<string, string>;
      const cc = res.headers.get("cache-control") ?? "";
      const match = cc.match(/max-age=(\d+)/i);
      const ttl = match ? Math.max(60, Number(match[1])) : 3600;
      cachedCerts = { certs, expiresAt: now + ttl * 1000 };
    }
  }

  const pem = certs[header.kid];
  if (!pem) {
    throw new HttpError(401, "Unknown Firebase signing key");
  }

  const key = pem.includes("BEGIN CERTIFICATE")
    ? await jose.importX509(pem, "RS256")
    : await jose.importSPKI(pem, "RS256");

  let payload: jose.JWTPayload;
  try {
    const verified = await jose.jwtVerify(idToken, key, {
      algorithms: ["RS256"],
      audience: cleanProject,
      issuer: `https://securetoken.google.com/${cleanProject}`,
    });
    payload = verified.payload;
  } catch {
    throw new HttpError(401, "Invalid or expired Firebase ID token");
  }

  const uid = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!uid || uid.length > 128) {
    throw new HttpError(401, "Invalid Firebase user subject");
  }
  const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
  if (!email) {
    throw new HttpError(401, "Firebase account does not include an email address");
  }
  if (payload.email_verified !== true) {
    throw new HttpError(401, "Email address is not verified in Firebase");
  }
  const authTime = Number(payload.auth_time ?? 0);
  if (!Number.isFinite(authTime) || authTime <= 0 || authTime > Math.floor(Date.now() / 1000) + 300) {
    throw new HttpError(401, "Invalid Firebase auth_time claim");
  }
  const name =
    typeof payload.name === "string" && payload.name.trim()
      ? payload.name.trim().slice(0, 100)
      : email.split("@")[0];

  return { uid, email, name };
}
