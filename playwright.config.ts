import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";
import { assertPreviewBase } from "./tests/e2e/preview-host";

const PORT = 5199;
const LOCAL_BASE_URL = `http://127.0.0.1:${PORT}`;
const CHROME_PATH = "/usr/bin/google-chrome";

// Local-only dummy keys. Never use real secrets for tests.
const DUMMY_ENV = {
  CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
  BOARD_KEY: "test-edit-key",
  VIEW_KEY: "test-view-key",
  SESSION_SECRET: "test-session-secret-0123456789abcdef",
};

// Default: local dummy tests against vite dev with test-only keys.
// BASE_URL=https://crab-board-preview.<sub>.workers.dev: preview-only specs
// using preview sessions from $CRAB_SECRETS_DIR/.keys.preview. Any other host
// (including production) is refused before a browser starts.
const previewMode = !!(process.env.BASE_URL || "").trim();
const previewBaseUrl = previewMode ? assertPreviewBase(process.env.BASE_URL) : "";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [["list"]],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: previewMode ? previewBaseUrl : LOCAL_BASE_URL,
    // Preview sessions/cookies must never be written into traces.
    trace: previewMode ? "off" : "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    launchOptions: existsSync(CHROME_PATH) ? { executablePath: CHROME_PATH, args: ["--no-sandbox"] } : undefined,
  },
  projects: previewMode
    ? [
        {
          name: "preview",
          testMatch: ["preview*.spec.ts", "presence.spec.ts"],
          use: { ...devices["Desktop Chrome"] },
        },
      ]
    : [
        {
          name: "chromium",
          testMatch: /\/(board|dashboard)\.spec\.ts$/,
          use: { ...devices["Desktop Chrome"] },
        },
      ],
  webServer: previewMode
    ? undefined
    : {
        command: `npx vite --port ${PORT} --host 127.0.0.1`,
        url: `${LOCAL_BASE_URL}/privacy`,
        reuseExistingServer: false,
        timeout: 120_000,
        env: DUMMY_ENV,
      },
});
