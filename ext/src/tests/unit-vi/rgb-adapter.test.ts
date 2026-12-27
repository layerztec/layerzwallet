import { beforeEach, describe, expect, it, vi } from 'vitest';

import { rgbBackupPassword } from '@shared/modules/rgb-backup-password';
import type { IRgbWallet } from '@shared/types/rgb-adapter';

const sdk = vi.hoisted(() => ({
  configs: [] as any[],
  restoreBackup: vi.fn(async (_file: { password: string }, _config: { mnemonic: string; dataDir?: string }) => {}),
}));

vi.mock('@utexo/rgb-sdk-web', () => ({
  RgbLibWeb: class {
    static restoreBackup = sdk.restoreBackup;
    constructor(config: any) {
      sdk.configs.push(config);
    }
  },
}));

vi.mock('@utexo/rgb-sdk', () => ({
  UTEXOWallet: class {
    init = async () => {};
    restoreFromVss = async () => {};
    dispose = async () => {};
    exportBackup = async ({ password }: { password: string }) => new TextEncoder().encode(password);
  },
}));

vi.mock('@utexo/rgb-sdk-core', () => ({ isEngineError: () => false }));

// The public test phrase of BIP-39 and its BIP-85 child at index 827166 (see shared bip85.test.ts).
const WALLET_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const EXTENSION_PHRASE = 'sport victory rib license pool biology expire evil hawk valley physical winner';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('the RGB engine of the extension runs on its own phrase', () => {
  let adapter: typeof globalThis.rgbAdapter;
  let exportRgbBackup: typeof import('../../modules/rgb-adapter').exportRgbBackup;
  let importRgbBackup: typeof import('../../modules/rgb-adapter').importRgbBackup;

  beforeEach(async () => {
    sdk.configs.length = 0;
    sdk.restoreBackup.mockClear();
    ({ exportRgbBackup, importRgbBackup } = await import('../../modules/rgb-adapter'));
    adapter = globalThis.rgbAdapter;
  });

  it.each(['createWallet', 'restoreFromVss', 'replaceFromVss'] as const)('%s opens the engine with the child phrase, never the wallet phrase', async (method) => {
    await adapter[method]!({ mnemonic: WALLET_PHRASE, network: 'testnet' });

    expect(sdk.configs.map((c) => c.mnemonic)).toEqual([EXTENSION_PHRASE]);
  });

  it('a backup file is locked with a password made from the child phrase', async () => {
    const wallet = await adapter.createWallet({ mnemonic: WALLET_PHRASE, network: 'testnet' });

    const file = await exportRgbBackup(wallet, WALLET_PHRASE, 'testnet');

    expect(text(file)).toBe(rgbBackupPassword(EXTENSION_PHRASE, 'testnet'));
    // What the mobile app would use for the same wallet phrase: its files stay closed here.
    expect(text(file)).not.toBe(rgbBackupPassword(WALLET_PHRASE, 'testnet'));
  });

  it('a backup file is restored with that password, into the engine of the child phrase', async () => {
    const wallet = await adapter.createWallet({ mnemonic: WALLET_PHRASE, network: 'testnet' });

    await importRgbBackup(wallet as IRgbWallet, WALLET_PHRASE, 'testnet', new Uint8Array([1, 2, 3]));

    expect(sdk.restoreBackup).toHaveBeenCalledTimes(1);
    const [file, config] = sdk.restoreBackup.mock.calls[0];
    expect(file.password).toBe(rgbBackupPassword(EXTENSION_PHRASE, 'testnet'));
    expect(config.mnemonic).toBe(EXTENSION_PHRASE);
  });
});

