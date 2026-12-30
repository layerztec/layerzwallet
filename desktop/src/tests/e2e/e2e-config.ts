/** Shared by `electrobun.config.ts` (build time) and the Playwright config and fixtures (test time). */
export const E2E_CDP_PORT = 9333;
export const E2E_IDENTIFIER = 'com.layerzwallet.desktop.e2e';

/**
 * `LAYERZ_E2E_HIDE_SECRETS=1 bun run e2e`: for runs that type a seed with funds. The app draws seeds in
 * transparent ink, and Playwright keeps no trace and no report (see playwright.config.ts).
 * A switch that protects is on whenever it is set, to anything but 0: neither `true` nor a value that came
 * out empty may leave the seeds in sight.
 */
export const E2E_HIDE_SECRETS = process.env.LAYERZ_E2E_HIDE_SECRETS !== undefined && process.env.LAYERZ_E2E_HIDE_SECRETS !== '0';
