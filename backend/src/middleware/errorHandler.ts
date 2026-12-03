import { NextFunction, Request, Response } from "express";
import multer from "multer";
import { ZodError } from "zod";
import { UploadValidationError } from "./upload";
import { logger } from "../config/logger";

export class HttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({ error: "File exceeds 25 MB upload limit." });
      return;
    }
    res.status(400).json({ error: err.message });
    return;
  }

  if (err instanceof UploadValidationError || err instanceof HttpError) {
    res.status(err.status).json({
      error: err.message,
      ...(err instanceof HttpError && err.code ? { code: err.code } : {}),
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: "Validation failed",
      details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
    return;
  }

  logger.error({ err: err instanceof Error ? err.message : "Unknown error" }, "unhandled_error");
  res.status(500).json({ error: "Internal server error" });
}