describe('the RGB engine of the extension keeps its data', () => {
  beforeEach(async () => {
    sdk.configs.length = 0;
    sdk.restoreBackup.mockReset().mockResolvedValue(undefined);
    await import('../../modules/rgb-adapter');
  });

  // The engine stores a wallet under <dataDir>/<fingerprint of the keys>, and
  // the keys are the same on every network. In one place, the wallet of the
  // network opened second did not open: "is of a signet wallet".
  it('in a place of its own for each network', async () => {
    await globalThis.rgbAdapter.createWallet({ mnemonic: WALLET_PHRASE, network: 'testnet' });
    await globalThis.rgbAdapter.createWallet({ mnemonic: WALLET_PHRASE, network: 'mainnet' });

    const [testnet, mainnet] = sdk.configs.map((c) => c.dataDir);
    expect(testnet).toEqual(expect.stringMatching(/\S/));
    expect(mainnet).toEqual(expect.stringMatching(/\S/));
    expect(mainnet).not.toBe(testnet);
  });

  it('in the same place whichever way the wallet is opened, and for a backup file', async () => {
    const { importRgbBackup } = await import('../../modules/rgb-adapter');
    const wallet = await globalThis.rgbAdapter.createWallet({ mnemonic: WALLET_PHRASE, network: 'testnet' });
    await globalThis.rgbAdapter.restoreFromVss!({ mnemonic: WALLET_PHRASE, network: 'testnet' });
    await globalThis.rgbAdapter.replaceFromVss!({ mnemonic: WALLET_PHRASE, network: 'testnet' });
    await importRgbBackup(wallet as IRgbWallet, WALLET_PHRASE, 'testnet', new Uint8Array([1]));

    const places = [...sdk.configs.map((c) => c.dataDir), sdk.restoreBackup.mock.calls[0][1].dataDir];
    expect(new Set(places).size).toBe(1);
    expect(places).toHaveLength(4);
  });
});

describe('a backup file the engine refuses', () => {
  beforeEach(() => {
    sdk.configs.length = 0;
    sdk.restoreBackup.mockReset().mockResolvedValue(undefined);
  });

  // The engine restores into a scratch place first and writes nothing of the
  // wallet when it refuses a file. A second restore, of the state from before,
  // changed nothing either, except that every file restore makes the engine
  // forget which cloud copy the wallet is on: the wallet then stopped as if
  // it had been used in another browser.
  it('is not followed by a restore of the state from before', async () => {
    const { importRgbBackup } = await import('../../modules/rgb-adapter');
    const wallet = await globalThis.rgbAdapter.createWallet({ mnemonic: WALLET_PHRASE, network: 'testnet' });
    const refused = new Error('The backup file could not be read');
    sdk.restoreBackup.mockRejectedValueOnce(refused);

    await expect(importRgbBackup(wallet as IRgbWallet, WALLET_PHRASE, 'testnet', new Uint8Array([1, 2, 3]))).rejects.toBe(refused);

    expect(sdk.restoreBackup).toHaveBeenCalledTimes(1);
  });
});

describe('wipeAllRgbData', () => {
  type DeleteRequest = { onsuccess?: () => void; onerror?: () => void; onblocked?: () => void; error?: unknown };
  let requests: Record<string, DeleteRequest>;
  let wipeAllRgbData: typeof import('../../modules/rgb-adapter').wipeAllRgbData;

  beforeEach(async () => {
    requests = {};
    vi.stubGlobal('indexedDB', { deleteDatabase: (name: string) => (requests[name] = {}) });
    ({ wipeAllRgbData } = await import('../../modules/rgb-adapter'));
  });

  const settled = async (promise: Promise<void>) => {
    let state = 'pending';
    promise.then(
      () => (state = 'done'),
      () => (state = 'failed')
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    return state;
  };

  it('deletes both databases the engine keeps, and waits for both', async () => {
    const wiping = wipeAllRgbData();
    expect(Object.keys(requests).sort()).toEqual(['@utexo/rgb-sdk-web', 'rgb_lib_wallet']);

    requests['rgb_lib_wallet'].onsuccess!();
    expect(await settled(wiping)).toBe('pending');
    requests['@utexo/rgb-sdk-web'].onsuccess!();
    expect(await settled(wiping)).toBe('done');
  });

  // Held open by this page: the browser deletes it once the page lets go, and
  // the caller reloads the page next. Waiting for it here would never end.
  it('does not wait for a database this page still holds open', async () => {
    const wiping = wipeAllRgbData();
    requests['rgb_lib_wallet'].onblocked!();
    requests['@utexo/rgb-sdk-web'].onsuccess!();
    expect(await settled(wiping)).toBe('done');
  });

  it('fails when a database cannot be deleted', async () => {
    const wiping = wipeAllRgbData();
    requests['rgb_lib_wallet'].error = new Error('disk');
    requests['rgb_lib_wallet'].onerror!();
    requests['@utexo/rgb-sdk-web'].onsuccess!();
    await expect(wiping).rejects.toThrow('disk');
  });
});
