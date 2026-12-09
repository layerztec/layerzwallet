import { expect, test } from './fixtures';
import { helperImportWallet } from './helpers';

// Smoke for the RGB_L1 web engine (rgb-sdk-web / rgb-lib-wasm): the wallet
// must open and sync. Talks to UTEXO's public
// signet, so it only proves the engine boots inside the extension.
test('rgb testnet wallet opens and syncs on the L1 web engine', async ({ page, extensionId }) => {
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

// Regression guard for an out-of-memory crash of the renderer. With the
// engine's 19 MB wasm inlined into the bundle as a `data:` URL (webpack
// `asset/inline`), every sync under an attached DevTools client (Playwright
// here) kept dozens of copies of that URL: about 15 GB after five or six
// syncs, then Chromium killed the tab with no JS error. The wasm is emitted
// as a file now (see webpack.config.js) and memory stays flat.
test('rgb wallet survives being reopened', async ({ page, extensionId }) => {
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

// Cloud backup round trip on the web engine: upload, wipe this browser's RGB
// state, restore. The seed is a public BIP39 test vector used for nothing else.
test('rgb cloud backup restores into an empty browser', async ({ page, extensionId }) => {
  test.setTimeout(180_000);
  await helperImportWallet(page, extensionId);
  const result = await page.evaluate(async () => {
    const params = { mnemonic: 'letter advice cage absurd amount doctor acoustic avoid letter advice cage above', network: 'testnet' as const };
    // The engine keeps every wallet in one IndexedDB database, under keys of
    // its own, so "empty browser" here means: drop the keys this wallet added.
    const req = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => Object.assign(r, { onsuccess: () => resolve(r.result), onerror: () => reject(r.error) }));
    const eachStore = async (fn: (db: string, store: IDBObjectStore) => Promise<void>) => {
      for (const { name } of await indexedDB.databases()) {
        if (!name) continue;
        const db = await req(indexedDB.open(name));
        for (const storeName of Array.from(db.objectStoreNames)) await fn(name, db.transaction(storeName, 'readwrite').objectStore(storeName));
        db.close();
      }
    };
    const id = (db: string, store: IDBObjectStore, key: IDBValidKey) => JSON.stringify([db, store.name, key]);
    const before = new Set<string>();
    await eachStore(async (db, store) => (await req(store.getAllKeys())).forEach((key) => before.add(id(db, store, key))));

    const first = await globalThis.rgbAdapter.restoreFromVss(params).catch(() => globalThis.rgbAdapter.createWallet(params));
    await first.vssBackup();
    await first.dispose();

    let dropped = 0;
    await eachStore(async (db, store) => {
      for (const key of await req(store.getAllKeys())) {
        if (before.has(id(db, store, key))) continue;
        await req(store.delete(key));
        dropped++;
      }
    });

    const restored = await globalThis.rgbAdapter.restoreFromVss(params);
    try {
      return { wiped: dropped > 0, info: await restored.vssBackupInfo() };
    } finally {
      await restored.dispose();
    }
  });
  expect(result.wiped).toBe(true);
  expect(result.info.backupExists).toBe(true);
});

// Receive opens on a ready payment request (no form to fill in first), and
// Send accepts a request that leaves the amount to the sender instead of
// refusing it. This wallet holds no assets, so the send stops at the asset
// check: the point is that it gets past decoding the amount-less request.
test('rgb receive opens on a ready request; send takes an amount-less one', async ({ page, extensionId }) => {
  test.setTimeout(180_000);
  await helperImportWallet(page, extensionId);
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.evaluate(async () => {
    const stored = (await chrome.storage.local.get('STORAGE_KEY_SETTINGS')).STORAGE_KEY_SETTINGS;
    const settings = { ...(stored ? JSON.parse(stored) : {}), showTestnets: 'ON' };
    await chrome.storage.local.set({ STORAGE_KEY_SETTINGS: JSON.stringify(settings), STORAGE_SELECTED_NETWORK: 'rgb_testnet' });
  });

  // A hash-only navigation keeps the document, and with it the old network.
  await page.goto(`chrome-extension://${extensionId}/popup.html#/receive-rgb-token`);
  await page.reload();
  const invoice = page.getByTestId('ReceiveRgb.Invoice');
  await expect(invoice).toHaveText(/^rgb:/, { timeout: 120_000 });
  await expect(page.getByTestId('ReceiveRgb.Qr')).toBeVisible();
  const first = (await invoice.innerText()).trim();

  // An amount needs an asset to take the precision from; this wallet has none.
  await page.getByTestId('ReceiveRgb.Options').click();
  await page.getByTestId('ReceiveRgb.Amount').fill('1.5');
  await page.getByTestId('ReceiveRgb.Submit').click();
  await expect(page.getByTestId('ReceiveRgb.Error')).toHaveText('Choose the asset first to set an amount.');
  await expect(invoice).toHaveText(first);

  await page.goto(`chrome-extension://${extensionId}/popup.html#/send-rgb`);
  await page.getByTestId('SendRgb.Recipient').fill(first);
  await page.getByTestId('SendRgb.Continue').click();
  await expect(page.locator('body')).toContainText('This wallet holds no assets to send.', { timeout: 60_000 });
});
