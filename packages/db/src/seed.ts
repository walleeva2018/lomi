import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { DocumentType, PrismaClient } from "./generated/prisma/client.js";

interface ManifestEntry {
  id: string;
  type: DocumentType;
  title: string;
  versions: { version: number; file: string }[];
}

export interface SeedResult {
  documentId: string;
  versionId: string;
  created: boolean;
}

/**
 * Seeds version 1 of every fixture document. Idempotent: re-running it (every
 * `docker compose up`) never duplicates rows or resets a version's status.
 *
 * Writes to Postgres only. New versions start as `queued`; the worker's startup
 * sweep is what hands them to Redis, so a Redis flush can't lose seeded work.
 */
export async function seedFixtures(prisma: PrismaClient, fixturesDir: string): Promise<SeedResult[]> {
  const manifest = JSON.parse(
    await readFile(path.join(fixturesDir, "documents.json"), "utf8"),
  ) as ManifestEntry[];

  const results: SeedResult[] = [];
  for (const doc of manifest) {
    const v1 = doc.versions.find((v) => v.version === 1);
    if (!v1) throw new Error(`fixture ${doc.id} has no version 1`);
    const bytes = await readFile(path.join(fixturesDir, v1.file));
    const sha256 = createHash("sha256").update(bytes).digest("hex");

    const result = await prisma.$transaction(async (tx) => {
      await tx.document.upsert({
        where: { id: doc.id },
        create: { id: doc.id, type: doc.type, title: doc.title },
        update: {},
      });

      const existing = await tx.documentVersion.findUnique({
        where: { documentId_version: { documentId: doc.id, version: 1 } },
        select: { id: true },
      });
      if (existing) return { documentId: doc.id, versionId: existing.id, created: false };

      const version = await tx.documentVersion.create({
        data: {
          documentId: doc.id,
          version: 1,
          sha256,
          file: { create: { bytes, sizeBytes: bytes.length } },
        },
        select: { id: true },
      });
      return { documentId: doc.id, versionId: version.id, created: true };
    });
    results.push(result);
  }
  return results;
}
