import type {
  AcceptedResponse,
  ApiErrorBody,
  DocumentDetail,
  DocumentSummary,
  ReviewRequest,
  ValueDto,
} from "@lomi/contracts";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, init);
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as ApiErrorBody | null)?.error;
    throw new ApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? res.statusText);
  }
  return body as T;
}

const enc = encodeURIComponent;

export const api = {
  listDocuments: () => request<DocumentSummary[]>("/documents"),
  getDocument: (id: string, version?: number) =>
    request<DocumentDetail>(`/documents/${enc(id)}${version ? `?version=${version}` : ""}`),
  upload: (form: FormData) => request<AcceptedResponse>("/documents", { method: "POST", body: form }),
  uploadVersion: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<AcceptedResponse>(`/documents/${enc(id)}/versions`, { method: "POST", body: form });
  },
  retry: (id: string) => request<AcceptedResponse>(`/documents/${enc(id)}/retry`, { method: "POST" }),
  review: (valueId: string, body: ReviewRequest) =>
    request<ValueDto>(`/values/${enc(valueId)}/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
};

export const fileUrl = (id: string, version: number) => `/api/documents/${enc(id)}/file?version=${version}`;
