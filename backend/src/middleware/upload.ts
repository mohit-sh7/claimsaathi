import multer from "multer";
import path from "path";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB limit matching claimsaathi-ocr

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/tiff",
  "image/webp",
]);

const ALLOWED_EXTENSIONS = new Set([".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".webp"]);

export class UploadValidationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_MIME_TYPES.has(file.mimetype) || !ALLOWED_EXTENSIONS.has(ext)) {
      cb(
        new UploadValidationError(
          "Unsupported file format. Allowed: PDF, PNG, JPG, JPEG, TIF, TIFF, WEBP.",
          400
        )
      );
      return;
    }
    cb(null, true);
  },
});
