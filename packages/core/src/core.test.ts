import type { FieldSpec } from "@lomi/contracts";
import { describe, expect, it } from "vitest";
import { isUnchanged, locateEvidence, normalizeValue, supportedByEvidence, validateExtraction } from "./index.js";

// Excerpts in the shape unpdf produces for the fixtures.
const LEASE = `2. TERM. The initial term of this Lease shall be twenty-four (24)
months, commencing on March 1, 2025 and ending on February 28, 2027,
unless terminated earlier in accordance with this Agreement.
3. RENT. Tenant shall pay Landlord monthly rent of $2,350.00, due on`;

const INVOICE_V1 = `INVOICE
Invoice Number: INV-2025-0847
Issue Date: 2025-09-14
Due Date: 2025-10-14
Subtotal: $4,815.00
Total Due: $5,230.29`;

const INVOICE_V2 = `INVOICE (REVISED)
Invoice Number: INV-2025-0847
Issue Date: 2025-09-14
Due Date: 2025-11-13
Subtotal: $5,640.00
Total Due: $6,126.45
This revised invoice supersedes the version issued on 2025-09-14 and`;

describe("locateEvidence", () => {
  it("finds a quote that spans a line break", () => {
    const span = locateEvidence(LEASE, "twenty-four (24) months");
    expect(span).not.toBeNull();
    expect(LEASE.slice(span!.start, span!.end)).toBe("twenty-four (24)\nmonths");
  });

  it("does not match paraphrases, case changes or partial words", () => {
    expect(locateEvidence(LEASE, "term of 24 months")).toBeNull();
    expect(locateEvidence(LEASE, "MONTHLY RENT of $2,350.00")).toBeNull();
    expect(locateEvidence(LEASE, "   ")).toBeNull();
  });

  it("treats regex metacharacters literally", () => {
    expect(locateEvidence(LEASE, "rent of $2,350.00")).not.toBeNull();
    expect(locateEvidence(LEASE, "rent of $2.350.00")).toBeNull();
  });
});

describe("normalizeValue", () => {
  it.each([
    ["date", "2025-10-14", "2025-10-14"],
    ["date", "March 1, 2025", "2025-03-01"],
    ["date", "1 March 2025", "2025-03-01"],
    ["money", "$5,230.29", "5230.29"],
    ["money", "1985", "1985.00"],
    ["money", "USD 2,350", "2350.00"],
    ["percent", "4.2%", "4.2"],
    ["number", "24", "24"],
    ["string", "  Dana   Okafor ", "Dana Okafor"],
  ] as const)("%s %j -> %j", (type, raw, expected) => {
    expect(normalizeValue(type, raw)).toEqual({ ok: true, value: expected });
  });

  it.each([
    ["date", "2025-02-30"],
    ["date", "soon"],
    ["money", "about five grand"],
    ["number", "twenty-four"],
    ["string", "   "],
  ] as const)("rejects %s %j", (type, raw) => {
    expect(normalizeValue(type, raw).ok).toBe(false);
  });
});

describe("supportedByEvidence", () => {
  it("accepts values the evidence states, in any written form", () => {
    expect(supportedByEvidence("date", "2025-03-01", "commencing on March 1, 2025 and")).toBe(true);
    expect(supportedByEvidence("money", "5230.29", "Total Due: $5,230.29")).toBe(true);
    expect(supportedByEvidence("number", "24", "twenty-four (24)\nmonths")).toBe(true);
    expect(supportedByEvidence("string", "Meridian Office Supplies LLC", "MERIDIAN OFFICE SUPPLIES LLC")).toBe(true);
  });

  it("rejects a right quote paired with a wrong value", () => {
    expect(supportedByEvidence("money", "4815.00", "Total Due: $5,230.29")).toBe(false);
    expect(supportedByEvidence("percent", "4.9", "vacancy rate declined to 4.2%")).toBe(false);
    expect(supportedByEvidence("date", "2027-02-28", "commencing on March 1, 2025 and")).toBe(false);
  });
});

