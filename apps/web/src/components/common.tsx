import type { Progress, VersionStatus } from "@lomi/contracts";

const STATUS_LABEL: Record<VersionStatus, string> = {
  queued: "Queued",
  extracting: "Extracting…",
  extracted: "Extracted",
  failed: "Failed",
  superseded: "Superseded",
};

export function StatusBadge({ status }: { status: VersionStatus }) {
  return <span className={`badge badge-${status}`}>{STATUS_LABEL[status]}</span>;
}

/** "2 to review" is the number that matters; the bar shows the rest. */
export function ProgressSummary({ progress, compact = false }: { progress: Progress; compact?: boolean }) {
  const { total, pending, approved, corrected, carriedOver } = progress;
  if (total === 0) return <span className="muted">—</span>;
  const pct = (n: number) => `${(n / total) * 100}%`;
  return (
    <div className="progress">
      <div className="progress-head">
        {pending > 0 ? <strong className="to-review">{pending} to review</strong> : <strong className="all-done">All reviewed</strong>}
        {!compact && (
          <span className="muted">
            {" "}
            · {approved} approved · {corrected} corrected · {carriedOver} carried over
          </span>
        )}
      </div>
      <div className="bar" aria-hidden>
        <span className="seg-approved" style={{ width: pct(approved) }} />
        <span className="seg-corrected" style={{ width: pct(corrected) }} />
        <span className="seg-carried" style={{ width: pct(carriedOver) }} />
      </div>
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="error-note">{error instanceof Error ? error.message : String(error)}</p>;
}
