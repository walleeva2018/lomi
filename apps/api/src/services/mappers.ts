import type {
  DocumentStatus,
  Evidence,
  PreviousValueDto,
  Progress,
  ReviewDto,
  ValueDto,
  VersionStatus,
} from "@lomi/contracts";
import type { Prisma } from "@lomi/db";

/** Everything needed to render a value, including the previous version's value and its latest review. */
export const valueInclude = {
  reviews: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
  previousValue: {
    include: {
      version: { select: { version: true } },
      reviews: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 },
    },
  },
} satisfies Prisma.ExtractedValueInclude;

type ValueRow = Prisma.ExtractedValueGetPayload<{ include: typeof valueInclude }>;
type ReviewRow = Prisma.ReviewGetPayload<object>;

export function toDocumentStatus(status: VersionStatus): DocumentStatus {
  // The current version is never superseded: only a newer upload supersedes.
  if (status === "superseded") throw new Error("current version cannot be superseded");
  return status;
}

export function toReviewDto(r: ReviewRow): ReviewDto {
  return {
    id: r.id,
    action: r.action,
    correctedValue: r.correctedValue,
    note: r.note,
    carriedOver: r.carriedFromReviewId !== null,
    createdAt: r.createdAt.toISOString(),
  };
}

/** The latest correction wins; otherwise the value as extracted. */
export function effectiveValue(value: string | null, latestReview: ReviewRow | undefined): string | null {
  return latestReview?.action === "correct" ? latestReview.correctedValue : value;
}

function toEvidence(v: {
  evidenceText: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
}): Evidence | null {
  return v.evidenceText === null ? null : { text: v.evidenceText, start: v.evidenceStart, end: v.evidenceEnd };
}

export function toValueDto(v: ValueRow): ValueDto {
  const latest = v.reviews.at(-1);
  const prev = v.previousValue;
  const prevLatest = prev?.reviews[0];
  const previous: PreviousValueDto | null = prev
    ? {
        version: prev.version.version,
        value: prev.value,
        effectiveValue: effectiveValue(prev.value, prevLatest),
        gapReason: prev.gapReason,
        evidence: toEvidence(prev),
        reviewState: prev.reviewState,
        latestReview: prevLatest ? toReviewDto(prevLatest) : null,
      }
    : null;

  return {
    id: v.id,
    field: v.field,
    fieldType: v.fieldType,
    value: v.value,
    gapReason: v.gapReason,
    effectiveValue: effectiveValue(v.value, latest),
    evidence: toEvidence(v),
    reviewState: v.reviewState,
    carriedOver: v.carriedOver,
    reviews: v.reviews.map(toReviewDto),
    previous,
  };
}

export const emptyProgress = (): Progress => ({ total: 0, pending: 0, approved: 0, corrected: 0, carriedOver: 0 });

/** Buckets are disjoint: carried-over wins until the value is reviewed again. */
export function addToProgress(
  p: Progress,
  row: { reviewState: "pending" | "approved" | "corrected"; carriedOver: boolean },
  count = 1,
): Progress {
  p.total += count;
  if (row.carriedOver) p.carriedOver += count;
  else p[row.reviewState] += count;
  return p;
}
