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

  await context.unroute(backupServer);
  await closed.click();
  await expect(closed).toBeHidden({ timeout: 120_000 });
  await helperRgbUploadSettled(page);
});
