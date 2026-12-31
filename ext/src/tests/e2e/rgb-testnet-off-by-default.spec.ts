import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

import { RGB_TESTNET_ESPLORA, RGB_TESTNET_PROXY, RGB_TESTNET_VSS_URL } from '@shared/modules/rgb-engine';

import { expect, test } from './fixtures';
import { helperImportWallet } from './helpers';

// RGB mainnet is there for everybody: an import opens its wallet. The test
// network shows only with test networks on, and a user who never turned them
// on must get no test wallet: opening one creates it and uploads its backup
// to UTEXO's dev server.
test('an import with test networks hidden opens the mainnet rgb wallet and nothing of the test network', async ({ page, extensionId, context }) => {
  const testnetHosts = [RGB_TESTNET_VSS_URL, RGB_TESTNET_ESPLORA, RGB_TESTNET_PROXY.replace(/^rpcs:/, 'https:')].map((url) => new URL(url).hostname);
  const testnetRequests: string[] = [];
  context.on('request', (request) => {
    if (testnetHosts.includes(new URL(request.url()).hostname)) testnetRequests.push(request.url());
  });

  await helperImportWallet(page, extensionId, generateMnemonic(wordlist));
  await page.getByTestId('NetworkSwitcherTrigger').click();
  await expect(page.getByTestId('network-option-rgb')).toBeVisible();
  await expect(page.getByTestId('network-option-rgb_testnet')).toHaveCount(0);
  await page.keyboard.press('Escape');
  // Home is up. Anything the import started behind it has had time to show.
  await page.waitForTimeout(10_000);

  // The import made the mainnet wallet, and its first backup went through.
  await expect
    .poll(async () => page.evaluate(async () => Object.keys(await chrome.storage.local.get('STORAGE_KEY_RGB_INITIALIZED_rgb'))), { timeout: 120_000 })
    .toEqual(['STORAGE_KEY_RGB_INITIALIZED_rgb']);
  const keys = await page.evaluate(async () => Object.keys(await chrome.storage.local.get(null)));
  expect(keys.filter((key) => /rgb_testnet/i.test(key))).toEqual([]);
  expect(testnetRequests).toEqual([]);
});
