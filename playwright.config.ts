import { defineConfig } from "@playwright/test";

const port = Number(process.env.UI_SMOKE_PORT ?? "5177");
const baseURL = `http://127.0.0.1:${port}`;
const webServerEnv: Record<string, string> = Object.fromEntries(
  Object.entries(process.env).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  ),
);

export default defineConfig({
  testDir: "./tests/smoke",
  fullyParallel: false,
  workers: process.env.CI ? 1 : undefined,
  timeout: process.env.CI ? 90_000 : 30_000,
  expect: { timeout: process.env.CI ? 20_000 : 10_000 },
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
    },
    {
      // WebGL dot checks only; the spec skips itself where Playwright's Firefox is not installed.
      name: "firefox",
      use: {
        browserName: "firefox",
        launchOptions: process.env.CI
          ? {
              firefoxUserPrefs: {
                "webgl.force-enabled": true,
                "webgl.disabled": false,
                "gfx.webrender.software": true,
              },
            }
          : undefined,
      },
      testMatch: /state-graph-dots\.spec\.ts$/,
    },
  ],
  webServer: {
    command: `pnpm exec vite --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      ...webServerEnv,
      VITE_CRUXIBLE_FIXTURES: process.env.UI_SMOKE_WORLD ?? "authored",
      VITE_CRUXIBLE_INSTANCE_ID: "inst_fixture",
    },
  },
});
