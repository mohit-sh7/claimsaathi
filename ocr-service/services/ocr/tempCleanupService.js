import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const UPLOAD_DIR_NAME = "claimsaathi-uploads";
const OCR_WORK_PREFIXES = ["claimsaathi-ocr-", "claimsaathi-ocr-pdf-"];

/** Remove orphaned ClaimSaathi temp files/directories older than maxAgeMs. */
export async function cleanupStaleTempFiles(options = {}) {
  const tempRoot = options.tempRoot ?? os.tmpdir();
  const maxAgeMs = options.maxAgeMs ?? Number(process.env.OCR_TEMP_MAX_AGE_MS ?? 30 * 60 * 1000);
  const cutoff = (options.now ?? Date.now()) - Math.max(0, maxAgeMs);
  let removed = 0;

  const uploadDir = path.join(tempRoot, UPLOAD_DIR_NAME);
  try {
    const uploadEntries = await fs.readdir(uploadDir, { withFileTypes: true });
    for (const entry of uploadEntries) {
      const fullPath = path.join(uploadDir, entry.name);
      const stat = await fs.stat(fullPath).catch(() => null);
      if (stat && stat.mtimeMs <= cutoff) {
        await fs.rm(fullPath, { recursive: true, force: true }).catch(() => {});
        removed++;
      }
    }
  } catch {
    /* Ignore if uploadDir does not exist yet. */
  }

  try {
    const rootEntries = await fs.readdir(tempRoot, { withFileTypes: true });
    for (const entry of rootEntries) {
      if (!OCR_WORK_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) continue;
      const fullPath = path.join(tempRoot, entry.name);
      const stat = await fs.stat(fullPath).catch(() => null);
      if (stat && stat.mtimeMs <= cutoff) {
        await fs.rm(fullPath, { recursive: true, force: true }).catch(() => {});
        removed++;
      }
    }
  } catch {
    /* Ignore unreadable temp root entries. */
  }

  return { removed };
}

/** Run an initial stale-temp sweep and schedule periodic sweeps without blocking process exit. */
export function startTempCleanupScheduler(options = {}) {
  const intervalMs = options.intervalMs ?? Number(process.env.OCR_TEMP_CLEANUP_INTERVAL_MS ?? 15 * 60 * 1000);
  void cleanupStaleTempFiles(options).catch(() => {});
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return () => {};
  const timer = setInterval(() => {
    void cleanupStaleTempFiles(options).catch(() => {});
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
