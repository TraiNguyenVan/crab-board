import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

// Worker and Durable Object tests run inside workerd with the real bindings
// from wrangler.jsonc. Secrets for tests are fixed test values, never real ones.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        serviceBindings: {
          ASSETS: (req) => new URL(req.url).pathname === "/index.html"
            ? new Response(readFileSync("index.html", "utf8"))
            : new Response(null, { status: 404 }),
        },
        bindings: {
          BOARD_KEY: "test-edit-key",
          VIEW_KEY: "test-view-key",
          SESSION_SECRET: "test-session-secret-0123456789abcdef",
        },
      },
    }),
  ],
  test: {
    include: ["tests/worker/**/*.test.ts"],
  },
});
