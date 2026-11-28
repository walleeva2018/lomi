import { readFileSync } from "node:fs";
import { FIELD_SPECS } from "@lomi/contracts";
import { describe, expect, it } from "vitest";
import { extractCandidates, MalformedResponseError, parsePdf, type LlmClient } from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../../fixtures/documents/${name}`, import.meta.url)));

const fakeLlm = (text: string): LlmClient & { calls: number } => ({
  model: "fake",
  calls: 0,
  async generateJson() {
    this.calls++;
    return { text, raw: { text } };
  },
});

describe("parsePdf", () => {
  it("extracts the fixture text with line breaks intact", async () => {
    const text = await parsePdf(fixture("lease-excerpt-001.pdf"));
    expect(text).toContain("Dana Okafor");
    expect(text).toContain("twenty-four (24)\nmonths");
  });

  it("shows the revised invoice's changes", async () => {
    const [v1, v2] = await Promise.all([parsePdf(fixture("invoice-001.pdf")), parsePdf(fixture("invoice-001.v2.pdf"))]);
    expect(v1).toContain("Due Date: 2025-10-14");
    expect(v2).toContain("Due Date: 2025-11-13");
    expect(v2).toContain("Invoice Number: INV-2025-0847");
  });

  it("throws on a file that is not a PDF", async () => {
    await expect(parsePdf(new TextEncoder().encode("%PDF-1.4 garbage"))).rejects.toThrow();
  });
});

describe("extractCandidates", () => {
  const specs = FIELD_SPECS.invoice;

  it("builds a prompt with every field and the document, and returns the candidates", async () => {
    const llm = fakeLlm(
      JSON.stringify({
        fields: [
          { field: "invoice_number", value: "INV-2025-0847", evidence: "Invoice Number: INV-2025-0847", reason: null },
          { field: "total_amount", value: 5230.29, evidence: "Total Due: $5,230.29", reason: null },
        ],
      }),
    );
    let seenPrompt = "";
    const out = await extractCandidates(llm, "invoice", specs, "DOC TEXT", async (p) => {
      seenPrompt = p.user;
    });

    for (const s of specs) expect(seenPrompt).toContain(s.field);
    expect(seenPrompt).toContain("DOC TEXT");
    expect(out.candidates[1]).toEqual({
      field: "total_amount",
      value: "5230.29",
      evidence: "Total Due: $5,230.29",
      reason: null,
    });
  });

  it("raises a MalformedResponseError that keeps the raw text", async () => {
    await expect(extractCandidates(fakeLlm("not json"), "invoice", specs, "x")).rejects.toMatchObject({
      name: "MalformedResponseError",
      rawText: "not json",
    });
    await expect(extractCandidates(fakeLlm('{"items":[]}'), "invoice", specs, "x")).rejects.toBeInstanceOf(
      MalformedResponseError,
    );
  });
});
