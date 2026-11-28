import type { FieldSpec, FieldType } from "@lomi/contracts";
import { normalizeValue, supportedByEvidence } from "./normalize.js";
import { locateEvidence, normalizeWhitespace } from "./text.js";

/** One field as the model returned it, before any trust is applied. */
export interface CandidateField {
  field: string;
  value: string | null;
  evidence: string | null;
  reason: string | null;
}

/** What gets stored. Either a value with verified evidence, or a gap with a reason. */
export interface ValidatedField {
  field: string;
  fieldType: FieldType;
  value: string | null;
  gapReason: string | null;
  /** Exactly as it appears in the parsed text (not as the model typed it). */
  evidenceText: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  /** Whitespace-normalised evidence, for comparing across versions. */
  evidenceKey: string | null;
}

const gap = (spec: FieldSpec, reason: string): ValidatedField => ({
  field: spec.field,
  fieldType: spec.type,
  value: null,
  gapReason: reason,
  evidenceText: null,
  evidenceStart: null,
  evidenceEnd: null,
  evidenceKey: null,
});

const clip = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * Turns the model's answer into stored values. Every expected field comes out
 * exactly once; anything not backed by verbatim evidence becomes a gap.
 */
export function validateExtraction(
  specs: readonly FieldSpec[],
  parsedText: string,
  candidates: readonly CandidateField[],
): ValidatedField[] {
  return specs.map((spec) => {
    const c = candidates.find((x) => x.field === spec.field);
    if (!c) return gap(spec, "the model did not return this field");

    const value = c.value?.trim();
    if (!value) return gap(spec, c.reason?.trim() || "not found in the document");

    const quote = c.evidence?.trim();
    if (!quote) return gap(spec, `the model gave a value ("${clip(value)}") without quoting evidence`);

    const span = locateEvidence(parsedText, quote);
    if (!span) return gap(spec, `quoted evidence does not appear verbatim in this version: "${clip(quote)}"`);

    const normalized = normalizeValue(spec.type, value);
    if (!normalized.ok) return gap(spec, `invalid ${spec.type}: ${normalized.reason}`);

    const evidenceText = parsedText.slice(span.start, span.end);
    if (!supportedByEvidence(spec.type, normalized.value, evidenceText)) {
      return gap(spec, `value "${clip(value)}" is not stated in its evidence "${clip(evidenceText)}"`);
    }

    return {
      field: spec.field,
      fieldType: spec.type,
      value: normalized.value,
      gapReason: null,
      evidenceText,
      evidenceStart: span.start,
      evidenceEnd: span.end,
      evidenceKey: normalizeWhitespace(evidenceText),
    };
  });
}
