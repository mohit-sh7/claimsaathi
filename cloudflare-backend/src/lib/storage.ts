import { Client } from "pg";
import { Env } from "../types";
import { decryptVaultBytes, encryptVaultBytes, signPreviewJwt } from "./crypto";
import { ensureEncryptedObjectsTable, queryOne } from "./db";
import { HttpError } from "./errors";

export async function storeEncryptedDocument(
  db: Client,
  env: Env,
  objectKey: string,
  plainBytes: Uint8Array,
  mimeType: string
): Promise<void> {
  const packed = await encryptVaultBytes(plainBytes, env);

  if (env.VAULT_R2) {
    await env.VAULT_R2.put(objectKey, packed, {
      httpMetadata: { contentType: "text/plain; charset=utf-8" },
      customMetadata: { originalMimeType: mimeType },
    });
    return;
  }

  await ensureEncryptedObjectsTable(db);
  await db.query(
    `INSERT INTO encrypted_objects (object_key, mime_type, ciphertext, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (object_key) DO UPDATE SET mime_type = EXCLUDED.mime_type, ciphertext = EXCLUDED.ciphertext, updated_at = NOW()`,
    [objectKey, mimeType, packed]
  );
}

export async function loadDecryptedDocument(
  db: Client,
  env: Env,
  objectKey: string
): Promise<Uint8Array> {
  if (env.VAULT_R2) {
    const obj = await env.VAULT_R2.get(objectKey);
    if (obj) {
      const packed = await obj.text();
      return decryptVaultBytes(packed, env);
    }
  }

  await ensureEncryptedObjectsTable(db);
  const row = await queryOne<{ ciphertext: string }>(
    db,
    `SELECT ciphertext FROM encrypted_objects WHERE object_key = $1`,
    [objectKey]
  );
  if (!row) {
    throw new HttpError(404, "Encrypted document payload not found in vault");
  }
  return decryptVaultBytes(row.ciphertext, env);
}

export async function buildSignedPreviewUrl(
  env: Env,
  baseOrigin: string,
  objectKey: string,
  docId: string,
  mimeType: string
): Promise<{ url: string; expiresInSeconds: number }> {
  const ttl = 300;
  const token = await signPreviewJwt({ objectKey, docId, mimeType }, env, ttl);
  const origin = (env.WORKER_PUBLIC_URL || baseOrigin).replace(/\/+$/, "");
  return {
    url: `${origin}/api/documents/preview?token=${encodeURIComponent(token)}`,
    expiresInSeconds: ttl,
  };
}
