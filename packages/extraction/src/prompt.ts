import type { DocumentType, FieldSpec, FieldType } from "@lomi/contracts";

const TYPE_HINTS: Record<FieldType, string> = {
  string: "text exactly as written",
  date: "ISO date YYYY-MM-DD",
  money: "plain decimal amount without currency symbol or thousands separators, e.g. 1234.50",
  percent: "plain number without the % sign, e.g. 4.2",
  number: "plain number, e.g. 24",
};

export const PROMPT_VERSION = "v1";

export interface Prompt {
  system: string;
  user: string;
}

export function buildPrompt(type: DocumentType, specs: readonly FieldSpec[], text: string): Prompt {
  const fields = specs.map((s) => `- ${s.field} (${s.type}: ${TYPE_HINTS[s.type]})`).join("\n");
  const system = [
    "You extract fields from business documents for a human reviewer who will check every value against its quoted source.",
    "Rules:",
    "1. Use only what the document states. Never compute, infer, convert from other values, or guess.",
    "2. For every field you fill, `evidence` must be copied character-for-character from the document: the full line or sentence containing the value, including its label. Do not fix typos, change case, or reformat.",
    "3. If a field is not explicitly stated, set `value` and `evidence` to null and give a short `reason`.",
    "4. Prefer the value that answers the field exactly; do not use prior-period, forecast, subtotal or neighbouring figures.",
    "5. Return every requested field exactly once.",
  ].join("\n");
  const user = `Document type: ${type}\n\nFields:\n${fields}\n\nDocument text:\n<<<\n${text}\n>>>`;
  return { system, user };
}

/** JSON Schema for the structured response. */
export function responseSchema(specs: readonly FieldSpec[]) {
  return {
    type: "object",
    properties: {
      fields: {
        type: "array",
        items: {
          type: "object",
          properties: {
            field: { type: "string", enum: specs.map((s) => s.field) },
            value: { type: ["string", "null"] },
            evidence: { type: ["string", "null"] },
            reason: { type: ["string", "null"] },
          },
          required: ["field", "value", "evidence", "reason"],
        },
      },
    },
    required: ["fields"],
  } as const;
}
