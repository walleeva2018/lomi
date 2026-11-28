import type { PrismaClient } from "@lomi/db";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";

describe("api", () => {
  it("answers /health without touching the database", async () => {
    const app = await buildApp(
      { prisma: {} as PrismaClient, queue: { enqueue: async () => {}, close: async () => {} }, enqueueTimeoutMs: 10 },
      { logger: false },
    );
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    await app.close();
  });

  it("returns a JSON 404 for unknown routes", async () => {
    const app = await buildApp(
      { prisma: {} as PrismaClient, queue: { enqueue: async () => {}, close: async () => {} }, enqueueTimeoutMs: 10 },
      { logger: false },
    );
    const res = await app.inject({ method: "GET", url: "/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("ROUTE_NOT_FOUND");
    await app.close();
  });
});
