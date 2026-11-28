import multipart from "@fastify/multipart";
import type { ApiErrorBody } from "@lomi/contracts";
import type { PrismaClient } from "@lomi/db";
import Fastify, { type FastifyError, type FastifyInstance, type FastifyServerOptions } from "fastify";
import { ZodError } from "zod";
import { ApiError } from "./errors.js";
import type { ExtractionQueue } from "./queue.js";
import { documentRoutes } from "./routes/documents.js";
import { valueRoutes } from "./routes/values.js";

export interface AppDeps {
  prisma: PrismaClient;
  queue: ExtractionQueue;
  /** Upper bound on how long an upload waits for Redis after committing. */
  enqueueTimeoutMs: number;
}

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const body = (code: string, message: string): ApiErrorBody => ({ error: { code, message } });

export async function buildApp(deps: AppDeps, opts: FastifyServerOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: true, ...opts });
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

  app.setErrorHandler((err: FastifyError | ApiError | ZodError, req, reply) => {
    if (err instanceof ApiError) return reply.code(err.statusCode).send(body(err.code, err.message));
    if (err instanceof ZodError) {
      const message = err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
      return reply.code(400).send(body("VALIDATION_ERROR", message));
    }
    // Fastify/plugin client errors (bad JSON, file too large, ...) keep their status.
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send(body(err.code ?? "BAD_REQUEST", err.message));
    }
    req.log.error({ err }, "unhandled error");
    return reply.code(500).send(body("INTERNAL", "internal server error"));
  });

  app.setNotFoundHandler((req, reply) => reply.code(404).send(body("ROUTE_NOT_FOUND", `${req.method} ${req.url}`)));

  app.get("/health", async () => ({ ok: true }));
  await app.register(async (scope) => documentRoutes(scope, deps));
  await app.register(async (scope) => valueRoutes(scope, deps));

  return app;
}
