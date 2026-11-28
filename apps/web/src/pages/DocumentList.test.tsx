import type { DocumentSummary } from "@lomi/contracts";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, renderWithClient } from "../../test/render.js";
import { progress } from "../../test/fixtures.js";
import { DocumentList } from "./DocumentList.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const doc = (over: Partial<DocumentSummary>): DocumentSummary => ({
  id: "d", type: "invoice", title: "T", createdAt: "2026-11-28T00:00:00Z", currentVersion: 1,
  status: "extracted", lastError: null, progress: progress(), ...over,
});

const DOCS = [
  doc({ id: "done", title: "Done lease", type: "lease", progress: progress({ total: 5, approved: 5 }) }),
  doc({ id: "busy", title: "Busy report", status: "extracting" }),
  doc({ id: "todo", title: "Invoice to review", currentVersion: 2, progress: progress({ total: 5, pending: 2, carriedOver: 3 }) }),
  doc({ id: "bad", title: "Broken upload", status: "failed", lastError: "402 credits depleted" }),
];

describe("DocumentList", () => {
  it("shows status, version and review progress, most urgent first", async () => {
    mockApi({ "GET /api/documents": () => ({ body: DOCS }) });
    renderWithClient(<DocumentList />);

    const rows = await screen.findAllByRole("row");
    const titles = rows.slice(1).map((r) => within(r).getByRole("link").textContent);
    expect(titles).toEqual(["Broken upload", "Invoice to review", "Busy report", "Done lease"]);

    expect(within(rows[1]!).getByText("402 credits depleted")).toBeTruthy();
    expect(within(rows[2]!).getByText("2 to review")).toBeTruthy();
    expect(within(rows[2]!).getByText("v2")).toBeTruthy();
    expect(within(rows[3]!).getByText("Extracting…")).toBeTruthy();
    expect(within(rows[4]!).getByText("All reviewed")).toBeTruthy();
  });

  it("retries a failed document", async () => {
    const calls = mockApi({
      "GET /api/documents": () => ({ body: DOCS }),
      "POST /api/documents/bad/retry": () => ({ status: 202, body: { documentId: "bad" } }),
    });
    renderWithClient(<DocumentList />);
    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/bad/retry"))).toBe(true));
  });

  it("uploads type, title and file as multipart, and surfaces API errors", async () => {
    const calls = mockApi({
      "GET /api/documents": () => ({ body: [] }),
      "POST /api/documents": () => ({ status: 400, body: { error: { code: "NOT_A_PDF", message: "the file is not a PDF" } } }),
    });
    renderWithClient(<DocumentList />);
    await screen.findByText(/No documents yet/);

    await userEvent.selectOptions(screen.getByLabelText("Type"), "lease");
    await userEvent.type(screen.getByLabelText(/Title/), "My lease");
    await userEvent.upload(screen.getByLabelText("PDF"), new File(["%PDF-1.4"], "lease.pdf", { type: "application/pdf" }));
    await userEvent.click(screen.getByRole("button", { name: "Upload" }));

    expect(await screen.findByText("the file is not a PDF")).toBeTruthy();
    const form = calls.find((c) => c.method === "POST")!.body as FormData;
    expect(form.get("type")).toBe("lease");
    expect(form.get("title")).toBe("My lease");
    expect((form.get("file") as File).name).toBe("lease.pdf");
  });
});

describe("DocumentList upload validation", () => {
  it("asks for a file instead of sending an empty upload", async () => {
    const calls = mockApi({ "GET /api/documents": () => ({ body: [] }) });
    renderWithClient(<DocumentList />);
    await screen.findByText(/No documents yet/);
    await userEvent.click(screen.getByRole("button", { name: "Upload" }));
    expect(screen.getByText("Choose a PDF to upload.")).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });
});
