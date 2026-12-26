import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

import { RGB_TESTNET_VSS_URL } from '@shared/modules/rgb-testnet-endpoints';

import { expect, test } from './fixtures';
import { helperImportWallet, helperRgbUploadSettled, helperSelectRgbTestnet } from './helpers';

// The backup server does not answer when the wallet is opened for the first
// time. A new, empty wallet must not be made over a backup that may be there,
// so the wallet stays closed. The RGB home has to say that, not look like an
// empty wallet.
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
  expect(await page.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).filter((key) => key.startsWith('STORAGE_KEY_RGB_INITIALIZED')))).toEqual([]);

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

// The same server away while a recovery phrase is imported with test networks on. The import checks the RGB backup on
// a screen of its own, which has words for a server that does not answer and lets the user go on without RGB.
test('an import with the backup server away says so on its check screen, and can go on without rgb', async ({ page, extensionId, context }) => {
  test.setTimeout(240_000);
  await context.route(`${new URL(RGB_TESTNET_VSS_URL).origin}/**`, (route) => route.abort());
  await helperImportWallet(page, extensionId, generateMnemonic(wordlist), { showTestnets: true, untilRgbCheck: true });

  await expect(page.getByTestId('VerifyingRgbBackup.Retry')).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('body')).toContainText('Backup server is unreachable. We can’t verify your RGB backup right now.');
  await expect(page.locator('body')).not.toContainText(/Backup store error|Failed to fetch/);

  await page.getByTestId('VerifyingRgbBackup.Skip').click();
  await expect(page.getByRole('button', { name: 'Accept Terms' })).toBeVisible({ timeout: 60_000 });
});
