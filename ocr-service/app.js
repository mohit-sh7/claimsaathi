import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ocrRoutes from "./routes/ocrRoutes.js";
import { handleOCRError } from "./controllers/ocrController.js";
import { securityHeaders } from "./middleware/securityHeaders.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testerPath = path.join(__dirname, "tester", "index.html");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", () => process.env.OCR_TRUST_PROXY === "true");
app.use(securityHeaders);
app.get("/health", (_req, res) => res.json({ status: "ok", service: "claimsaathi-ocr" }));

function serveTester(_req, res, next) {
  if (process.env.OCR_ENABLE_TESTER === "false") return next();
  return res.sendFile(testerPath);
}

app.get("/", serveTester);
app.get("/tester", serveTester);
app.use("/api/ocr", ocrRoutes);
app.use(handleOCRError);
export default app;
