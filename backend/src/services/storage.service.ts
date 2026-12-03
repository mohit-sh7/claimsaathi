import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import jwt from "jsonwebtoken";
import { env } from "../config/env";

function getLocalAesKey(): Buffer {
  const raw = env.LOCAL_STORAGE_ENC_KEY;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  return crypto.createHash("sha256").update(raw).digest();
}

function getS3Client(): S3Client {
  return new S3Client({
    region: env.S3_REGION,
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials:
      env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
        ? {
            accessKeyId: env.S3_ACCESS_KEY_ID,
            secretAccessKey: env.S3_SECRET_ACCESS_KEY,
          }
        : undefined,
  });
}

function safeLocalPath(objectKey: string): string {
  const baseDir = path.resolve(env.LOCAL_STORAGE_DIR);
  const resolved = path.resolve(baseDir, objectKey);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error("Invalid object key path");
  }
  return resolved;
}

let bucketEnsured = false;

async function ensureS3Bucket(client: S3Client): Promise<void> {
  if (bucketEnsured) return;
  try {
    await client.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }));
    bucketEnsured = true;
  } catch {
    await client
      .send(new CreateBucketCommand({ Bucket: env.S3_BUCKET }))
      .catch(() => {
        // Ignore BucketAlreadyOwnedByYou race across workers
      });
    bucketEnsured = true;
  }
}

export async function uploadEncryptedObject(
  objectKey: string,
  buffer: Buffer,
  contentType: string
): Promise<void> {
  if (env.STORAGE_DRIVER === "s3") {
    const client = getS3Client();
    await ensureS3Bucket(client);
    await client.send(
      new PutObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: objectKey,
        Body: buffer,
        ContentType: contentType,
        ServerSideEncryption: "AES256",
      })
    );
    return;
  }

  // Local encrypted-at-rest driver (AES-256-GCM)
  const filePath = safeLocalPath(`${objectKey}.enc`);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getLocalAesKey(), iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, authTag, encrypted]);
  await fs.writeFile(filePath, payload);
}

export async function downloadDecryptedObject(objectKey: string): Promise<Buffer> {
  if (env.STORAGE_DRIVER === "s3") {
    const client = getS3Client();
    const res = await client.send(
      new GetObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: objectKey,
      })
    );
    if (!res.Body) {
      throw new Error("Empty S3 object body");
    }
    const bytes = await res.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  const filePath = safeLocalPath(`${objectKey}.enc`);
  const payload = await fs.readFile(filePath);
  const iv = payload.subarray(0, 12);
  const authTag = payload.subarray(12, 28);
  const encrypted = payload.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", getLocalAesKey(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

export async function deleteObject(objectKey: string): Promise<void> {
  if (env.STORAGE_DRIVER === "s3") {
    const client = getS3Client();
    await client.send(
      new DeleteObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: objectKey,
      })
    );
    return;
  }

  const filePath = safeLocalPath(`${objectKey}.enc`);
  await fs.rm(filePath, { force: true });
}

export async function createSignedPreviewUrl(
  objectKey: string,
  documentId: string,
  mimeType: string
): Promise<{ url: string; expiresInSeconds: number }> {
  const expiresInSeconds = env.SIGNED_URL_TTL_SECONDS;

  if (env.STORAGE_DRIVER === "s3") {
    const client = getS3Client();
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: objectKey,
        ResponseContentType: mimeType,
      }),
      { expiresIn: expiresInSeconds }
    );
    return { url, expiresInSeconds };
  }

  // Local signed token URL verified by preview endpoint
  const token = jwt.sign(
    { purpose: "doc_preview", objectKey, documentId, mimeType },
    env.JWT_SECRET,
    { expiresIn: expiresInSeconds }
  );
  return {
    url: `/api/documents/preview?token=${encodeURIComponent(token)}`,
    expiresInSeconds,
  };
}

export function verifyLocalPreviewToken(token: string): {
  objectKey: string;
  documentId: string;
  mimeType: string;
} {
  const decoded = jwt.verify(token, env.JWT_SECRET) as {
    purpose?: string;
    objectKey?: string;
    documentId?: string;
    mimeType?: string;
  };
  if (decoded.purpose !== "doc_preview" || !decoded.objectKey || !decoded.documentId || !decoded.mimeType) {
    throw new Error("Invalid preview token");
  }
  return {
    objectKey: decoded.objectKey,
    documentId: decoded.documentId,
    mimeType: decoded.mimeType,
  };
}
