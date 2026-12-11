import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright configuration.
 *
 * Projects
 *   spike         tests/spike/*.spec.ts against the Vite dev server (http://localhost:5179)
 *   e2e-preview   tests/e2e/*.spec.ts against `vite preview` of the production build (http://localhost:4179)
 *   e2e-file      tests/e2e/*.spec.ts against dist/index.html opened via file:// (single-file build)
 *
 * Browser
 *   default            Playwright's bundled Chromium (`npx playwright install chromium`)
 *   PW_CHANNEL=chrome  Google Chrome (`npx playwright install chrome`, needs root) – has H.264/AAC platform codecs
 *   PW_EXECUTABLE_PATH any Chromium-based binary
 *   PW_HEADED=1        headed run (needs a display / xvfb-run)
 *
 * Servers
 *   PW_NO_PREVIEW=1    do not build + start `vite preview` (use for spike-only runs while src/ is in flux)
 *   PW_NO_DEV=1        do not start the Vite dev server (spike project needs it)
 */
const channel = process.env.PW_CHANNEL || undefined;
const executablePath = process.env.PW_EXECUTABLE_PATH || undefined;

const chromiumArgs = [
  // AudioContext / media without a user gesture
  '--autoplay-policy=no-user-gesture-required',
  // Software GL so canvas/WebGL/VideoFrame paths work on GPU-less CI machines
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  // file:// pages: allow fetch() of sibling files (only needed if a test fetches fixtures from file://)
  '--allow-file-access-from-files',
];

const DEV_PORT = 5179;
const PREVIEW_PORT = 4179;

const webServer = [] as NonNullable<Parameters<typeof defineConfig>[0]['webServer']> & any[];
if (!process.env.PW_NO_DEV) {
  webServer.push({
    command: `npx vite --port ${DEV_PORT} --strictPort`,
    url: `http://localhost:${DEV_PORT}/tests/spike/index.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  });
}
if (!process.env.PW_NO_PREVIEW) {
  webServer.push({
    command: `npx vite build && npx vite preview --port ${PREVIEW_PORT} --strictPort`,
    url: `http://localhost:${PREVIEW_PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  });
}

export default defineConfig({
  testDir: './tests',
  testMatch: ['spike/**/*.spec.ts', 'e2e/**/*.spec.ts'],
  globalSetup: './tests/e2e/global-setup.ts',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    channel,
    headless: !process.env.PW_HEADED,
    launchOptions: { args: chromiumArgs, executablePath },
    trace: 'retain-on-failure',
    acceptDownloads: true,
  },
  projects: [
    {
      name: 'spike',
      testMatch: 'spike/**/*.spec.ts',
      use: { baseURL: `http://localhost:${DEV_PORT}` },
    },
    {
      name: 'e2e-preview',
      testMatch: 'e2e/**/*.spec.ts',
      use: { baseURL: `http://localhost:${PREVIEW_PORT}` },
    },
    {
      name: 'e2e-file',
      testMatch: 'e2e/**/*.spec.ts',
      // helpers.openApp() switches to file:// when testInfo.project.name === 'e2e-file'
      use: { baseURL: undefined },
    },
  ],
  webServer,
});
