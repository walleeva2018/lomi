import { z } from "zod";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const DocumentType = z.enum(["invoice", "lease", "market_report"]);
export type DocumentType = z.infer<typeof DocumentType>;

/** Extraction status of a document version, as defined by the brief. */
export const DocumentStatus = z.enum(["queued", "extracting", "extracted", "failed"]);
export type DocumentStatus = z.infer<typeof DocumentStatus>;

/** Internal: a non-current version whose extraction was cut short by a newer upload. */
export type VersionStatus = DocumentStatus | "superseded";

export type FieldType = "string" | "date" | "money" | "number" | "percent";
export type ReviewState = "pending" | "approved" | "corrected";
export type ReviewAction = "approve" | "correct";

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

/** BullMQ queue name shared by the API (producer) and the worker (consumer). */
export const EXTRACTION_QUEUE = "extraction";

/** Job payload. The jobId is the versionId, so enqueueing twice is a no-op. */
export interface ExtractionJobData {
  versionId: string;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** A correction is stored beside the extracted value; it never overwrites it. */
export const ReviewRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), note: z.string().trim().max(2000).optional() }),
  z.object({
    action: z.literal("correct"),
    value: z.string().trim().min(1, "a correction needs a value").max(2000),
    note: z.string().trim().max(2000).optional(),
  }),
]);
export type ReviewRequest = z.infer<typeof ReviewRequest>;

export const DocumentQuery = z.object({
  version: z.coerce.number().int().positive().optional(),
});

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

/**
 * Review progress of one version. Buckets are disjoint: a carried-over value
 * counts as `carriedOver` until someone reviews it again in this version.
 */
export interface Progress {
  total: number;
  pending: number;
  approved: number;
  corrected: number;
  carriedOver: number;
}

export interface DocumentSummary {
  id: string;
  type: DocumentType;
  title: string;
  createdAt: string;
  currentVersion: number;
  status: DocumentStatus;
  lastError: string | null;
  progress: Progress;
}

export interface VersionSummary {
  version: number;
  status: VersionStatus;
  createdAt: string;
}

export interface ReviewDto {
  id: string;
  action: ReviewAction;
  correctedValue: string | null;
  note: string | null;
  /** True when this review was copied forward from the previous version. */
  carriedOver: boolean;
  createdAt: string;
}

export interface Evidence {
  text: string;
  /** Character offsets into the version's parsed text. */
  start: number | null;
  end: number | null;
}

/** The same field in the previous extracted version, shown beside a changed value. */
export interface PreviousValueDto {
  version: number;
  value: string | null;
  effectiveValue: string | null;
  gapReason: string | null;
  evidence: Evidence | null;
  reviewState: ReviewState;
  latestReview: ReviewDto | null;
}

export interface ValueDto {
  id: string;
  field: string;
  fieldType: FieldType;
  /** As extracted. Null means a gap; see gapReason. */
  value: string | null;
  gapReason: string | null;
  /** The latest correction if there is one, otherwise the extracted value. */
  effectiveValue: string | null;
  evidence: Evidence | null;
  reviewState: ReviewState;
  carriedOver: boolean;
  reviews: ReviewDto[];
  previous: PreviousValueDto | null;
}

export interface VersionDetail {
  id: string;
  version: number;
  status: VersionStatus;
  isCurrent: boolean;
  attempts: number;
  lastError: string | null;
  sha256: string;
  createdAt: string;
  /** Null until the PDF has been parsed. */
  parsedText: string | null;
}

export interface DocumentDetail {
  id: string;
  type: DocumentType;
  title: string;
  createdAt: string;
  currentVersion: number;
  /** Status of the current version. */
  status: DocumentStatus;
  /** The version being viewed: the current one unless ?version=N was passed. */
  version: VersionDetail;
  values: ValueDto[];
  progress: Progress;
  versions: VersionSummary[];
}

/** Returned by uploads and retries: the work is recorded, extraction happens later. */
export interface AcceptedResponse {
  documentId: string;
  versionId: string;
  version: number;
  status: DocumentStatus;
  /** Older versions that were still in flight and are now superseded. */
  superseded: number[];
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
export * from "./fields.js";
