import { createHash } from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// expo-file-system as a set of directory uris held in memory.
// `dieDeleting`: the next delete of a directory that holds something removes a part of it and stops, as when the app is closed under it.
// `undeletable`: directories whose name ends so are not deleted, the delete throws.
const disk = vi.hoisted(() => ({ dirs: new Set<string>(), engineConfigs: [] as any[], dieDeleting: false, undeletable: '' }));

// The engine: every wallet opened, and what its calls answer.
const sdk = vi.hoisted(() => ({
  opened: [] as { closed: boolean }[],
  init: vi.fn(async () => {}),
  restoreFromVss: vi.fn(async (_options?: { overwrite?: boolean }) => {}),
  restoreBackupFromFile: vi.fn(async (_params: { dataDir: string }) => {}),
}));

vi.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    constructor(...parts: (string | Directory)[]) {
      this.uri = parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/');
    }
    get exists() {
      return disk.dirs.has(this.uri);
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf('/') + 1);
    }
    create() {
      const parts = this.uri.split('/');
      for (let i = 4; i <= parts.length; i++) disk.dirs.add(parts.slice(0, i).join('/'));
    }
    delete() {
      if (!this.exists) throw new Error(`no such directory: ${this.uri}`);
      if (disk.undeletable && this.uri.endsWith(disk.undeletable)) throw new Error('cannot delete');
      const inside = Array.from(disk.dirs).filter((d) => d.startsWith(this.uri + '/'));
      if (disk.dieDeleting && inside.length > 1) {
        disk.dieDeleting = false;
        disk.dirs.delete(inside[inside.length - 1]);
        throw new Error('the app was closed');
      }
      for (const d of Array.from(disk.dirs)) if (d === this.uri || d.startsWith(this.uri + '/')) disk.dirs.delete(d);
    }
    list() {
      return Array.from(disk.dirs)
        .filter((d) => d.startsWith(this.uri + '/') && !d.slice(this.uri.length + 1).includes('/'))
        .map((d) => new Directory(d));
    }
    async copy(into: Directory) {
      for (const d of Array.from(disk.dirs)) if (d === this.uri || d.startsWith(this.uri + '/')) disk.dirs.add(`${into.uri}/${this.name}${d.slice(this.uri.length)}`);
    }
    get parentDirectory() {
      return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/')));
    }
    // As the real one: a directory that exists is moved INTO, one that does not is the new name.
    async move(to: Directory) {
      if (!this.exists) throw new Error(`no such directory: ${this.uri}`);
      const target = to.exists ? `${to.uri}/${this.name}` : to.uri;
      for (const d of Array.from(disk.dirs)) {
        if (d !== this.uri && !d.startsWith(this.uri + '/')) continue;
        disk.dirs.delete(d);
        disk.dirs.add(target + d.slice(this.uri.length));
      }
      this.uri = target;
    }
  }
  class File {}
  return { Directory, File, Paths: { document: new Directory('file:///documents'), cache: new Directory('file:///cache') } };
});

vi.mock('@utexo/rgb-sdk-rn', () => ({
  restoreBackupFromFile: sdk.restoreBackupFromFile,
  RgbLibRn: class {
    constructor(config: any) {
      disk.engineConfigs.push(config);
    }
  },
}));
vi.mock('@utexo/rgb-sdk', () => ({
  UTEXOWallet: class {
    state = { closed: false };
    constructor() {
      sdk.opened.push(this.state);
    }
    init = () => sdk.init();
    restoreFromVss = (options?: { overwrite?: boolean }) => sdk.restoreFromVss(options);
    dispose = async () => {
      this.state.closed = true;
    };
  },
}));
vi.mock('@utexo/rgb-sdk-core', () => ({ isEngineError: (e: any) => typeof e?.code === 'string', accountXpubsFromMnemonic: async () => ({ account_xpub_colored: 'xpub-colored' }) }));

