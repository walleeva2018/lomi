import { FIELD_SPECS, type DocumentType } from "@lomi/contracts";
import { isUnchanged, validateExtraction, type ValidatedField } from "@lomi/core";
import type { Prisma, PrismaClient } from "@lomi/db";
import { extractCandidates, MalformedResponseError, parsePdf, type LlmClient } from "@lomi/extraction";
import type { Logger } from "./log.js";

export interface PipelineDeps {
  prisma: PrismaClient;
  llm: LlmClient;
  log: Logger;
  /** A running run is presumed dead once its lease lapses without a heartbeat. */
  leaseMs: number;
  heartbeatMs: number;
}

export type Outcome =
  | { kind: "skipped"; reason: string }
  | { kind: "extracted"; runId: string; values: number; gaps: number; carried: number }
  | { kind: "failed"; runId: string; error: string }
  | { kind: "discarded"; runId: string; reason: string };

const errorMessage = (err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.length > 1000 ? `${msg.slice(0, 1000)}…` : msg;
};

/**
 * Extracts one version, end to end. Safe to call any number of times, from any
 * number of workers, for the same version: Postgres decides who does the work.
 *
 *   claim (tx)  ->  parse + LLM + validate (no tx, heartbeating)  ->  commit (tx)
 *
 * Failures become a `failed` state, never an exception, except when Postgres
 * itself is unreachable; then the lease lapses and the sweep re-queues it.
 */
export async function processVersion(deps: PipelineDeps, versionId: string): Promise<Outcome> {
  const claim = await claimVersion(deps, versionId);
  if ("skip" in claim) return { kind: "skipped", reason: claim.skip };
  const { runId, type } = claim;

  const heartbeat = setInterval(() => {
    deps.prisma.extractionRun
      .updateMany({
        where: { id: runId, status: "running" },
        data: { leaseExpiresAt: new Date(Date.now() + deps.leaseMs) },
      })
      .catch((err: unknown) => deps.log.warn("heartbeat failed", { runId, error: errorMessage(err) }));
  }, deps.heartbeatMs);

  try {
    const text = await ensureParsedText(deps.prisma, versionId);
    const specs = FIELD_SPECS[type];
    const out = await extractCandidates(deps.llm, type, specs, text, async (prompt) => {
      // Stored before the call, so even a hung or failed call is debuggable.
      await deps.prisma.extractionRun.update({
        where: { id: runId },
        data: { prompt: `${prompt.system}\n\n---\n\n${prompt.user}` },
      });
    });
    const validated = validateExtraction(specs, text, out.candidates);
    return await commit(deps, versionId, runId, text, validated, {
      text: out.rawText,
      response: out.raw as Prisma.InputJsonValue, // JSON-round-tripped by the client
    });
  } catch (err) {
    return await fail(deps, versionId, runId, err);
  } finally {
    clearInterval(heartbeat);
  }
}

