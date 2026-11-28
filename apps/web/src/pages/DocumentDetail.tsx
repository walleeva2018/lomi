import type { DocumentDetail as Detail, ValueDto } from "@lomi/contracts";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { fileUrl } from "../api.js";
import { ErrorNote, ProgressSummary, StatusBadge } from "../components/common.js";
import { formatValue, humanize, isActive, typeLabel } from "../format.js";
import { segment, type Mark } from "../highlight.js";
import { useDocument, useRetry, useReview, useUploadVersion } from "../hooks.js";
import { href } from "../router.js";

/** A pending value whose previous version was reviewed: its evidence changed. */
const isChanged = (v: ValueDto) => v.reviewState === "pending" && v.previous !== null && v.previous.reviewState !== "pending";

export function DocumentDetail({ id, version }: { id: string; version?: number }) {
  const doc = useDocument(id, version);
  const [active, setActive] = useState<string | null>(null);

  if (doc.isPending) return <main className="page"><p className="muted">Loading…</p></main>;
  if (doc.error) {
    return (
      <main className="page">
        <a href={href.list()}>← All documents</a>
        <ErrorNote error={doc.error} />
      </main>
    );
  }
  const d = doc.data;
  const v = d.version;
  const reviewable = v.isCurrent && v.status === "extracted";

  return (
    <main className="page">
      <a href={href.list()} className="back">← All documents</a>
      <Header doc={d} />

      {!v.isCurrent && (
        <p className="banner">
          You are viewing version {v.version} ({v.status}). It is read-only.{" "}
          <a href={href.document(d.id)}>Go to the current version (v{d.currentVersion}) →</a>
        </p>
      )}
      {isActive(v.status) && <p className="banner banner-info">Extracting… values appear here automatically.</p>}
      {v.status === "failed" && <FailedBanner doc={d} />}

      {d.values.length > 0 && (
        <div className="detail-grid">
          <section aria-label="Extracted values">
            <ValueGroups doc={d} reviewable={reviewable} active={active} setActive={setActive} />
          </section>
          <DocumentText doc={d} active={active} setActive={setActive} />
        </div>
      )}
    </main>
  );
}

