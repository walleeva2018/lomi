export interface Mark {
  id: string;
  start: number;
  end: number;
}

export interface Segment {
  text: string;
  start: number;
  /** Marks covering this segment (quotes can overlap, e.g. two fields citing one sentence). */
  markIds: string[];
}

/** Splits `text` at every mark boundary so each piece knows which quotes cover it. */
export function segment(text: string, marks: readonly Mark[]): Segment[] {
  const valid = marks.filter((m) => m.start >= 0 && m.end <= text.length && m.start < m.end);
  const cuts = new Set([0, text.length]);
  for (const m of valid) cuts.add(m.start).add(m.end);
  const points = [...cuts].sort((a, b) => a - b);

  const out: Segment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i]!;
    const end = points[i + 1]!;
    out.push({
      text: text.slice(start, end),
      start,
      markIds: valid.filter((m) => m.start <= start && m.end >= end).map((m) => m.id),
    });
  }
  return out;
}
