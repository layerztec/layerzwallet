import { expect, test } from './fixtures';
import { helperImportWallet } from './helpers';

// Smoke for the RGB_L1 web engine (rgb-sdk-web / rgb-lib-wasm): the wallet
// must open and sync. Talks to UTEXO's public
// signet, so it only proves the engine boots inside the extension.
// FIXME: fails 3 of 3 on rgb-sdk-web beta.17. The popup opened after the
// import reopens the wallet and the renderer dies mid-sync, before a balance
// is shown: the upstream crash described at the reopen test below.
test.fixme('rgb testnet wallet opens and syncs on the L1 web engine', async ({ page, extensionId }) => {
  const errors: string[] = [];
  let crashed = false;
  page.on('crash', () => (crashed = true));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  await helperImportWallet(page, extensionId);
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.evaluate(async () => {
    const stored = (await chrome.storage.local.get('STORAGE_KEY_SETTINGS')).STORAGE_KEY_SETTINGS;
    const settings = { ...(stored ? JSON.parse(stored) : {}), showTestnets: 'ON' };
    await chrome.storage.local.set({ STORAGE_KEY_SETTINGS: JSON.stringify(settings), STORAGE_SELECTED_NETWORK: 'rgb_testnet' });
  });
  await page.goto(`chrome-extension://${extensionId}/popup.html`);

  // A number in front of the ticker appears only once the engine has opened
  // and synced; until then the row shows a dash. The label alone proved
  // nothing: the popup rendered it and then crashed mid-sync.
  await expect.poll(() => (crashed ? 'renderer crashed' : page.locator('body').innerText()), { timeout: 90_000 }).toMatch(/renderer crashed|\d tBTC/);
  expect(crashed).toBe(false);
  expect(errors.filter((e) => /rgb|wasm|RgbLib/i.test(e))).toEqual([]);
});

// The backup file is the only RGB recovery path while there is no cloud
// backup: export it, feed it back, and the wallet must still open. A file that
// is not a backup must be refused without losing the current state.
test('rgb backup file exports and imports back', async ({ page, extensionId }) => {
  await helperImportWallet(page, extensionId);
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.evaluate(async () => {
    const stored = (await chrome.storage.local.get('STORAGE_KEY_SETTINGS')).STORAGE_KEY_SETTINGS;
    const settings = { ...(stored ? JSON.parse(stored) : {}), showTestnets: 'ON' };
    await chrome.storage.local.set({ STORAGE_KEY_SETTINGS: JSON.stringify(settings), STORAGE_SELECTED_NETWORK: 'rgb_testnet' });
  });
  await page.goto(`chrome-extension://${extensionId}/popup.html#/settings`);

  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 90_000 }), page.getByTestId('export-rgb-backup').click()]);
  const backupPath = await download.path();
  expect(download.suggestedFilename()).toBe('layerz-rgb-testnet.rgbbackup');

  const dialogs: string[] = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    void d.accept();
  });

  await page.getByTestId('import-rgb-backup-input').setInputFiles({ name: 'junk.rgbbackup', mimeType: 'application/octet-stream', buffer: Buffer.from('not a backup') });
  await expect.poll(() => dialogs.some((m) => m.includes('import failed, previous state kept')), { timeout: 90_000 }).toBe(true);

  await page.goto(`chrome-extension://${extensionId}/popup.html#/settings`);
  await page.getByTestId('import-rgb-backup-input').setInputFiles(backupPath);
  await expect.poll(() => dialogs.some((m) => m === 'RGB backup restored.'), { timeout: 90_000 }).toBe(true);

  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.locator('body')).toContainText('tBTC', { timeout: 60_000 });
});

// KNOWN UPSTREAM BUG (rgb-sdk-web beta.13 through beta.17, rgb-lib-wasm beta.4
// through beta.7): opening, syncing and disposing a wallet repeatedly in one
// page kills the renderer (no JS error, nothing on Chrome's stderr). On
// beta.17 against a working indexer it dies during the 5th or 6th sync, on a
// freshly generated seed too, so on-chain history is not the trigger. A
// popup reload on an RGB network has crashed the same way.
// Un-fixme on each SDK bump; it must pass before RGB ships in the extension.
test.fixme('rgb wallet survives being reopened', async ({ page, extensionId }) => {
  test.setTimeout(240_000);
  await helperImportWallet(page, extensionId);
  let crashed = false;
  page.on('crash', () => (crashed = true));
  // Count the reopens that really synced: a loop that dies early on a
  // network error must not pass as "no crash".
  const run = page.evaluate(async () => {
    // Not the imported seed: the app holds that wallet open, and the engine
    // (rgb-sdk-web beta.15+) refuses a second open of the same wallet.
    const mnemonic = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
    let synced = 0;
    try {
      for (let i = 0; i < 10; i++) {
        const wallet = await globalThis.rgbAdapter.createWallet({ mnemonic, network: 'testnet' });
        try {
          await wallet.syncWallet();
          synced++;
        } finally {
          await wallet.dispose();
        }
      }
    } catch (e) {
      return { synced, error: String(e) };
    }
    return { synced, error: null };
  });
  const result = await Promise.race([run.catch((e) => ({ synced: -1, error: String(e) })), page.waitForEvent('crash').then(() => ({ synced: -1, error: 'renderer crashed' }))]);
  expect(crashed).toBe(false);
  expect(result).toEqual({ synced: 10, error: null });
});