function Header({ doc }: { doc: Detail }) {
  const v = doc.version;
  return (
    <header className="detail-head">
      <div>
        <h1>{doc.title}</h1>
        <p className="muted">
          {typeLabel(doc.type)} · version {v.version} of {doc.currentVersion} · <StatusBadge status={v.status} />
        </p>
        <ProgressSummary progress={doc.progress} />
      </div>
      <div className="head-actions">
        {doc.versions.length > 1 && (
          <label className="version-select">
            Version
            <select
              value={v.version}
              onChange={(e) => {
                const n = Number(e.target.value);
                window.location.hash = href.document(doc.id, n === doc.currentVersion ? undefined : n);
              }}
            >
              {[...doc.versions].reverse().map((x) => (
                <option key={x.version} value={x.version}>
                  v{x.version} · {x.status}
                  {x.version === doc.currentVersion ? " (current)" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        <a className="btn" href={fileUrl(doc.id, v.version)} target="_blank" rel="noreferrer">
          Open PDF
        </a>
        <NewVersionButton documentId={doc.id} />
      </div>
    </header>
  );
}

function NewVersionButton({ documentId }: { documentId: string }) {
  const upload = useUploadVersion(documentId);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="new-version">
      <button className="btn" disabled={upload.isPending} onClick={() => ref.current?.click()}>
        {upload.isPending ? "Uploading…" : "Upload new version"}
      </button>
      <input
        ref={ref}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        aria-label="New version PDF"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            upload.mutate(file, { onSuccess: () => (window.location.hash = href.document(documentId)) });
          }
          e.target.value = "";
        }}
      />
      <ErrorNote error={upload.error} />
    </div>
  );
}

function FailedBanner({ doc }: { doc: Detail }) {
  const retry = useRetry();
  return (
    <div className="banner banner-error">
      <strong>Extraction failed.</strong> {doc.version.lastError}
      {doc.version.isCurrent && (
        <button className="btn btn-small" disabled={retry.isPending} onClick={() => retry.mutate(doc.id)}>
          {retry.isPending ? "Retrying…" : "Retry"}
        </button>
      )}
      <ErrorNote error={retry.error} />
    </div>
  );
}

interface GroupProps {
  doc: Detail;
  reviewable: boolean;
  active: string | null;
  setActive: (id: string | null) => void;
}

function ValueGroups({ doc, reviewable, active, setActive }: GroupProps) {
  const pending = doc.values.filter((v) => v.reviewState === "pending");
  // Changed values first: they're the reason a re-upload needs attention.
  const needsReview = [...pending.filter(isChanged), ...pending.filter((v) => !isChanged(v))];
  const done = doc.values.filter((v) => v.reviewState !== "pending");
  const card = (v: ValueDto) => (
    <ValueCard
      key={v.id}
      value={v}
      documentId={doc.id}
      reviewable={reviewable}
      active={active === v.id}
      setActive={setActive}
    />
  );

  return (
    <>
      <h2 className="group-title">
        Needs review <span className="count">{needsReview.length}</span>
      </h2>
      {needsReview.length === 0 ? <p className="muted">Nothing left to review in this version.</p> : needsReview.map(card)}
      {done.length > 0 && (
        <>
          <h2 className="group-title">
            Reviewed <span className="count">{done.length}</span>
          </h2>
          {done.map(card)}
        </>
      )}
    </>
  );
}

function stateLabel(v: ValueDto): { text: string; cls: string } {
  if (v.carriedOver) {
    return { text: `Carried over · ${v.reviewState}`, cls: "state-carried" };
  }
  if (isChanged(v)) return { text: `Changed since v${v.previous!.version}`, cls: "state-changed" };
  if (v.reviewState === "pending") return { text: v.value === null ? "Gap · pending" : "Pending", cls: "state-pending" };
  return { text: v.reviewState === "approved" ? "Approved" : "Corrected", cls: `state-${v.reviewState}` };
}

interface CardProps {
  value: ValueDto;
  documentId: string;
  reviewable: boolean;
  active: boolean;
  setActive: (id: string | null) => void;
}

function ValueCard({ value: v, documentId, reviewable, active, setActive }: CardProps) {
  const review = useReview(documentId);
  const [correcting, setCorrecting] = useState(false);
  const state = stateLabel(v);
  const latest = v.reviews.at(-1);

  return (
    <article
      className={`value-card ${state.cls} ${active ? "is-active" : ""}`}
      aria-label={humanize(v.field)}
      onMouseEnter={() => v.evidence && setActive(v.id)}
      onFocus={() => v.evidence && setActive(v.id)}
    >
      <div className="value-head">
        <h3>{humanize(v.field)}</h3>
        <span className={`state ${state.cls}`}>{state.text}</span>
      </div>

      {v.value === null && v.effectiveValue === null ? (
        <p className="gap">
          <strong>No value.</strong> {v.gapReason}
        </p>
      ) : (
        <p className="value">
          {formatValue(v.fieldType, v.effectiveValue)}
          {v.effectiveValue !== v.value && (
            <span className="extracted">
              {" "}
              extracted: <s>{v.value === null ? "gap" : formatValue(v.fieldType, v.value)}</s>
            </span>
          )}
        </p>
      )}
      {v.value === null && v.effectiveValue !== null && <p className="gap small">Gap reason: {v.gapReason}</p>}

      {v.evidence && (
        <blockquote className="evidence" onClick={() => setActive(v.id)} title="Show in document">
          {v.evidence.text}
        </blockquote>
      )}

      {latest?.note && <p className="note">Note: {latest.note}</p>}

      {isChanged(v) && v.previous && (
        <div className="previous">
          <div className="previous-head">In version {v.previous.version}</div>
          <p>
            <strong>{formatValue(v.fieldType, v.previous.effectiveValue)}</strong> · {v.previous.reviewState}
            {v.previous.latestReview?.note ? ` · “${v.previous.latestReview.note}”` : ""}
          </p>
          {v.previous.evidence && <blockquote className="evidence old">{v.previous.evidence.text}</blockquote>}
        </div>
      )}

      {reviewable && !correcting && (
        <div className="actions">
          <button
            className={v.reviewState === "pending" ? "btn btn-primary" : "btn btn-small"}
            disabled={review.isPending}
            onClick={() => review.mutate({ valueId: v.id, body: { action: "approve" } })}
          >
            {v.value === null ? "Confirm gap" : "Approve"}
          </button>
          <button
            className={v.reviewState === "pending" ? "btn" : "btn btn-small"}
            disabled={review.isPending}
            onClick={() => setCorrecting(true)}
          >
            Correct
          </button>
        </div>
      )}
      {correcting && (
        <CorrectionForm
          initial={v.effectiveValue ?? ""}
          busy={review.isPending}
          onCancel={() => setCorrecting(false)}
          onSubmit={(value, note) =>
            review.mutate(
              { valueId: v.id, body: { action: "correct", value, ...(note ? { note } : {}) } },
              { onSuccess: () => setCorrecting(false) },
            )
          }
        />
      )}
      <ErrorNote error={review.error} />

      {v.reviews.length > 0 && (
        <details className="history">
          <summary>History ({v.reviews.length})</summary>
          <ol>
            {v.reviews.map((r) => (
              <li key={r.id}>
                {new Date(r.createdAt).toLocaleString()} · {r.action}
                {r.correctedValue !== null && ` → ${r.correctedValue}`}
                {r.note && ` · “${r.note}”`}
                {r.carriedOver && " · carried over from the previous version"}
              </li>
            ))}
          </ol>
        </details>
      )}
    </article>
  );
}

function CorrectionForm(props: {
  initial: string;
  busy: boolean;
  onSubmit: (value: string, note: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(props.initial);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return setError("A correction needs a value.");
    setError(null);
    props.onSubmit(value.trim(), note.trim());
  };
  return (
    <form className="correction" onSubmit={submit} aria-label="Correction">
      <label>
        Correct value
        <input value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
      </label>
      <label>
        Note <span className="muted">(optional)</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {error && <p className="error-note">{error}</p>}
      <div className="actions">
        <button className="btn btn-primary" type="submit" disabled={props.busy}>
          Save correction
        </button>
        <button className="btn" type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function DocumentText({ doc, active, setActive }: { doc: Detail; active: string | null; setActive: (id: string) => void }) {
  const text = doc.version.parsedText ?? "";
  const marks: Mark[] = useMemo(
    () =>
      doc.values.flatMap((v) =>
        v.evidence?.start != null && v.evidence.end != null ? [{ id: v.id, start: v.evidence.start, end: v.evidence.end }] : [],
      ),
    [doc.values],
  );
  const segments = useMemo(() => segment(text, marks), [text, marks]);
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;
    const el = container.current?.querySelector(`[data-marks~="${active}"]`);
    el?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [active]);

  return (
    <aside className="doc-text card" aria-label="Document text">
      <h2 className="group-title">Document text · v{doc.version.version}</h2>
      <div className="text" ref={container}>
        {segments.map((s) =>
          s.markIds.length === 0 ? (
            <span key={s.start}>{s.text}</span>
          ) : (
            <mark
              key={s.start}
              data-marks={s.markIds.join(" ")}
              className={active && s.markIds.includes(active) ? "is-active" : ""}
              onClick={() => setActive(s.markIds[0]!)}
            >
              {s.text}
            </mark>
          ),
        )}
      </div>
    </aside>
  );
}
