/**
 * Playwright settings for the browser smoke suite. Run it with `npm run test:e2e` (tests/e2e/run.mjs), which
 * builds the app, starts the emulators and seeds them first; this config only serves the build and runs the specs.
 */
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { REPO_ROOT, CACHE_DIR, APP_URL } from './env.mjs';

const CI = Boolean(process.env.CI);

export default defineConfig({
  testDir: './specs',
  outputDir: path.join(CACHE_DIR, 'test-results'),
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  workers: 2,
  timeout: 60_000,
  expect: { timeout: 25_000 },
  reporter: [['list'], ['html', { outputFolder: path.join(CACHE_DIR, 'report'), open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    // E2E_BROWSER_CHANNEL=chrome uses the installed Google Chrome instead of Playwright's bundled Chromium.
    channel: process.env.E2E_BROWSER_CHANNEL || undefined,
    viewport: { width: 1440, height: 900 },
    baseURL: APP_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'sign-in', testMatch: /auth[.]setup[.]js$/ },
    { name: 'app', testMatch: /[.]spec[.]js$/, dependencies: ['sign-in'] },
  ],
  webServer: {
    command: 'node node_modules/vite/bin/vite.js preview --config tests/e2e/vite.config.js',
    cwd: REPO_ROOT,
    url: `${APP_URL}/login`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
