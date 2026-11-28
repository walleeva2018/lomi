import type { DocumentType, FieldSpec } from "@lomi/contracts";
import type { CandidateField } from "@lomi/core";
import { z } from "zod";
import type { LlmClient } from "./llm.js";
import { buildPrompt, responseSchema, type Prompt } from "./prompt.js";

const Response = z.object({
  fields: z.array(
    z.object({
      field: z.string(),
      value: z.union([z.string(), z.number()]).nullable().transform((v) => (v === null ? null : String(v))),
      evidence: z.string().nullable(),
      reason: z.string().nullable().optional().transform((v) => v ?? null),
    }),
  ),
});

export interface ExtractionOutput {
  prompt: Prompt;
  /** Model text and the full provider response, for the run record. */
  rawText: string;
  raw: unknown;
  candidates: CandidateField[];
}

export class MalformedResponseError extends Error {
  constructor(
    message: string,
    readonly rawText: string,
    readonly raw: unknown,
  ) {
    super(message);
    this.name = "MalformedResponseError";
  }
}

/** Asks the model for the fields. Returns its unverified candidates; callers must validate them. */
export async function extractCandidates(
  llm: LlmClient,
  type: DocumentType,
  specs: readonly FieldSpec[],
  text: string,
  onPrompt?: (prompt: Prompt) => Promise<void>,
): Promise<ExtractionOutput> {
  const prompt = buildPrompt(type, specs, text);
  await onPrompt?.(prompt);
  const { text: rawText, raw } = await llm.generateJson(prompt, responseSchema(specs));

  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch {
    throw new MalformedResponseError("model returned invalid JSON", rawText, raw);
  }
  const parsed = Response.safeParse(json);
  if (!parsed.success) {
    throw new MalformedResponseError(`model response has the wrong shape: ${parsed.error.message}`, rawText, raw);
  }
  return { prompt, rawText, raw, candidates: parsed.data.fields };
}
