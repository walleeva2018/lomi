import { useSyncExternalStore } from "react";

export type Route = { name: "list" } | { name: "document"; id: string; version?: number };

export function parseHash(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#/, "").split("?");
  const m = /^\/documents\/([^/]+)$/.exec(path);
  if (!m) return { name: "list" };
  const version = Number(new URLSearchParams(query).get("version"));
  return { name: "document", id: decodeURIComponent(m[1]!), ...(version > 0 ? { version } : {}) };
}

export const href = {
  list: () => "#/",
  document: (id: string, version?: number) =>
    `#/documents/${encodeURIComponent(id)}${version ? `?version=${version}` : ""}`,
};

const subscribe = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};

export function useRoute(): Route {
  return parseHash(useSyncExternalStore(subscribe, () => window.location.hash));
}
