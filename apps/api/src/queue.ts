import { EXTRACTION_QUEUE, type ExtractionJobData } from "@lomi/contracts";
import { Queue } from "bullmq";
import type { FastifyBaseLogger } from "fastify";
import { Redis } from "ioredis";

/** What the API needs from the queue. Tests substitute a recording fake. */
export interface ExtractionQueue {
  enqueue(versionId: string): Promise<void>;
  close(): Promise<void>;
}

export function createBullQueue(redisUrl: string): ExtractionQueue {
  // Fail fast when Redis is down instead of buffering commands: the upload has
  // already been committed to Postgres, and the worker's sweep will pick it up.
  const connection = new Redis(redisUrl, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  connection.on("error", () => {}); // reconnects on its own; failures surface per enqueue
  const queue = new Queue<ExtractionJobData>(EXTRACTION_QUEUE, {
    connection,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
  });

  return {
    async enqueue(versionId) {
      // jobId = versionId: BullMQ ignores a second add while the job exists.
      await queue.add("extract", { versionId }, { jobId: versionId });
    },
    async close() {
      await queue.close();
      connection.disconnect();
    },
  };
}

/**
 * Called after the Postgres transaction commits. Never throws and never makes
 * the caller wait more than `timeoutMs`: Postgres already says `queued`, so a
 * missed enqueue only delays work until the worker's sweep re-enqueues it.
 */
export async function enqueueBestEffort(
  queue: ExtractionQueue,
  versionId: string,
  log: FastifyBaseLogger,
  timeoutMs: number,
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`enqueue timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  try {
    await Promise.race([queue.enqueue(versionId), timeout]);
    return true;
  } catch (err) {
    log.warn({ err, versionId }, "enqueue failed; version stays queued in Postgres for the sweep");
    return false;
  } finally {
    clearTimeout(timer);
  }
}
