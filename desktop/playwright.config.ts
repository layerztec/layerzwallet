import { defineConfig } from '@playwright/test';

/** Desktop e2e attaches to the real app over CDP: see src/tests/e2e/fixtures.ts. */
export default defineConfig({
  testDir: './src/tests/e2e',
  timeout: 2 * 60 * 1000,
  // One app instance at a time: the debugging port is fixed when the app is built.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [
    ['list', { printSteps: true }],
    ['html', { open: 'never' }],
  ],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
