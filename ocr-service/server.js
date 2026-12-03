import "dotenv/config";
import app from "./app.js";
import { shutdownPaddleWorker } from "./services/ocr/paddleService.js";
import { shutdownTesseractWorker } from "./services/ocr/tesseractService.js";
import { startTempCleanupScheduler } from "./services/ocr/tempCleanupService.js";

const port = Number(process.env.PORT ?? 3000);
const stopTempCleanup = startTempCleanupScheduler();
const server = app.listen(port, () => console.log(`ClaimSaathi OCR listening on port ${port}`));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    stopTempCleanup();
    shutdownPaddleWorker();
    await shutdownTesseractWorker().catch(() => {});
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  });
}
