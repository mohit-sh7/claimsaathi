import multer from "multer";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";

const uploadDir = path.join(os.tmpdir(), "claimsaathi-uploads");
const allowed = new Map([
  [".pdf", new Set(["application/pdf"])],
  [".png", new Set(["image/png"])],
  [".jpg", new Set(["image/jpeg"])],
  [".jpeg", new Set(["image/jpeg"])],
  [".tif", new Set(["image/tiff"])],
  [".tiff", new Set(["image/tiff"])],
  [".webp", new Set(["image/webp"])],
]);

const storage = multer.diskStorage({
  destination: async (_req, _file, callback) => {
    try {
      await fs.mkdir(uploadDir, { recursive: true });
      callback(null, uploadDir);
    } catch (error) {
      callback(error);
    }
  },
  filename: (_req, file, callback) => callback(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
});

export const uploadDocument = multer({
  storage,
  limits: { fileSize: Number(process.env.OCR_MAX_UPLOAD_BYTES ?? 25 * 1024 * 1024), files: 1 },
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (!allowed.get(extension)?.has(file.mimetype)) {
      const error = new Error("Upload a PDF, PNG, JPEG, TIFF, or WebP document.");
      error.code = "UNSUPPORTED_FILE_TYPE";
      return callback(error);
    }
    callback(null, true);
  },
}).single("file");
