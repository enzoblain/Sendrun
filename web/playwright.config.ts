import { defineConfig, devices } from "@playwright/test";

const RECORDING = process.env.SENDRUN_RECORD === "1";

/** The built page, served under the same path as on GitHub Pages. */
export default defineConfig({
  testDir: "e2e",
  // The public testnet server is slow when many ask at once.
  ...(RECORDING && { workers: 1 }),
  timeout: RECORDING ? 600_000 : 30_000,
  expect: { timeout: RECORDING ? 120_000 : 10_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: {
    baseURL: "http://localhost:4173/Sendrun/",
    locale: "en-GB",
    timezoneId: "Europe/Paris",
    permissions: ["clipboard-read", "clipboard-write"],
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run build && npx vite preview --base /Sendrun/ --port 4173 --strictPort",
    url: "http://localhost:4173/Sendrun/",
  },
});
