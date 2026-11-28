import { EXTRACTION_QUEUE, type ExtractionJobData } from "@lomi/contracts";
import { createPrismaClient } from "@lomi/db";
import { GeminiClient, type LlmClient } from "@lomi/extraction";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { consoleLogger as log } from "./log.js";
import { processVersion, type PipelineDeps } from "./pipeline.js";
import { sweep } from "./sweep.js";

const env = (name: string, fallback?: string) => {
  const v = process.env[name] || fallback;
  if (v === undefined) throw new Error(`${name} is required`);
  return v;
};

const LEASE_MS = 30_000;
const HEARTBEAT_MS = 10_000;
const SWEEP_MS = 15_000;

const prisma = createPrismaClient(env("DATABASE_URL"));
const model = env("GEMINI_MODEL", "gemini-3.5-flash");
const apiKey = process.env.GEMINI_API_KEY;

// A missing key is a visible, retryable failure on each document, not a crash loop.
const llm: LlmClient = apiKey
  ? new GeminiClient(apiKey, model)
  : {
      model,
      generateJson: async () => {
        throw new Error("GEMINI_API_KEY is not set; add it to .env and retry");
      },
    };
if (!apiKey) log.warn("GEMINI_API_KEY is not set; extractions will fail until it is");

const connection = new Redis(env("REDIS_URL", "redis://localhost:6379"), { maxRetriesPerRequest: null });
const queue = new Queue<ExtractionJobData>(EXTRACTION_QUEUE, {
  connection,
  defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
});

const deps: PipelineDeps = { prisma, llm, log, leaseMs: LEASE_MS, heartbeatMs: HEARTBEAT_MS };

const worker = new Worker<ExtractionJobData>(
  EXTRACTION_QUEUE,
  async (job) => {
    const outcome = await processVersion(deps, job.data.versionId);
    log.info("job finished", { versionId: job.data.versionId, ...outcome });
    return outcome;
  },
  { connection, concurrency: 2 },
);
worker.on("ready", () => log.info("worker ready", { queue: EXTRACTION_QUEUE, model }));
worker.on("error", (err) => log.error("worker error", { error: err.message }));

let sweeping = false;
async function runSweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    const r = await sweep(prisma, async (versionId) => {
      await queue.add("extract", { versionId }, { jobId: versionId });
    });
    if (r.recovered.length || r.enqueueErrors) log.info("sweep", { ...r });
  } catch (err) {
    log.error("sweep failed", { error: err instanceof Error ? err.message : String(err) });
  } finally {
    sweeping = false;
  }
}

await runSweep();
const timer = setInterval(() => void runSweep(), SWEEP_MS);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    clearInterval(timer);
    // worker.close() lets in-flight jobs finish; if we are killed first, their
    // leases lapse and the next sweep re-queues them.
    void Promise.allSettled([worker.close(), queue.close()])
      .then(() => prisma.$disconnect())
      .finally(() => process.exit(0));
  });
}
