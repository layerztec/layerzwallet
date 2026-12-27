import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

import { expect, test } from './fixtures';
import { helperImportWallet } from './helpers';

// RGB is shown only with test networks on. A user who never turned them on
// must get no RGB wallet: importing a seed used to open one for everybody and
// upload its backup to UTEXO's server.
test('an import with test networks hidden opens no rgb wallet and calls no UTEXO server', async ({ page, extensionId, context }) => {
  const utexoRequests: string[] = [];
  context.on('request', (request) => {
    if (/(^|\.)utexo\.com$/.test(new URL(request.url()).hostname)) utexoRequests.push(request.url());
  });

  await helperImportWallet(page, extensionId, generateMnemonic(wordlist));
  await expect(page.locator('body')).not.toContainText(/RGB/i);
  // Home is up. Anything the import started behind it has had time to show.
  await page.waitForTimeout(10_000);

  const stored = await page.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).map(([key, value]) => [key, String(value)]));
  expect(stored.length).toBeGreaterThan(0);
  // The one-shot "just imported" flag of the onboarding is there, emptied.
  expect(stored.filter(([key, value]) => /rgb/i.test(key) && value !== '')).toEqual([]);
  expect(await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name))).not.toContain('rgb_lib_wallet');
  expect(utexoRequests).toEqual([]);
});
