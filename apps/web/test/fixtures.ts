import type { DocumentDetail, Progress, ValueDto } from "@lomi/contracts";

export const progress = (p: Partial<Progress> = {}): Progress => ({
  total: 0, pending: 0, approved: 0, corrected: 0, carriedOver: 0, ...p,
});

const TEXT = `Invoice Number: INV-2025-0847
Due Date: 2025-11-13
Total Due: $6,126.45`;

const base = (over: Partial<ValueDto>): ValueDto => ({
  id: "v", field: "f", fieldType: "string", value: null, gapReason: null, effectiveValue: null,
  evidence: null, reviewState: "pending", carriedOver: false, reviews: [], previous: null, ...over,
});

/** Invoice v2 after re-extraction: one carried, one changed, one gap. */
export function invoiceV2(over: Partial<DocumentDetail["version"]> = {}): DocumentDetail {
  return {
    id: "doc-1", type: "invoice", title: "Meridian invoice", createdAt: "2026-11-28T00:00:00Z",
    currentVersion: 2, status: "extracted",
    version: {
      id: "ver-2", version: 2, status: "extracted", isCurrent: true, attempts: 1, lastError: null,
      sha256: "x", createdAt: "2026-11-28T00:00:00Z", parsedText: TEXT, ...over,
    },
    versions: [
      { version: 1, status: "extracted", createdAt: "2026-11-27T00:00:00Z" },
      { version: 2, status: "extracted", createdAt: "2026-11-28T00:00:00Z" },
    ],
    progress: progress({ total: 3, pending: 2, carriedOver: 1 }),
    values: [
      base({
        id: "val-number", field: "invoice_number", value: "INV-2025-0847", effectiveValue: "INV-2025-0847",
        evidence: { text: "Invoice Number: INV-2025-0847", start: 0, end: 29 },
        reviewState: "approved", carriedOver: true,
        reviews: [{ id: "r1", action: "approve", correctedValue: null, note: null, carriedOver: true, createdAt: "2026-11-28T00:00:00Z" }],
      }),
      base({
        id: "val-due", field: "due_date", fieldType: "date", value: "2025-11-13", effectiveValue: "2025-11-13",
        evidence: { text: "Due Date: 2025-11-13", start: 30, end: 50 },
        previous: {
          version: 1, value: "2025-10-14", effectiveValue: "2025-10-14", gapReason: null,
          evidence: { text: "Due Date: 2025-10-14", start: 30, end: 50 }, reviewState: "approved",
          latestReview: { id: "r0", action: "approve", correctedValue: null, note: "checked with AP", carriedOver: false, createdAt: "2026-11-27T00:00:00Z" },
        },
      }),
      base({ id: "val-vendor", field: "vendor_name", gapReason: "no vendor line in the document" }),
    ],
  };
}
