import { seedFixtures } from "@lomi/db";
import { FIXTURES_DIR, resetDb, testClient } from "@lomi/db/testing";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addVersion, deps, docText, FakeLlm, fixture, goodInvoiceLlm, invoiceAnswers } from "../test/helpers.js";
import { processVersion } from "./pipeline.js";
import { sweep } from "./sweep.js";

const prisma = testClient();
afterAll(() => prisma.$disconnect());

let invoiceV1: string;
beforeEach(async () => {
  await resetDb(prisma);
  const seeded = await seedFixtures(prisma, FIXTURES_DIR);
  invoiceV1 = seeded.find((s) => s.documentId === "doc-invoice-001")!.versionId;
});

const valuesOf = (versionId: string) =>
  prisma.extractedValue.findMany({ where: { versionId }, include: { reviews: true }, orderBy: { field: "asc" } });

describe("processVersion", () => {
  it("extracts, stores verified values with evidence, and records the run", async () => {
    const outcome = await processVersion(deps(prisma, goodInvoiceLlm()), invoiceV1);
    expect(outcome).toMatchObject({ kind: "extracted", values: 5, gaps: 0, carried: 0 });

    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: invoiceV1 }, include: { runs: true } });
    expect(version).toMatchObject({ status: "extracted", attempts: 1, lastError: null });
    expect(version.parsedText).toContain("Total Due: $5,230.29");
    expect(version.runs).toHaveLength(1);
    expect(version.runs[0]).toMatchObject({ status: "succeeded", model: "fake-model", leaseExpiresAt: null });
    expect(version.runs[0]!.prompt).toContain("invoice_number");
    expect(version.runs[0]!.rawResponse).toBeTruthy();

    const total = (await valuesOf(invoiceV1)).find((v) => v.field === "total_amount")!;
    expect(total).toMatchObject({ value: "5230.29", evidenceText: "Total Due: $5,230.29", reviewState: "pending" });
    expect(version.parsedText!.slice(total.evidenceStart!, total.evidenceEnd!)).toBe("Total Due: $5,230.29");
  });

  it("never duplicates values, whether re-run later or raced", async () => {
    const llm = goodInvoiceLlm();
    const [a, b] = await Promise.all([
      processVersion(deps(prisma, llm), invoiceV1),
      processVersion(deps(prisma, llm), invoiceV1),
    ]);
    expect([a.kind, b.kind].sort()).toEqual(["extracted", "skipped"]);
    expect(await processVersion(deps(prisma, llm), invoiceV1)).toMatchObject({ kind: "skipped" });

    expect(await prisma.extractedValue.count({ where: { versionId: invoiceV1 } })).toBe(5);
    expect(llm.calls).toBe(1);
  });

  it("turns hallucinated evidence into gaps, never values", async () => {
    const llm = new FakeLlm((p) =>
      invoiceAnswers(docText(p)).map((a) =>
        a.field === "total_amount" ? { ...a, value: "5230.29", evidence: "Grand Total: $5,230.29" } : a,
      ),
    );
    const outcome = await processVersion(deps(prisma, llm), invoiceV1);
    expect(outcome).toMatchObject({ kind: "extracted", gaps: 1 });
    const total = (await valuesOf(invoiceV1)).find((v) => v.field === "total_amount")!;
    expect(total).toMatchObject({ value: null, evidenceText: null });
    expect(total.gapReason).toMatch(/does not appear verbatim/);
  });

  it("records an LLM error as a failed, retryable state", async () => {
    const broken = new FakeLlm(() => {
      throw new Error("503 model overloaded");
    });
    expect(await processVersion(deps(prisma, broken), invoiceV1)).toMatchObject({ kind: "failed" });
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: invoiceV1 } })).toMatchObject({
      status: "failed",
      lastError: "503 model overloaded",
    });
    // The prompt was stored before the call, for debugging.
    const failedRun = await prisma.extractionRun.findFirstOrThrow({ where: { versionId: invoiceV1 } });
    expect(failedRun).toMatchObject({ status: "failed", error: "503 model overloaded" });
    expect(failedRun.prompt).toContain("Document text");

    // What POST /documents/:id/retry does, then the next job.
    await prisma.documentVersion.update({ where: { id: invoiceV1 }, data: { status: "queued" } });
    expect(await processVersion(deps(prisma, goodInvoiceLlm()), invoiceV1)).toMatchObject({ kind: "extracted" });
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: invoiceV1 } })).toMatchObject({ attempts: 2 });
  });

  it("records malformed model output as a failure, keeping the raw response", async () => {
    const llm = { model: "fake", generateJson: async () => ({ text: "Sure! Here you go", raw: {} }) };
    expect(await processVersion(deps(prisma, llm), invoiceV1)).toMatchObject({ kind: "failed" });
    const run = await prisma.extractionRun.findFirstOrThrow({ where: { versionId: invoiceV1 } });
    expect(run.rawResponse).toMatchObject({ text: "Sure! Here you go" });
  });

  it("discards its result if the version was superseded mid-extraction", async () => {
    const llm = new FakeLlm(async (p) => {
      // A new upload lands while the model is thinking (what the API does).
      await prisma.documentVersion.update({ where: { id: invoiceV1 }, data: { status: "superseded" } });
      await prisma.extractionRun.updateMany({ where: { versionId: invoiceV1, status: "running" }, data: { status: "abandoned" } });
      return invoiceAnswers(docText(p));
    });
    expect(await processVersion(deps(prisma, llm), invoiceV1)).toMatchObject({ kind: "discarded" });
    expect(await prisma.extractedValue.count()).toBe(0);
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: invoiceV1 } })).toMatchObject({
      status: "superseded",
    });
  });
});

