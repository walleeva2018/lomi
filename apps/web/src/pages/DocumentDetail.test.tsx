import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoiceV2 } from "../../test/fixtures.js";
import { mockApi, renderWithClient } from "../../test/render.js";
import { DocumentDetail } from "./DocumentDetail.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const section = (name: RegExp) => screen.getByRole("heading", { name }).parentElement!;

describe("DocumentDetail", () => {
  it("puts changed values and gaps under Needs review, carried-over values under Reviewed", async () => {
    mockApi({ "GET /api/documents/doc-1": () => ({ body: invoiceV2() }) });
    renderWithClient(<DocumentDetail id="doc-1" />);

    const due = await screen.findByRole("article", { name: "Due date" });
    const vendor = screen.getByRole("article", { name: "Vendor name" });
    const number = screen.getByRole("article", { name: "Invoice number" });

    // Order in the page: changed (due date) before plain pending (vendor gap), reviewed last.
    const order = screen.getAllByRole("article").map((a) => a.getAttribute("aria-label"));
    expect(order).toEqual(["Due date", "Vendor name", "Invoice number"]);
    expect(section(/Needs review/).textContent).toContain("2");

    // Changed value shows what it was and how it was reviewed.
    expect(within(due).getByText("Changed since v1")).toBeTruthy();
    expect(within(due).getByText("In version 1")).toBeTruthy();
    expect(within(due).getByText("2025-10-14")).toBeTruthy();
    expect(due.textContent).toContain("checked with AP");
    expect(within(due).getByText("Due Date: 2025-11-13")).toBeTruthy();

    // Gap is visible with its reason.
    expect(vendor.textContent).toContain("No value.");
    expect(vendor.textContent).toContain("no vendor line in the document");

    // Carried-over is labelled as such.
    expect(within(number).getByText("Carried over · approved")).toBeTruthy();
  });

  it("highlights every quote in the document text", async () => {
    mockApi({ "GET /api/documents/doc-1": () => ({ body: invoiceV2() }) });
    renderWithClient(<DocumentDetail id="doc-1" />);
    const text = await screen.findByRole("complementary", { name: "Document text" });
    const marks = [...text.querySelectorAll("mark")].map((m) => m.textContent);
    expect(marks).toEqual(["Invoice Number: INV-2025-0847", "Due Date: 2025-11-13"]);
  });

  it("approves a value", async () => {
    const calls = mockApi({
      "GET /api/documents/doc-1": () => ({ body: invoiceV2() }),
      "POST /api/values/val-due/review": () => ({ body: {} }),
    });
    renderWithClient(<DocumentDetail id="doc-1" />);
    const due = await screen.findByRole("article", { name: "Due date" });
    await userEvent.click(within(due).getByRole("button", { name: "Approve" }));

    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ action: "approve" }));
  });

  it("requires a value to correct, then sends value and note", async () => {
    const calls = mockApi({
      "GET /api/documents/doc-1": () => ({ body: invoiceV2() }),
      "POST /api/values/val-vendor/review": () => ({ body: {} }),
    });
    renderWithClient(<DocumentDetail id="doc-1" />);
    const vendor = await screen.findByRole("article", { name: "Vendor name" });

    await userEvent.click(within(vendor).getByRole("button", { name: "Correct" }));
    await userEvent.click(within(vendor).getByRole("button", { name: "Save correction" }));
    expect(within(vendor).getByText("A correction needs a value.")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    await userEvent.type(within(vendor).getByLabelText("Correct value"), "Meridian Office Supplies LLC");
    await userEvent.type(within(vendor).getByLabelText(/Note/), "from letterhead");
    await userEvent.click(within(vendor).getByRole("button", { name: "Save correction" }));

    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")?.body).toEqual({
        action: "correct",
        value: "Meridian Office Supplies LLC",
        note: "from letterhead",
      }),
    );
  });

  it("shows an earlier version read-only", async () => {
    const old = invoiceV2({ version: 1, isCurrent: false });
    mockApi({ "GET /api/documents/doc-1?version=1": () => ({ body: old }) });
    renderWithClient(<DocumentDetail id="doc-1" version={1} />);

    expect(await screen.findByText(/It is read-only/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Correct" })).toBeNull();
  });

  it("shows a failed extraction with its error and a retry", async () => {
    const failed = { ...invoiceV2({ status: "failed", lastError: "503 model overloaded" }), status: "failed" as const, values: [] };
    mockApi({ "GET /api/documents/doc-1": () => ({ body: failed }) });
    renderWithClient(<DocumentDetail id="doc-1" />);
    expect(await screen.findByText("503 model overloaded")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});
