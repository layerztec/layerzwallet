import { defineConfig } from '@playwright/test';

import { E2E_HIDE_SECRETS } from './src/tests/e2e/e2e-config';

/** Desktop e2e attaches to the real app over CDP: see src/tests/e2e/fixtures.ts. */
export default defineConfig({
  testDir: './src/tests/e2e',
  timeout: 2 * 60 * 1000,
  // One app instance at a time: the debugging port is fixed when the app is built.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Step titles and traces quote every typed value, so a run that hides its seeds keeps neither.
  // What is left as text is error-context.md: Playwright writes the page into it, seeds included, and has no
  // switch for that. Publish only the screenshots and app.log of such a run (see the desktop-e2e job).
  reporter: E2E_HIDE_SECRETS
    ? [['list']]
    : [
        ['list', { printSteps: true }],
        ['html', { open: 'never' }],
      ],
  use: {
    trace: E2E_HIDE_SECRETS ? 'off' : 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
