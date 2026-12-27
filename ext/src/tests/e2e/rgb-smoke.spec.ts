import { readFileSync } from 'fs';

import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

import { RGB_USDT_ASSETS } from '@shared/models/rgb-usdt';
import { NETWORK_RGB_TESTNET } from '@shared/types/networks';

import { expect, test } from './fixtures';
import { assertOnboardingWelcome, helperImportRgbBackupFile, helperImportWallet, helperOpenRgbTestnet, helperRgbUploadSettled } from './helpers';
import { RGB_E2E_CLOUD_SEED, RGB_E2E_SEED } from './rgb-e2e-seeds';

// Smoke for the RGB_L1 web engine (rgb-sdk-web / rgb-lib-wasm): the wallet
// must open and sync. Talks to UTEXO's public
// signet, so it only proves the engine boots inside the extension.
test('rgb testnet wallet opens and syncs on the L1 web engine', async ({ page, extensionId }) => {
  const errors: string[] = [];
  let crashed = false;
  page.on('crash', () => (crashed = true));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  await helperImportWallet(page, extensionId, RGB_E2E_SEED);
  await helperOpenRgbTestnet(page, extensionId);

  // A number in front of the ticker appears only once the engine has opened
  // and synced; until then the row shows a dash. The label alone proved
  // nothing: the popup rendered it and then crashed mid-sync.
  await expect.poll(() => (crashed ? 'renderer crashed' : page.locator('body').innerText()), { timeout: 90_000 }).toMatch(/renderer crashed|\d tBTC/);
  expect(crashed).toBe(false);
  expect(errors.filter((e) => /rgb|wasm|RgbLib/i.test(e))).toEqual([]);
});

// A wallet learns an asset when it first receives it. USDT is known from the
// start: the wallet imports the pinned contract file, and the engine derives
// the asset id from it. A new seed each run, so the import itself runs (a
// wallet restored from its cloud copy already knows the asset). The popup
// hides rows with nothing in them, so read the list the wallet stored.
test('a new rgb wallet knows USDT from the pinned contract file', async ({ page, extensionId }) => {
  await helperImportWallet(page, extensionId, generateMnemonic(wordlist));
  await helperOpenRgbTestnet(page, extensionId);

  const usdt = RGB_USDT_ASSETS[NETWORK_RGB_TESTNET]!;
  const storedTokens = () =>
    page.evaluate(async () => {
      const key = 'STORAGE_KEY_CACHED_TOKEN_LIST_V2rgb_testnet0';
      const raw = (await chrome.storage.local.get(key))[key];
      return raw ? (JSON.parse(raw) as { id: string; symbol: string; decimals: number; balance: string }[]) : [];
    });
  await expect.poll(storedTokens, { timeout: 90_000 }).toEqual([expect.objectContaining({ id: usdt.assetId, symbol: 'USDT', decimals: 6, balance: '0' })]);
});

// The backup file is the only RGB recovery path while there is no cloud
// backup: export it, feed it back, and the wallet must still open. A file that
// is not a backup must be refused without losing the current state.
test('rgb backup file exports and imports back', async ({ page, extensionId }) => {
  test.setTimeout(600_000);
  await helperImportWallet(page, extensionId, RGB_E2E_SEED);
  await helperOpenRgbTestnet(page, extensionId);
  await page.goto(`chrome-extension://${extensionId}/popup.html#/settings`);

  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 90_000 }), page.getByTestId('export-rgb-backup').click()]);
  const backupPath = await download.path();
  expect(download.suggestedFilename()).toBe('layerz-rgb-testnet.rgbbackup');

  // The answer is read back whole, so that a refusal for another reason shows its words in the failure.
  const junk = { name: 'junk.rgbbackup', mimeType: 'application/octet-stream', buffer: Buffer.from('not a backup') };
  expect(await helperImportRgbBackupFile(page, junk)).toBe('RGB backup import failed, previous state kept: This file is not an RGB backup, or it is damaged.');

  // A refused file changed nothing, so the wallet goes on: a new request is
  // made and uploaded. (The old state used to be "put back" after a refusal.
  // That second restore made the engine forget which cloud copy it was on,
  // and the wallet stopped as if it had been used in another browser.)
  await page.goto(`chrome-extension://${extensionId}/popup.html#/receive-rgb-token`);
  await page.reload();
  const invoice = page.getByTestId('ReceiveRgb.Invoice');
  await expect(invoice).toHaveText(/^rgb:/, { timeout: 120_000 });
  await page.getByTestId('ReceiveRgb.Options').click();
  await page.getByTestId('ReceiveRgb.Amount').fill('0.5');
  await page.getByTestId('ReceiveRgb.Submit').click();
  await expect(invoice).toContainText(RGB_USDT_ASSETS[NETWORK_RGB_TESTNET]!.assetId.replace(/^rgb:/, ''), { timeout: 120_000 });
  await expect(page.getByTestId('ReceiveRgb.Error')).toBeHidden();
  await helperRgbUploadSettled(page);
  await expect(page.getByTestId('RgbBackupBanner')).toBeHidden();

  await page.goto(`chrome-extension://${extensionId}/popup.html#/settings`);
  expect(await helperImportRgbBackupFile(page, backupPath)).toBe('RGB backup restored.');

  // The wallet opens on the imported state: a number in front of the ticker,
  // not the label alone, which a wallet that failed to open shows too.
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.locator('body')).toContainText(/\d tBTC/, { timeout: 90_000 });
  await expect(page.getByTestId('RgbWalletClosed')).toBeHidden();
});

