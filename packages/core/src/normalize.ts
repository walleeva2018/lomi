import type { FieldType } from "@lomi/contracts";
import { normalizeWhitespace } from "./text.js";

export type Normalized = { ok: true; value: string } | { ok: false; reason: string };

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

const pad = (n: number) => String(n).padStart(2, "0");

function isoDate(y: number, m: number, d: number): string | null {
  const date = new Date(Date.UTC(y, m - 1, d));
  const valid = date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  return valid ? `${y}-${pad(m)}-${pad(d)}` : null;
}

const monthIndex = (name: string) => {
  const i = MONTHS.findIndex((m) => m.startsWith(name.toLowerCase().slice(0, 3)));
  return i === -1 ? null : i + 1;
};

const ISO_RE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const MDY_RE = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/g; // March 1, 2025
const DMY_RE = /\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/g; // 1 March 2025

/** Every date written in `s`, as ISO strings. */
export function datesIn(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(ISO_RE)) {
    const d = isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (d) out.push(d);
  }
  for (const m of s.matchAll(MDY_RE)) {
    const month = monthIndex(m[1]!);
    const d = month && isoDate(Number(m[3]), month, Number(m[2]));
    if (d) out.push(d);
  }
  for (const m of s.matchAll(DMY_RE)) {
    const month = monthIndex(m[2]!);
    const d = month && isoDate(Number(m[3]), month, Number(m[1]));
    if (d) out.push(d);
  }
  return out;
}

/** Every number written in `s` ("$2,350.00" -> 2350, "4.2%" -> 4.2). */
export function numbersIn(s: string): number[] {
  return [...s.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, "")));
}

function parseNumber(raw: string): number | null {
  const cleaned = raw.replace(/usd|\$|%|,|\s/gi, "");
  return /^-?\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : null;
}

/** Canonical string form per field type, so values compare across versions. */
export function normalizeValue(type: FieldType, raw: string): Normalized {
  const text = normalizeWhitespace(raw);
  if (!text) return { ok: false, reason: "empty value" };

  switch (type) {
    case "string":
      return { ok: true, value: text };
    case "date": {
      const [first, ...rest] = datesIn(text);
      if (!first || rest.length > 0) return { ok: false, reason: `"${text}" is not a single valid date` };
      return { ok: true, value: first };
    }
    case "money": {
      const n = parseNumber(text);
      return n === null ? { ok: false, reason: `"${text}" is not an amount` } : { ok: true, value: n.toFixed(2) };
    }
    case "percent":
    case "number": {
      const n = parseNumber(text);
      return n === null ? { ok: false, reason: `"${text}" is not a ${type}` } : { ok: true, value: String(n) };
    }
  }
}

/**
 * Second hallucination check: the normalised value must actually be stated in
 * its own evidence. Catches a correct quote paired with a wrong number.
 */
export function supportedByEvidence(type: FieldType, value: string, evidence: string): boolean {
  switch (type) {
    case "string":
      return normalizeWhitespace(evidence).toLowerCase().includes(normalizeWhitespace(value).toLowerCase());
    case "date":
      return datesIn(evidence).includes(value);
    case "money":
    case "percent":
    case "number":
      return numbersIn(evidence).some((n) => n === Number(value));
  }
}