async function claimVersion(
  { prisma, llm, leaseMs }: PipelineDeps,
  versionId: string,
): Promise<{ skip: string } | { runId: string; type: DocumentType }> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM document_versions WHERE id = ${versionId} FOR UPDATE`;
    if (locked.length === 0) return { skip: "version not found" };

    const version = await tx.documentVersion.findUniqueOrThrow({
      where: { id: versionId },
      select: { status: true, document: { select: { type: true } } },
    });
    if (version.status !== "queued" && version.status !== "extracting") {
      return { skip: `version is ${version.status}` };
    }

    const now = new Date();
    const active = await tx.extractionRun.findFirst({
      where: { versionId, status: { in: ["queued", "running"] } },
    });
    if (active?.leaseExpiresAt && active.leaseExpiresAt > now) {
      return { skip: `run ${active.id} holds a live lease` };
    }
    if (active) {
      await tx.extractionRun.update({
        where: { id: active.id },
        data: { status: "abandoned", error: "lease expired before completion", finishedAt: now },
      });
    }

    const run = await tx.extractionRun.create({
      data: {
        versionId,
        status: "running",
        model: llm.model,
        startedAt: now,
        leaseExpiresAt: new Date(now.getTime() + leaseMs),
      },
      select: { id: true },
    });
    await tx.documentVersion.update({
      where: { id: versionId },
      data: { status: "extracting", attempts: { increment: 1 }, lastError: null },
    });
    return { runId: run.id, type: version.document.type };
  });
}

/** Parses the PDF once per version and keeps the text: evidence for version N is always checked against N. */
async function ensureParsedText(prisma: PrismaClient, versionId: string): Promise<string> {
  const { parsedText } = await prisma.documentVersion.findUniqueOrThrow({
    where: { id: versionId },
    select: { parsedText: true },
  });
  if (parsedText !== null) return parsedText;

  const file = await prisma.versionFile.findUnique({ where: { versionId }, select: { bytes: true } });
  if (!file) throw new Error("version has no stored file");
  let text: string;
  try {
    text = await parsePdf(file.bytes);
  } catch (err) {
    throw new Error(`could not parse PDF: ${errorMessage(err)}`, { cause: err });
  }
  if (!text.trim()) throw new Error("PDF contains no extractable text (is it a scanned image?)");

  await prisma.documentVersion.update({ where: { id: versionId }, data: { parsedText: text } });
  return text;
}

async function commit(
  { prisma }: PipelineDeps,
  versionId: string,
  runId: string,
  text: string,
  validated: ValidatedField[],
  rawResponse: Prisma.InputJsonObject,
): Promise<Outcome> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM document_versions WHERE id = ${versionId} FOR UPDATE`;
    const version = await tx.documentVersion.findUniqueOrThrow({
      where: { id: versionId },
      select: { status: true, documentId: true, version: true },
    });
    const run = await tx.extractionRun.findUniqueOrThrow({ where: { id: runId }, select: { status: true } });

    // Superseded by a newer upload, or our lease lapsed and the sweep handed
    // the version to someone else: our result is no longer wanted.
    if (run.status !== "running" || version.status !== "extracting") {
      const reason = `discarded: run is ${run.status}, version is ${version.status}`;
      if (run.status === "running") {
        await tx.extractionRun.update({
          where: { id: runId },
          data: { status: "abandoned", error: reason, rawResponse, finishedAt: new Date(), leaseExpiresAt: null },
        });
      }
      return { kind: "discarded", runId, reason };
    }

    // Carry-over baseline: the latest earlier version that finished extracting.
    const baseline = await tx.documentVersion.findFirst({
      where: { documentId: version.documentId, version: { lt: version.version }, status: "extracted" },
      orderBy: { version: "desc" },
      select: {
        values: { include: { reviews: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 } } },
      },
    });
    const previous = new Map(baseline?.values.map((v) => [v.field, v]) ?? []);

    let carried = 0;
    for (const field of validated) {
      const prev = previous.get(field.field);
      const latestReview = prev?.reviews[0];
      const carry =
        prev !== undefined &&
        latestReview !== undefined &&
        prev.reviewState !== "pending" &&
        isUnchanged(prev, field, text);

      const created = await tx.extractedValue.create({
        data: {
          ...field,
          versionId,
          runId,
          previousValueId: prev?.id ?? null,
          reviewState: carry ? prev.reviewState : "pending",
          carriedOver: carry,
        },
        select: { id: true },
      });
      if (carry) {
        await tx.review.create({
          data: {
            valueId: created.id,
            action: latestReview.action,
            correctedValue: latestReview.correctedValue,
            note: latestReview.note,
            carriedFromReviewId: latestReview.id,
          },
        });
        carried++;
      }
    }

    const finishedAt = new Date();
    await tx.extractionRun.update({
      where: { id: runId },
      data: { status: "succeeded", rawResponse, finishedAt, leaseExpiresAt: null },
    });
    await tx.documentVersion.update({ where: { id: versionId }, data: { status: "extracted", lastError: null } });

    return {
      kind: "extracted",
      runId,
      values: validated.length,
      gaps: validated.filter((v) => v.value === null).length,
      carried,
    };
  });
}

async function fail(deps: PipelineDeps, versionId: string, runId: string, err: unknown): Promise<Outcome> {
  const error = errorMessage(err);
  const rawResponse =
    err instanceof MalformedResponseError
      ? ({ text: err.rawText, response: err.raw } as Prisma.InputJsonObject) // raw is JSON-round-tripped
      : undefined;
  await deps.prisma.$transaction(async (tx) => {
    const run = await tx.extractionRun.updateMany({
      where: { id: runId, status: "running" },
      data: { status: "failed", error, rawResponse, finishedAt: new Date(), leaseExpiresAt: null },
    });
    // Only if this run still owns the version (it may have been superseded meanwhile).
    if (run.count > 0) {
      await tx.documentVersion.updateMany({
        where: { id: versionId, status: "extracting" },
        data: { status: "failed", lastError: error },
      });
    }
  });
  deps.log.warn("extraction failed", { versionId, runId, error });
  return { kind: "failed", runId, error };
}
