import { env } from "./config/env";
import { logger } from "./config/logger";
import { prisma } from "./db/prisma";
import { ensureReferenceDataSeeded } from "./db/seedDefaults";
import { createApp } from "./app";
import { closeOcrQueue } from "./queues/ocr.queue";
import { startOcrWorker } from "./queues/ocr.worker";

async function bootstrap() {
  await ensureReferenceDataSeeded(prisma);

  const app = createApp();
  const worker = startOcrWorker();

  const server = app.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        ocrConcurrency: env.OCR_QUEUE_CONCURRENCY,
        signatureCheckEnabled: env.SIGNATURE_CHECK_ENABLED,
      },
      "claimsaathi_main_backend_started"
    );
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting_down");
    server.close();
    await worker.close();
    await closeOcrQueue();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

bootstrap().catch((err) => {
  logger.error({ err: err instanceof Error ? err.message : String(err) }, "bootstrap_failed");
  process.exit(1);
});
