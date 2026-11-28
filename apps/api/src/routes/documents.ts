import { DocumentQuery, DocumentType } from "@lomi/contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../app.js";
import { badRequest } from "../errors.js";
import { enqueueBestEffort } from "../queue.js";
import {
  createDocument,
  createVersion,
  getDocument,
  getFile,
  getProgress,
  listDocuments,
  retryDocument,
} from "../services/documents.js";

const IdParams = z.object({ id: z.string().min(1) });
const PDF_MAGIC = Buffer.from("%PDF-");

interface Upload {
  fields: Record<string, string>;
  file?: { filename: string; bytes: Uint8Array<ArrayBuffer> };
}

async function readUpload(req: FastifyRequest): Promise<Upload> {
  if (!req.isMultipart()) throw badRequest("MULTIPART_REQUIRED", "send multipart/form-data with a `file` field");
  const upload: Upload = { fields: {} };
  for await (const part of req.parts()) {
    if (part.type === "file") {
      if (part.fieldname !== "file") throw badRequest("UNEXPECTED_FILE", `unexpected file field "${part.fieldname}"`);
      // Copy into a plain ArrayBuffer-backed array (what Prisma Bytes expects).
      upload.file = { filename: part.filename, bytes: new Uint8Array(await part.toBuffer()) };
    } else {
      upload.fields[part.fieldname] = String(part.value);
    }
  }
  const bytes = upload.file?.bytes;
  if (!bytes || bytes.length === 0) throw badRequest("FILE_REQUIRED", "a non-empty `file` is required");
  // Trust the content, not the filename or the client's content-type.
  if (!PDF_MAGIC.equals(bytes.subarray(0, PDF_MAGIC.length))) throw badRequest("NOT_A_PDF", "the file is not a PDF");
  return upload;
}

export async function documentRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { prisma, queue, enqueueTimeoutMs } = deps;

  app.get("/documents", async () => listDocuments(prisma));

  app.post("/documents", async (req, reply) => {
    const { fields, file } = await readUpload(req);
    const type = DocumentType.safeParse(fields.type);
    if (!type.success) {
      throw badRequest("INVALID_TYPE", `type must be one of: ${DocumentType.options.join(", ")}`);
    }
    const title = fields.title?.trim() || file!.filename.replace(/\.pdf$/i, "") || "Untitled document";

    const accepted = await createDocument(prisma, { type: type.data, title, bytes: file!.bytes });
    await enqueueBestEffort(queue, accepted.versionId, req.log, enqueueTimeoutMs);
    return reply.code(202).send(accepted);
  });

  app.post("/documents/:id/versions", async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const { file } = await readUpload(req);
    const accepted = await createVersion(prisma, id, file!.bytes);
    await enqueueBestEffort(queue, accepted.versionId, req.log, enqueueTimeoutMs);
    return reply.code(202).send(accepted);
  });

  app.post("/documents/:id/retry", async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const accepted = await retryDocument(prisma, id);
    await enqueueBestEffort(queue, accepted.versionId, req.log, enqueueTimeoutMs);
    return reply.code(202).send(accepted);
  });

  app.get("/documents/:id", async (req) => {
    const { id } = IdParams.parse(req.params);
    const { version } = DocumentQuery.parse(req.query);
    return getDocument(prisma, id, version);
  });

  app.get("/documents/:id/progress", async (req) => {
    const { id } = IdParams.parse(req.params);
    return getProgress(prisma, id);
  });

  app.get("/documents/:id/file", async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const { version } = DocumentQuery.parse(req.query);
    const file = await getFile(prisma, id, version);
    return reply
      .type(file.contentType)
      .header("content-disposition", `inline; filename="${id}-v${file.version}.pdf"`)
      .send(Buffer.from(file.bytes));
  });
}
