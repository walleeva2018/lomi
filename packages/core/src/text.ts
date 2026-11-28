/** Collapses all whitespace runs to one space and trims. */
export function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface Span {
  start: number;
  end: number;
}

/**
 * Finds `quote` verbatim in `text`, tolerating only whitespace differences
 * (a quote may span a line break the model rendered as a space). Returns the
 * first occurrence's offsets into `text`, or null if it isn't there.
 */
export function locateEvidence(text: string, quote: string): Span | null {
  const tokens = normalizeWhitespace(quote).split(" ").filter(Boolean);
  if (tokens.length === 0) return null;
  const match = new RegExp(tokens.map(escapeRegExp).join("\\s+")).exec(text);
  return match ? { start: match.index, end: match.index + match[0].length } : null;
}
