// Helpers for integration tests in any package. Not imported by runtime code.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createPrismaClient, type PrismaClient } from "./index.js";

/**
 * One database per package (vitest runs with cwd = the package dir): turbo runs
 * packages' integration suites in parallel, and they each TRUNCATE everything.
 */
const testDbName = `lomi_test_${path.basename(process.cwd()).replace(/[^a-z0-9_]/gi, "_")}`;
const testDbUrl = new URL(process.env.DATABASE_URL_TEST ?? "postgresql://lomi:lomi@localhost:5432/lomi_test");
testDbUrl.pathname = `/${testDbName}`;

export const TEST_DATABASE_URL = testDbUrl.toString();

/** packages/db, whether this file runs from src/ (vitest) or dist/. */
const dbPackageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Repo-root fixtures directory. */
export const FIXTURES_DIR = path.resolve(dbPackageRoot, "../../fixtures");

/** Creates the throwaway test database if needed and applies all migrations. Use as vitest globalSetup. */
export async function prepareTestDatabase(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  const admin = new URL(url);
  admin.pathname = "/postgres";

  const client = new pg.Client({ connectionString: admin.toString() });
  try {
    await client.connect();
  } catch (err) {
    throw new Error(`Integration tests need Postgres at ${admin.host} (run \`docker compose up -d postgres\`)`, {
      cause: err,
    });
  }
  try {
    const exists = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (exists.rowCount === 0) await client.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await client.end();
  }

  execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
    cwd: dbPackageRoot,
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
    stdio: "pipe",
  });
}

export function testClient(): PrismaClient {
  return createPrismaClient(TEST_DATABASE_URL);
}

export async function resetDb(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(
    "TRUNCATE reviews, extracted_values, extraction_runs, version_files, document_versions, documents",
  );
}
