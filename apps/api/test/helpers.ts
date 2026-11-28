import { readFileSync } from "node:fs";
import path from "node:path";
import type { PrismaClient } from "@lomi/db";
import { FIXTURES_DIR } from "@lomi/db/testing";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.js";
import type { ExtractionQueue } from "../src/queue.js";

export const invoiceV1 = readFileSync(path.join(FIXTURES_DIR, "documents/invoice-001.pdf"));
export const invoiceV2 = readFileSync(path.join(FIXTURES_DIR, "documents/invoice-001.v2.pdf"));
export const leaseV1 = readFileSync(path.join(FIXTURES_DIR, "documents/lease-excerpt-001.pdf"));

/** Records enqueues; can be told to fail or hang to simulate Redis trouble. */
export class FakeQueue implements ExtractionQueue {
  enqueued: string[] = [];
  mode: "ok" | "fail" | "hang" = "ok";
  async enqueue(versionId: string): Promise<void> {
    if (this.mode === "fail") throw new Error("redis down");
    if (this.mode === "hang") return new Promise(() => {});
    this.enqueued.push(versionId);
  }
  async close(): Promise<void> {}
}

export async function makeApp(prisma: PrismaClient, queue = new FakeQueue()) {
  const app = await buildApp({ prisma, queue, enqueueTimeoutMs: 100 }, { logger: false });
  return { app, queue };
}

/** Hand-rolled multipart body for app.inject. */
export function multipart(fields: Record<string, string>, file?: { name: string; bytes: Buffer }) {
  const boundary = "----lomi-test-boundary";
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/pdf\r\n\r\n`,
      ),
      file.bytes,
      Buffer.from("\r\n"),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

export async function upload(
  app: FastifyInstance,
  type: string,
  bytes: Buffer,
  title?: string,
): Promise<LightMyRequestResponse> {
  const body = multipart({ type, ...(title ? { title } : {}) }, { name: "doc.pdf", bytes });
  return app.inject({ method: "POST", url: "/documents", ...body });
}

export async function uploadVersion(
  app: FastifyInstance,
  documentId: string,
  bytes: Buffer,
): Promise<LightMyRequestResponse> {
  const body = multipart({}, { name: "doc.pdf", bytes });
  return app.inject({ method: "POST", url: `/documents/${documentId}/versions`, ...body });
}

/**
 * Stands in for the worker (not built yet): marks a version extracted with the
 * given values, optionally linked to the previous version's values.
 */
export async function fakeExtraction(
  prisma: PrismaClient,
  versionId: string,
  values: {
    field: string;
    value: string | null;
    evidence?: string;
    gapReason?: string;
    previousValueId?: string;
    carriedOver?: boolean;
    reviewState?: "pending" | "approved" | "corrected";
  }[],
) {
  const run = await prisma.extractionRun.create({ data: { versionId, status: "succeeded", finishedAt: new Date() } });
  await prisma.documentVersion.update({
    where: { id: versionId },
    data: { status: "extracted", parsedText: values.map((v) => v.evidence ?? "").join("\n") },
  });
  const created = [];
  for (const v of values) {
    created.push(
      await prisma.extractedValue.create({
        data: {
          versionId,
          runId: run.id,
          field: v.field,
          fieldType: "string",
          value: v.value,
          gapReason: v.gapReason ?? null,
          evidenceText: v.evidence ?? null,
          previousValueId: v.previousValueId ?? null,
          carriedOver: v.carriedOver ?? false,
          reviewState: v.reviewState ?? "pending",
        },
      }),
    );
  }
  return created;
}
