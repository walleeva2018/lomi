import type { ReviewRequest } from "@lomi/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api.js";
import { isActive } from "./format.js";

/** Poll only while an extraction is in flight; otherwise refresh on window focus. */
const POLL_MS = 2000;

export function useDocuments() {
  return useQuery({
    queryKey: ["documents"],
    queryFn: api.listDocuments,
    refetchInterval: (q) => (q.state.data?.some((d) => isActive(d.status)) ? POLL_MS : false),
  });
}

export function useDocument(id: string, version?: number) {
  return useQuery({
    queryKey: ["document", id, version ?? "current"],
    queryFn: () => api.getDocument(id, version),
    refetchInterval: (q) => {
      const d = q.state.data;
      return d && (isActive(d.status) || isActive(d.version.status)) ? POLL_MS : false;
    },
  });
}

function useInvalidate() {
  const qc = useQueryClient();
  return (documentId?: string) =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["documents"] }),
      documentId ? qc.invalidateQueries({ queryKey: ["document", documentId] }) : undefined,
    ]);
}

export function useReview(documentId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ valueId, body }: { valueId: string; body: ReviewRequest }) => api.review(valueId, body),
    onSuccess: () => invalidate(documentId),
  });
}

export function useUpload() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: api.upload, onSuccess: () => invalidate() });
}

export function useUploadVersion(documentId: string) {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (file: File) => api.uploadVersion(documentId, file),
    onSuccess: () => invalidate(documentId),
  });
}

export function useRetry() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: api.retry, onSuccess: (_r, id) => invalidate(id) });
}
