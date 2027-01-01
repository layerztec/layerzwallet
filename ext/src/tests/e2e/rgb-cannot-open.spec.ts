import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

import { RGB_MAINNET_VSS_URL, RGB_TESTNET_VSS_URL } from '@shared/modules/rgb-engine';

import type { Route } from '@playwright/test';

import { expect, test } from './fixtures';
import { assertHome, helperImportWallet, helperRgbUploadSettled, helperSelectRgbTestnet, stopServiceWorker } from './helpers';

// The backup server does not answer when the wallet is opened for the first
// time. A new, empty wallet must not be made over a backup that may be there,
// so the wallet stays closed. The RGB home has to say that, not look like an
// empty wallet. On the test network: its server can be taken away alone, after
// an import that found the one of mainnet.
test('an rgb wallet that cannot open says why, and opens once the backup server answers', async ({ page, extensionId, context }) => {
  test.setTimeout(300_000);
  const popup = `chrome-extension://${extensionId}/popup.html`;
  await helperImportWallet(page, extensionId, generateMnemonic(wordlist));

  const backupServer = `${new URL(RGB_TESTNET_VSS_URL).origin}/**`;
  await context.route(backupServer, (route) => route.abort());
  await page.goto(popup);
  await helperSelectRgbTestnet(page);
  await page.goto(popup);

  const closed = page.getByTestId('RgbWalletClosed');
  await expect(closed).toContainText('The RGB wallet is not open', { timeout: 120_000 });
  // The notice is the explanation: no raw error of some request next to it,
  // also not from the ones that gave up waiting for the wallet meanwhile.
  await page.waitForTimeout(50_000);
  await expect(closed).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Error:');
  expect(await page.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).filter((key) => key === 'STORAGE_KEY_RGB_INITIALIZED_rgb_testnet'))).toEqual([]);

  // Receive on the closed wallet: the same notice, and under it the reason in words, not the engine's about its backup store.
  await page.goto(`${popup}#/receive-rgb-token`);
  await page.reload();
  await expect(closed).toContainText('The RGB wallet is not open', { timeout: 120_000 });
  await expect(page.getByTestId('ReceiveRgb.Error')).toHaveText('The RGB backup server cannot be reached right now. Check the connection and try again.', { timeout: 60_000 });
  await expect(page.locator('body')).not.toContainText(/Backup store error|Failed to fetch/);
  await expect(page.getByTestId('ReceiveRgb.Invoice')).toBeHidden();
  await page.goto(popup);
  await expect(closed).toContainText('The RGB wallet is not open', { timeout: 120_000 });

  await context.unroute(backupServer);
  await closed.click();
  await expect(closed).toBeHidden({ timeout: 120_000 });
  await helperRgbUploadSettled(page);
});

// The server of mainnet away while a recovery phrase is imported. The import checks the RGB backup on a screen of
// its own, which has words for a server that does not answer and lets the user go on without RGB.
test('an import with the backup server away says so on its check screen, and can go on without rgb', async ({ page, extensionId, context }) => {
  test.setTimeout(240_000);
  await context.route(`${new URL(RGB_MAINNET_VSS_URL).origin}/**`, (route) => route.abort());
  await helperImportWallet(page, extensionId, generateMnemonic(wordlist), { untilRgbCheck: true });

  await expect(page.getByTestId('VerifyingRgbBackup.Retry')).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('body')).toContainText('Backup server is unreachable. We can’t verify your RGB backup right now.');
  await expect(page.locator('body')).not.toContainText(/Backup store error|Failed to fetch/);

  // A page opened anew is not let past the check.
  await page.goto('about:blank');
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.getByTestId('VerifyingRgbBackup.Retry')).toBeVisible({ timeout: 120_000 });

  // Nor when the background script has lost the seed: the password comes first.
  await page.goto('about:blank');
  await stopServiceWorker(context);
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.getByPlaceholder('Enter your password').fill('qwerty');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByTestId('VerifyingRgbBackup.Retry')).toBeVisible({ timeout: 120_000 });

  await page.getByTestId('VerifyingRgbBackup.Skip').click();
  await expect(page.getByRole('button', { name: 'Accept Terms' })).toBeVisible({ timeout: 60_000 });
});

// The server of mainnet takes the request and does not answer. The check has no answer to show, and an import is not
// held by it: the way on appears next to the spinner. When the answer comes after all, the check that was left ends
// behind the user's back, and must not bring them back to the terms.
test('an import whose rgb check gets no answer can go on without rgb, and stays there when the answer comes', async ({ page, extensionId, context }) => {
  test.setTimeout(240_000);
  const backupServer = `${new URL(RGB_MAINNET_VSS_URL).origin}/**`;
  const held: Route[] = [];
  await context.route(backupServer, (route) => void held.push(route));
  await helperImportWallet(page, extensionId, generateMnemonic(wordlist), { untilRgbCheck: true });

  const skip = page.getByTestId('VerifyingRgbBackup.Skip');
  await expect(page.locator('body')).toContainText('Verifying RGB backup…', { timeout: 60_000 });
  await expect(skip).toBeHidden();
  await expect(skip).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('body')).toContainText('Verifying RGB backup…');
  await skip.click();
  const terms = page.getByRole('button', { name: 'Accept Terms' });
  await terms.click();
  await assertHome(page);

  await context.unroute(backupServer);
  await Promise.all(held.map((route) => route.continue().catch(() => {})));
  const opened = () => page.evaluate(async () => 'STORAGE_KEY_RGB_INITIALIZED_rgb' in (await chrome.storage.local.get('STORAGE_KEY_RGB_INITIALIZED_rgb')));
  await expect.poll(opened, { timeout: 120_000 }).toBe(true);
  await page.waitForTimeout(3_000);
  await expect(terms).toBeHidden();
  await assertHome(page);
});
