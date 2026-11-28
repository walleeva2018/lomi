import type { DocumentSummary } from "@lomi/contracts";
import { useRef, useState, type FormEvent } from "react";
import { ErrorNote, ProgressSummary, StatusBadge } from "../components/common.js";
import { DOC_TYPES, typeLabel } from "../format.js";
import { useDocuments, useRetry, useUpload } from "../hooks.js";
import { href } from "../router.js";

/** Failed first, then documents with values to review, then in-flight, then done. */
function attentionRank(d: DocumentSummary): number {
  if (d.status === "failed") return 0;
  if (d.progress.pending > 0) return 1;
  if (d.status === "queued" || d.status === "extracting") return 2;
  return 3;
}

export function DocumentList() {
  const docs = useDocuments();
  const retry = useRetry();
  const sorted = [...(docs.data ?? [])].sort((a, b) => attentionRank(a) - attentionRank(b));

  return (
    <main className="page">
      <header className="page-head">
        <h1>Documents</h1>
      </header>
      <UploadForm />
      {docs.isPending && <p className="muted">Loading…</p>}
      <ErrorNote error={docs.error} />
      {docs.data && docs.data.length === 0 && <p className="muted">No documents yet. Upload a PDF to start.</p>}
      {sorted.length > 0 && (
        <div className="table-wrap">
          <table className="doc-table">
            <thead>
              <tr>
                <th>Document</th>
                <th>Type</th>
                <th>Version</th>
                <th>Status</th>
                <th>Review</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((d) => (
                <tr key={d.id}>
                  <td>
                    <a href={href.document(d.id)}>{d.title}</a>
                    {d.status === "failed" && d.lastError && <div className="row-error">{d.lastError}</div>}
                  </td>
                  <td>{typeLabel(d.type)}</td>
                  <td>v{d.currentVersion}</td>
                  <td>
                    <StatusBadge status={d.status} />
                    {d.status === "failed" && (
                      <button
                        className="btn btn-small"
                        disabled={retry.isPending && retry.variables === d.id}
                        onClick={() => retry.mutate(d.id)}
                      >
                        Retry
                      </button>
                    )}
                  </td>
                  <td>
                    <ProgressSummary progress={d.progress} compact />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ErrorNote error={retry.error} />
    </main>
  );
}

function UploadForm() {
  const upload = useUpload();
  const fileRef = useRef<HTMLInputElement>(null);
  const [type, setType] = useState<string>("invoice");
  const [title, setTitle] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [missingFile, setMissingFile] = useState(false);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) return setMissingFile(true);
    const form = new FormData();
    form.append("type", type);
    if (title.trim()) form.append("title", title.trim());
    form.append("file", file);
    setDone(null);
    upload.mutate(form, {
      onSuccess: (r) => {
        setDone(r.documentId);
        setTitle("");
        if (fileRef.current) fileRef.current.value = "";
      },
    });
  };

  return (
    <form className="card upload" onSubmit={submit} aria-label="Upload a document">
      <label>
        Type
        <select value={type} onChange={(e) => setType(e.target.value)}>
          {DOC_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Title <span className="muted">(optional)</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Defaults to file name" />
      </label>
      <label>
        PDF
        <input ref={fileRef} type="file" accept="application/pdf,.pdf" onChange={() => setMissingFile(false)} />
      </label>
      <button className="btn btn-primary" type="submit" disabled={upload.isPending}>
        {upload.isPending ? "Uploading…" : "Upload"}
      </button>
      {done && (
        <p className="ok-note">
          Uploaded. Extraction is running in the background. <a href={href.document(done)}>Open it</a>
        </p>
      )}
      {missingFile && <p className="error-note">Choose a PDF to upload.</p>}
      <ErrorNote error={upload.error} />
    </form>
  );
}