import { importRgbBackupFile, restoreAllRgbData, snapshotAllRgbData, wipeAllRgbData } from '../../modules/rgb-adapter';

const DOCS = 'file:///documents';
const WALLET = `${DOCS}/rgb/l1/signet/0011223344556677`;
const mkdir = (...uris: string[]) => uris.forEach((uri) => uri.split('/').forEach((_, i, parts) => i >= 3 && disk.dirs.add(parts.slice(0, i + 1).join('/'))));
const under = (uri: string) => Array.from(disk.dirs).filter((d) => d === uri || d.startsWith(uri + '/'));

describe('RGB data of the mobile app on disk', () => {
  beforeEach(() => {
    disk.dirs.clear();
    disk.engineConfigs.length = 0;
  });

  it('a wipe leaves nothing of the old wallet: its state, the states a cloud restore set aside, the snapshot', async () => {
    mkdir(`${WALLET}/db`, `${WALLET}.vss-replaced-1766000000`, `${DOCS}/rgb-snapshot/l1/signet/0011223344556677`, `${DOCS}/other`);

    await wipeAllRgbData();

    expect(under(`${DOCS}/rgb`)).toEqual([]);
    expect(under(`${DOCS}/rgb-snapshot`)).toEqual([]);
    expect(disk.dirs.has(`${DOCS}/other`)).toBe(true);
  });

  it('a wipe of an install that never had RGB does nothing', async () => {
    mkdir(`${DOCS}/other`);

    await expect(wipeAllRgbData()).resolves.toBeUndefined();

    expect(Array.from(disk.dirs)).toEqual([DOCS, `${DOCS}/other`]);
  });

  it('the dev restore puts the snapshot back and keeps it for the next time', async () => {
    mkdir(`${WALLET}/db`);
    await snapshotAllRgbData();
    mkdir(`${WALLET}/later`);

    expect(await restoreAllRgbData()).toEqual({ restored: true });

    expect(disk.dirs.has(`${WALLET}/db`)).toBe(true);
    expect(disk.dirs.has(`${WALLET}/later`)).toBe(false);
    expect(disk.dirs.has(`${DOCS}/rgb-snapshot/l1/signet/0011223344556677/db`)).toBe(true);
  });
});

