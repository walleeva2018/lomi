import type { PrismaClient } from "@lomi/db";

export interface SweepResult {
  /** Versions whose run died (lease lapsed) and went back to the queue. */
  recovered: string[];
  /** Queued versions handed to Redis (idempotent: jobId = versionId). */
  enqueued: number;
  enqueueErrors: number;
}

/**
 * Reconciles Redis with Postgres, which is the source of truth. Runs at worker
 * startup and periodically, so a crash, a restart, a lost enqueue or a Redis
 * FLUSHALL all end the same way: the version is queued in Postgres, and the
 * sweep puts it back on the queue.
 */
export async function sweep(
  prisma: PrismaClient,
  enqueue: (versionId: string) => Promise<void>,
  now = new Date(),
): Promise<SweepResult> {
  const recovered: string[] = [];

  const expired = await prisma.extractionRun.findMany({
    where: { status: "running", leaseExpiresAt: { lt: now } },
    select: { id: true, versionId: true },
  });
  for (const run of expired) {
    await prisma.$transaction(async (tx) => {
      const abandoned = await tx.extractionRun.updateMany({
        where: { id: run.id, status: "running", leaseExpiresAt: { lt: now } },
        data: { status: "abandoned", error: "lease expired: worker stopped or lost contact", finishedAt: now },
      });
      if (abandoned.count === 0) return; // heartbeat or commit won the race
      const requeued = await tx.documentVersion.updateMany({
        where: { id: run.versionId, status: "extracting" },
        data: { status: "queued" },
      });
      if (requeued.count > 0) recovered.push(run.versionId);
    });
  }

  // Defensive: `extracting` with no active run can only come from manual edits.
  await prisma.documentVersion.updateMany({
    where: { status: "extracting", runs: { none: { status: { in: ["queued", "running"] } } } },
    data: { status: "queued" },
  });

  const queued = await prisma.documentVersion.findMany({
    where: { status: "queued" },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  let enqueued = 0;
  let enqueueErrors = 0;
  for (const { id } of queued) {
    try {
      await enqueue(id);
      enqueued++;
    } catch {
      enqueueErrors++;
    }
  }
  return { recovered, enqueued, enqueueErrors };
}
