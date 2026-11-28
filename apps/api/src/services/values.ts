import type { ReviewRequest, ValueDto } from "@lomi/contracts";
import type { PrismaClient } from "@lomi/db";
import { conflict, notFound } from "../errors.js";
import { lockDocument } from "./documents.js";
import { toValueDto, valueInclude } from "./mappers.js";

/**
 * Appends a review. Only the current, extracted version is reviewable: once a
 * newer version exists, the older one is history (its reviews were or will be
 * carried forward from what they were at that moment).
 */
export async function reviewValue(prisma: PrismaClient, valueId: string, req: ReviewRequest): Promise<ValueDto> {
  return prisma.$transaction(async (tx) => {
    const value = await tx.extractedValue.findUnique({
      where: { id: valueId },
      select: { id: true, version: { select: { documentId: true, version: true, status: true } } },
    });
    if (!value) throw notFound("VALUE_NOT_FOUND", `value ${valueId} not found`);

    // FOR SHARE blocks a concurrent new-version upload (FOR UPDATE) until this
    // review commits, so a review can never land on a just-superseded version.
    await lockDocument(tx, value.version.documentId, "SHARE");
    await tx.$queryRaw`SELECT id FROM extracted_values WHERE id = ${valueId} FOR UPDATE`;

    const latest = await tx.documentVersion.aggregate({
      where: { documentId: value.version.documentId },
      _max: { version: true },
    });
    if (latest._max.version !== value.version.version) {
      throw conflict(
        "VERSION_NOT_CURRENT",
        `version ${value.version.version} is no longer current (latest is ${latest._max.version}); review the current version`,
      );
    }
    if (value.version.status !== "extracted") {
      throw conflict("VERSION_NOT_EXTRACTED", `version ${value.version.version} is ${value.version.status}`);
    }

    await tx.review.create({
      data: {
        valueId,
        action: req.action,
        correctedValue: req.action === "correct" ? req.value : null,
        note: req.note ?? null,
      },
    });
    const updated = await tx.extractedValue.update({
      where: { id: valueId },
      data: { reviewState: req.action === "correct" ? "corrected" : "approved", carriedOver: false },
      include: valueInclude,
    });
    return toValueDto(updated);
  });
}