// Regression guard for an out-of-memory crash of the renderer. With the
// engine's 19 MB wasm inlined into the bundle as a `data:` URL (webpack
// `asset/inline`), every sync under an attached DevTools client (Playwright
// here) kept dozens of copies of that URL: about 15 GB after five or six
// syncs, then Chromium killed the tab with no JS error. The wasm is emitted
// as a file now (see webpack.config.js) and memory stays flat.
test('rgb wallet survives being reopened', async ({ page, extensionId }) => {
  test.setTimeout(240_000);
  await helperImportWallet(page, extensionId, RGB_E2E_SEED);
  await helperOpenRgbTestnet(page, extensionId);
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
// state, restore. The seed is used for nothing else.
test('rgb cloud backup restores into an empty browser', async ({ page, extensionId }) => {
  test.setTimeout(180_000);
  await helperImportWallet(page, extensionId, RGB_E2E_SEED);
  await helperOpenRgbTestnet(page, extensionId);
  const result = await page.evaluate(async (mnemonic) => {
    const params = { mnemonic, network: 'testnet' as const };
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
  }, RGB_E2E_CLOUD_SEED);
  expect(result.wiped).toBe(true);
  expect(result.info.backupExists).toBe(true);
});

// Receive opens on a ready payment request (no form to fill in first), and
// Send accepts a request that leaves the amount to the sender instead of
// refusing it. This wallet knows USDT and holds none of it, so the send stops
// at the asset check: it got past decoding the amount-less request, and an
// asset at balance zero is not offered as something to send.
test('rgb receive opens on a ready request; send takes an amount-less one', async ({ page, extensionId }) => {
  test.setTimeout(180_000);
  await helperImportWallet(page, extensionId, RGB_E2E_SEED);
  await helperOpenRgbTestnet(page, extensionId);

  // A hash-only navigation keeps the document, and with it the old network.
  await page.goto(`chrome-extension://${extensionId}/popup.html#/receive-rgb-token`);
  await page.reload();
  const invoice = page.getByTestId('ReceiveRgb.Invoice');
  await expect(invoice).toHaveText(/^rgb:/, { timeout: 120_000 });
  await expect(page.getByTestId('ReceiveRgb.Qr')).toBeVisible();
  // The code of a request is larger than the code of an address: it must lie
  // inside its box, not over the heading above it.
  const qr = (await page.getByTestId('ReceiveRgb.Qr').boundingBox())!;
  const qrBox = (await page.getByTestId('ReceiveRgb.QrBox').boundingBox())!;
  expect(qr.y).toBeGreaterThanOrEqual(qrBox.y - 1);
  expect(qr.y + qr.height).toBeLessThanOrEqual(qrBox.y + qrBox.height + 1);
  expect(qr.x).toBeGreaterThanOrEqual(qrBox.x - 1);
  const first = (await invoice.innerText()).trim();

  // A second visit shows that same request, not a new one: the wallet keeps
  // the text of its own request, and the engine lists the request by it.
  await page.reload();
  await expect(invoice).toHaveText(/^rgb:/, { timeout: 120_000 });
  expect((await invoice.innerText()).trim()).toBe(first);

  // An amount needs an asset to take the precision from. None is chosen, and
  // the wallet knows exactly one, USDT: the new request asks for that.
  await page.getByTestId('ReceiveRgb.Options').click();
  // With the form open the screen is taller than the popup. What is below
  // the fold still lies on the popup's background: its text is white, and the
  // page under the popup is too.
  const submit = page.getByTestId('ReceiveRgb.Submit');
  await submit.scrollIntoViewIfNeeded();
  const popup = (await page.locator('.App').boundingBox())!;
  const submitBox = (await submit.boundingBox())!;
  expect(submitBox.y + submitBox.height).toBeLessThanOrEqual(popup.y + popup.height + 1);
  await page.getByTestId('ReceiveRgb.Amount').fill('1.5');
  await page.getByTestId('ReceiveRgb.Submit').click();
  await expect(invoice).toContainText(RGB_USDT_ASSETS[NETWORK_RGB_TESTNET]!.assetId.replace(/^rgb:/, ''), { timeout: 120_000 });
  await expect(page.getByTestId('ReceiveRgb.Error')).toBeHidden();

  await page.goto(`chrome-extension://${extensionId}/popup.html#/send-rgb`);
  // An amount typed for a bitcoin address is bitcoin. It is gone once the
  // recipient becomes a request, where an amount means the asset.
  await page.getByTestId('SendRgb.Recipient').fill('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx');
  await page.getByTestId('SendRgb.Amount').fill('0.5');
  await page.getByTestId('SendRgb.Recipient').fill(first);
  await page.getByTestId('SendRgb.Recipient').fill('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx');
  await expect(page.getByTestId('SendRgb.Amount')).toHaveValue('');

  await page.getByTestId('SendRgb.Recipient').fill(first);
  await page.getByTestId('SendRgb.Continue').click();
  await expect(page.locator('body')).toContainText('This wallet holds no assets to send.', { timeout: 60_000 });
});

// "Clear storage" must leave nothing of the wallet: not in the extension's
// storage, not in the engine's databases, not in the memory of this page. A
// seed imported next gets an RGB wallet of its own.
test('clear storage removes the rgb wallet, and the next seed gets its own', async ({ page, extensionId }) => {
  test.setTimeout(600_000);
  // What the engine keeps, as [database, store, key].
  const engineRecords = () =>
    page.evaluate(async () => {
      const req = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => Object.assign(r, { onsuccess: () => resolve(r.result), onerror: () => reject(r.error) }));
      const found: string[] = [];
      for (const { name } of await indexedDB.databases()) {
        if (!name) continue;
        const db = await req(indexedDB.open(name));
        for (const store of Array.from(db.objectStoreNames)) for (const key of await req(db.transaction(store).objectStore(store).getAllKeys())) found.push(JSON.stringify([name, store, key]));
        db.close();
      }
      return found;
    });

  await helperImportWallet(page, extensionId, generateMnemonic(wordlist));
  await helperOpenRgbTestnet(page, extensionId);
  const first = await engineRecords();
  expect(first.length).toBeGreaterThan(0);

  await page.goto(`chrome-extension://${extensionId}/popup.html#/settings`);
  // The first seed's backup file, for the second seed further down.
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 90_000 }), page.getByTestId('export-rgb-backup').click()]);
  const firstSeedBackup = readFileSync(await download.path());
  await page.evaluate(() => ((window as any).documentBeforeClear = true));
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByTestId('clear-storage').click();

  await assertOnboardingWelcome(page);
  // A new document, so no wallet object of the old seed is alive in it.
  expect(await page.evaluate(() => (window as any).documentBeforeClear)).toBeUndefined();
  expect(await page.evaluate(async () => Object.keys(await chrome.storage.local.get(null)))).toEqual([]);
  expect(await engineRecords()).toEqual([]);

  await helperImportWallet(page, extensionId, generateMnemonic(wordlist));
  await helperOpenRgbTestnet(page, extensionId);
  const second = await engineRecords();
  expect(second.length).toBeGreaterThan(0);
  expect(second.filter((record) => first.includes(record))).toEqual([]);

  // The first seed's file is not a backup of this wallet: refused in words, and the wallet goes on.
  await page.goto(`chrome-extension://${extensionId}/popup.html#/settings`);
  const otherSeed = { name: 'other-seed.rgbbackup', mimeType: 'application/octet-stream', buffer: firstSeedBackup };
  expect(await helperImportRgbBackupFile(page, otherSeed)).toBe('RGB backup import failed, previous state kept: This backup file was made with another recovery phrase or for another RGB network.');
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.locator('body')).toContainText(/\d tBTC/, { timeout: 90_000 });
  await expect(page.getByTestId('RgbWalletClosed')).toBeHidden();
});
