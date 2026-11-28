import { createPrismaClient } from "@lomi/db";
import { buildApp } from "./app.js";
import { createBullQueue } from "./queue.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");

const prisma = createPrismaClient(databaseUrl);
const queue = createBullQueue(process.env.REDIS_URL ?? "redis://localhost:6379");
const app = await buildApp({ prisma, queue, enqueueTimeoutMs: 1000 });

app.addHook("onClose", async () => {
  await queue.close();
  await prisma.$disconnect();
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}

await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
