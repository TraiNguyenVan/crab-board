import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./styles/index.css";
import { BoardPage } from "./board/BoardPage";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: 1 } } });

// crab:dev-gallery
const Gallery = import.meta.env.DEV && location.pathname.startsWith("/dev/ui") ? lazy(() => import("./ui/gallery")) : null;

function App() {
  if (Gallery) return <Suspense fallback={null}><Gallery /></Suspense>; // crab:dev-gallery
  if (window.__CFG?.board) return <BoardPage cfg={window.__CFG} />;
  return <main className="p-8 font-sans">Crab Board</main>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
