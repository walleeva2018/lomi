import { createHash } from "node:crypto";
import type {
  AcceptedResponse,
  DocumentDetail,
  DocumentSummary,
  DocumentType,
  Progress,
} from "@lomi/contracts";
import { FIELD_SPECS } from "@lomi/contracts";
import type { PrismaClient } from "@lomi/db";
import { conflict, notFound } from "../errors.js";
import { addToProgress, emptyProgress, toDocumentStatus, toValueDto, valueInclude } from "./mappers.js";

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Row lock on the document: serialises version creation, retries and reviews per document. */
async function lockDocument(tx: Tx, documentId: string, mode: "UPDATE" | "SHARE"): Promise<void> {
  const rows =
    mode === "UPDATE"
      ? await tx.$queryRaw<{ id: string }[]>`SELECT id FROM documents WHERE id = ${documentId} FOR UPDATE`
      : await tx.$queryRaw<{ id: string }[]>`SELECT id FROM documents WHERE id = ${documentId} FOR SHARE`;
  if (rows.length === 0) throw notFound("DOCUMENT_NOT_FOUND", `document ${documentId} not found`);
}

export { lockDocument };

export async function createDocument(
  prisma: PrismaClient,
  input: { type: DocumentType; title: string; bytes: Uint8Array<ArrayBuffer> },
): Promise<AcceptedResponse> {
  const doc = await prisma.document.create({
    data: {
      type: input.type,
      title: input.title,
      versions: {
        create: {
          version: 1,
          sha256: sha256(input.bytes),
          file: { create: { bytes: input.bytes, sizeBytes: input.bytes.length } },
        },
      },
    },
    select: { id: true, versions: { select: { id: true } } },
  });
  return { documentId: doc.id, versionId: doc.versions[0]!.id, version: 1, status: "queued", superseded: [] };
}

/**
 * Adds the next version. Any older version still queued or extracting is
 * superseded (its active run abandoned): it can't have reviews yet, so nothing
 * is lost, and the worker discards its result if it finishes anyway.
 */
export async function createVersion(
  prisma: PrismaClient,
  documentId: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<AcceptedResponse> {
  const hash = sha256(bytes);
  return prisma.$transaction(async (tx) => {
    await lockDocument(tx, documentId, "UPDATE");

    const latest = await tx.documentVersion.findFirst({
      where: { documentId },
      orderBy: { version: "desc" },
      select: { version: true, sha256: true },
    });
    if (latest?.sha256 === hash) {
      throw conflict("DUPLICATE_VERSION", `this file is identical to version ${latest.version}`);
    }
    const next = (latest?.version ?? 0) + 1;

    const inFlight = await tx.documentVersion.findMany({
      where: { documentId, status: { in: ["queued", "extracting"] } },
      select: { id: true, version: true },
    });
    if (inFlight.length > 0) {
      const ids = inFlight.map((v) => v.id);
      const reason = `superseded by version ${next}`;
      await tx.documentVersion.updateMany({
        where: { id: { in: ids } },
        data: { status: "superseded", lastError: reason },
      });
      await tx.extractionRun.updateMany({
        where: { versionId: { in: ids }, status: { in: ["queued", "running"] } },
        data: { status: "abandoned", error: reason, finishedAt: new Date() },
      });
    }

    const created = await tx.documentVersion.create({
      data: {
        documentId,
        version: next,
        sha256: hash,
        file: { create: { bytes, sizeBytes: bytes.length } },
      },
      select: { id: true },
    });
    return {
      documentId,
      versionId: created.id,
      version: next,
      status: "queued",
      superseded: inFlight.map((v) => v.version).sort((a, b) => a - b),
    };
  });
}

/** A failed current version goes back to `queued`; anything else is a conflict. */
export async function retryDocument(prisma: PrismaClient, documentId: string): Promise<AcceptedResponse> {
  return prisma.$transaction(async (tx) => {
    await lockDocument(tx, documentId, "UPDATE");
    const current = await tx.documentVersion.findFirst({
      where: { documentId },
      orderBy: { version: "desc" },
      select: { id: true, version: true, status: true },
    });
    if (!current) throw notFound("VERSION_NOT_FOUND", `document ${documentId} has no versions`);
    if (current.status !== "failed") {
      throw conflict("NOT_RETRYABLE", `version ${current.version} is ${current.status}; only failed versions can be retried`);
    }
    await tx.documentVersion.update({ where: { id: current.id }, data: { status: "queued" } });
    return { documentId, versionId: current.id, version: current.version, status: "queued", superseded: [] };
  });
}

async function progressByVersion(prisma: PrismaClient, versionIds: string[]): Promise<Map<string, Progress>> {
  const rows = await prisma.extractedValue.groupBy({
    by: ["versionId", "reviewState", "carriedOver"],
    where: { versionId: { in: versionIds } },
    _count: { _all: true },
  });
  const out = new Map<string, Progress>(versionIds.map((id) => [id, emptyProgress()]));
  for (const row of rows) addToProgress(out.get(row.versionId)!, row, row._count._all);
  return out;
}

export async function listDocuments(prisma: PrismaClient): Promise<DocumentSummary[]> {
  const docs = await prisma.document.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      versions: {
        orderBy: { version: "desc" },
        take: 1,
        select: { id: true, version: true, status: true, lastError: true },
      },
    },
  });
  const withVersion = docs.filter((d) => d.versions.length > 0);
  const progress = await progressByVersion(
    prisma,
    withVersion.map((d) => d.versions[0]!.id),
  );
  return withVersion.map((d) => {
    const current = d.versions[0]!;
    return {
      id: d.id,
      type: d.type,
      title: d.title,
      createdAt: d.createdAt.toISOString(),
      currentVersion: current.version,
      status: toDocumentStatus(current.status),
      lastError: current.lastError,
      progress: progress.get(current.id)!,
    };
  });
}

