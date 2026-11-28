import type { FieldType } from "@lomi/contracts";

export const humanize = (field: string) =>
  field.replace(/_/g, " ").replace(/\b1br\b/, "1BR").replace(/^\w/, (c) => c.toUpperCase());

export function formatValue(type: FieldType, value: string | null): string {
  if (value === null) return "—";
  const n = Number(value);
  if (type === "money" && Number.isFinite(n) && /^-?\d+(\.\d+)?$/.test(value)) {
    return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
  }
  if (type === "percent" && Number.isFinite(n)) return `${value}%`;
  return value;
}

export const DOC_TYPES = [
  { value: "invoice", label: "Invoice" },
  { value: "lease", label: "Lease" },
  { value: "market_report", label: "Market report" },
] as const;

export const typeLabel = (t: string) => DOC_TYPES.find((d) => d.value === t)?.label ?? t;

export const isActive = (status: string) => status === "queued" || status === "extracting";
