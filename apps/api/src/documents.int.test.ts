import type { AcceptedResponse, DocumentDetail, DocumentSummary } from "@lomi/contracts";
import { resetDb, testClient } from "@lomi/db/testing";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { FakeQueue, invoiceV1, invoiceV2, leaseV1, makeApp, multipart, upload, uploadVersion } from "../test/helpers.js";

const prisma = testClient();
beforeEach(() => resetDb(prisma));
afterAll(() => prisma.$disconnect());

describe("POST /documents", () => {
  it("records version 1 as queued, enqueues it, and returns 202", async () => {
    const { app, queue } = await makeApp(prisma);
    const res = await upload(app, "invoice", invoiceV1, "Meridian invoice");

    expect(res.statusCode).toBe(202);
    const body = res.json<AcceptedResponse>();
    expect(body).toMatchObject({ version: 1, status: "queued", superseded: [] });
    expect(queue.enqueued).toEqual([body.versionId]);

    const doc = (await app.inject({ url: `/documents/${body.documentId}` })).json<DocumentDetail>();
    expect(doc).toMatchObject({ title: "Meridian invoice", type: "invoice", status: "queued", currentVersion: 1, values: [] });
  });

  it("still accepts the upload when Redis is down: Postgres keeps it queued", async () => {
    const queue = new FakeQueue();
    queue.mode = "fail";
    const { app } = await makeApp(prisma, queue);

    const res = await upload(app, "lease", leaseV1);
    expect(res.statusCode).toBe(202);
    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: res.json().versionId } });
    expect(version.status).toBe("queued");
  });

  it("never waits on a hanging queue longer than the enqueue timeout", async () => {
    const queue = new FakeQueue();
    queue.mode = "hang";
    const { app } = await makeApp(prisma, queue);

    const started = Date.now();
    const res = await upload(app, "lease", leaseV1);
    expect(res.statusCode).toBe(202);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("rejects a non-PDF, a missing file and an unknown type", async () => {
    const { app } = await makeApp(prisma);

    const notPdf = await upload(app, "invoice", Buffer.from("hello, not a pdf"));
    expect(notPdf.statusCode).toBe(400);
    expect(notPdf.json().error.code).toBe("NOT_A_PDF");

    const noFile = await app.inject({ method: "POST", url: "/documents", ...multipart({ type: "invoice" }) });
    expect(noFile.json().error.code).toBe("FILE_REQUIRED");

    const badType = await upload(app, "receipt", invoiceV1);
    expect(badType.json().error.code).toBe("INVALID_TYPE");

    expect(await prisma.document.count()).toBe(0);
  });
});

describe("POST /documents/:id/versions", () => {
  it("supersedes a version that is still in flight and abandons its run", async () => {
    const { app, queue } = await makeApp(prisma);
    const v1 = (await upload(app, "invoice", invoiceV1)).json<AcceptedResponse>();
    await prisma.documentVersion.update({ where: { id: v1.versionId }, data: { status: "extracting" } });
    const run = await prisma.extractionRun.create({ data: { versionId: v1.versionId, status: "running" } });

    const res = await uploadVersion(app, v1.documentId, invoiceV2);

    expect(res.statusCode).toBe(202);
    const v2 = res.json<AcceptedResponse>();
    expect(v2).toMatchObject({ version: 2, status: "queued", superseded: [1] });
    expect(queue.enqueued).toEqual([v1.versionId, v2.versionId]);
    expect(await prisma.extractionRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({ status: "abandoned" });

    const current = (await app.inject({ url: `/documents/${v1.documentId}` })).json<DocumentDetail>();
    expect(current).toMatchObject({ currentVersion: 2, status: "queued" });
    expect(current.versions.map((v) => [v.version, v.status])).toEqual([
      [1, "superseded"],
      [2, "queued"],
    ]);

    // Earlier versions stay queryable.
    const old = (await app.inject({ url: `/documents/${v1.documentId}?version=1` })).json<DocumentDetail>();
    expect(old.version).toMatchObject({ version: 1, status: "superseded", isCurrent: false });
  });

  it("leaves an already-extracted version alone", async () => {
    const { app } = await makeApp(prisma);
    const v1 = (await upload(app, "invoice", invoiceV1)).json<AcceptedResponse>();
    await prisma.documentVersion.update({ where: { id: v1.versionId }, data: { status: "extracted" } });

    const v2 = (await uploadVersion(app, v1.documentId, invoiceV2)).json<AcceptedResponse>();
    expect(v2.superseded).toEqual([]);
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: v1.versionId } })).toMatchObject({
      status: "extracted",
    });
  });

  it("rejects re-uploading the same file as a new version", async () => {
    const { app } = await makeApp(prisma);
    const v1 = (await upload(app, "invoice", invoiceV1)).json<AcceptedResponse>();

    const res = await uploadVersion(app, v1.documentId, invoiceV1);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("DUPLICATE_VERSION");
    expect(await prisma.documentVersion.count()).toBe(1);
  });

  it("numbers concurrent uploads without gaps or collisions", async () => {
    const { app } = await makeApp(prisma);
    const v1 = (await upload(app, "invoice", invoiceV1)).json<AcceptedResponse>();

    const [a, b] = await Promise.all([
      uploadVersion(app, v1.documentId, invoiceV2),
      uploadVersion(app, v1.documentId, leaseV1),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([202, 202]);
    expect([a.json().version, b.json().version].sort()).toEqual([2, 3]);
  });

  it("404s for an unknown document", async () => {
    const { app } = await makeApp(prisma);
    const res = await uploadVersion(app, "no-such-doc", invoiceV2);
    expect(res.statusCode).toBe(404);
  });
});

describe("POST /documents/:id/retry", () => {
  it("re-queues a failed version and refuses anything else", async () => {
    const { app, queue } = await makeApp(prisma);
    const v1 = (await upload(app, "invoice", invoiceV1)).json<AcceptedResponse>();

    const notFailed = await app.inject({ method: "POST", url: `/documents/${v1.documentId}/retry` });
    expect(notFailed.statusCode).toBe(409);
    expect(notFailed.json().error.code).toBe("NOT_RETRYABLE");

    await prisma.documentVersion.update({
      where: { id: v1.versionId },
      data: { status: "failed", lastError: "LLM timeout" },
    });
    const listed = (await app.inject({ url: "/documents" })).json<DocumentSummary[]>();
    expect(listed[0]).toMatchObject({ status: "failed", lastError: "LLM timeout" });

    const res = await app.inject({ method: "POST", url: `/documents/${v1.documentId}/retry` });
    expect(res.statusCode).toBe(202);
    expect(queue.enqueued).toEqual([v1.versionId, v1.versionId]);
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: v1.versionId } })).toMatchObject({
      status: "queued",
    });
  });
});

describe("GET /documents/:id/file", () => {
  it("serves the original PDF bytes for any version", async () => {
    const { app } = await makeApp(prisma);
    const v1 = (await upload(app, "invoice", invoiceV1)).json<AcceptedResponse>();
    await uploadVersion(app, v1.documentId, invoiceV2);

    const res = await app.inject({ url: `/documents/${v1.documentId}/file?version=1` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.rawPayload.equals(invoiceV1)).toBe(true);
  });
});