describe("re-extraction carry-over", () => {
  it("leaves exactly the two changed invoice fields for re-review", async () => {
    await processVersion(deps(prisma, goodInvoiceLlm()), invoiceV1);
    const v1 = await valuesOf(invoiceV1);
    for (const v of v1) {
      await prisma.review.create({
        data:
          v.field === "vendor_name"
            ? { valueId: v.id, action: "correct", correctedValue: "Meridian Office Supplies LLC", note: "title case" }
            : { valueId: v.id, action: "approve" },
      });
      await prisma.extractedValue.update({
        where: { id: v.id },
        data: { reviewState: v.field === "vendor_name" ? "corrected" : "approved" },
      });
    }

    const v2 = await addVersion(prisma, "doc-invoice-001", 2, fixture("invoice-001.v2.pdf"));
    expect(await processVersion(deps(prisma, goodInvoiceLlm()), v2.id)).toMatchObject({ kind: "extracted", carried: 3 });

    const byField = Object.fromEntries((await valuesOf(v2.id)).map((v) => [v.field, v]));
    expect(Object.keys(byField).filter((f) => byField[f]!.reviewState === "pending").sort()).toEqual([
      "due_date",
      "total_amount",
    ]);
    expect(byField.due_date).toMatchObject({ value: "2025-11-13", carriedOver: false });
    expect(byField.due_date!.previousValueId).toBe(v1.find((v) => v.field === "due_date")!.id);

    // The correction carried over intact, linked to the review it came from.
    const vendor = byField.vendor_name!;
    expect(vendor).toMatchObject({ reviewState: "corrected", carriedOver: true });
    expect(vendor.reviews[0]).toMatchObject({ action: "correct", correctedValue: "Meridian Office Supplies LLC" });
    const v1Reviewed = await valuesOf(invoiceV1);
    expect(vendor.reviews[0]!.carriedFromReviewId).toBe(v1Reviewed.find((v) => v.field === "vendor_name")!.reviews[0]!.id);

    // Version 1 is untouched.
    expect((await valuesOf(invoiceV1)).every((v) => v.reviewState !== "pending")).toBe(true);
  });

  it("does not carry over values that were never reviewed", async () => {
    await processVersion(deps(prisma, goodInvoiceLlm()), invoiceV1);
    const v2 = await addVersion(prisma, "doc-invoice-001", 2, fixture("invoice-001.v2.pdf"));
    expect(await processVersion(deps(prisma, goodInvoiceLlm()), v2.id)).toMatchObject({ carried: 0 });
    expect((await valuesOf(v2.id)).every((v) => v.reviewState === "pending" && v.previousValueId)).toBe(true);
  });
});

describe("sweep (restart / Redis flush recovery)", () => {
  it("re-queues a version whose worker died mid-extraction, and it then completes", async () => {
    // A worker claimed it, then vanished: run still `running`, lease in the past.
    await prisma.documentVersion.update({ where: { id: invoiceV1 }, data: { status: "extracting" } });
    await prisma.extractionRun.create({
      data: { versionId: invoiceV1, status: "running", leaseExpiresAt: new Date(Date.now() - 1000) },
    });

    const enqueued: string[] = [];
    const result = await sweep(prisma, async (id) => void enqueued.push(id));
    expect(result.recovered).toEqual([invoiceV1]);
    expect(enqueued).toContain(invoiceV1);

    expect(await processVersion(deps(prisma, goodInvoiceLlm()), invoiceV1)).toMatchObject({ kind: "extracted" });
    const runs = await prisma.extractionRun.findMany({ where: { versionId: invoiceV1 }, orderBy: { createdAt: "asc" } });
    expect(runs.map((r) => r.status)).toEqual(["abandoned", "succeeded"]);
  });

  it("leaves a live run alone, and a second job for it is skipped", async () => {
    await prisma.documentVersion.update({ where: { id: invoiceV1 }, data: { status: "extracting" } });
    await prisma.extractionRun.create({
      data: { versionId: invoiceV1, status: "running", leaseExpiresAt: new Date(Date.now() + 60_000) },
    });
    expect((await sweep(prisma, async () => {})).recovered).toEqual([]);
    expect(await processVersion(deps(prisma, goodInvoiceLlm()), invoiceV1)).toMatchObject({ kind: "skipped" });
  });

  it("re-enqueues every queued version (an empty Redis after FLUSHALL), tolerating Redis errors", async () => {
    const enqueued: string[] = [];
    expect(await sweep(prisma, async (id) => void enqueued.push(id))).toMatchObject({ enqueued: 3 });
    expect(enqueued).toHaveLength(3);

    expect(
      await sweep(prisma, async () => {
        throw new Error("redis down");
      }),
    ).toMatchObject({ enqueued: 0, enqueueErrors: 3 });
  });
});
