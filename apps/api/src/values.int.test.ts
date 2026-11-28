import type { AcceptedResponse, DocumentDetail, DocumentSummary, Progress, ValueDto } from "@lomi/contracts";
import { resetDb, testClient } from "@lomi/db/testing";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { fakeExtraction, invoiceV1, invoiceV2, makeApp, upload, uploadVersion } from "../test/helpers.js";

const prisma = testClient();
beforeEach(() => resetDb(prisma));
afterAll(() => prisma.$disconnect());

async function extractedInvoice() {
  const { app } = await makeApp(prisma);
  const v1 = (await upload(app, "invoice", invoiceV1)).json<AcceptedResponse>();
  const [number, due, total] = await fakeExtraction(prisma, v1.versionId, [
    { field: "invoice_number", value: "INV-2025-0847", evidence: "Invoice Number: INV-2025-0847" },
    { field: "due_date", value: "2025-10-14", evidence: "Due Date: 2025-10-14" },
    { field: "total_amount", value: null, gapReason: "no total found" },
  ]);
  return { app, v1, number: number!, due: due!, total: total! };
}

const review = (app: Awaited<ReturnType<typeof makeApp>>["app"], valueId: string, payload: object) =>
  app.inject({ method: "POST", url: `/values/${valueId}/review`, payload });

describe("POST /values/:id/review", () => {
  it("approves a value as-is", async () => {
    const { app, number } = await extractedInvoice();
    const res = await review(app, number.id, { action: "approve" });

    expect(res.statusCode).toBe(200);
    expect(res.json<ValueDto>()).toMatchObject({
      reviewState: "approved",
      value: "INV-2025-0847",
      effectiveValue: "INV-2025-0847",
      reviews: [{ action: "approve", correctedValue: null, carriedOver: false }],
    });
  });

  it("stores a correction beside the extracted value, keeping history", async () => {
    const { app, due } = await extractedInvoice();
    await review(app, due.id, { action: "approve" });
    const res = await review(app, due.id, { action: "correct", value: "2025-10-15", note: "typo on PDF" });

    const dto = res.json<ValueDto>();
    expect(dto).toMatchObject({ reviewState: "corrected", value: "2025-10-14", effectiveValue: "2025-10-15" });
    expect(dto.reviews.map((r) => r.action)).toEqual(["approve", "correct"]);
    expect(dto.reviews[1]).toMatchObject({ correctedValue: "2025-10-15", note: "typo on PDF" });
  });

  it("lets a reviewer fill a gap with a correction", async () => {
    const { app, total } = await extractedInvoice();
    const dto = (await review(app, total.id, { action: "correct", value: "5230.29" })).json<ValueDto>();
    expect(dto).toMatchObject({ value: null, gapReason: "no total found", effectiveValue: "5230.29" });
  });

  it("validates the body", async () => {
    const { app, due } = await extractedInvoice();
    const res = await review(app, due.id, { action: "correct" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    expect(await prisma.review.count()).toBe(0);
  });

  it("404s for an unknown value", async () => {
    const { app } = await extractedInvoice();
    const res = await review(app, "00000000-0000-0000-0000-000000000000", { action: "approve" });
    expect(res.statusCode).toBe(404);
  });

  it("refuses reviews on a version that is no longer current", async () => {
    const { app, v1, due } = await extractedInvoice();
    await uploadVersion(app, v1.documentId, invoiceV2);

    const res = await review(app, due.id, { action: "approve" });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("VERSION_NOT_CURRENT");
  });

  it("refuses reviews before the version is extracted", async () => {
    const { app, v1, due } = await extractedInvoice();
    await prisma.documentVersion.update({ where: { id: v1.versionId }, data: { status: "failed" } });
    const res = await review(app, due.id, { action: "approve" });
    expect(res.json().error.code).toBe("VERSION_NOT_EXTRACTED");
  });
});

describe("progress and re-extraction view", () => {
  it("counts pending / approved / corrected / carried-over", async () => {
    const { app, v1, number, due } = await extractedInvoice();
    await review(app, number.id, { action: "approve" });
    await review(app, due.id, { action: "correct", value: "2025-10-15" });

    const progress = (await app.inject({ url: `/documents/${v1.documentId}/progress` })).json<Progress>();
    expect(progress).toEqual({ total: 3, pending: 1, approved: 1, corrected: 1, carriedOver: 0 });

    const listed = (await app.inject({ url: "/documents" })).json<DocumentSummary[]>();
    expect(listed[0]!.progress).toEqual(progress);
  });

  it("shows carried-over values apart from changed ones, with the previous value and review", async () => {
    const { app, v1, number, due } = await extractedInvoice();
    await review(app, number.id, { action: "approve" });
    await review(app, due.id, { action: "correct", value: "2025-10-15", note: "checked with vendor" });

    const v2 = (await uploadVersion(app, v1.documentId, invoiceV2)).json<AcceptedResponse>();
    // What the worker will do: carry the unchanged field, reset the changed one.
    await fakeExtraction(prisma, v2.versionId, [
      {
        field: "invoice_number",
        value: "INV-2025-0847",
        evidence: "Invoice Number: INV-2025-0847",
        previousValueId: number.id,
        carriedOver: true,
        reviewState: "approved",
      },
      { field: "due_date", value: "2025-11-13", evidence: "Due Date: 2025-11-13", previousValueId: due.id },
    ]);

    const doc = (await app.inject({ url: `/documents/${v1.documentId}` })).json<DocumentDetail>();
    expect(doc.progress).toMatchObject({ pending: 1, carriedOver: 1 });

    const changed = doc.values.find((v) => v.field === "due_date")!;
    expect(changed).toMatchObject({ reviewState: "pending", carriedOver: false, value: "2025-11-13" });
    expect(changed.previous).toMatchObject({
      version: 1,
      value: "2025-10-14",
      effectiveValue: "2025-10-15",
      reviewState: "corrected",
      latestReview: { action: "correct", note: "checked with vendor" },
    });

    // Re-reviewing a carried-over value makes it this version's own review.
    const carried = doc.values.find((v) => v.field === "invoice_number")!;
    const rereviewed = (await review(app, carried.id, { action: "approve" })).json<ValueDto>();
    expect(rereviewed.carriedOver).toBe(false);

    // Version 1 and its reviews are untouched and still queryable.
    const old = (await app.inject({ url: `/documents/${v1.documentId}?version=1` })).json<DocumentDetail>();
    expect(old.values.find((v) => v.field === "due_date")).toMatchObject({ effectiveValue: "2025-10-15" });
  });
});
