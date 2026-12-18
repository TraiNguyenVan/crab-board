import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./styles/index.css";
import { BoardPage } from "./board/BoardPage";
import type { BootConfig } from "../shared/api";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: 1 } } });

function RoutePlaceholder({ title, detail }: { title: string; detail: string }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-3 p-8 font-sans text-[#1b1b1f]">
      <h1 className="text-2xl font-bold">{title}</h1>
      <p className="text-[#5c5c5c]">{detail}</p>
      <p className="text-sm text-[#5c5c5c]">
        Board pages are served by the Worker shell with <code>window.__CFG</code>. Open a board at{" "}
        <code>/?board=&lt;id&gt;</code> or with a key link <code>/?board=&lt;id&gt;&amp;k=&lt;key&gt;</code>.
      </p>
    </main>
  );
}

function App() {
  const cfg = window.__CFG as BootConfig | undefined;
  if (cfg && typeof cfg.board === "string" && cfg.board) {
    return <BoardPage cfg={cfg} />;
  }

  const path = window.location.pathname;
  if (path === "/boards") {
    return <RoutePlaceholder title="Your boards" detail="The boards page arrives with the Stage 4 UI." />;
  }
  if (path.startsWith("/board/")) {
    const id = decodeURIComponent(path.slice("/board/".length));
    return <RoutePlaceholder title={`Board ${id}`} detail="This board route arrives with the Stage 4 routing." />;
  }
  return <RoutePlaceholder title="Crab Board" detail="Shared Excalidraw boards on Cloudflare Workers." />;
}

const assetWindow = window as unknown as { EXCALIDRAW_ASSET_PATH?: string | string[] };
if (!assetWindow.EXCALIDRAW_ASSET_PATH) assetWindow.EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
