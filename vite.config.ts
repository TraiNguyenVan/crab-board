import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

// One build produces the Worker (worker/index.ts) and the client assets
// (index.html + public/). Pick the target with CLOUDFLARE_ENV=preview.
export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare()],
  build: { sourcemap: true },
});
