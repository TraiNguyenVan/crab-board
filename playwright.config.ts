import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const PORT = 5199;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CHROME_PATH = "/usr/bin/google-chrome";

// Local-only dummy keys. Never use real secrets for tests.
const DUMMY_ENV = {
  CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
  BOARD_KEY: "test-edit-key",
  VIEW_KEY: "test-view-key",
  SESSION_SECRET: "test-session-secret-0123456789abcdef",
};

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [["list"]],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: existsSync(CHROME_PATH) ? { executablePath: CHROME_PATH, args: ["--no-sandbox"] } : undefined,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: `npx vite --port ${PORT} --host 127.0.0.1`,
    url: `${BASE_URL}/privacy`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: DUMMY_ENV,
  },
});
