import { DocumentDetail } from "./pages/DocumentDetail.js";
import { DocumentList } from "./pages/DocumentList.js";
import { useRoute } from "./router.js";

export function App() {
  const route = useRoute();
  return route.name === "document" ? (
    <DocumentDetail key={`${route.id}:${route.version ?? ""}`} id={route.id} version={route.version} />
  ) : (
    <DocumentList />
  );
}
