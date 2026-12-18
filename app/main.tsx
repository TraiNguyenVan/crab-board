import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./styles/index.css";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: 1 } } });

// The board page (Excalidraw) and the boards list are separate chunks: a page only loads what it shows.
const BoardPage = lazy(() => import("./board/BoardPage").then((m) => ({ default: m.BoardPage })));
const BoardsPage = lazy(() => import("./boards/BoardsPage").then((m) => ({ default: m.BoardsPage })));

// crab:dev-gallery
const Gallery = import.meta.env.DEV && location.pathname.startsWith("/dev/ui") ? lazy(() => import("./ui/gallery")) : null;

function App() {
  if (Gallery) return <Suspense fallback={null}><Gallery /></Suspense>; // crab:dev-gallery
  if (window.__CFG?.board) return <Suspense fallback={null}><BoardPage cfg={window.__CFG} /></Suspense>;
  if (window.__HOME) return <Suspense fallback={null}><BoardsPage home={window.__HOME} /></Suspense>;
  return <main className="p-8 font-sans">Crab Board</main>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