describe('the RGB engine of the mobile app', () => {
  beforeEach(() => {
    disk.dirs.clear();
    disk.engineConfigs.length = 0;
  });

  // Fixed in a wallet when it is created. The extension passes the same value.
  it('is told not to reuse bitcoin addresses instead of relying on the default', async () => {
    await globalThis.rgbAdapter.createWallet({ mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', network: 'testnet' });

    expect(disk.engineConfigs).toHaveLength(1);
    expect(disk.engineConfigs[0].reuseAddresses).toBe(false);
  });
});

// The adapter keeps one open engine per wallet for the life of the app, so
// every test here has a wallet of its own.
let walletNumber = 0;
const newWallet = () => {
  const mnemonic = `test wallet number ${++walletNumber}`;
  // Where the adapter keeps this wallet: named by the first 8 bytes of sha256(phrase).
  const dir = `${DOCS}/rgb/l1/signet/${createHash('sha256').update(mnemonic).digest('hex').slice(0, 16)}`;
  return { params: { mnemonic, network: 'testnet' as const }, mnemonic, dir, aside: `${dir}.pre-import` };
};
const resetEngine = () => {
  disk.dirs.clear();
  disk.dieDeleting = false;
  disk.undeletable = '';
  disk.engineConfigs.length = 0;
  sdk.opened.length = 0;
  sdk.init.mockReset().mockResolvedValue(undefined);
  sdk.restoreFromVss.mockReset().mockResolvedValue(undefined);
  sdk.restoreBackupFromFile.mockReset().mockResolvedValue(undefined);
};

describe('the open engine of a wallet', () => {
  beforeEach(resetEngine);

  it('is shared by everything that opens the wallet', async () => {
    const { params } = newWallet();

    const first = await globalThis.rgbAdapter.createWallet(params);
    const second = await globalThis.rgbAdapter.restoreFromVss!(params);

    expect(second).toBe(first);
    expect(sdk.opened).toHaveLength(1);
  });

  // The shared wallet opens an engine to ask whether a cloud backup exists,
  // and closes it when the answer does not come. Its next try got the closed
  // engine back, took the wallet for an existing one and marked it as backed
  // up: the start after that said "backup lost".
  it('is not handed out again once it was closed', async () => {
    const { params } = newWallet();
    const first = await globalThis.rgbAdapter.restoreFromVss!(params);

    await first.dispose();
    const second = await globalThis.rgbAdapter.restoreFromVss!(params);

    expect(second).not.toBe(first);
    expect(sdk.opened).toEqual([{ closed: true }, { closed: false }]);
  });

  it('is not taken away by a second close of the engine before it', async () => {
    const { params } = newWallet();
    const first = await globalThis.rgbAdapter.createWallet(params);
    await first.dispose();
    const second = await globalThis.rgbAdapter.createWallet(params);

    await first.dispose();

    expect(await globalThis.rgbAdapter.createWallet(params)).toBe(second);
    expect(sdk.opened).toHaveLength(2);
  });
});

describe('opening a wallet from its cloud backup', () => {
  beforeEach(resetEngine);

  it('says so when there is no backup, and closes the engine: the next open gets a new one', async () => {
    const { params } = newWallet();
    sdk.restoreFromVss.mockRejectedValueOnce(Object.assign(new Error('no backup'), { code: 'VSS_BACKUP_NOT_FOUND' }));

    await expect(globalThis.rgbAdapter.restoreFromVss!(params)).rejects.toMatchObject({ code: 'VssBackupNotFound' });

    expect(sdk.opened).toEqual([{ closed: true }]);
    await globalThis.rgbAdapter.createWallet(params);
    expect(sdk.opened).toEqual([{ closed: true }, { closed: false }]);
  });

  it('returns the wallet as it is when the engine refuses because the wallet has state here', async () => {
    const { params } = newWallet();
    sdk.restoreFromVss.mockRejectedValueOnce(Object.assign(new Error('has state'), { code: 'WALLET_INVALID_STATE' }));

    const wallet = await globalThis.rgbAdapter.restoreFromVss!(params);

    expect(wallet.restoredFromCloud).toBeFalsy();
    expect(sdk.opened).toEqual([{ closed: false }]);
  });

  it('is marked as restored when the cloud copy was taken', async () => {
    const { params } = newWallet();

    expect((await globalThis.rgbAdapter.restoreFromVss!(params)).restoredFromCloud).toBe(true);
  });

  it('passes on any other failure as it is, with the engine closed', async () => {
    const { params } = newWallet();
    const failure = Object.assign(new Error('server unreachable'), { code: 'NETWORK_ERROR' });
    sdk.restoreFromVss.mockRejectedValueOnce(failure);

    await expect(globalThis.rgbAdapter.restoreFromVss!(params)).rejects.toBe(failure);

    expect(sdk.opened).toEqual([{ closed: true }]);
  });
});

describe('importing a backup file', () => {
  beforeEach(resetEngine);

  // What the engine does with a file: writes the wallet state into the directory it is given.
  const restoresInto =
    (marker: string) =>
    async ({ dataDir }: { dataDir: string }) =>
      mkdir(`file://${dataDir}/${marker}`);

  it('replaces the state of the wallet, and keeps nothing of the old one', async () => {
    const { mnemonic, dir, aside } = newWallet();
    mkdir(`${dir}/old`);
    sdk.restoreBackupFromFile.mockImplementationOnce(restoresInto('imported'));

    await importRgbBackupFile(mnemonic, 'testnet', 'file:///cache/backup.rgbbackup');

    expect(under(dir)).toEqual([dir, `${dir}/imported`]);
    expect(under(aside)).toEqual([]);
    expect(sdk.restoreBackupFromFile.mock.calls[0][0]).toMatchObject({ filePath: '/cache/backup.rgbbackup', dataDir: dir.replace('file://', '') });
  });

  it('closes the engine that was open on the old state', async () => {
    const { mnemonic, params } = newWallet();
    await globalThis.rgbAdapter.createWallet(params);

    await importRgbBackupFile(mnemonic, 'testnet', 'file:///cache/backup.rgbbackup');

    expect(sdk.opened).toEqual([{ closed: true }, { closed: false }]);
  });

  it('keeps the old state when the file does not restore', async () => {
    const { mnemonic, dir, aside } = newWallet();
    mkdir(`${dir}/old`);
    sdk.restoreBackupFromFile.mockImplementationOnce(async (p) => {
      await restoresInto('half')(p);
      throw new Error('wrong password');
    });

    await expect(importRgbBackupFile(mnemonic, 'testnet', 'file:///cache/backup.rgbbackup')).rejects.toThrow('wrong password');

    expect(under(dir)).toEqual([dir, `${dir}/old`]);
    expect(under(aside)).toEqual([]);
  });

  it('keeps the old state when the restored one does not open, and leaves no engine open on it', async () => {
    const { mnemonic, params, dir, aside } = newWallet();
    mkdir(`${dir}/old`);
    sdk.restoreBackupFromFile.mockImplementationOnce(restoresInto('imported'));
    sdk.init.mockRejectedValueOnce(new Error('does not open'));

    await expect(importRgbBackupFile(mnemonic, 'testnet', 'file:///cache/backup.rgbbackup')).rejects.toThrow('does not open');

    expect(under(dir)).toEqual([dir, `${dir}/old`]);
    expect(under(aside)).toEqual([]);
    // The next open is a new engine, on the old state.
    await globalThis.rgbAdapter.createWallet(params);
    expect(disk.dirs.has(`${dir}/old`)).toBe(true);
  });

  it('closes an engine that something else opened on the half-made state before the old one is put back', async () => {
    const { mnemonic, params, dir } = newWallet();
    mkdir(`${dir}/old`);
    sdk.restoreBackupFromFile.mockImplementationOnce(async () => {
      await globalThis.rgbAdapter.createWallet(params);
      throw new Error('wrong password');
    });

    await expect(importRgbBackupFile(mnemonic, 'testnet', 'file:///cache/backup.rgbbackup')).rejects.toThrow('wrong password');

    expect(sdk.opened).toEqual([{ closed: true }]);
    await globalThis.rgbAdapter.createWallet(params);
    expect(sdk.opened).toEqual([{ closed: true }, { closed: false }]);
    expect(under(dir)).toEqual([dir, `${dir}/old`]);
  });

  // The old state is set aside while the file is restored. The app can be
  // closed at that point: the state set aside is then the wallet, and what is
  // in its place is half an import.
  describe('that the app did not live to finish', () => {
    it('is undone by the next open of the wallet: the engine opens on the old state', async () => {
      const { params, dir, aside } = newWallet();
      mkdir(`${aside}/old`, `${dir}/half`);

      await globalThis.rgbAdapter.createWallet(params);

      expect(under(dir)).toEqual([dir, `${dir}/old`]);
      expect(under(aside)).toEqual([]);
      expect(disk.engineConfigs[0].storageDirPath).toBe(dir.replace('file://', ''));
    });

    it('is undone when nothing was restored yet at all', async () => {
      const { params, dir, aside } = newWallet();
      mkdir(`${aside}/old`);

      await globalThis.rgbAdapter.createWallet(params);

      expect(under(dir)).toEqual([dir, `${dir}/old`]);
      expect(under(aside)).toEqual([]);
    });

    it('is undone also after an import that failed earlier in the same run of the app', async () => {
      const { mnemonic, params, dir, aside } = newWallet();
      sdk.restoreBackupFromFile.mockRejectedValueOnce(new Error('wrong file'));
      await expect(importRgbBackupFile(mnemonic, 'testnet', 'file:///cache/backup.rgbbackup')).rejects.toThrow('wrong file');
      disk.dirs.clear();
      mkdir(`${aside}/old`, `${dir}/half`);

      await globalThis.rgbAdapter.createWallet(params);

      expect(under(dir)).toEqual([dir, `${dir}/old`]);
    });

    // The import was good and the old state was being deleted. What was
    // left of it sat under the name of a state to put back: the next open
    // deleted the imported wallet and put that remainder in its place.
    it('keeps the imported state when it was the removal of the old one that did not finish', async () => {
      const { mnemonic, params, dir, aside } = newWallet();
      mkdir(`${dir}/old/a`, `${dir}/old/b`);
      sdk.restoreBackupFromFile.mockImplementationOnce(async ({ dataDir }: { dataDir: string }) => mkdir(`file://${dataDir}/imported`));
      disk.dieDeleting = true;
      // The delete stops half-way. A real app is gone at that point; here the import returns.
      await importRgbBackupFile(mnemonic, 'testnet', 'file:///cache/backup.rgbbackup');
      expect(under(`${dir}.import-done`)).not.toEqual([]);
      // The next run of the app has no engine open.
      await (await globalThis.rgbAdapter.createWallet(params)).dispose();

      await globalThis.rgbAdapter.createWallet(params);

      expect(under(dir)).toEqual([dir, `${dir}/imported`]);
      expect(under(aside)).toEqual([]);
      expect(under(`${dir}.import-done`)).toEqual([]);
    });

    // A delete that throws while the app lives on. The import is done all the
    // same: failing it made the screen say that the old state was kept, and a
    // leftover that stays undeletable closed the wallet at every open.
    it('an old state that cannot be deleted fails neither the import nor the opens after it', async () => {
      const { mnemonic, params, dir, aside } = newWallet();
      mkdir(`${dir}/old`);
      sdk.restoreBackupFromFile.mockImplementationOnce(async ({ dataDir }: { dataDir: string }) => mkdir(`file://${dataDir}/imported`));
      disk.undeletable = '.import-done';

      await importRgbBackupFile(mnemonic, 'testnet', 'file:///cache/backup.rgbbackup');
      await (await globalThis.rgbAdapter.createWallet(params)).dispose();
      await (await globalThis.rgbAdapter.createWallet(params)).dispose();

      expect(under(dir)).toEqual([dir, `${dir}/imported`]);
      expect(under(aside)).toEqual([]);
      expect(under(`${dir}.import-done`)).not.toEqual([]);

      // Tried again at every open.
      disk.undeletable = '';
      await globalThis.rgbAdapter.createWallet(params);
      expect(under(`${dir}.import-done`)).toEqual([]);
    });

    it('nor does one that an import before it left behind', async () => {
      const { mnemonic, dir, aside } = newWallet();
      mkdir(`${dir}/old`, `${dir}.import-done/older`);
      sdk.restoreBackupFromFile.mockImplementationOnce(async ({ dataDir }: { dataDir: string }) => mkdir(`file://${dataDir}/imported`));
      disk.undeletable = '.import-done';

      await importRgbBackupFile(mnemonic, 'testnet', 'file:///cache/backup.rgbbackup');

      expect(under(dir)).toEqual([dir, `${dir}/imported`]);
      expect(under(aside)).toEqual([]);
    });

    it('does not cost the old state when the next thing is another import that fails', async () => {
      const { mnemonic, dir, aside } = newWallet();
      mkdir(`${aside}/old`, `${dir}/half`);
      sdk.restoreBackupFromFile.mockRejectedValueOnce(new Error('wrong file'));

      await expect(importRgbBackupFile(mnemonic, 'testnet', 'file:///cache/backup.rgbbackup')).rejects.toThrow('wrong file');

      expect(under(dir)).toEqual([dir, `${dir}/old`]);
      expect(under(aside)).toEqual([]);
    });
  });
});
