import { RGB_TESTNET_VSS_URL } from '@shared/modules/rgb-engine';

import { expect, test } from './fixtures';
import { helperImportWallet, helperOpenRgbTestnet, helperSelectRgbTestnet } from './helpers';
import { RGB_E2E_TWO_INSTALLS_SEED } from './rgb-e2e-seeds';

// One seed in two installs. The seed gives both the same keys, but the RGB
// state lives in each install and cannot be merged, so the one that fell
// behind must stop and take the cloud copy. Runs against the real web engine
// and UTEXO's VSS server.
//
// The second install is this same browser with the engine's IndexedDB records
// set aside: it restores from the cloud, uploads, and the first install's
// records are put back.
test('an rgb wallet changed by another install stops here and restores from the cloud', async ({ page, extensionId, context }) => {
  test.setTimeout(300_000);
  await helperImportWallet(page, extensionId, RGB_E2E_TWO_INSTALLS_SEED);
  // The seed is new: the test wallet gets its cloud copy here.
  await helperOpenRgbTestnet(page, extensionId);
  // A new document on another network: the wallets opened so far are closed with the old one.
  await page.evaluate(() => chrome.storage.local.set({ STORAGE_SELECTED_NETWORK: 'bitcoin' }));
  await page.goto(`chrome-extension://${extensionId}/popup.html`);

  const moved = await page.evaluate(async (mnemonic) => {
    const params = { mnemonic, network: 'testnet' as const };
    const req = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => Object.assign(r, { onsuccess: () => resolve(r.result), onerror: () => reject(r.error) }));
    type Saved = { db: string; store: string; key: IDBValidKey; value: unknown };
    const eachStore = async (fn: (db: string, store: IDBObjectStore) => Promise<void>) => {
      for (const { name } of await indexedDB.databases()) {
        if (!name) continue;
        const db = await req(indexedDB.open(name));
        for (const storeName of Array.from(db.objectStoreNames)) await fn(name, db.transaction(storeName, 'readwrite').objectStore(storeName));
        db.close();
      }
    };
    const takeAll = async (): Promise<Saved[]> => {
      const saved: Saved[] = [];
      await eachStore(async (db, store) => {
        const keys = await req(store.getAllKeys());
        const values = await req(store.getAll());
        keys.forEach((key, i) => saved.push({ db, store: store.name, key, value: values[i] }));
        await req(store.clear());
      });
      return saved;
    };
    const putAll = async (saved: Saved[]) => {
      await eachStore(async (db, store) => {
        await req(store.clear());
        for (const item of saved) {
          if (item.db !== db || item.store !== store.name) continue;
          await req(store.keyPath === null ? store.put(item.value, item.key) : store.put(item.value));
        }
      });
    };

    // The first install, with its upload done: the import may have left one
    // in flight, and an upload whose answer was lost reads as a conflict.
    let first = await globalThis.rgbAdapter.restoreFromVss(params);
    try {
      await first.vssBackup();
    } catch {
      await first.dispose();
      first = await globalThis.rgbAdapter.replaceFromVss(params);
      await first.vssBackup();
    }
    // The engines take the cloud copy over a wallet that holds nothing, on
    // every open; an open payment request is something. Unfunded, so witness.
    await first.witnessReceive({ minConfirmations: 1 });
    await first.vssBackup();
    const own = await first.vssBackupInfo();
    await first.dispose();
    const firstInstall = await takeAll();

    const second = await globalThis.rgbAdapter.restoreFromVss(params);
    const restoredFromCloud = second.restoredFromCloud === true;
    await second.vssBackup();
    await second.dispose();

    await takeAll();
    await putAll(firstInstall);
    return { own: { server: own.serverVersion, known: own.knownVersion }, records: firstInstall.length, restoredFromCloud };
  }, RGB_E2E_TWO_INSTALLS_SEED);
  expect(moved.records).toBeGreaterThan(0);
  expect(moved.restoredFromCloud).toBe(true);
  expect(moved.own.known).toBe(moved.own.server);

  await helperSelectRgbTestnet(page);

  // The first install opens on its own records and finds the cloud copy moved.
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  const banner = page.getByTestId('RgbBackupBanner');
  await expect(banner).toContainText('RGB is paused in this browser', { timeout: 120_000 });

  // Nothing that changes state runs meanwhile.
  await page.goto(`chrome-extension://${extensionId}/popup.html#/receive-rgb-token`);
  await page.reload();
  await expect(page.getByTestId('ReceiveRgb.Error')).toContainText('RGB is paused', { timeout: 120_000 });

  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.reload();
  await expect(banner).toContainText('RGB is paused in this browser', { timeout: 120_000 });

  // With the backup server away the restore fails in words, and the wallet stays paused.
  const backupServer = `${new URL(RGB_TESTNET_VSS_URL).origin}/**`;
  await context.route(backupServer, (route) => route.abort());
  page.once('dialog', (dialog) => dialog.accept());
  await banner.click();
  await expect(banner).toContainText('Restore failed: The RGB backup server cannot be reached right now. Check the connection and try again.', { timeout: 60_000 });
  await expect(page.locator('body')).not.toContainText(/Backup store error|Failed to fetch/);
  await expect(banner).toContainText('RGB is paused in this browser');
  await context.unroute(backupServer);

  page.once('dialog', (dialog) => dialog.accept());
  await banner.click();
  // Gone once the cloud copy is taken and this install's own upload is through.
  await expect(banner).toBeHidden({ timeout: 120_000 });

  await page.goto(`chrome-extension://${extensionId}/popup.html#/receive-rgb-token`);
  await page.reload();
  await expect(page.getByTestId('ReceiveRgb.Invoice')).toHaveText(/^rgb:/, { timeout: 120_000 });

  // And it stays that way: the next open finds the cloud copy its own.
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.reload();
  await expect.poll(() => page.locator('body').innerText(), { timeout: 90_000 }).toMatch(/\d tBTC/);
  await expect(banner).toBeHidden();
});
