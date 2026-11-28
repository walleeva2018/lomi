import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PrismaClient } from "@lomi/db";
import { FIXTURES_DIR } from "@lomi/db/testing";
import type { LlmClient, Prompt } from "@lomi/extraction";
import { silentLogger } from "../src/log.js";
import type { PipelineDeps } from "../src/pipeline.js";

type Answer = { field: string; value: string | null; evidence: string | null; reason: string | null };

/** The document text as it appears inside the prompt. */
export const docText = (p: Prompt) => p.user.split("<<<\n")[1]!.split("\n>>>")[0]!;

const lineStarting = (text: string, label: string) => text.split("\n").find((l) => l.startsWith(label)) ?? null;

/** Behaves like a well-behaved model on the invoice fixtures: quotes the labelled line. */
export function invoiceAnswers(text: string): Answer[] {
  const labelled = (field: string, label: string): Answer => {
    const line = lineStarting(text, label);
    return line
      ? { field, value: line.slice(label.length).trim(), evidence: line, reason: null }
      : { field, value: null, evidence: null, reason: `no "${label}" line` };
  };
  return [
    labelled("invoice_number", "Invoice Number:"),
    labelled("issue_date", "Issue Date:"),
    labelled("due_date", "Due Date:"),
    { field: "vendor_name", value: "MERIDIAN OFFICE SUPPLIES LLC", evidence: "MERIDIAN OFFICE SUPPLIES LLC", reason: null },
    labelled("total_amount", "Total Due:"),
  ];
}

export class FakeLlm implements LlmClient {
  readonly model = "fake-model";
  calls = 0;
  constructor(private readonly answer: (prompt: Prompt) => Promise<Answer[]> | Answer[]) {}
  async generateJson(prompt: Prompt) {
    this.calls++;
    const fields = await this.answer(prompt);
    const text = JSON.stringify({ fields });
    return { text, raw: { fake: true, text } };
  }
}

export const goodInvoiceLlm = () => new FakeLlm((p) => invoiceAnswers(docText(p)));

export function deps(prisma: PrismaClient, llm: LlmClient): PipelineDeps {
  return { prisma, llm, log: silentLogger, leaseMs: 30_000, heartbeatMs: 10_000 };
}

export const fixture = (name: string) => new Uint8Array(readFileSync(path.join(FIXTURES_DIR, "documents", name)));

/** Adds a version the way the API does (status queued, file stored). */
export async function addVersion(prisma: PrismaClient, documentId: string, version: number, bytes: Uint8Array) {
  return prisma.documentVersion.create({
    data: {
      documentId,
      version,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      file: { create: { bytes: new Uint8Array(bytes), sizeBytes: bytes.length } },
    },
  });
}
