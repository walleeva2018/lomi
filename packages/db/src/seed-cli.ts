import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPrismaClient } from "./index.js";
import { seedFixtures } from "./seed.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

// packages/db/dist/seed-cli.js -> <repo>/fixtures (same layout in the docker image).
const fixturesDir =
  process.env.FIXTURES_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../fixtures");

const prisma = createPrismaClient(databaseUrl);
try {
  for (const r of await seedFixtures(prisma, fixturesDir)) {
    console.log(`${r.created ? "seeded " : "exists "} ${r.documentId} v1 (${r.versionId})`);
  }
} finally {
  await prisma.$disconnect();
}
