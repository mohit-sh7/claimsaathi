import { Router } from "express";
import { handleOCR, handleOCRError } from "../controllers/ocrController.js";
import { requireInternalApiKey } from "../middleware/authMiddleware.js";
import { uploadDocument } from "../middleware/uploadMiddleware.js";

const router = Router();
router.post(
  "/",
  requireInternalApiKey,
  (req, res, next) => uploadDocument(req, res, (error) => (error ? handleOCRError(error, req, res, next) : next())),
  handleOCR,
);
export default router;
