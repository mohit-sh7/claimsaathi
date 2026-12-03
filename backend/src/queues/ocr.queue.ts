import { Queue } from "bullmq";
import IORedis from "ioredis";
import { env } from "../config/env";
import { logger } from "../config/logger";

export interface OcrJobPayload {
  claimId: string;
  claimDocumentId: string;
  userId: string;
  documentVersion: number;
  explicitDocType?: string;
  _unavailableDefers?: number;
}

export const OCR_QUEUE_NAME = "claimsaathi-ocr-jobs";

let sharedConnection: IORedis | null = null;
let sharedQueue: Queue<OcrJobPayload> | null = null;

export function getRedisConnection(): IORedis {
  if (!sharedConnection) {
    sharedConnection = new IORedis(env.REDIS_URL, {
      maxRetriesPerRequest: null,
    });
    sharedConnection.on("error", (err) => {
      logger.error({ err: err.message }, "redis_connection_error");
    });
  }
  return sharedConnection;
}

export function getOcrQueue(): Queue<OcrJobPayload> {
  if (!sharedQueue) {
    sharedQueue = new Queue<OcrJobPayload>(OCR_QUEUE_NAME, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 6, // Handles transient 500s without failing Main Backend
        backoff: {
          type: "exponential",
          delay: 4000,
        },
        removeOnComplete: 200,
        removeOnFail: 200,
      },
    });
    sharedQueue.on("error", (err) => {
      logger.error({ err: err.message }, "ocr_queue_error");
    });
  }
  return sharedQueue;
}

export async function enqueueOcrJob(payload: OcrJobPayload): Promise<string | undefined> {
  const queue = getOcrQueue();
  const job = await queue.add("process-document", payload, {
    jobId: `${payload.claimDocumentId}-v${payload.documentVersion}`,
  });
  return job.id;
}

export async function closeOcrQueue(): Promise<void> {
  if (sharedQueue) {
    await sharedQueue.close().catch(() => {});
    sharedQueue = null;
  }
  if (sharedConnection) {
    await sharedConnection.quit().catch(() => {
      sharedConnection?.disconnect();
    });
    sharedConnection = null;
  }
}
