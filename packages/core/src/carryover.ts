import { locateEvidence } from "./text.js";

export interface Comparable {
  value: string | null;
  evidenceText: string | null;
  evidenceKey: string | null;
}

/**
 * Whether a field is unchanged between versions, so its review can carry over.
 *
 * Position is deliberately ignored: inserting a paragraph shifts every offset
 * without changing anything a reviewer checked. A value is unchanged when its
 * normalised value is equal AND its evidence is the same, either because both
 * extractions quoted the same passage, or because the previous version's quote
 * still appears verbatim in the new text (the model may quote the same line a
 * little differently from one run to the next).
 *
 * Two gaps count as unchanged: nothing new appeared for the reviewer to check.
 */
export function isUnchanged(prev: Comparable, next: Comparable, nextParsedText: string): boolean {
  if (prev.value === null || next.value === null) return prev.value === null && next.value === null;
  if (prev.value !== next.value) return false;
  if (prev.evidenceKey !== null && prev.evidenceKey === next.evidenceKey) return true;
  return prev.evidenceText !== null && locateEvidence(nextParsedText, prev.evidenceText) !== null;
}