export async function getDocument(
  prisma: PrismaClient,
  documentId: string,
  versionNumber?: number,
): Promise<DocumentDetail> {
  const doc = await prisma.document.findUnique({
    where: { id: documentId },
    include: { versions: { orderBy: { version: "asc" }, select: { id: true, version: true, status: true, createdAt: true } } },
  });
  const current = doc?.versions.at(-1);
  if (!doc || !current) throw notFound("DOCUMENT_NOT_FOUND", `document ${documentId} not found`);

  const target = versionNumber === undefined ? current : doc.versions.find((v) => v.version === versionNumber);
  if (!target) throw notFound("VERSION_NOT_FOUND", `document ${documentId} has no version ${versionNumber}`);

  const [version, values] = await Promise.all([
    prisma.documentVersion.findUniqueOrThrow({
      where: { id: target.id },
      select: {
        id: true,
        version: true,
        status: true,
        attempts: true,
        lastError: true,
        sha256: true,
        createdAt: true,
        parsedText: true,
      },
    }),
    prisma.extractedValue.findMany({ where: { versionId: target.id }, include: valueInclude }),
  ]);
  // Same order as the field spec for this document type.
  const order = new Map(FIELD_SPECS[doc.type].map((s, i) => [s.field, i]));
  values.sort((a, b) => (order.get(a.field) ?? 99) - (order.get(b.field) ?? 99));

  return {
    id: doc.id,
    type: doc.type,
    title: doc.title,
    createdAt: doc.createdAt.toISOString(),
    currentVersion: current.version,
    status: toDocumentStatus(current.status),
    version: { ...version, isCurrent: version.id === current.id, createdAt: version.createdAt.toISOString() },
    values: values.map(toValueDto),
    progress: values.reduce((p, v) => addToProgress(p, v), emptyProgress()),
    versions: doc.versions.map((v) => ({ version: v.version, status: v.status, createdAt: v.createdAt.toISOString() })),
  };
}

/** Progress of the current version. */
export async function getProgress(prisma: PrismaClient, documentId: string): Promise<Progress> {
  const current = await prisma.documentVersion.findFirst({
    where: { documentId },
    orderBy: { version: "desc" },
    select: { id: true },
  });
  if (!current) throw notFound("DOCUMENT_NOT_FOUND", `document ${documentId} not found`);
  return (await progressByVersion(prisma, [current.id])).get(current.id)!;
}

export async function getFile(
  prisma: PrismaClient,
  documentId: string,
  versionNumber?: number,
): Promise<{ version: number; bytes: Uint8Array; contentType: string }> {
  const version = await prisma.documentVersion.findFirst({
    where: { documentId, ...(versionNumber === undefined ? {} : { version: versionNumber }) },
    orderBy: { version: "desc" },
    select: { version: true, file: { select: { bytes: true, contentType: true } } },
  });
  if (!version?.file) throw notFound("FILE_NOT_FOUND", `no file for document ${documentId}`);
  return { version: version.version, bytes: version.file.bytes, contentType: version.file.contentType };
}
