import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURES_DIR, resetDb, testClient } from "./testing.js";
import { seedFixtures } from "./seed.js";

const prisma = testClient();
const fixturesDir = FIXTURES_DIR;

beforeEach(() => resetDb(prisma));
afterAll(() => prisma.$disconnect());

async function seededVersionId(): Promise<string> {
  const [first] = await seedFixtures(prisma, fixturesDir);
  return first!.versionId;
}

describe("seedFixtures", () => {
  it("seeds only version 1 of each fixture, queued, with its PDF bytes", async () => {
    await seedFixtures(prisma, fixturesDir);

    const versions = await prisma.documentVersion.findMany({ include: { file: true } });
    expect(versions).toHaveLength(3);
    for (const v of versions) {
      expect(v.version).toBe(1);
      expect(v.status).toBe("queued");
      expect(v.file?.sizeBytes).toBeGreaterThan(0);
      expect(v.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("is idempotent and never resets a version that already progressed", async () => {
    const first = await seedFixtures(prisma, fixturesDir);
    await prisma.documentVersion.update({ where: { id: first[0]!.versionId }, data: { status: "extracted" } });

    const second = await seedFixtures(prisma, fixturesDir);

    expect(second.every((r) => !r.created)).toBe(true);
    expect(second.map((r) => r.versionId)).toEqual(first.map((r) => r.versionId));
    expect(await prisma.documentVersion.count()).toBe(3);
    expect(await prisma.documentVersion.findUnique({ where: { id: first[0]!.versionId } })).toMatchObject({
      status: "extracted",
    });
  });
});

describe("constraints", () => {
  it("allows only one active extraction run per version", async () => {
    const versionId = await seededVersionId();
    const run = await prisma.extractionRun.create({ data: { versionId } });

    await expect(prisma.extractionRun.create({ data: { versionId, status: "running" } })).rejects.toMatchObject({
      code: "P2002",
    });

    // Once the first run is finished, a retry may start.
    await prisma.extractionRun.update({ where: { id: run.id }, data: { status: "failed" } });
    await expect(prisma.extractionRun.create({ data: { versionId } })).resolves.toBeDefined();
  });

  it("rejects a second value for the same field of the same version", async () => {
    const versionId = await seededVersionId();
    const run = await prisma.extractionRun.create({ data: { versionId } });
    const value = { versionId, runId: run.id, field: "invoice_number", fieldType: "string" as const };

    await prisma.extractedValue.create({ data: { ...value, value: "INV-2025-0847" } });
    await expect(prisma.extractedValue.create({ data: { ...value, value: "INV-2025-0847" } })).rejects.toMatchObject({
      code: "P2002",
    });
  });

  it("refuses to delete a version that has history", async () => {
    const versionId = await seededVersionId();
    await expect(prisma.documentVersion.delete({ where: { id: versionId } })).rejects.toThrow();
  });
});