describe("validateExtraction", () => {
  const specs: FieldSpec[] = [
    { field: "lease_start", type: "date" },
    { field: "term_months", type: "number" },
    { field: "monthly_rent", type: "money" },
    { field: "security_deposit", type: "money" },
    { field: "tenant_name", type: "string" },
  ];

  it("keeps verified values with document offsets and turns everything else into reasoned gaps", () => {
    const out = validateExtraction(specs, LEASE, [
      { field: "lease_start", value: "2025-03-01", evidence: "commencing on March 1, 2025", reason: null },
      { field: "term_months", value: "24", evidence: "twenty-four (24) months", reason: null },
      // Hallucination: quote that isn't in the document.
      { field: "monthly_rent", value: "2350", evidence: "Monthly Rent: $2,350.00", reason: null },
      // The model admits it found nothing.
      { field: "security_deposit", value: null, evidence: null, reason: "deposit clause not in excerpt" },
      // tenant_name omitted entirely.
    ]);

    expect(out.map((v) => v.field)).toEqual(specs.map((s) => s.field));

    expect(out[0]).toMatchObject({ value: "2025-03-01", gapReason: null, evidenceText: "commencing on March 1, 2025" });
    expect(LEASE.slice(out[0]!.evidenceStart!, out[0]!.evidenceEnd!)).toBe("commencing on March 1, 2025");

    expect(out[1]).toMatchObject({
      value: "24",
      evidenceText: "twenty-four (24)\nmonths", // stored as in the document
      evidenceKey: "twenty-four (24) months",
    });

    expect(out[2]).toMatchObject({ value: null, evidenceText: null });
    expect(out[2]!.gapReason).toMatch(/does not appear verbatim/);

    expect(out[3]).toMatchObject({ value: null, gapReason: "deposit clause not in excerpt" });
    expect(out[4]).toMatchObject({ value: null, gapReason: "the model did not return this field" });
  });

  it("gaps a value its own evidence does not state, and one with no evidence", () => {
    const out = validateExtraction(
      [
        { field: "monthly_rent", type: "money" },
        { field: "lease_start", type: "date" },
      ],
      LEASE,
      [
        { field: "monthly_rent", value: "75.00", evidence: "monthly rent of $2,350.00", reason: null },
        { field: "lease_start", value: "2025-03-01", evidence: null, reason: null },
      ],
    );
    expect(out[0]!.gapReason).toMatch(/not stated in its evidence/);
    expect(out[1]!.gapReason).toMatch(/without quoting evidence/);
  });
});

describe("isUnchanged", () => {
  const pick = (text: string, specs: FieldSpec[], answers: Record<string, [string, string]>) =>
    validateExtraction(
      specs,
      text,
      Object.entries(answers).map(([field, [value, evidence]]) => ({ field, value, evidence, reason: null })),
    );
  const specs: FieldSpec[] = [
    { field: "invoice_number", type: "string" },
    { field: "issue_date", type: "date" },
    { field: "due_date", type: "date" },
    { field: "total_amount", type: "money" },
  ];

  it("flags exactly the fields whose evidence changed in the revised invoice, though the text shifted", () => {
    const v1 = pick(INVOICE_V1, specs, {
      invoice_number: ["INV-2025-0847", "Invoice Number: INV-2025-0847"],
      issue_date: ["2025-09-14", "Issue Date: 2025-09-14"],
      due_date: ["2025-10-14", "Due Date: 2025-10-14"],
      total_amount: ["5230.29", "Total Due: $5,230.29"],
    });
    const v2 = pick(INVOICE_V2, specs, {
      invoice_number: ["INV-2025-0847", "Invoice Number: INV-2025-0847"],
      issue_date: ["2025-09-14", "Issue Date: 2025-09-14"],
      due_date: ["2025-11-13", "Due Date: 2025-11-13"],
      total_amount: ["6126.45", "Total Due: $6,126.45"],
    });
    expect(v1[0]!.evidenceStart).not.toBe(v2[0]!.evidenceStart); // offsets moved

    const unchanged = v2.map((next, i) => isUnchanged(v1[i]!, next, INVOICE_V2));
    expect(unchanged).toEqual([true, true, false, false]);
  });

  it("tolerates the model quoting the same line differently between runs", () => {
    const prev = { value: "INV-2025-0847", evidenceText: "Invoice Number: INV-2025-0847", evidenceKey: "Invoice Number: INV-2025-0847" };
    const next = { value: "INV-2025-0847", evidenceText: "INV-2025-0847", evidenceKey: "INV-2025-0847" };
    expect(isUnchanged(prev, next, INVOICE_V2)).toBe(true);
  });

  it("treats a value appearing or disappearing as a change, and two gaps as unchanged", () => {
    const val = { value: "5230.29", evidenceText: "Total Due: $5,230.29", evidenceKey: "Total Due: $5,230.29" };
    const gap = { value: null, evidenceText: null, evidenceKey: null };
    expect(isUnchanged(val, gap, INVOICE_V1)).toBe(false);
    expect(isUnchanged(gap, val, INVOICE_V1)).toBe(false);
    expect(isUnchanged(gap, gap, INVOICE_V1)).toBe(true);
  });

  it("treats a changed value as changed even if the old evidence still exists", () => {
    const prev = { value: "2025-09-14", evidenceText: "2025-09-14", evidenceKey: "2025-09-14" };
    const next = { value: "2025-11-13", evidenceText: "Due Date: 2025-11-13", evidenceKey: "Due Date: 2025-11-13" };
    expect(isUnchanged(prev, next, INVOICE_V2)).toBe(false);
  });
});
