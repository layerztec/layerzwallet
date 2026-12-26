import * as bitcoin from 'bitcoinjs-lib';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  RGB_SENT_BUT_PAUSED_MESSAGE,
  RGB_USED_ELSEWHERE_MESSAGE,
  RgbBackupLostError,
  RgbBackupServerUnreachableError,
  RgbUsedElsewhereError,
  RgbWallet,
  RgbWalletBusyError,
  isInsufficientAllocationSlots,
  rgbBackupErrorText,
  rgbBackupImportErrorText,
  rgbErrorText,
  rgbOpenErrorText,
  sentButNotBackedUp,
} from '../../class/wallets/rgb-wallet';
import { getRgbBackupStateStorageKey, getRgbInitializedStorageKey, getRgbOwnRequestStorageKey, IStorage } from '../../types/IStorage';
import { RGB_USDT_ASSETS } from '../../models/rgb-usdt';
import { NETWORK_RGB, NETWORK_RGB_TESTNET } from '../../types/networks';
import type { IRgbAdapter, IRgbWallet } from '../../types/rgb-adapter';

/** In-memory IStorage used by the backup-handling tests. */
function makeMemoryStorage(initial: Record<string, string> = {}): IStorage & { _data: Record<string, string> } {
  const _data: Record<string, string> = { ...initial };
  return {
    _data,
    async getItem(key) {
      return _data[key] ?? '';
    },
    async setItem(key, value) {
      _data[key] = value;
    },
  };
}

function installAdapter(overrides: Partial<IRgbWallet> = {}) {
  const sdkWallet: IRgbWallet = {
    dispose: vi.fn().mockResolvedValue(undefined),
    getAddress: vi.fn().mockResolvedValue('bc1pexampletaprootexampletaprootexampletaprootexampletaprootex'),
    getXpub: vi.fn().mockReturnValue({ xpubVan: '', xpubCol: '' }),
    getBtcBalance: vi.fn().mockResolvedValue({
      vanilla: { settled: 100, future: 100, spendable: 100 },
      colored: { settled: 25, future: 25, spendable: 25 },
    }),
    listAssets: vi.fn().mockResolvedValue({ nia: [], uda: [], cfa: [], ifa: [] }),
    getAssetBalance: vi.fn(),
    listUnspents: vi.fn().mockResolvedValue([]),
    estimateFeeRate: vi.fn().mockResolvedValue(1),
    listTransactions: vi.fn().mockResolvedValue([]),
    listTransfers: vi.fn().mockResolvedValue([]),
    blindReceive: vi.fn().mockResolvedValue({ invoice: 'rgb:blind-invoice', recipientId: 'utxob:abc', expirationTimestamp: 1730000000, batchTransferIdx: 1 }),
    witnessReceive: vi.fn().mockResolvedValue({ invoice: 'rgb:witness-invoice', recipientId: 'tb1pwit', expirationTimestamp: 1730000000, batchTransferIdx: 2 }),
    decodeRGBInvoice: vi.fn(),
    send: vi.fn(),
    sendBegin: vi.fn(),
    sendEnd: vi.fn(),
    sendBtc: vi.fn().mockResolvedValue('btc-txid-abc'),
    sendBtcBegin: vi.fn(),
    sendBtcEnd: vi.fn(),
    createUtxos: vi.fn().mockResolvedValue(1),
    createUtxosBegin: vi.fn(),
    createUtxosEnd: vi.fn(),
    issueAssetNia: vi
      .fn()
      .mockResolvedValue({ assetId: 'rgb:demo-asset', ticker: 'DEMO', name: 'Demo Token', precision: 2, issuedSupply: 1000, timestamp: 0, balance: { settled: 1000, future: 1000, spendable: 1000 } }),
    signPsbt: vi.fn(),
    refresh: vi.fn().mockResolvedValue({ transfers: {} }),
    refreshWallet: vi.fn(),
    syncWallet: vi.fn(),
    failTransfers: vi.fn(),
    listPaymentsRaw: vi.fn().mockResolvedValue([]),
    vssBackup: vi.fn().mockResolvedValue(1),
    // Default to "VSS reachable, no backup yet, no backup required" so the
    // probe-then-fresh-create path used by RgbWallet.init() works without
    // each test having to spell it out.
    vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }),
    configureVssBackup: vi.fn(),
    disableVssAutoBackup: vi.fn(),
    getDefaultVssConfig: vi.fn(),
    ...overrides,
  } as unknown as IRgbWallet;

  const adapter: IRgbAdapter = {
    createWallet: vi.fn().mockResolvedValue(sdkWallet),
    restoreFromVss: vi.fn().mockResolvedValue(sdkWallet),
    replaceFromVss: vi.fn(),
  };

  (globalThis as any).rgbAdapter = adapter;
  return { adapter, sdkWallet };
}

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('RgbWallet', () => {
  beforeEach(() => {
    delete (globalThis as any).rgbAdapter;
  });

  describe('isAddressValid', () => {
    it('accepts rgb: invoices', () => {
      expect(RgbWallet.isAddressValid('rgb:utxob:abcdef123456', NETWORK_RGB_TESTNET)).toBe(true);
      expect(RgbWallet.isAddressValid('rgb:utxob:abcdef123456', NETWORK_RGB)).toBe(true);
    });

    it('accepts utxob: invoices', () => {
      expect(RgbWallet.isAddressValid('utxob:1abc2def3ghi', NETWORK_RGB_TESTNET)).toBe(true);
    });

    // The first BIP-86 address of the BIP-39 test phrase, and the same key written for the test chain.
    const TAPROOT = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
    const TAPROOT_TEST = bitcoin.address.toBech32(bitcoin.address.fromBech32(TAPROOT).data, 1, 'tb');

    it('accepts taproot addresses of its own chain', () => {
      expect(TAPROOT_TEST).toMatch(/^tb1p/);
      expect(RgbWallet.isAddressValid(TAPROOT, NETWORK_RGB)).toBe(true);
      expect(RgbWallet.isAddressValid(TAPROOT_TEST, NETWORK_RGB_TESTNET)).toBe(true);
    });

    // The wallet's own addresses are taproot; the ones it pays are whatever
    // the receiver has. Only taproot was accepted: bitcoin in this wallet
    // could not be sent to the app's own Bitcoin wallet or to most exchanges.
    it('accepts the other kinds of bitcoin address of its own chain', () => {
      expect(RgbWallet.isAddressValid('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', NETWORK_RGB)).toBe(true);
      expect(RgbWallet.isAddressValid('BC1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ', NETWORK_RGB)).toBe(true);
      expect(RgbWallet.isAddressValid('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', NETWORK_RGB)).toBe(true);
      expect(RgbWallet.isAddressValid('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', NETWORK_RGB)).toBe(true);
      expect(RgbWallet.isAddressValid('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', NETWORK_RGB_TESTNET)).toBe(true);
      expect(RgbWallet.isAddressValid('2MzQwSSnBHWHqSAqtTVQ6v47XtaisrJa1Vc', NETWORK_RGB_TESTNET)).toBe(true);
    });

    it('rejects an address of the other chain', () => {
      expect(RgbWallet.isAddressValid(TAPROOT, NETWORK_RGB_TESTNET)).toBe(false);
      expect(RgbWallet.isAddressValid('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', NETWORK_RGB_TESTNET)).toBe(false);
      expect(RgbWallet.isAddressValid(TAPROOT_TEST, NETWORK_RGB)).toBe(false);
      expect(RgbWallet.isAddressValid('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', NETWORK_RGB)).toBe(false);
      expect(RgbWallet.isAddressValid('2MzQwSSnBHWHqSAqtTVQ6v47XtaisrJa1Vc', NETWORK_RGB)).toBe(false);
    });

    it('rejects an address with a wrong checksum', () => {
      expect(RgbWallet.isAddressValid('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdx', NETWORK_RGB)).toBe(false);
      expect(RgbWallet.isAddressValid(TAPROOT.slice(0, -1) + 's', NETWORK_RGB)).toBe(false);
    });

    it('rejects bare prefixes (no payload)', () => {
      expect(RgbWallet.isAddressValid('rgb:', NETWORK_RGB_TESTNET)).toBe(false);
      expect(RgbWallet.isAddressValid('utxob:', NETWORK_RGB_TESTNET)).toBe(false);
      expect(RgbWallet.isAddressValid('rgb:abc', NETWORK_RGB_TESTNET)).toBe(false); // too short
    });

    it('rejects garbage', () => {
      expect(RgbWallet.isAddressValid('nope', NETWORK_RGB_TESTNET)).toBe(false);
      expect(RgbWallet.isAddressValid('', NETWORK_RGB_TESTNET)).toBe(false);
      expect(RgbWallet.isAddressValid('   ', NETWORK_RGB_TESTNET)).toBe(false);
    });

    it('a wallet checks against its own chain', () => {
      installAdapter();
      const testnet = new RgbWallet(NETWORK_RGB_TESTNET);
      expect(testnet.isAddressValid('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toBe(true);
      expect(testnet.isAddressValid('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')).toBe(false);
    });
  });

  describe('constructor', () => {
    it('throws without an adapter installed', () => {
      expect(() => new RgbWallet(NETWORK_RGB)).toThrowError(/RGB adapter/);
    });

    it('maps NETWORK_RGB_TESTNET to sdk testnet', async () => {
      const { adapter } = installAdapter();
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      expect(adapter.restoreFromVss).toHaveBeenCalledWith(expect.objectContaining({ network: 'testnet' }));
      expect(w.getNetwork()).toBe(NETWORK_RGB_TESTNET);
    });

    it('maps NETWORK_RGB to sdk mainnet', async () => {
      const { adapter } = installAdapter();
      const w = new RgbWallet(NETWORK_RGB);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      expect(adapter.restoreFromVss).toHaveBeenCalledWith(expect.objectContaining({ network: 'mainnet' }));
    });
  });

  describe('init', () => {
    it('falls back to createWallet when VSS reports backup missing', async () => {
      const adapter: IRgbAdapter = {
        createWallet: vi.fn().mockResolvedValue({ vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }) } as unknown as IRgbWallet),
        restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
        replaceFromVss: vi.fn(),
      };
      (globalThis as any).rgbAdapter = adapter;
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      expect(adapter.restoreFromVss).toHaveBeenCalledOnce();
      expect(adapter.createWallet).toHaveBeenCalledOnce();
    });

    it('rethrows non-missing-backup errors from VSS', async () => {
      const adapter: IRgbAdapter = {
        createWallet: vi.fn(),
        restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('network unreachable'), { statusCode: 503 })),
        replaceFromVss: vi.fn(),
      };
      (globalThis as any).rgbAdapter = adapter;
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await expect(w.init({} as any)).rejects.toThrow(/network unreachable/);
      expect(adapter.createWallet).not.toHaveBeenCalled();
    });

    it('rethrows transport errors whose message contains "not found" (e.g. DNS/TLS)', async () => {
      // The previous, looser regex `/not.?found/i` would have swallowed this.
      const adapter: IRgbAdapter = {
        createWallet: vi.fn(),
        restoreFromVss: vi.fn().mockRejectedValue(new Error('getaddrinfo ENOTFOUND vss.example.com — host not found')),
        replaceFromVss: vi.fn(),
      };
      (globalThis as any).rgbAdapter = adapter;
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await expect(w.init({} as any)).rejects.toThrow(/host not found/);
      expect(adapter.createWallet).not.toHaveBeenCalled();
    });

    it('falls back on HTTP 404 from VSS', async () => {
      const adapter: IRgbAdapter = {
        createWallet: vi.fn().mockResolvedValue({ vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }) } as unknown as IRgbWallet),
        restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('vss bucket unavailable'), { statusCode: 404 })),
        replaceFromVss: vi.fn(),
      };
      (globalThis as any).rgbAdapter = adapter;
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      expect(adapter.createWallet).toHaveBeenCalledOnce();
    });

    it('falls back on RgbError code=VssBackupNotFound (RN SDK shape)', async () => {
      // Shape emitted by @utexo/rgb-sdk-rn when the user has no prior VSS backup.
      // This is the primary path for existing users opening an RGB wallet for
      // the first time after an app update.
      const err = Object.assign(new Error('Rgb.RgbLibError.VssBackupNotFound'), { code: 'VssBackupNotFound' });
      const adapter: IRgbAdapter = {
        createWallet: vi.fn().mockResolvedValue({ vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }) } as unknown as IRgbWallet),
        restoreFromVss: vi.fn().mockRejectedValue(err),
        replaceFromVss: vi.fn(),
      };
      (globalThis as any).rgbAdapter = adapter;
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      expect(adapter.createWallet).toHaveBeenCalledOnce();
    });

    it('falls back on web SDK shape (non-Error object, toString = "VSS backup not found")', async () => {
      // Observed shape thrown by @utexo/rgb-sdk-web when the user has no VSS
      // backup: an object with numeric keys, no `message`, but a `toString()`
      // that yields the error phrase. Verifies we fall back to String(e) when
      // err.message is missing.
      const err = Object.assign({ 0: 'V', 1: 'S', 2: 'S' }, { toString: () => 'VSS backup not found' });
      const adapter: IRgbAdapter = {
        createWallet: vi.fn().mockResolvedValue({ vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }) } as unknown as IRgbWallet),
        restoreFromVss: vi.fn().mockRejectedValue(err),
        replaceFromVss: vi.fn(),
      };
      (globalThis as any).rgbAdapter = adapter;
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      expect(adapter.createWallet).toHaveBeenCalledOnce();
    });
  });

  describe('balance + send', () => {
    it('returns vanilla spendable sats only (excludes colored allocations)', async () => {
      installAdapter();
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      expect(await w.getOffchainBalance()).toBe(100);
    });

    it('pay() delegates to sendBtc and triggers a backup attempt', async () => {
      const { sdkWallet } = installAdapter();
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txid = await w.pay('tb1ppkpnr0m9avzkpzrra6q57zdsrtzcf39qrzhxag9m4lq30v7r6a3s29ukdd', 1000);
      expect(txid).toBe('btc-txid-abc');
      expect(sdkWallet.sendBtc).toHaveBeenCalledWith(expect.objectContaining({ amount: 1000 }));
      expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
    });

    it('transferToken rejects amounts above Number.MAX_SAFE_INTEGER', async () => {
      installAdapter();
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const huge = BigInt(Number.MAX_SAFE_INTEGER) + 1n;
      await expect(w.transferToken('nia-1', huge, 'rgb:abc')).rejects.toThrow(/MAX_SAFE_INTEGER/);
    });

    it('transferToken: forwards amount AND assetId even when the invoice has them baked in', async () => {
      // The engine never reads the invoice's embedded amount, so
      // transferToken must always pass it (after asserting it matches the
      // invoice).
      //   • assetId: the RN binding throws "asset_id is required for send
      //     operation" if assetId isn't passed, even when the invoice has it.
      const { sdkWallet } = installAdapter({
        decodeRGBInvoice: vi.fn().mockResolvedValue({
          invoice: 'rgb:full-invoice',
          recipientId: 'utxob:abc',
          assetId: 'rgb:embedded-asset',
          network: 'testnet',
          assignment: { type: 'Fungible', amount: 42 },
          expirationTimestamp: null,
          transportEndpoints: [],
        }),
        send: vi.fn().mockResolvedValue({ txid: 'tx-omit', batchTransferIdx: 1 }),
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txid = await w.transferToken('rgb:embedded-asset', 42n, 'rgb:full-invoice');
      expect(txid).toBe('tx-omit');
      expect(sdkWallet.send).toHaveBeenCalledWith({ invoice: 'rgb:full-invoice', feeRate: 1, assetId: 'rgb:embedded-asset', amount: 42 });
    });

    // The screens take "RGB:" for a request (a QR scanner or a keyboard writes
    // it so); the engine reads the scheme in lower case only.
    describe('a request spelled with an upper-case scheme or with spaces around', () => {
      const decodedRequest = {
        invoice: 'rgb:AbC-xYz/~/bk/sb:utxob:Qq',
        recipientId: 'sb:utxob:Qq',
        assetId: 'rgb:AbC-xYz',
        network: 'testnet',
        assignment: { type: 'Fungible', amount: 42 },
        expirationTimestamp: null,
        transportEndpoints: [],
      };

      it.each(['RGB:AbC-xYz/~/bk/sb:utxob:Qq', '  rgb:AbC-xYz/~/bk/sb:utxob:Qq \n', ' Rgb:AbC-xYz/~/bk/sb:utxob:Qq  '])('%j is decoded as the engine reads it, the rest untouched', async (typed) => {
        const { sdkWallet } = installAdapter({ decodeRGBInvoice: vi.fn().mockResolvedValue(decodedRequest) });
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init({} as any);
        await w.decodeInvoice(typed);
        expect(sdkWallet.decodeRGBInvoice).toHaveBeenCalledWith({ invoice: 'rgb:AbC-xYz/~/bk/sb:utxob:Qq' });
      });

      it('is paid as the engine reads it', async () => {
        const { sdkWallet } = installAdapter({ decodeRGBInvoice: vi.fn().mockResolvedValue(decodedRequest), send: vi.fn().mockResolvedValue({ txid: 'tx-upper', batchTransferIdx: 1 }) });
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init({} as any);
        await w.transferToken('rgb:AbC-xYz', 42n, '  RGB:AbC-xYz/~/bk/sb:utxob:Qq ');
        expect(sdkWallet.decodeRGBInvoice).toHaveBeenCalledWith({ invoice: 'rgb:AbC-xYz/~/bk/sb:utxob:Qq' });
        expect(sdkWallet.send).toHaveBeenCalledWith({ invoice: 'rgb:AbC-xYz/~/bk/sb:utxob:Qq', feeRate: 1, assetId: 'rgb:AbC-xYz', amount: 42 });
      });

      it('a bare blinded output is read the same way', async () => {
        const { sdkWallet } = installAdapter({ decodeRGBInvoice: vi.fn().mockResolvedValue(decodedRequest) });
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init({} as any);
        await w.decodeInvoice(' UTXOB:Qq-Zz ');
        expect(sdkWallet.decodeRGBInvoice).toHaveBeenCalledWith({ invoice: 'utxob:Qq-Zz' });
      });
    });

    it('transferToken: rejects a request that names another asset than the one being sent, before anything is sent', async () => {
      const { sdkWallet } = installAdapter({
        decodeRGBInvoice: vi
          .fn()
          .mockResolvedValue({ invoice: 'rgb:full-invoice', recipientId: 'utxob:abc', assetId: 'rgb:the-asset-asked-for', network: 'testnet', expirationTimestamp: null, transportEndpoints: [] }),
        send: vi.fn().mockResolvedValue({ txid: 'tx-nope', batchTransferIdx: 1 }),
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);

      await expect(w.transferToken('rgb:another-asset', 5n, 'rgb:full-invoice')).rejects.toThrow('This request asks for a different asset.');

      expect(sdkWallet.send).not.toHaveBeenCalled();
    });

    it('transferToken: rejects when the amount disagrees with the invoice-embedded amount', async () => {
      installAdapter({
        decodeRGBInvoice: vi.fn().mockResolvedValue({
          invoice: 'rgb:full-invoice',
          recipientId: 'utxob:abc',
          assetId: 'rgb:embedded-asset',
          network: 'testnet',
          assignment: { type: 'Fungible', amount: 42 },
          expirationTimestamp: null,
          transportEndpoints: [],
        }),
        send: vi.fn().mockResolvedValue({ txid: 'tx-nope', batchTransferIdx: 1 }),
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await expect(w.transferToken('rgb:embedded-asset', 41n, 'rgb:full-invoice')).rejects.toThrow(/does not match the invoice/);
    });

    it('transferToken: funds the output of a witness request, and only of that kind', async () => {
      const send = vi.fn().mockResolvedValue({ txid: 'tx-w', batchTransferIdx: 1 });
      const decode = vi.fn().mockResolvedValue({ invoice: 'rgb:w', recipientId: 'sb:wvout:abc', network: 'testnet', expirationTimestamp: null, transportEndpoints: [] });
      installAdapter({ decodeRGBInvoice: decode, send });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.transferToken('rgb:asset', 5n, 'rgb:w');
      expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ witnessData: { amountSat: 1000 } }));

      decode.mockResolvedValue({ invoice: 'rgb:b', recipientId: 'sb:utxob:abc', network: 'testnet', expirationTimestamp: null, transportEndpoints: [] });
      await w.transferToken('rgb:asset', 5n, 'rgb:b');
      expect(send.mock.calls.at(-1)![0]).not.toHaveProperty('witnessData');
    });

    it('transferToken: keeps refreshing until the receiver answered and the transfer left the waiting state', async () => {
      vi.useFakeTimers();
      try {
        const listTransfers = vi
          .fn()
          .mockResolvedValueOnce([{ txid: 'tx-wait', status: 'WaitingCounterparty' }])
          .mockResolvedValue([{ txid: 'tx-wait', status: 'WaitingConfirmations' }]);
        const { sdkWallet } = installAdapter({
          decodeRGBInvoice: vi.fn().mockResolvedValue({ invoice: 'rgb:b', recipientId: 'sb:utxob:abc', network: 'testnet', expirationTimestamp: null, transportEndpoints: [] }),
          send: vi.fn().mockResolvedValue({ txid: 'tx-wait', batchTransferIdx: 1 }),
          listTransfers,
        });
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init({} as any);
        await w.transferToken('rgb:asset', 5n, 'rgb:b');
        const before = (sdkWallet.refresh as any).mock.calls.length;
        await vi.advanceTimersByTimeAsync(10_000);
        await vi.advanceTimersByTimeAsync(10_000);
        expect((sdkWallet.refresh as any).mock.calls.length).toBe(before + 2);
        // Left the waiting state on the second look: no third refresh.
        await vi.advanceTimersByTimeAsync(60_000);
        expect((sdkWallet.refresh as any).mock.calls.length).toBe(before + 2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('transferToken: a receiver that stays silent is still asked once a minute after the first five', async () => {
      vi.useFakeTimers();
      try {
        const { sdkWallet } = installAdapter({
          decodeRGBInvoice: vi.fn().mockResolvedValue({ invoice: 'rgb:b', recipientId: 'sb:utxob:abc', network: 'testnet', expirationTimestamp: null, transportEndpoints: [] }),
          send: vi.fn().mockResolvedValue({ txid: 'tx-slow', batchTransferIdx: 1 }),
          listTransfers: vi.fn().mockResolvedValue([{ txid: 'tx-slow', status: 'WaitingCounterparty' }]),
        });
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init({} as any);
        await w.transferToken('rgb:asset', 5n, 'rgb:b');
        const before = (sdkWallet.refresh as any).mock.calls.length;
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect((sdkWallet.refresh as any).mock.calls.length).toBe(before + 30);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect((sdkWallet.refresh as any).mock.calls.length).toBe(before + 40);
      } finally {
        vi.useRealTimers();
      }
    });

    it('requestReceive: the witness fallback asks for a confirmation too, and a caller can still set its own', async () => {
      const { sdkWallet } = installAdapter({ blindReceive: vi.fn().mockRejectedValue(new Error('InsufficientAllocationSlots')) });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.requestReceive({ amount: 5 });
      expect(sdkWallet.witnessReceive).toHaveBeenCalledWith({ amount: 5, minConfirmations: 1 });
      await w.requestReceive({ amount: 5, minConfirmations: 3 });
      expect(sdkWallet.witnessReceive).toHaveBeenLastCalledWith({ amount: 5, minConfirmations: 3 });
    });

    it('reads request amounts that arrive as bigint (rgb-sdk-core beta.13 and later)', async () => {
      const decoded = (amount: bigint) => ({
        invoice: 'rgb:a',
        assetId: 'rgb:asset',
        assignment: { type: 'Fungible', amount },
        recipientId: 'sb:utxob:abc',
        network: 'testnet',
        expirationTimestamp: null,
        transportEndpoints: [],
      });
      const decodeRGBInvoice = vi.fn().mockResolvedValueOnce(decoded(250n)).mockResolvedValueOnce(decoded(0n));
      installAdapter({ decodeRGBInvoice });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      expect((await w.decodeInvoice('rgb:a'))?.amount).toBe(250);
      expect((await w.decodeInvoice('rgb:a'))?.amount).toBeUndefined();
    });

    it('a request that names an asset with the amount left open (decoded as 0) has no fixed amount', async () => {
      const send = vi.fn().mockResolvedValue({ txid: 'tx-open', batchTransferIdx: 1 });
      installAdapter({
        decodeRGBInvoice: vi.fn().mockResolvedValue({
          invoice: 'rgb:a',
          assetId: 'rgb:asset',
          assignment: { type: 'Fungible', amount: 0 },
          recipientId: 'sb:utxob:abc',
          network: 'testnet',
          expirationTimestamp: null,
          transportEndpoints: [],
        }),
        send,
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      expect((await w.decodeInvoice('rgb:a'))?.amount).toBeUndefined();
      await expect(w.transferToken('rgb:asset', 7n, 'rgb:a')).resolves.toBe('tx-open');
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ amount: 7 }));
    });

    it('getSendState: tells waiting for the receiver from broadcast, confirmed and failed', async () => {
      const listTransfers = vi.fn();
      installAdapter({ listTransfers });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const cases: [string, string][] = [
        ['WaitingCounterparty', 'waiting_receiver'],
        ['WaitingBroadcast', 'waiting_receiver'],
        ['WaitingConfirmations', 'broadcast'],
        ['Settled', 'confirmed'],
        ['Failed', 'failed'],
      ];
      for (const [status, state] of cases) {
        // The receive with the same txid is another wallet's view of it, not ours.
        listTransfers.mockResolvedValue([
          { txid: 'tx-1', kind: 'ReceiveBlind', status: 'Settled' },
          { txid: 'tx-1', kind: 'Send', status },
        ]);
        await expect(w.getSendState('rgb:asset', 'tx-1')).resolves.toBe(state);
      }
      listTransfers.mockResolvedValue([]);
      await expect(w.getSendState('rgb:asset', 'tx-1')).resolves.toBe('unknown');
    });

    // An engine that keeps the requests it makes, as the real one does.
    const engineThatKeepsRequests = () => {
      const later = Math.floor(Date.now() / 1000) + 20 * 3600;
      const transfers: { status: string; kind: string; recipientId: string; invoiceString: string; expiration: number }[] = [];
      const make = (kind: 'ReceiveBlind' | 'ReceiveWitness') =>
        vi.fn(async (p: { assetId?: string } = {}) => {
          const recipientId = `sb:${kind === 'ReceiveBlind' ? 'utxob' : 'wvout'}:${transfers.length + 1}`;
          const invoice = `rgb:${p.assetId ?? '~'}/~/~/${recipientId}`;
          transfers.push({ status: 'WaitingCounterparty', kind, recipientId, invoiceString: invoice, expiration: later });
          return { invoice, recipientId, expirationTimestamp: later, batchTransferIdx: transfers.length };
        });
      return { transfers, later, engine: { listTransfers: vi.fn(async () => transfers), blindReceive: make('ReceiveBlind'), witnessReceive: make('ReceiveWitness') } };
    };
    // One output for assets, and an asset on it: no output is empty, so a request is a witness one.
    const everyOutputTaken = { listUnspents: vi.fn().mockResolvedValue([{ utxo: { colorable: true, exists: true }, pendingBlinded: 0, rgbAllocations: [{ assetId: 'rgb:asset' }] }]) };
    const openWallet = async (engine: object, storage: object = {}) => {
      const { sdkWallet } = installAdapter(engine as any);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init(storage as any);
      return { w, sdkWallet };
    };

    it('requestReceive: hands out its own open default request again instead of reserving another output', async () => {
      const { transfers, later, engine } = engineThatKeepsRequests();
      const { w, sdkWallet } = await openWallet(engine);

      const first = await w.requestReceive({});
      expect(first).toEqual({ invoice: 'rgb:~/~/~/sb:utxob:1', type: 'blind', recipientId: 'sb:utxob:1', expirationTimestamp: later });
      await expect(w.requestReceive({})).resolves.toEqual(first);
      expect(sdkWallet.blindReceive).toHaveBeenCalledTimes(1);

      // A request with an asset or an amount is always a new one, and is not the one shown again.
      await expect(w.requestReceive({ assetId: 'rgb:asset' })).resolves.toMatchObject({ recipientId: 'sb:utxob:2' });
      await expect(w.requestReceive({ assetId: 'rgb:asset' })).resolves.toMatchObject({ recipientId: 'sb:utxob:3' });
      await expect(w.requestReceive({})).resolves.toEqual(first);

      // Paid: a new default request, which is then the one shown again.
      transfers[0].status = 'Settled';
      await expect(w.requestReceive({})).resolves.toMatchObject({ recipientId: 'sb:utxob:4' });
      await expect(w.requestReceive({})).resolves.toMatchObject({ recipientId: 'sb:utxob:4' });

      // Close to its end: a new one.
      transfers[3].expiration = Math.floor(Date.now() / 1000) + 3600;
      await expect(w.requestReceive({})).resolves.toMatchObject({ recipientId: 'sb:utxob:5' });
      expect(sdkWallet.blindReceive).toHaveBeenCalledTimes(5);
      w.dispose();
    });

    // Seen on an iOS simulator: a wallet without bitcoin gets witness requests, and five visits of Receive made five of
    // them, each with its own upload. A wallet whose outputs are all taken is in the same place.
    it('requestReceive: hands out its own open default request of the witness kind again as well', async () => {
      const { transfers, later, engine } = engineThatKeepsRequests();
      const { w, sdkWallet } = await openWallet({ ...engine, ...everyOutputTaken });

      const first = await w.requestReceive({});
      expect(first).toEqual({ invoice: 'rgb:~/~/~/sb:wvout:1', type: 'witness', recipientId: 'sb:wvout:1', expirationTimestamp: later });
      // The wallet paid its own request: the engine lists that payment with the request's text, and it is not the request.
      transfers.unshift({ status: 'WaitingCounterparty', kind: 'Send', recipientId: 'sb:wvout:1', invoiceString: first.invoice, expiration: later });
      await expect(w.requestReceive({})).resolves.toEqual(first);
      expect(sdkWallet.witnessReceive).toHaveBeenCalledTimes(1);
      expect(sdkWallet.blindReceive).not.toHaveBeenCalled();
      w.dispose();
    });

    // A website asks for a request over WalletConnect (`runChange` on the engine), and the Mint console asks for exactly
    // the shape of the wallet's own: any asset, any amount, a day. It belongs to the website. Shown on Receive as the
    // wallet's own it would be given to a second sender, and whoever pays second is refused.
    it.each([
      ['blind', {}, 'blindReceive'],
      ['witness', everyOutputTaken, 'witnessReceive'],
    ] as const)('requestReceive: never hands out a %s request that a website asked for', async (_kind, outputs, method) => {
      const { engine } = engineThatKeepsRequests();
      const { w, sdkWallet } = await openWallet({ ...engine, ...outputs });

      const theirs = await w.runChange<{ invoice: string; recipientId: string }>(() => (sdkWallet as any)[method]({ durationSeconds: 86_400, minConfirmations: 3 }), 'required');
      expect(theirs.invoice).toMatch(/^rgb:~\/~\/~\//);

      const ours = await w.requestReceive({});
      expect(ours.recipientId).not.toBe(theirs.recipientId);
      // And the website's next one does not replace the wallet's own.
      await w.runChange(() => (sdkWallet as any)[method]({ durationSeconds: 86_400, minConfirmations: 3 }), 'required');
      await expect(w.requestReceive({})).resolves.toEqual(ours);
      w.dispose();
    });

    it('requestReceive: the request to show again is kept in storage, so the next start of the app knows it', async () => {
      const { engine } = engineThatKeepsRequests();
      const storage = makeMemoryStorage();
      const before = await openWallet(engine, storage);
      const first = await before.w.requestReceive({});
      await before.w.dispose();

      const after = await openWallet(engine, storage);
      await expect(after.w.requestReceive({})).resolves.toEqual(first);
      expect(after.sdkWallet.blindReceive).toHaveBeenCalledTimes(1);
      await after.w.dispose();

      // Another install that took this state from the cloud copy did not make the request: it makes its own.
      const elsewhere = await openWallet(engine, makeMemoryStorage());
      await expect(elsewhere.w.requestReceive({})).resolves.toMatchObject({ recipientId: 'sb:utxob:2' });
      await elsewhere.w.dispose();
    });

    it.each([[{ amount: 5 }], [{ durationSeconds: 3600 }], [{ minConfirmations: 3 }]])('requestReceive: a request with %o is a new one, and is not the one shown again', async (params) => {
      const { engine } = engineThatKeepsRequests();
      const storage = makeMemoryStorage();
      const { w, sdkWallet } = await openWallet(engine, storage);
      const first = await w.requestReceive({});
      const named = await w.requestReceive(params);
      expect(named.recipientId).not.toBe(first.recipientId);
      expect(sdkWallet.blindReceive).toHaveBeenCalledTimes(2);
      expect(storage._data[getRgbOwnRequestStorageKey(NETWORK_RGB_TESTNET, 0)]).toBe(first.invoice);
      await expect(w.requestReceive({})).resolves.toEqual(first);
      await w.dispose();
    });

    it('requestReceive: a wallet closed while the engine makes its request does not write the request to storage', async () => {
      let answer: () => void = () => {};
      const gate = new Promise<void>((resolve) => (answer = resolve));
      const { engine } = engineThatKeepsRequests();
      const make = engine.blindReceive;
      const storage = makeMemoryStorage();
      const { w, sdkWallet } = await openWallet({ ...engine, blindReceive: vi.fn(async (p: { assetId?: string }) => gate.then(() => make(p))) }, storage);
      const asking = w.requestReceive({}).catch((e) => e);
      await vi.waitFor(() => expect(sdkWallet.blindReceive).toHaveBeenCalledOnce());
      // A wipe: the wallets are closed, then the storage is cleared and is the next wallet's.
      w.dispose();
      for (const key of Object.keys(storage._data)) delete storage._data[key];
      answer();
      await asking;
      expect(storage._data[getRgbOwnRequestStorageKey(NETWORK_RGB_TESTNET, 0)]).toBeUndefined();
      expect(storage._data[getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)]).toBeUndefined();
    });

    it('requestReceive: a list of transfers that cannot be read ends in a new request, not in an error', async () => {
      const { engine } = engineThatKeepsRequests();
      const reported = vi.fn();
      (globalThis as any).handleError = reported;
      const storage = makeMemoryStorage({ [getRgbOwnRequestStorageKey(NETWORK_RGB_TESTNET, 0)]: 'rgb:~/~/~/sb:utxob:earlier' });
      const { w, sdkWallet } = await openWallet(engine, storage);
      (sdkWallet.listTransfers as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('INVALID_NATIVE_RESPONSE'));
      try {
        const made = await w.requestReceive({});
        expect(made.recipientId).toBe('sb:utxob:1');
        expect(storage._data[getRgbOwnRequestStorageKey(NETWORK_RGB_TESTNET, 0)]).toBe(made.invoice);
        expect(reported).toHaveBeenCalledWith(expect.any(Error), 'rgb-wallet.ts:findOpenDefaultRequest');
      } finally {
        delete (globalThis as any).handleError;
        await w.dispose();
      }
    });

    // The upload of the first request failed (server down): the request is shown again with no new upload, and the
    // ledger still says that a change waits, so the notice stays.
    it('requestReceive: showing again a request whose upload failed leaves the ledger saying so', async () => {
      const { engine } = engineThatKeepsRequests();
      const { w, sdkWallet } = await openWallet({ ...engine, vssBackup: vi.fn().mockRejectedValue(new Error('connect ETIMEDOUT')) }, makeMemoryStorage());
      const first = await w.requestReceive({});
      const pending = w.getBackupStatus().pendingMutations;
      expect(pending).toBeGreaterThan(0);
      const uploads = (sdkWallet.vssBackup as ReturnType<typeof vi.fn>).mock.calls.length;
      await expect(w.requestReceive({})).resolves.toEqual(first);
      expect(w.getBackupStatus().pendingMutations).toBe(pending);
      expect(w.getBackupStatus().lastBackupError).not.toBeNull();
      expect(sdkWallet.vssBackup).toHaveBeenCalledTimes(uploads);
      await w.dispose();
    });

    // Two installs that parted from one state give the next witness request the same recipient. This one made its
    // request, the upload was refused, and the copy it then took from the cloud holds, under that recipient, a
    // request the other install made for a website. The text tells them apart.
    it('requestReceive: a request with the recipient of its own but another text is not its own', async () => {
      const { transfers, later, engine } = engineThatKeepsRequests();
      const { w } = await openWallet({ ...engine, ...everyOutputTaken });
      const first = await w.requestReceive({});
      transfers.length = 0;
      transfers.push({ status: 'WaitingCounterparty', kind: 'ReceiveWitness', recipientId: first.recipientId, invoiceString: `${first.invoice}?expiry=theirs`, expiration: later });

      const next = await w.requestReceive({});
      expect(next.invoice).not.toContain('theirs');
      expect(transfers).toHaveLength(2);
      w.dispose();
    });

    // Seen on an iOS simulator: "Backup pending / 1 change is syncing" for a second at every visit of Receive that
    // showed the open request again, while the engine's list waited behind a sync.
    it('requestReceive: showing the open request again counts no change and writes nothing', async () => {
      const { transfers, engine } = engineThatKeepsRequests();
      const storage = makeMemoryStorage();
      const { w, sdkWallet } = await openWallet(engine, storage);
      const first = await w.requestReceive({});
      expect(w.getBackupStatus().pendingMutations).toBe(0);
      const uploads = (sdkWallet.vssBackup as ReturnType<typeof vi.fn>).mock.calls.length;

      let answer: (list: object[]) => void = () => {};
      (sdkWallet.listTransfers as ReturnType<typeof vi.fn>).mockReturnValueOnce(new Promise<object[]>((resolve) => (answer = resolve)));
      const writes = vi.spyOn(storage, 'setItem');
      const asking = w.requestReceive({});
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(w.getBackupStatus().pendingMutations).toBe(0);
      answer(transfers);
      await expect(asking).resolves.toEqual(first);
      expect(writes).not.toHaveBeenCalled();
      expect(sdkWallet.vssBackup).toHaveBeenCalledTimes(uploads);
      await w.dispose();
    });

    // Seen on Android: every output for assets held one or waited for a request, the engine placed the next blind
    // request on the output of an asset, and that asset read "0, +5 pending" until the request would run out a day later.
    describe('requestReceive: a blind request only where an empty output can wait for it', () => {
      const output = (over: object = {}, utxo: object = {}) => ({ utxo: { outpoint: 'o:0', btcAmount: 1000, colorable: true, exists: true, ...utxo }, rgbAllocations: [], pendingBlinded: 0, ...over });
      const holdsAsset = output({ rgbAllocations: [{ assetId: 'rgb:asset', settled: true }] });
      const awaitsRequest = output({ pendingBlinded: 1 });
      const notMadeYet = output({}, { exists: false });
      const plainBitcoin = output({}, { colorable: false });

      const requestWith = async (unspents: unknown[]) => {
        const { sdkWallet } = installAdapter({ listUnspents: vi.fn().mockResolvedValue(unspents) });
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init({} as any);
        const made = await w.requestReceive({ assetId: 'rgb:asset', amount: 5 });
        w.dispose();
        return { type: made.type, blind: (sdkWallet.blindReceive as any).mock.calls.length, witness: (sdkWallet.witnessReceive as any).mock.calls.length };
      };

      it.each([
        ['holds an asset', [holdsAsset]],
        ['waits for another request', [awaitsRequest]],
        ['is not on the network yet', [notMadeYet]],
        ['is one of these, next to plain bitcoin', [plainBitcoin, holdsAsset, awaitsRequest, notMadeYet]],
      ])('makes a witness request when every asset output %s', async (_name, unspents) => {
        expect(await requestWith(unspents)).toEqual({ type: 'witness', blind: 0, witness: 1 });
      });

      it('makes a blind request when one asset output is empty', async () => {
        expect(await requestWith([plainBitcoin, holdsAsset, awaitsRequest, output()])).toEqual({ type: 'blind', blind: 1, witness: 0 });
      });

      it('leaves a wallet without asset outputs to the engine, which refuses a blind request itself', async () => {
        expect(await requestWith([plainBitcoin])).toEqual({ type: 'blind', blind: 1, witness: 0 });
      });
    });

    it('transferToken: makes colorable outputs and retries when the mobile bridge reports that none is free', async () => {
      const bridged = Object.assign(new Error('RGB Lib operation failed'), { name: 'WalletBackendError', code: 'INSUFFICIENT_FUNDS', cause: { code: 'RGB_LIB_InsufficientAllocationSlots' } });
      const send = vi.fn().mockRejectedValueOnce(bridged).mockResolvedValue({ txid: 'tx-retry', batchTransferIdx: 1 });
      const { sdkWallet } = installAdapter({
        decodeRGBInvoice: vi.fn().mockResolvedValue({ invoice: 'rgb:b', recipientId: 'sb:utxob:abc', network: 'testnet', expirationTimestamp: null, transportEndpoints: [] }),
        send,
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const before = (sdkWallet.createUtxos as any).mock.calls.length;
      await expect(w.transferToken('rgb:asset', 5n, 'rgb:b')).resolves.toBe('tx-retry');
      expect((sdkWallet.createUtxos as any).mock.calls.length).toBe(before + 1);
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('transferToken: makes colorable outputs and retries when none is free for the change', async () => {
      const send = vi.fn().mockRejectedValueOnce(new Error('InsufficientAllocationSlots')).mockResolvedValue({ txid: 'tx-retry', batchTransferIdx: 1 });
      const { sdkWallet } = installAdapter({
        decodeRGBInvoice: vi.fn().mockResolvedValue({ invoice: 'rgb:b', recipientId: 'sb:utxob:abc', network: 'testnet', expirationTimestamp: null, transportEndpoints: [] }),
        send,
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const before = (sdkWallet.createUtxos as any).mock.calls.length;
      await expect(w.transferToken('rgb:asset', 5n, 'rgb:b')).resolves.toBe('tx-retry');
      expect((sdkWallet.createUtxos as any).mock.calls.length).toBe(before + 1);
      expect(send).toHaveBeenCalledTimes(2);
    });

    // "No free output", as each engine's SDK builds the error. The web one: a code for the whole family and a sentence
    // of its own. The React Native bridges: that same code, the engine's in the cause; the message is the engine's
    // name for it on iOS and, the native one being empty, a stand-in on Android.
    const bridged = (message: string, engineCode: string, code = 'INSUFFICIENT_FUNDS') =>
      Object.assign(new Error(message), { name: 'WalletBackendError', code, cause: Object.assign(new Error(message), { code: `RGB_LIB_${engineCode}` }) });
    const noFreeOutput: [string, () => Error][] = [
      ['the web engine', () => Object.assign(new Error('Insufficient allocations'), { code: 'INSUFFICIENT_FUNDS' })],
      ['the iOS bridge', () => bridged('InsufficientAllocationSlots', 'InsufficientAllocationSlots')],
      ['the Android bridge', () => bridged('RGB Lib operation failed', 'InsufficientAllocationSlots')],
    ];
    // Refusals of the same family, and one with Android's stand-in message: none of them is "no free output".
    const anotherRefusal: [string, () => Error][] = [
      ['the web engine: not enough of the asset', () => Object.assign(new Error('Insufficient total assignments for asset: rgb:asset'), { code: 'INSUFFICIENT_FUNDS' })],
      ['the web engine: not enough bitcoin', () => Object.assign(new Error("Insufficient bitcoin funds: needed '1300', available '0'"), { code: 'INSUFFICIENT_FUNDS' })],
      ['the iOS bridge: not enough of the asset', () => bridged('InsufficientAssignments(assetId: "rgb:asset", available: 0)', 'InsufficientAssignments')],
      ['the Android bridge: not enough of the asset', () => bridged('assetId=rgb:asset, available=0', 'InsufficientAssignments')],
      ['the Android bridge: not enough bitcoin', () => bridged('needed=1300, available=0', 'InsufficientBitcoins')],
      ['the Android bridge: outputs are there already', () => bridged('RGB Lib operation failed', 'AllocationsAlreadyAvailable', 'NATIVE_ERROR')],
      // Another error with "allocation" in its name: the iOS bridge names it, rgb-lib's own sentence for the web engine.
      ['the iOS bridge: outputs are there already', () => bridged('AllocationsAlreadyAvailable', 'AllocationsAlreadyAvailable', 'NATIVE_ERROR')],
      ['the web engine: outputs are there already', () => new Error('Allocations already available')],
    ];

    it.each(noFreeOutput)('isInsufficientAllocationSlots: "no free output" as %s says it', (_name, error) => {
      expect(isInsufficientAllocationSlots(error())).toBe(true);
    });

    it.each(anotherRefusal)('isInsufficientAllocationSlots: not %s', (_name, error) => {
      expect(isInsufficientAllocationSlots(error())).toBe(false);
    });

    it.each(noFreeOutput)('requestReceive: a witness request when %s has no output for a blind one', async (_name, error) => {
      const { sdkWallet } = installAdapter({ blindReceive: vi.fn().mockRejectedValue(error()) });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      expect((await w.requestReceive()).type).toBe('witness');
      expect(sdkWallet.witnessReceive).toHaveBeenCalledOnce();
    });

    it.each(noFreeOutput)('transferToken: makes colorable outputs and tries again when %s has none for the change', async (_name, error) => {
      const send = vi.fn().mockRejectedValueOnce(error()).mockResolvedValue({ txid: 'tx-retry', batchTransferIdx: 1 });
      const { sdkWallet } = installAdapter({
        decodeRGBInvoice: vi.fn().mockResolvedValue({ invoice: 'rgb:b', recipientId: 'sb:utxob:abc', network: 'testnet', expirationTimestamp: null, transportEndpoints: [] }),
        send,
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const before = (sdkWallet.createUtxos as any).mock.calls.length;
      await expect(w.transferToken('rgb:asset', 5n, 'rgb:b')).resolves.toBe('tx-retry');
      expect((sdkWallet.createUtxos as any).mock.calls.length).toBe(before + 1);
    });

    // Making outputs is a bitcoin transaction with a fee: only "no free output" is a reason for it.
    it.each(anotherRefusal)('transferToken: makes no outputs and sends once when the refusal is %s', async (_name, error) => {
      const send = vi.fn().mockRejectedValue(error());
      const { sdkWallet } = installAdapter({
        decodeRGBInvoice: vi.fn().mockResolvedValue({ invoice: 'rgb:b', recipientId: 'sb:utxob:abc', network: 'testnet', expirationTimestamp: null, transportEndpoints: [] }),
        send,
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const before = (sdkWallet.createUtxos as any).mock.calls.length;
      await expect(w.transferToken('rgb:asset', 5n, 'rgb:b')).rejects.toThrow();
      expect((sdkWallet.createUtxos as any).mock.calls.length).toBe(before);
      expect(send).toHaveBeenCalledOnce();
    });

    // The Issue screen's "Create UTXO": the issue is tried first, and an output is made only when the engine has none
    // for it. The output is a step of its own with its own upload: found to be another install's there, the wallet
    // stops before an asset is issued into a state that the cloud copy will replace.
    const ASSET = { ticker: 'DEMO', name: 'Demo Token', precision: 2, amounts: [1000] };
    const ISSUED = { assetId: 'rgb:demo-asset', ticker: 'DEMO', name: 'Demo Token', precision: 2 };
    async function issuer(overrides: Partial<IRgbWallet>) {
      const { sdkWallet } = installAdapter(overrides);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const calls = (fn: unknown) => (fn as ReturnType<typeof vi.fn>).mock.calls;
      return { w, sdkWallet, outputsMade: calls(sdkWallet.createUtxos).length, uploads: calls(sdkWallet.vssBackup).length, calls };
    }

    it.each(noFreeOutput)('issueAssetNia, asked to make an output: makes one and issues again when %s has none', async (_name, error) => {
      const issueAssetNia = vi
        .fn()
        .mockRejectedValueOnce(error())
        .mockResolvedValue({ ...ISSUED, issuedSupply: 1000 });
      const { w, sdkWallet, outputsMade, uploads, calls } = await issuer({ issueAssetNia });
      await expect(w.issueAssetNia(ASSET, { makeOutput: true })).resolves.toEqual(ISSUED);
      expect(calls(sdkWallet.createUtxos).length).toBe(outputsMade + 1);
      // One, whatever the engine counts as available: with `upTo` it makes none where outputs wait for a request.
      expect(sdkWallet.createUtxos).toHaveBeenLastCalledWith(expect.objectContaining({ upTo: false, num: 1 }));
      expect(issueAssetNia).toHaveBeenCalledTimes(2);
      // The output is uploaded, then the asset.
      expect(calls(sdkWallet.vssBackup).length).toBe(uploads + 2);
    });

    it('issueAssetNia, asked to make an output: no asset is issued when the upload of the output finds the cloud copy is not ours', async () => {
      const issueAssetNia = vi
        .fn()
        .mockRejectedValueOnce(noFreeOutput[2][1]())
        .mockResolvedValue({ ...ISSUED, issuedSupply: 1000 });
      const conflict = Object.assign(new Error('The VSS backup changed since this wallet last uploaded or restored it (version 4)'), { code: 'VSS_VERSION_CONFLICT' });
      const { w, sdkWallet, outputsMade, calls } = await issuer({ issueAssetNia, vssBackup: vi.fn().mockRejectedValue(conflict) });
      await expect(w.issueAssetNia(ASSET, { makeOutput: true })).rejects.toBeInstanceOf(RgbUsedElsewhereError);
      expect(calls(sdkWallet.createUtxos).length).toBe(outputsMade + 1);
      // The one try before the output; none after the wallet was stopped.
      expect(issueAssetNia).toHaveBeenCalledOnce();
      expect(w.isUsedElsewhere()).toBe(true);
    });

    it.each(noFreeOutput)('issueAssetNia, not asked to: makes no output when %s has none, and says which refusal it was', async (_name, error) => {
      const issueAssetNia = vi.fn().mockRejectedValue(error());
      const { w, sdkWallet, outputsMade, calls } = await issuer({ issueAssetNia });
      await expect(w.issueAssetNia(ASSET)).rejects.toSatisfy(isInsufficientAllocationSlots);
      expect(calls(sdkWallet.createUtxos).length).toBe(outputsMade);
      expect(issueAssetNia).toHaveBeenCalledOnce();
    });

    // The button can outlive its reason: the wallet tops up its outputs by itself after a start.
    it('issueAssetNia, asked to make an output: makes none when the asset can be issued as it is', async () => {
      const { w, sdkWallet, outputsMade, calls } = await issuer({});
      await expect(w.issueAssetNia(ASSET, { makeOutput: true })).resolves.toEqual(ISSUED);
      expect(calls(sdkWallet.createUtxos).length).toBe(outputsMade);
      expect(sdkWallet.issueAssetNia).toHaveBeenCalledOnce();
    });

    it.each(anotherRefusal)('issueAssetNia, asked to make an output: makes none when the refusal is %s', async (_name, error) => {
      const issueAssetNia = vi.fn().mockRejectedValue(error());
      const { w, sdkWallet, outputsMade, calls } = await issuer({ issueAssetNia });
      await expect(w.issueAssetNia(ASSET, { makeOutput: true })).rejects.toThrow();
      expect(calls(sdkWallet.createUtxos).length).toBe(outputsMade);
      expect(issueAssetNia).toHaveBeenCalledOnce();
    });

    it('issueAssetNia, asked to make an output: the output is uploaded also when the second try fails', async () => {
      const issueAssetNia = vi.fn().mockImplementation(async () => {
        throw noFreeOutput[2][1]();
      });
      const { w, sdkWallet, outputsMade, uploads, calls } = await issuer({ issueAssetNia });
      await expect(w.issueAssetNia(ASSET, { makeOutput: true })).rejects.toSatisfy(isInsufficientAllocationSlots);
      expect(calls(sdkWallet.createUtxos).length).toBe(outputsMade + 1);
      expect(issueAssetNia).toHaveBeenCalledTimes(2);
      expect(calls(sdkWallet.vssBackup).length).toBe(uploads + 1);
      expect(w.getBackupStatus().pendingMutations).toBe(0);
    });

    it('issueAssetNia, asked to make an output: says in words that the output needs bitcoin', async () => {
      const issueAssetNia = vi.fn().mockImplementation(async () => {
        throw noFreeOutput[2][1]();
      });
      const createUtxos = vi.fn().mockRejectedValue(bridged('needed=1300, available=0', 'InsufficientBitcoins'));
      const { w, sdkWallet, uploads, calls } = await issuer({ issueAssetNia, createUtxos });
      await expect(w.issueAssetNia(ASSET, { makeOutput: true })).rejects.toThrow('Not enough bitcoin in this wallet to make an output for the asset. Send some bitcoin to it and try again.');
      expect(issueAssetNia).toHaveBeenCalledOnce();
      // Nothing was made: nothing to upload, nothing counted.
      expect(calls(sdkWallet.vssBackup).length).toBe(uploads);
      expect(w.getBackupStatus().pendingMutations).toBe(0);
    });

    it('issueAssetNia, asked to make an output: another failure of the output is passed on as it is', async () => {
      const issueAssetNia = vi.fn().mockImplementation(async () => {
        throw noFreeOutput[2][1]();
      });
      const indexerDown = bridged('RGB Lib operation failed', 'InvalidIndexer', 'NATIVE_ERROR');
      const { w, sdkWallet, uploads, calls } = await issuer({ issueAssetNia, createUtxos: vi.fn().mockRejectedValue(indexerDown) });
      await expect(w.issueAssetNia(ASSET, { makeOutput: true })).rejects.toBe(indexerDown);
      expect(issueAssetNia).toHaveBeenCalledOnce();
      expect(calls(sdkWallet.vssBackup).length).toBe(uploads);
      expect(w.getBackupStatus().pendingMutations).toBe(0);
    });

    // What the React Native bridge throws: its own code, the engine's in the cause, numbers as the message.
    const rnInsufficientBitcoins = () =>
      Object.assign(new Error('needed=284209, available=284208'), {
        code: 'INSUFFICIENT_FUNDS',
        cause: Object.assign(new Error('needed=284209, available=284208'), { code: 'RGB_LIB_InsufficientBitcoins' }),
      });

    it.each([
      ['the web engine', () => new Error('InsufficientBitcoins { needed: 1300, available: 0 }')],
      ['the React Native bridge', rnInsufficientBitcoins],
    ])('pay(): says bitcoin is missing instead of the error of %s', async (_name, error) => {
      installAdapter({ sendBtc: vi.fn().mockRejectedValue(error()) });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await expect(w.pay('tb1pexample', 1000)).rejects.toThrow('Not enough bitcoin for this amount and the network fee.');
    });

    it('pay(): any other failure of the engine is passed on as it is', async () => {
      installAdapter({ sendBtc: vi.fn().mockRejectedValue(Object.assign(new Error('InvalidAddress'), { code: 'INSUFFICIENT_FUNDS' })) });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await expect(w.pay('tb1pexample', 1000)).rejects.toThrow('InvalidAddress');
    });

    it('transferToken: says bitcoin is missing for the fee also for the error of the React Native bridge', async () => {
      installAdapter({
        decodeRGBInvoice: vi.fn().mockResolvedValue({ invoice: 'rgb:any', recipientId: 'utxob:abc', network: 'testnet', expirationTimestamp: null, transportEndpoints: [] }),
        send: vi.fn().mockRejectedValue(rnInsufficientBitcoins()),
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await expect(w.transferToken('rgb:asset', 5n, 'rgb:any')).rejects.toThrow(/Not enough bitcoin in this wallet to pay the network fee \(about 300 sats\)/);
    });

    it('transferToken: says bitcoin is missing for the fee instead of the engine error', async () => {
      installAdapter({
        decodeRGBInvoice: vi.fn().mockResolvedValue({ invoice: 'rgb:any', recipientId: 'utxob:abc', network: 'testnet', expirationTimestamp: null, transportEndpoints: [] }),
        send: vi.fn().mockRejectedValue(new Error('InsufficientBitcoins { needed: 1300, available: 0 }')),
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await expect(w.transferToken('rgb:asset', 5n, 'rgb:any')).rejects.toThrow(/Not enough bitcoin in this wallet to pay the network fee \(about 300 sats\)/);
    });

    it('transferToken: passes amount/assetId for an "any-amount" / "any-asset" invoice', async () => {
      const { sdkWallet } = installAdapter({
        decodeRGBInvoice: vi.fn().mockResolvedValue({
          invoice: 'rgb:open-invoice',
          recipientId: 'utxob:open',
          // No assetId, no amount → invoice is the open / "tip jar" form.
          network: 'testnet',
          assignment: { type: 'Any' },
          expirationTimestamp: null,
          transportEndpoints: [],
        }),
        send: vi.fn().mockResolvedValue({ txid: 'tx-open', batchTransferIdx: 2 }),
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txid = await w.transferToken('nia-A', 100n, 'rgb:open-invoice');
      expect(txid).toBe('tx-open');
      expect(sdkWallet.send).toHaveBeenCalledWith({ invoice: 'rgb:open-invoice', feeRate: 1, assetId: 'nia-A', amount: 100 });
    });

    it('decodeInvoice: returns the projected shape', async () => {
      const { sdkWallet } = installAdapter({
        decodeRGBInvoice: vi.fn().mockResolvedValue({
          invoice: 'rgb:abc',
          recipientId: 'utxob:r',
          assetId: 'rgb:asset-1',
          network: 'testnet',
          assignment: { type: 'Fungible', amount: 7 },
          expirationTimestamp: 1730000000,
          transportEndpoints: [],
        }),
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const out = await w.decodeInvoice('rgb:abc');
      expect(out).toEqual({ assetId: 'rgb:asset-1', amount: 7, expirationTimestamp: 1730000000, recipientId: 'utxob:r' });
      expect(sdkWallet.decodeRGBInvoice).toHaveBeenCalledWith({ invoice: 'rgb:abc' });
    });

    it('decodeInvoice: returns null on SDK error (caller falls back to manual entry)', async () => {
      installAdapter({ decodeRGBInvoice: vi.fn().mockRejectedValue(new Error('bad invoice')) });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const out = await w.decodeInvoice('rgb:bad');
      expect(out).toBeNull();
    });
  });

  describe('tokens', () => {
    it('fetchTokenBalances maps NIA + CFA + IFA assets to CachedTokenInfo', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [{ assetId: 'nia-1', name: 'Token A', ticker: 'A', precision: 2, balance: { settled: 10, future: 10, spendable: 10 } }],
        cfa: [{ assetId: 'cfa-1', name: 'Collectible', precision: 0, balance: { settled: 1, future: 1, spendable: 1 } }],
        ifa: [],
        uda: [],
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.fetchTokenBalances();
      const balances = w.getTokenBalances();
      expect(balances).toHaveLength(2);
      expect(balances[0].id).toBe('nia-1');
      expect(balances[0].symbol).toBe('A');
      expect(balances[0].decimals).toBe(2);
      expect(balances[0].balance).toBe('10');
      expect(balances[1].id).toBe('cfa-1');
      expect(balances[1].symbol).toBe('Collectible'); // no ticker for CFA, falls back to name
    });
  });

  describe('getCommonTransactions', () => {
    it('lists bridged (BFA) assets, the schema USDT on Bitcoin uses', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [],
        cfa: [],
        ifa: [],
        uda: [],
        // The pinned asset, under the ticker and name it gives itself.
        bfa: [{ assetId: RGB_USDT_ASSETS[NETWORK_RGB_TESTNET]!.assetId, name: 'USDTBitcoin', ticker: 'USDTBitcoin', precision: 6, balance: { settled: 5000000, future: 5000000, spendable: 5000000 } }],
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.ensureTokenBalancesLoaded();
      expect(w.getTokenBalances()).toEqual([expect.objectContaining({ id: RGB_USDT_ASSETS[NETWORK_RGB_TESTNET]!.assetId, symbol: 'USDT', name: 'Tether USD', decimals: 6, balance: '5000000' })]);
    });

    it('attributes per-transfer tokenId correctly across multiple assets', async () => {
      const { sdkWallet } = installAdapter();
      // Two assets in the wallet
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [
          { assetId: 'nia-A', name: 'Token A', ticker: 'A', precision: 2, balance: { settled: 0, future: 0, spendable: 0 } },
          { assetId: 'nia-B', name: 'Token B', ticker: 'B', precision: 0, balance: { settled: 0, future: 0, spendable: 0 } },
        ],
        cfa: [],
        ifa: [],
        uda: [],
      });
      // On-chain txs
      (sdkWallet.listTransactions as any) = vi.fn().mockResolvedValue([
        { transactionType: 'RgbSend', txid: 'txA', received: 0, sent: 0, fee: 50, confirmationTime: { height: 100, timestamp: 1700000000 } },
        { transactionType: 'RgbSend', txid: 'txB', received: 0, sent: 0, fee: 50, confirmationTime: { height: 101, timestamp: 1700000100 } },
      ]);
      // Per-asset transfers: listTransfers is called once per asset id with that id passed in
      (sdkWallet.listTransfers as any) = vi.fn().mockImplementation(async (assetId?: string) => {
        if (assetId === 'nia-A') {
          return [
            {
              idx: 1,
              batchTransferIdx: 1,
              createdAt: 1700000000000,
              updatedAt: 1700000000000,
              status: 'Settled',
              kind: 'Send',
              assignments: [{ type: 'Fungible', amount: 10 }],
              transportEndpoints: [],
              txid: 'txA',
            },
          ];
        }
        if (assetId === 'nia-B') {
          return [
            {
              idx: 2,
              batchTransferIdx: 2,
              createdAt: 1700000100000,
              updatedAt: 1700000100000,
              status: 'Settled',
              kind: 'ReceiveBlind',
              assignments: [{ type: 'Fungible', amount: 7 }],
              transportEndpoints: [],
              txid: 'txB',
            },
          ];
        }
        return [];
      });

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txs = await w.getCommonTransactions();
      expect(txs).toHaveLength(2);
      // sorted descending by timestamp → txB (nia-B) first
      expect(txs[0].txid).toBe('txB');
      expect(txs[0].tokenTransfers?.[0].tokenId).toBe('nia-B');
      expect(txs[0].tokenTransfers?.[0].symbol).toBe('B');
      expect(txs[0].tokenTransfers?.[0].amount).toBe(7);
      expect(txs[1].txid).toBe('txA');
      expect(txs[1].tokenTransfers?.[0].tokenId).toBe('nia-A');
      expect(txs[1].tokenTransfers?.[0].symbol).toBe('A');
      expect(txs[1].tokenTransfers?.[0].amount).toBe(10);
    });

    it('emits pending transfers (no mined txid) under a namespaced key, with two assets in the wallet', async () => {
      const { sdkWallet } = installAdapter();
      // Two assets in the wallet: the pending transfer belongs to one (nia-A)
      // and listTransfers('nia-B') returns an empty array. This exercises the
      // per-asset iteration actually filtering to the right asset.
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [
          { assetId: 'nia-A', name: 'Token A', ticker: 'A', precision: 0, balance: { settled: 0, future: 0, spendable: 0 } },
          { assetId: 'nia-B', name: 'Token B', ticker: 'B', precision: 0, balance: { settled: 0, future: 0, spendable: 0 } },
        ],
        cfa: [],
        ifa: [],
        uda: [],
      });
      (sdkWallet.listTransactions as any) = vi.fn().mockResolvedValue([]);
      (sdkWallet.listTransfers as any) = vi.fn().mockImplementation(async (assetId?: string) => {
        if (assetId === 'nia-A') {
          return [
            {
              idx: 99,
              batchTransferIdx: 1,
              createdAt: 1700000200000,
              updatedAt: 1700000200000,
              status: 'WaitingCounterparty',
              kind: 'Send',
              requestedAssignment: { type: 'Fungible', amount: 5 },
              transportEndpoints: [],
              invoiceString: 'rgb:pending-invoice-xyz',
            },
          ];
        }
        return [];
      });

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txs = await w.getCommonTransactions();
      expect(txs).toHaveLength(1);
      expect(txs[0].status).toBe('pending');
      expect(txs[0].direction).toBe('send');
      expect(txs[0].txid).toMatch(/^transfer:/);
      expect(txs[0].tokenTransfers?.[0].tokenId).toBe('nia-A');
    });

    it('dedupes repeated assignments within a single transfer', async () => {
      // Defense-in-depth: if the SDK (or a future pagination bug) returns the
      // same assignment twice, our (assetId, amount, recipient, kind) key
      // collapses the repeat rather than double-reporting the transfer.
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [{ assetId: 'nia-A', name: 'Token A', ticker: 'A', precision: 0, balance: { settled: 0, future: 0, spendable: 0 } }],
        cfa: [],
        ifa: [],
        uda: [],
      });
      (sdkWallet.listTransactions as any) = vi
        .fn()
        .mockResolvedValue([{ transactionType: 'RgbSend', txid: 'tx1', received: 0, sent: 0, fee: 10, confirmationTime: { height: 1, timestamp: 1700000000 } }]);
      (sdkWallet.listTransfers as any) = vi.fn().mockResolvedValue([
        {
          idx: 1,
          batchTransferIdx: 1,
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
          status: 'Settled',
          kind: 'Send',
          assignments: [
            { type: 'Fungible', amount: 42 },
            { type: 'Fungible', amount: 42 }, // duplicate entry
          ],
          transportEndpoints: [],
          txid: 'tx1',
          recipientId: 'rcp-1',
        },
      ]);

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txs = await w.getCommonTransactions();
      expect(txs).toHaveLength(1);
      expect(txs[0].tokenTransfers).toHaveLength(1); // duplicate collapsed
    });

    it('Send transfer: tokenTransfers.amount comes from requestedAssignment, not assignments[]', async () => {
      // Verified on Android: a Send transfer's `assignments[]` reflects the
      // sender's *change* UTXO (sender had 999, sent 100, kept 899). The
      // amount the user actually transferred lives on `requestedAssignment`
      // (mirrored from the invoice). Without this, the tx history would
      // display the change amount instead of the transferred amount.
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [{ assetId: 'nia-A', name: 'Token A', ticker: 'A', precision: 8, balance: { settled: 899, future: 899, spendable: 899 } }],
        cfa: [],
        ifa: [],
        uda: [],
      });
      (sdkWallet.listTransactions as any) = vi
        .fn()
        .mockResolvedValue([{ transactionType: 'RgbSend', txid: 'tx-send', received: 0, sent: 0, fee: 155, confirmationTime: { height: 1, timestamp: 1700000000 } }]);
      (sdkWallet.listTransfers as any) = vi.fn().mockResolvedValue([
        {
          idx: 1,
          batchTransferIdx: 1,
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
          status: 'Settled',
          kind: 'Send',
          requestedAssignment: { type: 'Fungible', amount: 100 },
          assignments: [{ type: 'Fungible', amount: 899 }], // change UTXO
          transportEndpoints: [],
          txid: 'tx-send',
          recipientId: 'utxob:recipient-1',
        },
      ]);

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txs = await w.getCommonTransactions();
      expect(txs).toHaveLength(1);
      expect(txs[0].tokenTransfers?.[0].amount).toBe(100); // not 899
    });

    it('Send transfer: counterparty wired from recipientId; amount is undefined when token transfers present', async () => {
      // Two coupled invariants for the UI: TransactionDetails.tsx renders the
      // To field from `counterparty`, and Transaction.tsx /
      // TransactionDetails.tsx both gate "show token as primary amount" on
      // `!transaction.amount`. So for a token-only RGB tx we want
      // `counterparty` set and `amount` left undefined (the on-chain dust/
      // fee isn't what the user moved).
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [{ assetId: 'nia-A', name: 'Token A', ticker: 'A', precision: 8, balance: { settled: 0, future: 0, spendable: 0 } }],
        cfa: [],
        ifa: [],
        uda: [],
      });
      (sdkWallet.listTransactions as any) = vi
        .fn()
        .mockResolvedValue([{ transactionType: 'RgbSend', txid: 'tx-send', received: 0, sent: 200, fee: 155, confirmationTime: { height: 1, timestamp: 1700000000 } }]);
      (sdkWallet.listTransfers as any) = vi.fn().mockResolvedValue([
        {
          idx: 1,
          batchTransferIdx: 1,
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
          status: 'Settled',
          kind: 'Send',
          requestedAssignment: { type: 'Fungible', amount: 100 },
          assignments: [{ type: 'Fungible', amount: 899 }],
          transportEndpoints: [],
          txid: 'tx-send',
          recipientId: 'utxob:bcB8PI8V-FfeJp6L',
        },
      ]);

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txs = await w.getCommonTransactions();
      expect(txs).toHaveLength(1);
      expect(txs[0].direction).toBe('send');
      expect(txs[0].counterparty).toBe('utxob:bcB8PI8V-FfeJp6L');
      expect(txs[0].amount).toBeUndefined();
      expect(txs[0].fee).toBe(155);
    });

    it('tBTC-only tx (no token transfers): amount stays as netSats, counterparty stays undefined', async () => {
      // Regression guard: dropping the netSats amount should only happen
      // when there's a token transfer attached. Vanilla tBTC sends from the
      // wallet — which surface in `listTransactions` but have no
      // corresponding `listTransfers` entry — must keep showing the BTC
      // amount as the primary figure.
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({ nia: [], cfa: [], ifa: [], uda: [] });
      (sdkWallet.listTransactions as any) = vi
        .fn()
        .mockResolvedValue([{ transactionType: 'User', txid: 'tx-btc', received: 0, sent: 5000, fee: 200, confirmationTime: { height: 1, timestamp: 1700000000 } }]);
      (sdkWallet.listTransfers as any) = vi.fn().mockResolvedValue([]);

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txs = await w.getCommonTransactions();
      expect(txs).toHaveLength(1);
      expect(txs[0].direction).toBe('send');
      expect(txs[0].amount).toBe(5000);
      expect(txs[0].counterparty).toBeUndefined();
      expect(txs[0].tokenTransfers).toBeUndefined();
    });

    it('Receive transfer (Blind/Witness): amount uses assignments[] (no requestedAssignment), counterparty stays undefined', async () => {
      // Regression guard: Receive transfers don't have the "change vs
      // transferred" ambiguity — `assignments[]` IS the inbound delta. And
      // RGB blind/witness receives don't reveal sender, so counterparty
      // should remain unset (the To/From field will render as "—").
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [{ assetId: 'nia-A', name: 'Token A', ticker: 'A', precision: 8, balance: { settled: 100, future: 100, spendable: 100 } }],
        cfa: [],
        ifa: [],
        uda: [],
      });
      (sdkWallet.listTransactions as any) = vi
        .fn()
        .mockResolvedValue([{ transactionType: 'RgbSend', txid: 'tx-recv', received: 1000, sent: 0, fee: 0, confirmationTime: { height: 1, timestamp: 1700000000 } }]);
      (sdkWallet.listTransfers as any) = vi.fn().mockResolvedValue([
        {
          idx: 1,
          batchTransferIdx: 1,
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
          status: 'Settled',
          kind: 'ReceiveBlind',
          assignments: [{ type: 'Fungible', amount: 100 }],
          transportEndpoints: [],
          txid: 'tx-recv',
        },
      ]);

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txs = await w.getCommonTransactions();
      expect(txs).toHaveLength(1);
      expect(txs[0].direction).toBe('receive');
      expect(txs[0].tokenTransfers?.[0].amount).toBe(100);
      expect(txs[0].counterparty).toBeUndefined();
      expect(txs[0].amount).toBeUndefined();
    });

    it('Send transfer falls back to assignments[] when requestedAssignment is missing (defensive)', async () => {
      // Older wallet states or batch sends might surface a Send transfer
      // without `requestedAssignment`. Falling back to `assignments[]`
      // keeps the UI showing *something* rather than rendering an empty
      // token row.
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [{ assetId: 'nia-A', name: 'Token A', ticker: 'A', precision: 0, balance: { settled: 0, future: 0, spendable: 0 } }],
        cfa: [],
        ifa: [],
        uda: [],
      });
      (sdkWallet.listTransactions as any) = vi
        .fn()
        .mockResolvedValue([{ transactionType: 'RgbSend', txid: 'tx-fallback', received: 0, sent: 0, fee: 50, confirmationTime: { height: 1, timestamp: 1700000000 } }]);
      (sdkWallet.listTransfers as any) = vi.fn().mockResolvedValue([
        {
          idx: 1,
          batchTransferIdx: 1,
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
          status: 'Settled',
          kind: 'Send',
          // requestedAssignment intentionally absent
          assignments: [{ type: 'Fungible', amount: 42 }],
          transportEndpoints: [],
          txid: 'tx-fallback',
          recipientId: 'rcp-fallback',
        },
      ]);

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txs = await w.getCommonTransactions();
      expect(txs[0].tokenTransfers?.[0].amount).toBe(42);
      expect(txs[0].counterparty).toBe('rcp-fallback');
    });

    it('handles transfer timestamps in seconds (RN binding) without dividing them into 1970', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [{ assetId: 'nia-USDT', name: 'USDT', ticker: 'USDT', precision: 0, balance: { settled: 100, future: 100, spendable: 100 } }],
        cfa: [],
        ifa: [],
        uda: [],
      });
      (sdkWallet.listTransactions as any) = vi.fn().mockResolvedValue([]);
      (sdkWallet.listTransfers as any) = vi.fn().mockResolvedValue([
        {
          idx: 1,
          batchTransferIdx: 1,
          // 10-digit unix seconds, as the RN binding actually emits.
          createdAt: 1784000000,
          updatedAt: 1784000000,
          status: 'WaitingConfirmations',
          kind: 'ReceiveBlind',
          assignments: [{ type: 'Fungible', amount: 100 }],
          transportEndpoints: [],
          txid: 'tx-seconds',
        },
      ]);

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txs = await w.getCommonTransactions();
      expect(txs).toHaveLength(1);
      expect(txs[0].timestamp).toBe(1784000000); // NOT 1784000 (i.e. NOT scaled down)
    });

    describe('a receive request nobody has paid', () => {
      const historyOf = async (transfers: any[]) => {
        const { sdkWallet } = installAdapter();
        (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
          nia: [{ assetId: 'nia-USDT', name: 'USDT', ticker: 'USDT', precision: 0, balance: { settled: 100, future: 100, spendable: 100 } }],
          cfa: [],
          ifa: [],
          uda: [],
        });
        (sdkWallet.listTransactions as any) = vi.fn().mockResolvedValue([]);
        (sdkWallet.listTransfers as any) = vi.fn().mockResolvedValue(transfers);
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init({} as any);
        return w.getCommonTransactions();
      };
      const request = {
        idx: 1,
        batchTransferIdx: 1,
        createdAt: 1784000000,
        updatedAt: 1784000000,
        assignments: [],
        transportEndpoints: [],
        recipientId: 'sb:utxob:open',
        invoiceString: 'rgb:~/~/~/sb:utxob:open',
      };

      it.each(['ReceiveBlind', 'ReceiveWitness'])('is not a history row while it waits (%s)', async (kind) => {
        expect(await historyOf([{ ...request, kind, status: 'WaitingCounterparty' }])).toEqual([]);
      });

      it('is not a history row after it expired', async () => {
        expect(await historyOf([{ ...request, kind: 'ReceiveBlind', status: 'Failed' }])).toEqual([]);
      });

      it('becomes a row as soon as a payment for it is on the network', async () => {
        const txs = await historyOf([{ ...request, kind: 'ReceiveBlind', status: 'WaitingConfirmations', txid: 'tx-paid', assignments: [{ type: 'Fungible', amount: 7 }] }]);
        expect(txs).toHaveLength(1);
        expect(txs[0]).toMatchObject({ txid: 'tx-paid', direction: 'receive', status: 'pending', statusNote: 'Waiting for confirmation' });
        expect(txs[0].tokenTransfers?.[0].amount).toBe(7);
      });

      it('an issued asset stays listed: it never has a transaction', async () => {
        const txs = await historyOf([
          { idx: 2, batchTransferIdx: 2, createdAt: 1784000000, updatedAt: 1784000000, kind: 'Issuance', status: 'Settled', assignments: [{ type: 'Fungible', amount: 1000 }], transportEndpoints: [] },
        ]);
        expect(txs).toHaveLength(1);
        expect(txs[0]).toMatchObject({ direction: 'receive', status: 'confirmed' });
        expect(txs[0].tokenTransfers?.[0].amount).toBe(1000);
      });

      it("a send without a transaction id stays listed: it is the user's own action", async () => {
        const txs = await historyOf([{ ...request, kind: 'Send', status: 'Failed', requestedAssignment: { type: 'Fungible', amount: 3 } }]);
        expect(txs).toHaveLength(1);
        expect(txs[0]).toMatchObject({ direction: 'send', status: 'failed' });
      });
    });

    it('handles transfer timestamps in milliseconds (older SDK / test fixtures) by scaling to seconds', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [{ assetId: 'nia-A', name: 'A', ticker: 'A', precision: 0, balance: { settled: 0, future: 0, spendable: 0 } }],
        cfa: [],
        ifa: [],
        uda: [],
      });
      (sdkWallet.listTransactions as any) = vi.fn().mockResolvedValue([]);
      (sdkWallet.listTransfers as any) = vi.fn().mockResolvedValue([
        {
          idx: 1,
          batchTransferIdx: 1,
          // 13-digit ms — anything over 1e12 falls into the "looks like ms" branch.
          createdAt: 1784000000000,
          updatedAt: 1784000000000,
          status: 'Settled',
          kind: 'ReceiveBlind',
          assignments: [{ type: 'Fungible', amount: 1 }],
          transportEndpoints: [],
          txid: 'tx-millis',
        },
      ]);

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txs = await w.getCommonTransactions();
      expect(txs).toHaveLength(1);
      expect(txs[0].timestamp).toBe(1784000000);
    });
  });

  describe('fetchTokenBalances', () => {
    it('tolerates SDK builds without listChannels — falls back to on-chain balance only', async () => {
      const { sdkWallet } = installAdapter();
      delete (sdkWallet as any).listChannels;
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [{ assetId: 'nia-USDT', name: 'USDT', ticker: 'USDT', precision: 0, balance: { settled: 42, future: 42, spendable: 42 } }],
        cfa: [],
        ifa: [],
        uda: [],
      });

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.fetchTokenBalances();
      expect(w.getTokenBalances()[0].balance).toBe('42');
    });

    it('keeps what is accepted but not confirmed apart from what can be spent', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockResolvedValue({
        nia: [
          { assetId: 'in', name: 'In', ticker: 'IN', precision: 0, balance: { settled: 10, future: 35, spendable: 10 } },
          // Our own send of 5 in flight: the change of 95 comes back with the confirmation.
          { assetId: 'out', name: 'Out', ticker: 'OUT', precision: 0, balance: { settled: 100, future: 95, spendable: 0 } },
          { assetId: 'idle', name: 'Idle', ticker: 'IDL', precision: 0, balance: { settled: 7, future: 7, spendable: 7 } },
        ],
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.fetchTokenBalances();
      const [incoming, outgoing, idle] = w.getTokenBalances();
      expect(incoming).toMatchObject({ balance: '10', pendingBalance: '25' });
      expect(outgoing).toMatchObject({ balance: '0', pendingBalance: '95' });
      expect(idle.pendingBalance).toBeUndefined();
    });

    it('dedupes concurrent callers into a single SDK round-trip', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 10));
        return { nia: [], cfa: [], ifa: [], uda: [] };
      });

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);

      // Three concurrent callers, only one listAssets call should happen.
      await Promise.all([w.fetchTokenBalances(), w.fetchTokenBalances(), w.fetchTokenBalances()]);
      expect((sdkWallet.listAssets as any).mock.calls.length).toBe(1);
    });

    it('survives listAssets failure without nuking the wallet', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listAssets as any) = vi.fn().mockRejectedValueOnce(new Error('indexer down'));

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);

      // getOffchainBalance kicks off fetchTokenBalances but must not propagate its error.
      const bal = await w.getOffchainBalance();
      expect(bal).toBe(100);
    });
  });

  describe('asset issuance', () => {
    it('createUtxos delegates to the SDK with default fee rate and triggers a backup', async () => {
      const { sdkWallet } = installAdapter();
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const slots = await w.createUtxos();
      expect(slots).toBe(1);
      expect(sdkWallet.createUtxos).toHaveBeenCalledWith({ upTo: true, num: 1, feeRate: 1 });
      expect(sdkWallet.vssBackup).toHaveBeenCalled();
    });

    it('requestReceive: prefers blindReceive when slots are available', async () => {
      const { sdkWallet } = installAdapter();
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const out = await w.requestReceive({ assetId: 'rgb:asset-1', amount: 100 });
      // One confirmation before the asset can be spent (the engine's default is none).
      expect(sdkWallet.blindReceive).toHaveBeenCalledWith({ assetId: 'rgb:asset-1', amount: 100, minConfirmations: 1 });
      expect(sdkWallet.witnessReceive).not.toHaveBeenCalled();
      expect(out.type).toBe('blind');
      expect(out.invoice).toBe('rgb:blind-invoice');
      expect(out.recipientId).toBe('utxob:abc');
      expect(out.expirationTimestamp).toBe(1730000000);
    });

    it('requestReceive: falls back to witnessReceive on InsufficientAllocationSlots', async () => {
      const { sdkWallet } = installAdapter({
        blindReceive: vi.fn().mockRejectedValue(Object.assign(new Error('Rgb.RgbLibError.InsufficientAllocationSlots'), { code: 'InsufficientAllocationSlots' })),
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const out = await w.requestReceive();
      expect(sdkWallet.blindReceive).toHaveBeenCalledOnce();
      expect(sdkWallet.witnessReceive).toHaveBeenCalledOnce();
      expect(out.type).toBe('witness');
      expect(out.invoice).toBe('rgb:witness-invoice');
    });

    // Seen on Android with a wallet that has no output at all: the bridge answers with a code and a message of its
    // own and keeps the engine's code in the cause. Receive showed "RGB Lib operation failed" and made no request.
    it('requestReceive: falls back to witnessReceive when the mobile bridge reports no free output', async () => {
      const bridged = Object.assign(new Error('RGB Lib operation failed'), { name: 'WalletBackendError', code: 'INSUFFICIENT_FUNDS', cause: { code: 'RGB_LIB_InsufficientAllocationSlots' } });
      const { sdkWallet } = installAdapter({ blindReceive: vi.fn().mockRejectedValue(bridged) });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const out = await w.requestReceive();
      expect(sdkWallet.witnessReceive).toHaveBeenCalledOnce();
      expect(out.type).toBe('witness');
    });

    it('requestReceive: another refusal the mobile bridge files under the same code is not a reason for a witness request', async () => {
      const bridged = Object.assign(new Error('RGB Lib operation failed'), { name: 'WalletBackendError', code: 'INSUFFICIENT_FUNDS', cause: { code: 'RGB_LIB_InsufficientBitcoins' } });
      const { sdkWallet } = installAdapter({ blindReceive: vi.fn().mockRejectedValue(bridged) });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await expect(w.requestReceive()).rejects.toThrow('RGB Lib operation failed');
      expect(sdkWallet.witnessReceive).not.toHaveBeenCalled();
    });

    it('requestReceive: rethrows non-allocation errors from blindReceive (no witness fallback)', async () => {
      // Defense against the fall-through swallowing real failures (network,
      // validation, etc.). Only the specific allocation-slot error should
      // trigger a witness retry.
      const { sdkWallet } = installAdapter({
        blindReceive: vi.fn().mockRejectedValue(new Error('Indexer offline')),
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await expect(w.requestReceive()).rejects.toThrow(/Indexer offline/);
      expect(sdkWallet.witnessReceive).not.toHaveBeenCalled();
    });

    it('issueAssetNia returns a narrow projection and triggers a backup', async () => {
      const { sdkWallet } = installAdapter();
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const params = { ticker: 'DEMO', name: 'Demo Token', precision: 2, amounts: [1000] };
      const out = await w.issueAssetNia(params);
      expect(sdkWallet.issueAssetNia).toHaveBeenCalledWith(params);
      // The wallet should not leak SDK-only fields like `issuedSupply` or `balance` to callers.
      expect(out).toEqual({ assetId: 'rgb:demo-asset', ticker: 'DEMO', name: 'Demo Token', precision: 2 });
      expect(sdkWallet.vssBackup).toHaveBeenCalled();
    });
  });

  describe('utxo manager helpers', () => {
    it('createUtxos forwards custom { num, size, feeRate, upTo } and triggers a backup', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.createUtxos as any).mockResolvedValue(3);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const slots = await w.createUtxos({ num: 3, size: 2000, feeRate: 7, upTo: false });
      expect(slots).toBe(3);
      expect(sdkWallet.createUtxos).toHaveBeenCalledWith({ upTo: false, num: 3, size: 2000, feeRate: 7 });
      expect(sdkWallet.vssBackup).toHaveBeenCalled();
    });

    it('listUnspents syncs (syncWallet + refresh) before returning the SDK shape verbatim', async () => {
      const { sdkWallet } = installAdapter();
      const fake = [
        {
          utxo: { outpoint: 'a:0', btcAmount: 1000, colorable: true, exists: true },
          rgbAllocations: [{ assetId: 'rgb:demo', assignment: { type: 'Fungible', amount: 42 }, settled: true }],
          pendingBlinded: 0,
        },
      ];
      (sdkWallet.listUnspents as any).mockResolvedValue(fake);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const out = await w.listUnspents();
      expect(sdkWallet.syncWallet).toHaveBeenCalled();
      expect(sdkWallet.refresh).toHaveBeenCalled();
      expect(out).toBe(fake);
    });

    describe('the most bitcoin one send can carry ("max")', () => {
      const plain = (btcAmount: number) => ({ utxo: { outpoint: { txid: 'a', vout: 0 }, btcAmount, colorable: false, exists: true }, rgbAllocations: [], pendingBlinded: 0 });
      const forAssets = { utxo: { outpoint: { txid: 'b', vout: 0 }, btcAmount: 1000, colorable: true, exists: true }, rgbAllocations: [], pendingBlinded: 0 };

      async function walletWith(spendable: number, unspents: unknown[]) {
        const { sdkWallet } = installAdapter();
        (sdkWallet.getBtcBalance as any).mockResolvedValue({ vanilla: { settled: spendable, future: spendable, spendable }, colored: { settled: 5000, future: 5000, spendable: 5000 } });
        (sdkWallet.listUnspents as any).mockResolvedValue(unspents);
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init({} as any);
        return w;
      }

      it('leaves the fee the confirm screen shows: amount and fee add up to the balance', async () => {
        const w = await walletWith(284518, [plain(284518), forAssets, forAssets]);
        const max = await w.maxBtcSendSats();
        expect(max).toBe(284518 - 155);
        expect(max + RgbWallet.estimateSendCost(NETWORK_RGB_TESTNET, 'tb1pexample').totalSats).toBe(284518);
      });

      it('leaves more when the send has to spend several outputs: each input adds to the fee', async () => {
        const w = await walletWith(30000, [plain(10000), plain(10000), plain(10000), forAssets]);
        // 54 + 3 x 59 vB at 1 sat/vB
        expect(await w.maxBtcSendSats()).toBe(30000 - 231);
      });

      it('leaves what the engine asked for on a device: 170 sats for two outputs into one (169 was refused)', async () => {
        const w = await walletWith(284208, [plain(10000), plain(274208), forAssets]);
        const max = await w.maxBtcSendSats();
        expect(284208 - max).toBeGreaterThanOrEqual(170);
        expect(max).toBe(284208 - 172);
      });

      it('does not count the outputs kept for assets as inputs', async () => {
        const w = await walletWith(10000, [plain(10000), forAssets, forAssets, forAssets, forAssets, forAssets]);
        expect(await w.maxBtcSendSats()).toBe(10000 - 155);
      });

      it('is zero when what is left after the fee is dust, and on an empty wallet', async () => {
        expect(await (await walletWith(700, [plain(700)])).maxBtcSendSats()).toBe(0);
        expect(await (await walletWith(0, [])).maxBtcSendSats()).toBe(0);
        expect(await (await walletWith(701, [plain(701)])).maxBtcSendSats()).toBe(546);
      });

      it('pays the fee rate of the network', () => {
        expect(RgbWallet.maxBtcSend(NETWORK_RGB_TESTNET, 100000, 1)).toBe(100000 - 155);
        expect(RgbWallet.maxBtcSend(NETWORK_RGB, 100000, 1)).toBe(100000 - 5 * 155);
        expect(RgbWallet.maxBtcSend(NETWORK_RGB, 100000, 3)).toBe(100000 - 5 * 231);
      });
    });

    describe('the fee of a bitcoin send, for the confirm screen', () => {
      const fee = (amount: number, plainOutputs: number[], network: typeof NETWORK_RGB | typeof NETWORK_RGB_TESTNET = NETWORK_RGB_TESTNET) => RgbWallet.btcSendFee(network, amount, plainOutputs);

      it('is the typical one when one output covers the amount and change comes back', () => {
        expect(fee(10000, [300000])).toBe(155);
        expect(fee(10000, [300000], NETWORK_RGB)).toBe(5 * 155);
        // The largest output is taken first: the small ones are not inputs.
        expect(fee(10000, [600, 300000, 700])).toBe(155);
      });

      it('grows with the outputs the amount needs', () => {
        // 54 + 2 x 58 + 43 for the change
        expect(fee(150000, [100000, 100000])).toBe(213);
        expect(fee(250000, [100000, 100000, 100000])).toBe(271);
      });

      it('is everything that is left when the rest is too small to come back as change: "max" adds up to the balance', () => {
        expect(fee(284363, [284518])).toBe(155);
        const max = RgbWallet.maxBtcSend(NETWORK_RGB_TESTNET, 284208, 2);
        expect(fee(max, [10000, 274208])).toBe(284208 - max);
        // 545 sats over the fee are not worth a change output: they go to the fee too.
        expect(fee(100000 - 112 - 43 - 545, [100000])).toBe(112 + 43 + 545);
        expect(fee(100000 - 112 - 43 - 546, [100000])).toBe(155);
      });

      it('is the typical one when the wallet cannot pay the amount at all (the send is refused elsewhere)', () => {
        expect(fee(5000, [1000])).toBe(155);
        expect(fee(5000, [])).toBe(155);
      });
    });

    // Test plan X9: rgb-lib never fails expired unpaid invoices by itself, so
    // their blinded UTXOs leaked until someone found the debug button. Every
    // sync now runs the expired-only fail pass (no recipient/txid → rgb-lib
    // touches expired WaitingCounterparty transfers only).
    it('sync auto-fails expired transfers (skipSync) and backs up when slots were freed', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.failTransfers as any).mockResolvedValue(true);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const before = (sdkWallet.vssBackup as any).mock.calls.length;
      await w.listUnspents();
      expect(sdkWallet.failTransfers).toHaveBeenCalledWith({ skipSync: true });
      await vi.waitFor(() => expect((sdkWallet.vssBackup as any).mock.calls.length).toBeGreaterThan(before));
    });

    it('sync does not back up when nothing expired', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.failTransfers as any).mockResolvedValue(false);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const before = (sdkWallet.vssBackup as any).mock.calls.length;
      await w.listUnspents();
      expect(sdkWallet.failTransfers).toHaveBeenCalledWith({ skipSync: true });
      await new Promise((r) => setTimeout(r, 20));
      expect((sdkWallet.vssBackup as any).mock.calls.length).toBe(before);
    });

    // A refresh is where an incoming transfer is accepted and where a sent one
    // is seen confirmed. Unless that is uploaded, the cloud copy still holds an
    // unpaid request, and a restore depends on the sender's file still being
    // on the transport server.
    it('a refresh that moved a transfer is a change: it is uploaded', async () => {
      const { sdkWallet } = installAdapter({ refresh: vi.fn().mockResolvedValue({ transfers: { 4: { updatedStatus: 'WaitingConfirmations' } } }) });
      (sdkWallet.failTransfers as any).mockResolvedValue(false);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const before = (sdkWallet.vssBackup as any).mock.calls.length;
      await w.listUnspents();
      await vi.waitFor(() => expect((sdkWallet.vssBackup as any).mock.calls.length).toBe(before + 1));
    });

    it('a refresh that moved nothing is not uploaded: a transfer that failed to refresh did not move', async () => {
      const { sdkWallet } = installAdapter({
        refresh: vi.fn().mockResolvedValue({ transfers: { 4: { failure: { name: 'ProxyError', message: 'no answer' } }, 5: {}, 6: { updatedStatus: null } } }),
      });
      (sdkWallet.failTransfers as any).mockResolvedValue(false);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const before = (sdkWallet.vssBackup as any).mock.calls.length;
      await w.listUnspents();
      await new Promise((r) => setTimeout(r, 20));
      expect((sdkWallet.vssBackup as any).mock.calls.length).toBe(before);
    });

    // WalletConnect's status calls refresh inside the engine, where the wallet
    // cannot see what moved. Its own refresh runs first, on the same turn.
    it('a refreshing call through the raw handle comes after a refresh by the wallet itself and the upload of what it moved', async () => {
      const order: string[] = [];
      const { sdkWallet } = installAdapter({
        refresh: vi.fn(async () => {
          order.push('refresh');
          return { transfers: { 1: { updatedStatus: 'Settled' } } };
        }),
      });
      (sdkWallet.failTransfers as any).mockResolvedValue(false);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      order.length = 0;
      (sdkWallet.vssBackup as any).mockImplementation(async () => {
        order.push('upload');
        return 2;
      });
      const answer = await w.runRefresh(async () => {
        order.push('call');
        return 'status';
      });
      expect(answer).toBe('status');
      expect(order).toEqual(['refresh', 'upload', 'call']);
    });

    it('a refreshing call through the raw handle is refused when the upload before it finds the cloud copy taken', async () => {
      const { sdkWallet } = installAdapter({ refresh: vi.fn().mockResolvedValue({ transfers: { 1: { updatedStatus: 'Settled' } } }) });
      (sdkWallet.failTransfers as any).mockResolvedValue(false);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      (sdkWallet.vssBackup as any).mockRejectedValue(Object.assign(new Error('The VSS backup changed'), { code: 'VSS_VERSION_CONFLICT' }));
      const call = vi.fn(async () => 'status');
      await expect(w.runRefresh(call)).rejects.toBeInstanceOf(RgbUsedElsewhereError);
      expect(call).not.toHaveBeenCalled();
    });

    it('failTransfers() reports true when the sync pass already freed the slots', async () => {
      const { sdkWallet } = installAdapter();
      // first call = the sync pass ({ skipSync: true }) frees something; the
      // explicit button call ({}) then finds nothing left.
      (sdkWallet.failTransfers as any).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await expect(w.failTransfers()).resolves.toBe(true);
      expect(sdkWallet.failTransfers).toHaveBeenNthCalledWith(1, { skipSync: true });
      expect(sdkWallet.failTransfers).toHaveBeenNthCalledWith(2, {});
    });
  });

  describe('prepareWallet', () => {
    // Mock unspents shape: a single non-colorable spendable output (so listUnspents
    // is non-empty) plus zero free colorable slots → triggers the top-up branch.
    const oneVanillaUnspent = [{ utxo: { outpoint: 'a:0', btcAmount: 5000, colorable: false, exists: true }, rgbAllocations: [], pendingBlinded: 0 }];
    const oneFreeColorable = [...oneVanillaUnspent, { utxo: { outpoint: 'b:0', btcAmount: 1000, colorable: true, exists: true }, rgbAllocations: [], pendingBlinded: 0 }];
    const threeFreeColorable = [
      ...oneVanillaUnspent,
      { utxo: { outpoint: 'c:0', btcAmount: 1000, colorable: true, exists: true }, rgbAllocations: [], pendingBlinded: 0 },
      { utxo: { outpoint: 'd:0', btcAmount: 1000, colorable: true, exists: true }, rgbAllocations: [], pendingBlinded: 0 },
      { utxo: { outpoint: 'e:0', btcAmount: 1000, colorable: true, exists: true }, rgbAllocations: [], pendingBlinded: 0 },
    ];

    it('testnet: skips the fee gate, tops up when free slots are scarce', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listUnspents as any).mockResolvedValue(oneFreeColorable);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.prepareWallet();
      expect(sdkWallet.estimateFeeRate).not.toHaveBeenCalled();
      expect(sdkWallet.createUtxos).toHaveBeenCalledWith({ upTo: true, num: 5, size: 1000, feeRate: 1 });
      expect(sdkWallet.vssBackup).toHaveBeenCalled();
    });

    it('skips top-up when there are already plenty of free slots', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listUnspents as any).mockResolvedValue(threeFreeColorable);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.prepareWallet();
      expect(sdkWallet.createUtxos).not.toHaveBeenCalled();
    });

    it('skips when the wallet has no spendable outputs at all', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listUnspents as any).mockResolvedValue([]);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.prepareWallet();
      expect(sdkWallet.createUtxos).not.toHaveBeenCalled();
    });

    it('mainnet: skips when network fees exceed the gate', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listUnspents as any).mockResolvedValue(oneFreeColorable);
      (sdkWallet.estimateFeeRate as any).mockResolvedValue(10); // > 3
      const w = new RgbWallet(NETWORK_RGB);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.prepareWallet();
      expect(sdkWallet.estimateFeeRate).toHaveBeenCalledWith(6);
      expect(sdkWallet.createUtxos).not.toHaveBeenCalled();
    });

    it('mainnet: proceeds when fees are at or below the gate', async () => {
      const { sdkWallet } = installAdapter();
      (sdkWallet.listUnspents as any).mockResolvedValue(oneFreeColorable);
      (sdkWallet.estimateFeeRate as any).mockResolvedValue(2); // ≤ 3
      const w = new RgbWallet(NETWORK_RGB);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.prepareWallet();
      // Mainnet defaultFeeRate is 5 (see RgbWallet.defaultFeeRate)
      expect(sdkWallet.createUtxos).toHaveBeenCalledWith({ upTo: true, num: 5, size: 1000, feeRate: 5 });
    });
  });

  /**
   * Backup-failure handling. The model these tests cover is documented in
   * .agents/rgb.md ("Cloud backup and the stop").
   *
   * The init() probe path: when restoreFromVss reports a "missing" error, we
   * don't trust that classification on its own — we create a candidate wallet
   * and call vssBackupInfo on it. The probe answer (combined with the
   * device-local "RGB_INITIALIZED" flag) determines whether we fresh-create,
   * throw RgbBackupServerUnreachableError, throw RgbBackupLostError, or
   * surface the original error.
   */
  describe('backup-failure handling', () => {
    describe('init probe', () => {
      it('throws RgbBackupServerUnreachableError when probe call itself fails', async () => {
        // restoreFromVss says "missing"; probe says nothing (throws). Without
        // the probe gate, the old code would have created a fresh wallet and
        // overwritten the user's real backup on the next mutation.
        const probeWallet = {
          vssBackupInfo: vi.fn().mockRejectedValue(new Error('connect ETIMEDOUT')),
          dispose: vi.fn().mockResolvedValue(undefined),
        } as unknown as IRgbWallet;
        const adapter: IRgbAdapter = {
          createWallet: vi.fn().mockResolvedValue(probeWallet),
          restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
          replaceFromVss: vi.fn(),
        };
        (globalThis as any).rgbAdapter = adapter;
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await expect(w.init(makeMemoryStorage())).rejects.toBeInstanceOf(RgbBackupServerUnreachableError);
        // Probe wallet was disposed — we don't keep dangling state.
        expect(probeWallet.dispose).toHaveBeenCalled();
      });

      it('restores once more when probe says backup exists, and surfaces a second failure', async () => {
        // A backup that shows up between the restore and the probe was
        // uploaded by another device with this seed: restore again. If that
        // fails too, the error is real — never a misleading fresh wallet.
        const probeWallet = {
          vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: true, backupRequired: false, serverVersion: 7 }),
          dispose: vi.fn().mockResolvedValue(undefined),
        } as unknown as IRgbWallet;
        const restoreErr = Object.assign(new Error('Rgb.RgbLibError.VssBackupNotFound'), { code: 'VssBackupNotFound' });
        const adapter: IRgbAdapter = {
          createWallet: vi.fn().mockResolvedValue(probeWallet),
          restoreFromVss: vi.fn().mockRejectedValue(restoreErr),
          replaceFromVss: vi.fn(),
        };
        (globalThis as any).rgbAdapter = adapter;
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await expect(w.init(makeMemoryStorage())).rejects.toBe(restoreErr);
        expect(adapter.restoreFromVss).toHaveBeenCalledTimes(2);
        expect(probeWallet.dispose).toHaveBeenCalledTimes(1);
      });

      it('throws RgbBackupLostError when device flag is set and probe says missing', async () => {
        // Hardest case: this device has used RGB before (flag set), but VSS
        // now reports no backup. Either the user nuked their VSS account or
        // something is very wrong server-side. Refuse to silently recreate.
        const probeWallet = {
          vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }),
          dispose: vi.fn().mockResolvedValue(undefined),
        } as unknown as IRgbWallet;
        const adapter: IRgbAdapter = {
          createWallet: vi.fn().mockResolvedValue(probeWallet),
          restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
          replaceFromVss: vi.fn(),
        };
        (globalThis as any).rgbAdapter = adapter;
        const storage = makeMemoryStorage({ [getRgbInitializedStorageKey(NETWORK_RGB_TESTNET)]: 'true' });
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await expect(w.init(storage)).rejects.toBeInstanceOf(RgbBackupLostError);
      });

      it('creates fresh wallet when probe says missing AND device has never initialized', async () => {
        // The genuine first-creation path — no flag set, server confirms no
        // backup. Same outcome as the old fall-back-on-missing behavior, but
        // now reached only after probe confirmation.
        const freshWallet = {
          vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }),
          vssBackup: vi.fn().mockResolvedValue(undefined),
          dispose: vi.fn().mockResolvedValue(undefined),
        } as unknown as IRgbWallet;
        const adapter: IRgbAdapter = {
          createWallet: vi.fn().mockResolvedValue(freshWallet),
          restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
          replaceFromVss: vi.fn(),
        };
        (globalThis as any).rgbAdapter = adapter;
        const storage = makeMemoryStorage();
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(storage);
        // The flag is set once the first backup is on the server — from then
        // on a probe-missing triggers RgbBackupLostError instead of silent
        // fresh creation. Not earlier: an empty wallet without a backup looks
        // like a new install on the next open.
        await vi.waitFor(() => expect(storage._data[getRgbInitializedStorageKey(NETWORK_RGB_TESTNET)]).toBe('true'));
        expect(freshWallet.vssBackup).toHaveBeenCalledTimes(1);
        // Fresh wallet was kept (not disposed) — caller will use it.
        expect(freshWallet.dispose).not.toHaveBeenCalled();
      });

      it('treats a "missing" probe throw as backupExists:false and fresh-creates when never initialized', async () => {
        // Web SDK throws (rather than returns) on a 404 from getObject. If
        // that throw matches isVssBackupMissing, the probe should treat it as
        // a confirmed "no backup" answer — not as "server unreachable".
        const probeWallet = {
          vssBackupInfo: vi.fn().mockRejectedValue(Object.assign(new Error('VSS backup not found'), { statusCode: 404 })),
          vssBackup: vi.fn().mockRejectedValue(new Error('network down')),
          dispose: vi.fn().mockResolvedValue(undefined),
        } as unknown as IRgbWallet;
        const adapter: IRgbAdapter = {
          createWallet: vi.fn().mockResolvedValue(probeWallet),
          restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
          replaceFromVss: vi.fn(),
        };
        (globalThis as any).rgbAdapter = adapter;
        const storage = makeMemoryStorage();
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(storage);
        // The first backup failed, so the flag stays unset: the next open of
        // this still empty wallet must create it again, not report a lost backup.
        await vi.waitFor(() => expect(probeWallet.vssBackup).toHaveBeenCalledTimes(1));
        expect(w.getBackupStatus().lastBackupError).not.toBeNull();
        expect(storage._data[getRgbInitializedStorageKey(NETWORK_RGB_TESTNET)]).toBeUndefined();
        // Candidate kept (not disposed) — caller will use it.
        expect(probeWallet.dispose).not.toHaveBeenCalled();
      });

      it('treats a "missing" probe throw as backupExists:false and throws RgbBackupLostError when device flag is set', async () => {
        const probeWallet = {
          vssBackupInfo: vi.fn().mockRejectedValue(Object.assign(new Error('Requested key not found.'), { statusCode: 404 })),
          dispose: vi.fn().mockResolvedValue(undefined),
        } as unknown as IRgbWallet;
        const adapter: IRgbAdapter = {
          createWallet: vi.fn().mockResolvedValue(probeWallet),
          restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
          replaceFromVss: vi.fn(),
        };
        (globalThis as any).rgbAdapter = adapter;
        const storage = makeMemoryStorage({ [getRgbInitializedStorageKey(NETWORK_RGB_TESTNET)]: 'true' });
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await expect(w.init(storage)).rejects.toBeInstanceOf(RgbBackupLostError);
      });

      it('does not invoke the probe at all when restoreFromVss succeeds', async () => {
        // Happy path — backup exists, restore succeeds, no probe needed. The
        // RGB_INITIALIZED flag is still set on the way out so a future
        // backup-loss is detectable.
        const { adapter, sdkWallet } = installAdapter();
        const storage = makeMemoryStorage();
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(storage);
        expect(adapter.createWallet).not.toHaveBeenCalled();
        // Asked once all the same: whether the cloud copy is this install's own.
        expect(sdkWallet.vssBackupInfo).toHaveBeenCalledOnce();
        expect(storage._data[getRgbInitializedStorageKey(NETWORK_RGB_TESTNET)]).toBe('true');
      });
    });

    // The engines describe a file they cannot read in their own terms: the
    // mobile one by the path of the picker's cache copy, the web one by its
    // function and package names.
    describe('a failed import of a backup file, in words for the user', () => {
      const NOT_A_BACKUP = 'This file is not an RGB backup, or it is damaged.';
      const OTHER_WALLET = 'This backup file was made with another recovery phrase or for another RGB network.';

      it('says that a file the mobile engine cannot read is not a backup, without its path', () => {
        const raw = 'InvalidFilePath(filePath: "/var/mobile/Containers/Data/Application/133D4275/Library/Caches/DocumentPicker/A48A20A0.rgbbackup")';
        expect(rgbBackupImportErrorText(new Error(raw))).toBe(NOT_A_BACKUP);
      });

      it('says the same for the error of the React Native bridge', () => {
        const bridged = Object.assign(new Error('RGB Lib operation failed'), { code: 'NATIVE_ERROR', cause: { code: 'RGB_LIB_InvalidFilePath' } });
        expect(rgbBackupImportErrorText(bridged)).toBe(NOT_A_BACKUP);
      });

      it('says the same for the text of the web engine', () => {
        const raw =
          'The backup cannot be read: it is damaged, not an exportBackup() file, or made with @utexo/rgb-lib-wasm 1.0.0-beta.7 or older, which 1.0.0-beta.8 cannot read. Restore such a wallet from VSS or its mnemonic instead';
        expect(rgbBackupImportErrorText(new Error(raw))).toBe(NOT_A_BACKUP);
      });

      it('says that a file encrypted for another wallet is of another recovery phrase or network', () => {
        expect(rgbBackupImportErrorText(new Error('WrongPassword'))).toBe(OTHER_WALLET);
        expect(rgbBackupImportErrorText(new Error('Wrong password'))).toBe(OTHER_WALLET);
        expect(rgbBackupImportErrorText(Object.assign(new Error('RGB Lib operation failed'), { code: 'NATIVE_ERROR', cause: { code: 'RGB_LIB_WrongPassword' } }))).toBe(OTHER_WALLET);
      });

      // The texts of @utexo/rgb-sdk-web (restoreError, checkOwner, checkProfile). The file's password comes from the
      // phrase and the network, so the first one is what a file of another phrase or network gets.
      it.each([
        'Wrong backup password',
        'The provided password is incorrect',
        'The backup belongs to another wallet: master fingerprint 0a1b2c3d, this config has 4e5f6a7b',
        'The backup is of a Testnet wallet, this config is Signet',
        'The backup has other account keys than this config',
      ])('says the same for the web engine\'s "%s"', (raw) => {
        expect(rgbBackupImportErrorText(new Error(raw))).toBe(OTHER_WALLET);
      });

      it('passes any other error on as it is', () => {
        expect(rgbBackupImportErrorText(new Error('No space left on device'))).toBe('No space left on device');
        expect(rgbBackupImportErrorText(undefined)).toBe('Unknown error.');
      });
    });

    const NO_BACKUP_SERVER = 'The RGB backup server cannot be reached right now. Check the connection and try again.';

    describe('a backup retry that failed, in words for the user', () => {
      // As kept in the ledger on iOS and in the extension with the backup server away.
      it('does not show what the engines answer when the backup server cannot be reached', () => {
        expect(rgbBackupErrorText({ kind: 'network', message: 'VSS server unreachable: VSS request failed' })).toBe(NO_BACKUP_SERVER);
        expect(rgbBackupErrorText({ kind: 'network', message: 'Backup store error: HTTP error: TypeError: Failed to fetch' })).toBe(NO_BACKUP_SERVER);
        // By the kind the ledger kept, whatever the wording: for an upload, a failed connection is the backup server's.
        expect(rgbBackupErrorText({ kind: 'network', message: 'The request timed out' })).toBe(NO_BACKUP_SERVER);
      });

      it('passes on any other reason, and falls back when there is none', () => {
        expect(rgbBackupErrorText({ kind: 'auth', message: 'The server refused the signature' })).toBe('The server refused the signature');
        expect(rgbBackupErrorText({ kind: 'unknown', message: '' })).toBe('Unknown error. Try again in a moment, or check your network.');
        expect(rgbBackupErrorText(null)).toBe('Unknown error. Try again in a moment, or check your network.');
        expect(rgbBackupErrorText(undefined)).toBe('Unknown error. Try again in a moment, or check your network.');
      });
    });

    describe('a failed operation, in words for the user', () => {
      const UNREACHABLE = 'The wallet cannot reach the bitcoin network right now. Check the connection.';

      it('does not show the stack trace the web engine answers with when its indexer does not answer', () => {
        // As seen in the extension, shortened.
        const raw =
          'Indexer error: Esplora async error: Reqwest(reqwest::Error { kind: Request, source: "JsValue(TypeError: Failed to fetch\\nTypeError: Failed to fetch\\n at A.fetch.A.__rgbLibNoStoreFetch (chrome-extension://abc/lz.popup.bundle.js:300:233507)\\n at chrome-extension://abc/d93b.wasm:wasm-function[8333]:0xf8bca0" })';
        expect(rgbErrorText(new Error(raw), 'Send failed')).toBe(UNREACHABLE);
      });

      it('says the same for an indexer it cannot use at all', () => {
        expect(rgbErrorText(new Error('Invalid indexer: not a valid esplora server'), 'Send failed')).toBe(UNREACHABLE);
      });

      it('and for one that sends the wallet away or is broken', () => {
        expect(rgbErrorText(new Error('Indexer error: Esplora async error: HttpResponse { status: 429, message: "rate limit exceeded" }'), 'Send failed')).toBe(UNREACHABLE);
        expect(rgbErrorText(new Error('Indexer error: Esplora async error: HttpResponse { status: 502, message: "Bad Gateway" }'), 'Send failed')).toBe(UNREACHABLE);
      });

      // Seen on Android with the network off, as the red line of Receive after "Update request".
      it('does not show what the mobile engine answers when the name of its indexer cannot be looked up', () => {
        const raw = 'details=Esplora error: Minreq(IoError(Custom { kind: Uncategorized, error: "failed to lookup address information: No address associated with hostname" }))';
        expect(rgbErrorText(Object.assign(new Error(raw), { name: 'WalletBackendError' }), 'Could not create a payment request')).toBe(UNREACHABLE);
      });

      it("reads the mobile bridge's error, which keeps the engine's code in the cause", () => {
        const bridged = Object.assign(new Error('RGB Lib operation failed'), { code: 'NATIVE_ERROR', cause: { code: 'RGB_LIB_InvalidIndexer' } });
        expect(rgbErrorText(bridged, 'Send failed')).toBe(UNREACHABLE);
      });

      it('passes on what the indexer answered about a transaction: that is a reason of its own', () => {
        const rejected = 'Indexer error: Esplora async error: HttpResponse { status: 400, message: "sendrawtransaction RPC error: min relay fee not met" }';
        expect(rgbErrorText(new Error(rejected), 'Send failed')).toBe(rejected);
      });

      it("says that the proxy of a request does not answer, in the web engine's wording and in the mobile bridge's", () => {
        const NO_PROXY = 'The transfer could not be handed over: the RGB proxy server named in this request does not answer. Check the connection, or ask the receiver for a new request.';
        expect(rgbErrorText(new Error('Invalid transport endpoints: no valid transport endpoints'), 'Send failed')).toBe(NO_PROXY);
        const bridged = Object.assign(new Error('RGB Lib operation failed'), { code: 'NATIVE_ERROR', cause: { code: 'RGB_LIB_InvalidTransportEndpoints' } });
        expect(rgbErrorText(bridged, 'Send failed')).toBe(NO_PROXY);
      });

      // Seen on iOS with the backup server away: the red line of Receive on a wallet that could not open read
      // "VSS server unreachable: VSS request failed".
      it('does not show what the engines answer when the backup server cannot be reached', () => {
        expect(rgbErrorText(new Error('VSS server unreachable: VSS request failed'), 'Could not create a payment request')).toBe(NO_BACKUP_SERVER);
        expect(rgbErrorText(new Error('VSS server unreachable: VSS request timed out'), 'Could not create a payment request')).toBe(NO_BACKUP_SERVER);
        // The wallet's own error for it.
        expect(rgbErrorText(new RgbBackupServerUnreachableError('no answer to the probe'), 'Could not create a payment request')).toBe(NO_BACKUP_SERVER);
        expect(rgbErrorText(Object.assign(new Error('request failed'), { code: 'VSS_NETWORK' }), 'Send failed')).toBe(NO_BACKUP_SERVER);
        // The web engine, as the extension's Receive showed it on a wallet that could not open.
        expect(rgbErrorText(new Error('Backup store error: HTTP error: TypeError: Failed to fetch'), 'Could not create a payment request')).toBe(NO_BACKUP_SERVER);
      });

      it('says that of the backup server only: another failed connection is passed on as it is', () => {
        expect(rgbErrorText(new Error('connection refused by the peer'), 'Send failed')).toBe('connection refused by the peer');
        // How any request that got no answer reads in Chrome: only the backup store's own is the backup server's.
        expect(rgbErrorText(new TypeError('Failed to fetch'), 'Send failed')).toBe('Failed to fetch');
        // A payment that went out and whose upload then failed has the server's failure as its cause, and its own text.
        const sent = Object.assign(new Error('Backup failed after broadcast: VSS server unreachable: VSS request failed'), {
          cause: Object.assign(new Error('VSS server unreachable: VSS request failed'), { code: 'VSS_NETWORK' }),
        });
        expect(rgbErrorText(sent, 'Send failed')).toBe(sent.message);
        // An answer of the backup server is not a server that cannot be reached.
        expect(rgbErrorText(new Error('Backup store error: HTTP error: status 500'), 'Send failed')).toBe('Backup store error: HTTP error: status 500');
      });

      // The red line of Receive when the wallet is being opened by another caller that does not come back in time.
      it('does not show the name of the lock a caller gave up waiting for', () => {
        expect(rgbErrorText(new Error('Timeout while waiting for rgb_testnet[0] lock'), 'Could not create a payment request')).toBe('The RGB wallet is still opening. Try again in a moment.');
      });

      it('passes on any other reason, and falls back when there is none', () => {
        expect(rgbErrorText(new Error('Not enough bitcoin for this amount and the network fee.'), 'Send failed')).toBe('Not enough bitcoin for this amount and the network fee.');
        expect(rgbErrorText(undefined, 'Send failed')).toBe('Send failed');
        expect(rgbErrorText({}, 'Send failed')).toBe('Send failed');
      });
    });

    describe('why a wallet did not open, in words for the user', () => {
      it("says the backup server cannot be reached, for the wallet's own error and for what the engines throw", () => {
        const unreachable = rgbOpenErrorText(new RgbBackupServerUnreachableError());
        expect(unreachable).toMatch(/backup server cannot be reached/);
        // The web engine, with the server blocked.
        expect(rgbOpenErrorText(new Error('Backup store error: HTTP error: TypeError: Failed to fetch'))).toBe(unreachable);
        // The mobile engine's code for the same.
        expect(rgbOpenErrorText(Object.assign(new Error('request failed'), { code: 'VSS_NETWORK' }))).toBe(unreachable);
      });

      it('says the cloud backup is gone, which no retry mends', () => {
        const lost = rgbOpenErrorText(new RgbBackupLostError());
        expect(lost).toMatch(/no longer on the backup server/);
        expect(lost).not.toBe(rgbOpenErrorText(new RgbBackupServerUnreachableError()));
      });

      it('says in plain words that the wallet is open in another window (the extension opens it in one page at a time)', () => {
        const inUse = Object.assign(new Error('This wallet is already open in another tab or instance; destroy it there first'), { code: 'WALLET_STORAGE_IN_USE' });
        const text = rgbOpenErrorText(inUse);
        expect(text).toBe('The RGB wallet is open in another window of this browser. It works in one window at a time: use it there, or close that window.');
        // The same failure after it crossed a message channel: only the text is left.
        expect(rgbOpenErrorText(new Error(inUse.message))).toBe(text);
        expect(rgbOpenErrorText(inUse.message)).toBe(text);
      });

      it('does not take a wait for the wallet that ran out for a network failure, although it is a "timeout"', () => {
        // What `lazyInitWallet` throws when another caller is still opening the wallet after 45 s.
        const text = rgbOpenErrorText(new Error('Timeout while waiting for rgb_testnet[0] lock'));
        expect(text).toBe('The RGB wallet is still opening. Try again in a moment.');
        expect(text).not.toBe(rgbOpenErrorText(new RgbBackupServerUnreachableError()));
        // A real timeout of the network is still one.
        expect(rgbOpenErrorText(new Error('Backup store error: request timeout'))).toBe(rgbOpenErrorText(new RgbBackupServerUnreachableError()));
      });

      it('passes on the reason of any other failure', () => {
        expect(rgbOpenErrorText(new Error('wasm module did not load'))).toBe('The RGB wallet could not be opened: wasm module did not load');
        expect(rgbOpenErrorText(undefined)).toBe('The RGB wallet could not be opened: unknown');
      });
    });

    describe('one seed on two installs', () => {
      const OURS = { backupExists: true, backupRequired: false, serverVersion: 4, knownVersion: 4 };
      const THEIRS = { backupExists: true, backupRequired: true, serverVersion: 5, knownVersion: 4 };
      const CONFLICT = () => Object.assign(new Error('The VSS backup changed since this wallet last uploaded or restored it (version 4)'), { code: 'VSS_VERSION_CONFLICT' });
      // Another install wrote the cloud copy: the version differs and the server refuses this install's upload.
      const foreign = (info: object = THEIRS) => ({ vssBackupInfo: vi.fn().mockResolvedValue(info), vssBackup: vi.fn().mockRejectedValue(CONFLICT()) });
      const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
      const deferred = <T>() => {
        let resolve!: (value: T) => void;
        let reject!: (reason: unknown) => void;
        const promise = new Promise<T>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        return { promise, resolve, reject };
      };

      async function open(overrides: Partial<IRgbWallet>, storage = makeMemoryStorage()) {
        const installed = installAdapter(overrides);
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(storage);
        return { ...installed, w, storage };
      }

      it('stops the wallet when the cloud copy is a version this install does not know', async () => {
        const { w, sdkWallet, storage } = await open(foreign());
        expect(w.isUsedElsewhere()).toBe(true);
        expect(w.getBackupStatus().lastBackupError?.kind).toBe('conflict');
        // Kept: the next start is stopped too, also when the server cannot be asked then.
        expect(JSON.parse(storage._data[getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)]).lastBackupError.kind).toBe('conflict');
        // The one upload that settled it; none after.
        expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();

        await expect(w.requestReceive()).rejects.toBeInstanceOf(RgbUsedElsewhereError);
        await expect(w.transferToken('rgb:asset', 1n, 'rgb:~/~/~/invoice')).rejects.toBeInstanceOf(RgbUsedElsewhereError);
        await expect(w.pay('tb1p...', 1000)).rejects.toBeInstanceOf(RgbUsedElsewhereError);
        await expect(w.createUtxos()).rejects.toBeInstanceOf(RgbUsedElsewhereError);
        await expect(w.issueAssetNia({ ticker: 'T', name: 'T', precision: 0, amounts: [1] })).rejects.toBeInstanceOf(RgbUsedElsewhereError);
        const viaRawHandle = vi.fn(async () => {});
        await expect(w.runChange(viaRawHandle)).rejects.toBeInstanceOf(RgbUsedElsewhereError);
        await expect(w.runRefresh(viaRawHandle)).rejects.toBeInstanceOf(RgbUsedElsewhereError);
        expect(viaRawHandle).not.toHaveBeenCalled();
        expect(sdkWallet.blindReceive).not.toHaveBeenCalled();
        expect(sdkWallet.send).not.toHaveBeenCalled();
        expect(sdkWallet.sendBtc).not.toHaveBeenCalled();

        // Reading still works, but nothing that changes state runs with it.
        await w.getOffchainBalance();
        await w.prepareWallet();
        expect(await w.retryBackup()).toBe(false);
        expect(sdkWallet.syncWallet).toHaveBeenCalled();
        expect(sdkWallet.refresh).not.toHaveBeenCalled();
        expect(sdkWallet.failTransfers).not.toHaveBeenCalled();
        expect(sdkWallet.createUtxos).not.toHaveBeenCalled();
        expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
      });

      it('stops a wallet that has local state but never uploaded or restored the cloud copy', async () => {
        const { w } = await open(foreign({ backupExists: true, backupRequired: true, serverVersion: 2, knownVersion: null }));
        expect(w.isUsedElsewhere()).toBe(true);
      });

      // The mobile engine records an upload before sending it and settles it on
      // the next upload; the version it reports in between is the old one.
      it('an upload of its own whose answer was lost is not another install: the next upload settles it', async () => {
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(THEIRS),
          vssBackup: vi.fn().mockResolvedValue(6),
          listUnspents: vi.fn().mockResolvedValue([{ utxo: { colorable: true }, rgbAllocations: [{}] }]),
        });
        expect(w.isUsedElsewhere()).toBe(false);
        expect(w.getBackupStatus()).toMatchObject({ pendingMutations: 0, lastBackupError: null });
        expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
        await w.prepareWallet();
        expect(sdkWallet.createUtxos).toHaveBeenCalledOnce();
      });

      it('a version this install does not know holds every change until the upload that settles it is answered; taken, they go on', async () => {
        const upload = deferred<number>();
        vi.useFakeTimers();
        try {
          const { sdkWallet } = installAdapter({ vssBackupInfo: vi.fn().mockResolvedValue(THEIRS), vssBackup: vi.fn().mockReturnValueOnce(upload.promise).mockResolvedValue(7) });
          const w = new RgbWallet(NETWORK_RGB_TESTNET);
          w.setSecret(MNEMONIC);
          const opening = w.init(makeMemoryStorage());
          // Opening does not wait for the upload for ever.
          await vi.advanceTimersByTimeAsync(60_000);
          await opening;
          const paying = w.pay('tb1p...', 1000);
          await w.getOffchainBalance();
          await vi.advanceTimersByTimeAsync(0);
          expect(sdkWallet.sendBtc).not.toHaveBeenCalled();
          expect(sdkWallet.refresh).not.toHaveBeenCalled();
          expect(sdkWallet.createUtxos).not.toHaveBeenCalled();

          upload.resolve(6);
          expect(await paying).toBe('btc-txid-abc');
          expect(w.isUsedElsewhere()).toBe(false);
          expect(w.getBackupStatus()).toMatchObject({ pendingMutations: 0, lastBackupError: null });
          w.dispose();
        } finally {
          vi.useRealTimers();
        }
      });

      it('refused, none of them is made', async () => {
        const upload = deferred<number>();
        vi.useFakeTimers();
        try {
          const { sdkWallet } = installAdapter({ vssBackupInfo: vi.fn().mockResolvedValue(THEIRS), vssBackup: vi.fn().mockReturnValue(upload.promise) });
          const w = new RgbWallet(NETWORK_RGB_TESTNET);
          w.setSecret(MNEMONIC);
          const opening = w.init(makeMemoryStorage());
          await vi.advanceTimersByTimeAsync(60_000);
          await opening;
          const paying = w.pay('tb1p...', 1000).catch((e) => e);
          const asking = w.requestReceive().catch((e) => e);

          upload.reject(CONFLICT());
          expect(await paying).toBeInstanceOf(RgbUsedElsewhereError);
          expect(await asking).toBeInstanceOf(RgbUsedElsewhereError);
          expect(w.isUsedElsewhere()).toBe(true);
          expect(sdkWallet.sendBtc).not.toHaveBeenCalled();
          expect(sdkWallet.blindReceive).not.toHaveBeenCalled();
          expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
          w.dispose();
        } finally {
          vi.useRealTimers();
        }
      });

      it('an answer about the versions that is older than an upload of ours that went through is dropped', async () => {
        const info = deferred<typeof THEIRS>();
        const storage = makeMemoryStorage({
          [getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)]: JSON.stringify({ pendingMutations: 1, lastBackupAt: null, lastBackupError: null }),
        });
        vi.useFakeTimers();
        try {
          const vssBackup = vi.fn().mockResolvedValueOnce(6).mockRejectedValue(new Error('connect ETIMEDOUT'));
          installAdapter({ vssBackupInfo: vi.fn().mockReturnValue(info.promise), vssBackup });
          const w = new RgbWallet(NETWORK_RGB_TESTNET);
          w.setSecret(MNEMONIC);
          const opening = w.init(storage);
          await vi.advanceTimersByTimeAsync(60_000);
          await opening;
          // The upload an earlier session left undone went through meanwhile.
          expect(vssBackup).toHaveBeenCalledOnce();
          expect(w.getBackupStatus().pendingMutations).toBe(0);

          info.resolve(THEIRS);
          await vi.advanceTimersByTimeAsync(60_000);
          expect(w.isUsedElsewhere()).toBe(false);
          expect(vssBackup).toHaveBeenCalledOnce();
          // An ordinary failed upload stays an ordinary failed upload.
          expect(await w.retryBackup()).toBe(false);
          expect(w.isUsedElsewhere()).toBe(false);
          w.dispose();
        } finally {
          vi.useRealTimers();
        }
      });

      // Opens with the answer about the versions still on its way (the wait for it is over).
      async function openBeforeTheAnswer(overrides: Partial<IRgbWallet>, storage = makeMemoryStorage()) {
        const installed = installAdapter(overrides);
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        const opening = w.init(storage);
        await vi.advanceTimersByTimeAsync(60_000);
        await opening;
        return { ...installed, w };
      }
      const leftUndone = () => makeMemoryStorage({ [getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)]: JSON.stringify({ pendingMutations: 1, lastBackupAt: null, lastBackupError: null }) });

      it('an answer that the cloud copy is ours does not lift a stop found after it was asked for', async () => {
        const info = deferred<typeof OURS>();
        vi.useFakeTimers();
        try {
          const { w, sdkWallet } = await openBeforeTheAnswer({
            vssBackupInfo: vi.fn().mockReturnValue(info.promise),
            vssBackup: vi.fn().mockRejectedValue(CONFLICT()),
            listUnspents: vi.fn().mockResolvedValue([{ utxo: { colorable: true }, rgbAllocations: [{}] }]),
          });
          expect(await w.retryBackup()).toBe(false);
          expect(w.isUsedElsewhere()).toBe(true);

          info.resolve(OURS);
          await vi.advanceTimersByTimeAsync(60_000);
          expect(w.isUsedElsewhere()).toBe(true);
          expect(sdkWallet.createUtxos).not.toHaveBeenCalled();
          w.dispose();
        } finally {
          vi.useRealTimers();
        }
      });

      it('the time of an upload in an earlier session says nothing about this one, whatever the clock shows', async () => {
        const storage = makeMemoryStorage({
          [getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)]: JSON.stringify({ pendingMutations: 0, lastBackupAt: Date.now() + 86_400_000, lastBackupError: null }),
        });
        const { w, sdkWallet } = await open(foreign(), storage);
        expect(w.isUsedElsewhere()).toBe(true);
        expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
      });

      it('an upload of ours that is taken while the answer about the versions waits its turn makes that answer out of date', async () => {
        const info = deferred<typeof THEIRS>();
        const first = deferred<number>();
        vi.useFakeTimers();
        try {
          const vssBackup = vi.fn().mockReturnValueOnce(first.promise).mockRejectedValue(new Error('connect ETIMEDOUT'));
          const { w } = await openBeforeTheAnswer({ vssBackupInfo: vi.fn().mockReturnValue(info.promise), vssBackup }, leftUndone());
          expect(vssBackup).toHaveBeenCalledOnce();
          info.resolve(THEIRS);
          await vi.advanceTimersByTimeAsync(0);
          first.resolve(6);
          await vi.advanceTimersByTimeAsync(60_000);
          expect(w.isUsedElsewhere()).toBe(false);
          expect(vssBackup).toHaveBeenCalledOnce();
          w.dispose();
        } finally {
          vi.useRealTimers();
        }
      });

      it('the upload that settles an unknown version waits for one already on its way', async () => {
        const info = deferred<typeof THEIRS>();
        const first = deferred<number>();
        const settling = deferred<number>();
        vi.useFakeTimers();
        try {
          const vssBackup = vi.fn().mockReturnValueOnce(first.promise).mockReturnValue(settling.promise);
          const { w } = await openBeforeTheAnswer({ vssBackupInfo: vi.fn().mockReturnValue(info.promise), vssBackup }, leftUndone());
          info.resolve(THEIRS);
          await vi.advanceTimersByTimeAsync(0);
          expect(vssBackup).toHaveBeenCalledOnce();
          // That one gets no answer, which says nothing about whose the copy is.
          first.reject(new Error('connect ETIMEDOUT'));
          await vi.advanceTimersByTimeAsync(0);
          expect(vssBackup).toHaveBeenCalledTimes(2);
          expect(w.isUsedElsewhere()).toBe(false);
          settling.reject(CONFLICT());
          await vi.advanceTimersByTimeAsync(0);
          expect(w.isUsedElsewhere()).toBe(true);
          w.dispose();
        } finally {
          vi.useRealTimers();
        }
      });

      it('a transfer whose upload got no answer and then a conflict is not called incomplete: its txid is kept', async () => {
        const { w } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          // The first upload may have reached the server; another install can have taken it from there.
          vssBackup: vi.fn().mockRejectedValueOnce(new Error('connect ETIMEDOUT')).mockRejectedValue(CONFLICT()),
          decodeRGBInvoice: vi.fn().mockResolvedValue({ recipientId: 'bcrt:utxob:x', assignment: {} }),
          send: vi.fn().mockResolvedValue({ txid: 'aa'.repeat(32) }),
        });
        vi.useFakeTimers();
        try {
          const sending = w.transferToken('rgb:asset', 5n, 'rgb:~/~/~/invoice').catch((e) => e);
          await vi.advanceTimersByTimeAsync(60_000);
          const error = await sending;
          expect(error.txid).toBe('aa'.repeat(32));
          expect(error.message).not.toMatch(/not completed/);
          expect(w.isUsedElsewhere()).toBe(true);
        } finally {
          vi.useRealTimers();
        }
      });

      describe('a bitcoin payment that went out although its upload did not', () => {
        it('refused as a conflict: sent, and RGB is paused here', async () => {
          const { w, sdkWallet } = await open({
            vssBackupInfo: vi.fn().mockResolvedValue(OURS),
            vssBackup: vi.fn().mockRejectedValue(CONFLICT()),
            sendBtc: vi.fn().mockResolvedValue('bb'.repeat(32)),
          });
          const error = await w.pay('tb1p...', 1000).catch((e) => e);
          expect(sdkWallet.sendBtc).toHaveBeenCalledOnce();
          expect(sentButNotBackedUp(error)).toEqual({ txid: 'bb'.repeat(32), paused: true });
          expect(w.isUsedElsewhere()).toBe(true);
        });

        it('left without an answer: sent, and the backup is worth another try', async () => {
          const { w } = await open({
            vssBackupInfo: vi.fn().mockResolvedValue(OURS),
            vssBackup: vi.fn().mockRejectedValue(new Error('connect ETIMEDOUT')),
            sendBtc: vi.fn().mockResolvedValue('bb'.repeat(32)),
          });
          vi.useFakeTimers();
          try {
            const paying = w.pay('tb1p...', 1000).catch((e) => e);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(sentButNotBackedUp(await paying)).toEqual({ txid: 'bb'.repeat(32), paused: false });
            expect(w.isUsedElsewhere()).toBe(false);
          } finally {
            vi.useRealTimers();
          }
        });

        it('a payment that never went out is not read as sent', async () => {
          const { w } = await open(foreign());
          expect(sentButNotBackedUp(await w.pay('tb1p...', 1000).catch((e) => e))).toBeUndefined();
          expect(sentButNotBackedUp(new Error('Insufficient funds'))).toBeUndefined();
          expect(sentButNotBackedUp(Object.assign(new Error('odd'), { txid: '' }))).toBeUndefined();
          expect(sentButNotBackedUp(Object.assign(new Error('odd'), { txid: 5 }))).toBeUndefined();
          expect(sentButNotBackedUp(undefined)).toBeUndefined();
          expect(sentButNotBackedUp('failed')).toBeUndefined();
        });

        it('says that the payment went out and what to do now', () => {
          expect(RGB_SENT_BUT_PAUSED_MESSAGE).toMatch(/^The payment was sent\./);
          expect(RGB_SENT_BUT_PAUSED_MESSAGE).toContain(RGB_USED_ELSEWHERE_MESSAGE);
        });
      });

      it('a version this install does not know stays a stop when the upload that would settle it gets no answer', async () => {
        const { w } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(THEIRS), vssBackup: vi.fn().mockRejectedValue(new Error('connect ETIMEDOUT')) });
        expect(w.isUsedElsewhere()).toBe(true);
      });

      it('lets the wallet work when the cloud copy is its own, and forgets a conflict an earlier session recorded', async () => {
        const storage = makeMemoryStorage({
          [getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)]: JSON.stringify({ pendingMutations: 0, lastBackupAt: null, lastBackupError: { kind: 'conflict', at: 1, message: 'old' } }),
        });
        const { w, sdkWallet } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(OURS) }, storage);
        expect(w.isUsedElsewhere()).toBe(false);
        expect(w.getBackupStatus().lastBackupError).toBeNull();
        await w.requestReceive();
        expect(sdkWallet.blindReceive).toHaveBeenCalledOnce();
      });

      it('keeps a conflict an earlier session recorded while the server cannot be asked', async () => {
        const storage = makeMemoryStorage({
          [getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)]: JSON.stringify({ pendingMutations: 1, lastBackupAt: null, lastBackupError: { kind: 'conflict', at: 1, message: 'old' } }),
        });
        const { w, sdkWallet } = await open({ vssBackupInfo: vi.fn().mockRejectedValue(new Error('connect ETIMEDOUT')) }, storage);
        expect(w.isUsedElsewhere()).toBe(true);
        expect(sdkWallet.vssBackup).not.toHaveBeenCalled();
      });

      it('keeps a conflict an earlier session recorded when the answer does not say whose the cloud copy is', async () => {
        const storage = makeMemoryStorage({
          [getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)]: JSON.stringify({ pendingMutations: 1, lastBackupAt: null, lastBackupError: { kind: 'conflict', at: 1, message: 'old' } }),
        });
        const { w, sdkWallet } = await open({ vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: true, backupRequired: false, serverVersion: 7 }) }, storage);
        expect(w.isUsedElsewhere()).toBe(true);
        expect(sdkWallet.vssBackup).not.toHaveBeenCalled();
      });

      // Nothing to take from the cloud, so staying stopped would have no way out.
      it('forgets a conflict an earlier session recorded when the server no longer has a cloud copy', async () => {
        const storage = makeMemoryStorage({
          [getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)]: JSON.stringify({ pendingMutations: 0, lastBackupAt: null, lastBackupError: { kind: 'conflict', at: 1, message: 'old' } }),
        });
        const { w } = await open({ vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: true, serverVersion: null, knownVersion: 4 }) }, storage);
        expect(w.isUsedElsewhere()).toBe(false);
      });

      it('with the server unreachable the wallet works, but makes no transaction on its own', async () => {
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockRejectedValue(new Error('connect ETIMEDOUT')),
          listUnspents: vi.fn().mockResolvedValue([{ utxo: { colorable: false }, rgbAllocations: [] }]),
        });
        expect(w.isUsedElsewhere()).toBe(false);
        await w.prepareWallet();
        expect(sdkWallet.createUtxos).not.toHaveBeenCalled();
        await w.requestReceive();
        expect(sdkWallet.blindReceive).toHaveBeenCalledOnce();
      });

      it('does not judge an adapter that reports no known version', async () => {
        const { w } = await open({ vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: true, backupRequired: false, serverVersion: 7 }) });
        expect(w.isUsedElsewhere()).toBe(false);
      });

      it.each([
        ['the mobile engine', Object.assign(new Error('The VSS backup changed since this wallet last uploaded or restored it (version 4)'), { code: 'VSS_VERSION_CONFLICT' })],
        ['the web engine', Object.assign(new Error('BackupStoreVersionConflict: Backup store version conflict'), { code: 'NATIVE_ERROR' })],
      ])('an upload refused as a conflict by %s stops the wallet', async (_engine, conflict) => {
        const { w, sdkWallet } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(OURS), vssBackup: vi.fn().mockRejectedValue(conflict) });
        expect(w.isUsedElsewhere()).toBe(false);
        // The request is made and its upload is refused. It is not handed out:
        // the cloud copy does not know it, and this wallet no longer refreshes.
        await expect(w.requestReceive()).rejects.toBeInstanceOf(RgbUsedElsewhereError);
        expect(w.isUsedElsewhere()).toBe(true);
        await expect(w.requestReceive()).rejects.toBeInstanceOf(RgbUsedElsewhereError);
        expect(sdkWallet.blindReceive).toHaveBeenCalledOnce();
      });

      it('issuing an asset whose upload is refused as a conflict says the wallet is used elsewhere', async () => {
        const { w } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(OURS), vssBackup: vi.fn().mockRejectedValue(CONFLICT()) });
        await expect(w.issueAssetNia({ ticker: 'T', name: 'T', precision: 0, amounts: [1] })).rejects.toBeInstanceOf(RgbUsedElsewhereError);
      });

      it('the automatic createUtxos still runs when the cloud copy is found to be ours after opening stopped waiting', async () => {
        const info = deferred<typeof OURS>();
        vi.useFakeTimers();
        try {
          const installed = installAdapter({
            vssBackupInfo: vi.fn().mockReturnValue(info.promise),
            listUnspents: vi.fn().mockResolvedValue([{ utxo: { colorable: true }, rgbAllocations: [{}] }]),
          });
          const w = new RgbWallet(NETWORK_RGB_TESTNET);
          w.setSecret(MNEMONIC);
          const opening = w.init(makeMemoryStorage());
          await vi.advanceTimersByTimeAsync(60_000);
          await opening;
          expect(installed.sdkWallet.createUtxos).not.toHaveBeenCalled();
          info.resolve(OURS);
          await vi.advanceTimersByTimeAsync(60_000);
          expect(installed.sdkWallet.createUtxos).toHaveBeenCalledOnce();
          w.dispose();
        } finally {
          vi.useRealTimers();
        }
      });

      it('an upload queued behind one that is refused as a conflict does not run, and does not lift the stop', async () => {
        const first = deferred<number>();
        const vssBackup = vi.fn().mockReturnValueOnce(first.promise).mockRejectedValue(new Error('connect ETIMEDOUT'));
        const { w } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(OURS), vssBackup });
        const uploads = [w.retryBackup(), w.retryBackup()];
        await flush();
        first.reject(CONFLICT());
        expect(await Promise.all(uploads)).toEqual([false, false]);
        expect(vssBackup).toHaveBeenCalledOnce();
        expect(w.isUsedElsewhere()).toBe(true);
      });

      it('a change queued behind an upload that is refused as a conflict is not made', async () => {
        const first = deferred<number>();
        const vssBackup = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(9);
        const { w, sdkWallet } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(OURS), vssBackup });
        const retry = w.retryBackup();
        const creating = w.createUtxos().catch((e) => e);
        await flush();
        expect(sdkWallet.createUtxos).not.toHaveBeenCalled();
        first.reject(CONFLICT());
        expect(await retry).toBe(false);
        expect(await creating).toBeInstanceOf(RgbUsedElsewhereError);
        expect(sdkWallet.createUtxos).not.toHaveBeenCalled();
        expect(vssBackup).toHaveBeenCalledOnce();
        expect(w.isUsedElsewhere()).toBe(true);
      });

      it('a change and its upload are one step: the next change starts when that upload is answered', async () => {
        const upload = deferred<number>();
        const { w, sdkWallet } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(OURS), vssBackup: vi.fn().mockReturnValueOnce(upload.promise).mockResolvedValue(9) });
        const issuing = w.issueAssetNia({ ticker: 'T', name: 'T', precision: 0, amounts: [1] });
        const asking = w.requestReceive();
        await flush();
        expect(sdkWallet.issueAssetNia).toHaveBeenCalledOnce();
        expect(sdkWallet.listTransfers).not.toHaveBeenCalled();
        expect(sdkWallet.blindReceive).not.toHaveBeenCalled();
        expect(w.canRefresh()).toBe(false);
        // Counted before its upload, so a wallet killed here opens with the warning.
        expect(w.getBackupStatus().pendingMutations).toBe(1);

        upload.resolve(8);
        await issuing;
        await asking;
        expect(sdkWallet.blindReceive).toHaveBeenCalledOnce();
        expect(sdkWallet.vssBackup).toHaveBeenCalledTimes(2);
        expect(w.getBackupStatus().pendingMutations).toBe(0);
        expect(w.canRefresh()).toBe(true);
      });

      // Seen on iOS: opened within seconds of the app's start, Receive stood under "Backup pending / 1 change is
      // syncing to backup" for two seconds, and made nothing. After every start the wallet asks the engine for more
      // outputs, and with all of them in use the engine makes none: that question was the "1 change".
      const everyOutputInUse = [{ utxo: { outpoint: 'a:0', btcAmount: 1000, colorable: true, exists: true }, rgbAllocations: [{}], pendingBlinded: 0 }];
      const storedCount = (storage: { _data: Record<string, string> }) => JSON.parse(storage._data[getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)]).pendingMutations;

      it('the top-up of outputs after a start is counted in storage and is not shown as pending while the engine is asked', async () => {
        const engine = deferred<number>();
        const { w, sdkWallet, storage } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          listUnspents: vi.fn().mockResolvedValue(everyOutputInUse),
          createUtxos: vi.fn().mockReturnValue(engine.promise),
        });
        const preparing = w.prepareWallet();
        await vi.waitFor(() => expect(sdkWallet.createUtxos).toHaveBeenCalledOnce());
        // A wallet killed here opens with the warning.
        expect(storedCount(storage)).toBe(1);
        // Nothing is said while it is not known that anything changes.
        expect(w.getBackupStatus().pendingMutations).toBe(0);

        engine.reject(new Error('AllocationsAlreadyAvailable'));
        await preparing;
        expect(w.getBackupStatus().pendingMutations).toBe(0);
        expect(storedCount(storage)).toBe(0);
        expect(sdkWallet.vssBackup).not.toHaveBeenCalled();
      });

      it('a top-up that made outputs is shown as pending while its upload is under way', async () => {
        const engine = deferred<number>();
        const upload = deferred<number>();
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          listUnspents: vi.fn().mockResolvedValue(everyOutputInUse),
          createUtxos: vi.fn().mockReturnValue(engine.promise),
          vssBackup: vi.fn().mockReturnValue(upload.promise),
        });
        const preparing = w.prepareWallet();
        await vi.waitFor(() => expect(sdkWallet.createUtxos).toHaveBeenCalledOnce());
        expect(w.getBackupStatus().pendingMutations).toBe(0);
        engine.resolve(2);
        await vi.waitFor(() => expect(sdkWallet.vssBackup).toHaveBeenCalledOnce());
        expect(w.getBackupStatus().pendingMutations).toBe(1);
        upload.resolve(5);
        await preparing;
        expect(w.getBackupStatus().pendingMutations).toBe(0);
      });

      // If the engine never answers after a payment went out, the count is all that tells the user the cloud copy is
      // behind. Only the wallet's own top-up is kept back.
      it('a change the user started is shown as pending from the moment the engine is asked', async () => {
        const engine = deferred<number>();
        const { w, storage } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(OURS), createUtxos: vi.fn().mockReturnValue(engine.promise) });
        const making = w.createUtxos();
        await flush();
        expect(storedCount(storage)).toBe(1);
        expect(w.getBackupStatus().pendingMutations).toBe(1);
        engine.reject(new Error('InsufficientBitcoins'));
        await expect(making).rejects.toThrow('InsufficientBitcoins');
        expect(w.getBackupStatus().pendingMutations).toBe(0);
      });

      it('a top-up refused before it starts hides nothing: the count of the change before it stays shown', async () => {
        const unspents = deferred<typeof everyOutputInUse>();
        const { w, sdkWallet, storage } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          vssBackup: vi.fn().mockRejectedValue(CONFLICT()),
          listUnspents: vi.fn().mockReturnValue(unspents.promise),
        });
        // The top-up has looked and waits for the list of outputs; the user's change is refused its upload meanwhile.
        const preparing = w.prepareWallet();
        await flush();
        await w.createUtxos();
        expect(w.isUsedElsewhere()).toBe(true);
        expect(w.getBackupStatus().pendingMutations).toBe(1);

        unspents.resolve(everyOutputInUse);
        await preparing;
        // Refused on its turn: nothing asked of the engine, nothing counted, nothing taken off what is shown.
        expect(sdkWallet.createUtxos).toHaveBeenCalledOnce();
        expect(storedCount(storage)).toBe(1);
        expect(w.getBackupStatus().pendingMutations).toBe(1);
      });

      it('a change that waits for its upload stays shown while the top-up is asked of the engine', async () => {
        const engine = deferred<number>();
        const { w, sdkWallet, storage } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          listUnspents: vi.fn().mockResolvedValue(everyOutputInUse),
          createUtxos: vi.fn().mockResolvedValueOnce(1).mockReturnValue(engine.promise),
          vssBackup: vi.fn().mockRejectedValue(new Error('Network request failed')),
        });
        await w.createUtxos();
        expect(w.getBackupStatus().pendingMutations).toBe(1);

        const preparing = w.prepareWallet();
        await vi.waitFor(() => expect(sdkWallet.createUtxos).toHaveBeenCalledTimes(2));
        expect(storedCount(storage)).toBe(2);
        expect(w.getBackupStatus().pendingMutations).toBe(1);
        engine.reject(new Error('AllocationsAlreadyAvailable'));
        await preparing;
        expect(storedCount(storage)).toBe(1);
        expect(w.getBackupStatus().pendingMutations).toBe(1);
      });

      it('handing out an open request, or freeing nothing, leaves nothing waiting for an upload', async () => {
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          failTransfers: vi.fn().mockResolvedValue(false),
          listTransfers: vi
            .fn()
            .mockResolvedValue([
              { status: 'WaitingCounterparty', kind: 'ReceiveBlind', recipientId: 'utxob:abc', invoiceString: 'rgb:blind-invoice', expiration: Math.floor(Date.now() / 1000) + 86_400 },
            ]),
        });
        // The wallet's own request (the engine's stand-in answers every request with the text `rgb:blind-invoice`).
        await w.requestReceive();
        expect(sdkWallet.blindReceive).toHaveBeenCalledOnce();
        const uploads = (sdkWallet.vssBackup as ReturnType<typeof vi.fn>).mock.calls.length;
        expect((await w.requestReceive()).invoice).toBe('rgb:blind-invoice');
        expect(sdkWallet.blindReceive).toHaveBeenCalledOnce();
        expect(await w.failTransfers()).toBe(false);
        expect(w.getBackupStatus().pendingMutations).toBe(0);
        expect(sdkWallet.vssBackup).toHaveBeenCalledTimes(uploads);
      });

      it('a change that cannot start soon is refused, and is not made when its turn comes', async () => {
        const probe = deferred<number>();
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          vssBackup: vi.fn().mockReturnValue(probe.promise),
          decodeRGBInvoice: vi.fn().mockResolvedValue({ recipientId: 'bcrt:utxob:x', assignment: {} }),
        });
        vi.useFakeTimers();
        try {
          // The send screen's upload before a send, with a server that does not answer.
          const backing = w.retryBackup();
          const paying = w.pay('tb1p...', 1000).catch((e) => e);
          const sending = w.transferToken('rgb:asset', 5n, 'rgb:~/~/~/invoice').catch((e) => e);
          await vi.advanceTimersByTimeAsync(60_000);
          expect(await paying).toBeInstanceOf(RgbWalletBusyError);
          expect(await sending).toBeInstanceOf(RgbWalletBusyError);

          // The server answers after all: what was given up on stays undone.
          probe.resolve(5);
          expect(await backing).toBe(true);
          await vi.advanceTimersByTimeAsync(60_000);
          expect(sdkWallet.sendBtc).not.toHaveBeenCalled();
          expect(sdkWallet.send).not.toHaveBeenCalled();
          expect(w.getBackupStatus().pendingMutations).toBe(0);
          expect(w.canRefresh()).toBe(true);
          w.dispose();
        } finally {
          vi.useRealTimers();
        }
      });

      it('readers of the balance do not wait for the upload of what a refresh freed', async () => {
        const upload = deferred<number>();
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          failTransfers: vi.fn().mockResolvedValue(true),
          vssBackup: vi.fn().mockReturnValue(upload.promise),
        });
        expect(await w.getOffchainBalance()).toBe(100);
        expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
        // Still one step: nothing else changes the wallet until that upload is answered.
        expect(w.canRefresh()).toBe(false);
        expect(w.getBackupStatus().pendingMutations).toBe(1);
        upload.resolve(5);
        await flush();
        expect(w.canRefresh()).toBe(true);
        expect(w.getBackupStatus().pendingMutations).toBe(0);
      });

      it('outputs made for a transfer that the engine then refuses are still uploaded', async () => {
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          decodeRGBInvoice: vi.fn().mockResolvedValue({ recipientId: 'bcrt:utxob:x', assignment: {} }),
          send: vi.fn().mockRejectedValueOnce(new Error('InsufficientAllocationSlots')).mockRejectedValue(new Error('InsufficientBitcoins')),
        });
        const uploads = (sdkWallet.vssBackup as ReturnType<typeof vi.fn>).mock.calls.length;
        await expect(w.transferToken('rgb:asset', 5n, 'rgb:~/~/~/invoice')).rejects.toThrow(/Not enough bitcoin/);
        expect(sdkWallet.createUtxos).toHaveBeenCalledOnce();
        await flush();
        expect(sdkWallet.vssBackup).toHaveBeenCalledTimes(uploads + 1);
        expect(w.getBackupStatus().pendingMutations).toBe(0);
      });

      it.each(['taken', 'refused'])('a change still waiting when the wallet is closed is not made, and a closed wallet writes nothing (upload %s)', async (answer) => {
        const first = deferred<number>();
        const { w, sdkWallet, storage } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(OURS), vssBackup: vi.fn().mockReturnValue(first.promise) });
        const backing = w.retryBackup();
        const paying = w.pay('tb1p...', 1000).catch((e) => e);
        const backingAgain = w.retryBackup();
        await flush();
        w.dispose();
        // A wipe closes the wallets and then clears the storage.
        for (const key of Object.keys(storage._data)) delete storage._data[key];
        if (answer === 'taken') first.resolve(5);
        else first.reject(CONFLICT());
        expect(await backing).toBe(answer === 'taken');
        expect((await paying).message).toMatch(/closed/);
        expect(await backingAgain).toBe(false);
        expect(sdkWallet.sendBtc).not.toHaveBeenCalled();
        expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
        // Nothing of the closed wallet comes back into it for the next one.
        expect(storage._data).toEqual({});
      });

      it('the cloud copy is not taken into a wallet that was closed while that waited', async () => {
        const first = deferred<number>();
        const { w, adapter } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(OURS), vssBackup: vi.fn().mockReturnValue(first.promise) });
        const backing = w.retryBackup();
        const importing = w.runAndClose(async () => 'a backup file put in its place');
        const restoring = w.restoreFromCloud().catch((e) => e);
        first.resolve(5);
        await backing;
        await importing;
        expect((await restoring).message).toMatch(/closed/);
        expect(adapter.replaceFromVss).not.toHaveBeenCalled();
      });

      it('what replaces the engine from outside takes its turn in the queue, and nothing waiting behind it runs on the engine that is gone', async () => {
        const first = deferred<number>();
        const { w, sdkWallet } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(OURS), vssBackup: vi.fn().mockReturnValue(first.promise) });
        const backing = w.retryBackup();
        const replace = vi.fn(async () => 'replaced');
        const importing = w.runAndClose(replace);
        const preparing = w.createUtxos().catch((e) => e);
        await flush();
        expect(replace).not.toHaveBeenCalled();
        first.resolve(5);
        expect(await backing).toBe(true);
        expect(await importing).toBe('replaced');
        expect((await preparing).message).toMatch(/closed/);
        expect(sdkWallet.createUtxos).not.toHaveBeenCalled();
      });

      it('a change the engine refuses is not counted as waiting for an upload', async () => {
        const { w, sdkWallet } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(OURS), createUtxos: vi.fn().mockRejectedValue(new Error('InsufficientBitcoins')) });
        const uploads = (sdkWallet.vssBackup as ReturnType<typeof vi.fn>).mock.calls.length;
        await expect(w.createUtxos()).rejects.toThrow('InsufficientBitcoins');
        expect(w.getBackupStatus().pendingMutations).toBe(0);
        expect(sdkWallet.vssBackup).toHaveBeenCalledTimes(uploads);
        expect(w.canRefresh()).toBe(true);
      });

      it('an upload asked for during a transfer waits for the transfer and its own upload: it cannot carry the transfer to the cloud first', async () => {
        const handing = deferred<{ txid: string }>();
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          vssBackup: vi.fn().mockRejectedValue(CONFLICT()),
          decodeRGBInvoice: vi.fn().mockResolvedValue({ recipientId: 'bcrt:utxob:x', assignment: {} }),
          send: vi.fn().mockReturnValue(handing.promise),
        });
        const sending = w.transferToken('rgb:asset', 5n, 'rgb:~/~/~/invoice').catch((e) => e);
        await flush();
        expect(sdkWallet.send).toHaveBeenCalledOnce();
        const retry = w.retryBackup();
        await flush();
        expect(sdkWallet.vssBackup).not.toHaveBeenCalled();

        handing.resolve({ txid: 'aa'.repeat(32) });
        const error = await sending;
        // The first upload after the send is the send's own. Refused, the cloud copy holds nothing of it.
        expect(error).toBeInstanceOf(RgbUsedElsewhereError);
        expect(error.message).toMatch(/not completed/);
        expect(await retry).toBe(false);
        expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
      });

      it('a send that was reading the request when the wallet was stopped is not made', async () => {
        const decoded = deferred<unknown>();
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          vssBackup: vi.fn().mockRejectedValue(CONFLICT()),
          decodeRGBInvoice: vi.fn().mockReturnValue(decoded.promise),
          send: vi.fn().mockResolvedValue({ txid: 'aa'.repeat(32) }),
        });
        const sending = w.transferToken('rgb:asset', 5n, 'rgb:~/~/~/invoice').catch((e) => e);
        await flush();
        await w.retryBackup();
        decoded.resolve({ recipientId: 'bcrt:utxob:x', assignment: {} });
        expect(await sending).toBeInstanceOf(RgbUsedElsewhereError);
        expect(sdkWallet.send).not.toHaveBeenCalled();
      });

      it('the automatic createUtxos does not run when the wallet is stopped while it was looking at the outputs', async () => {
        const unspents = deferred<unknown[]>();
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          vssBackup: vi.fn().mockRejectedValue(CONFLICT()),
          listUnspents: vi.fn().mockReturnValue(unspents.promise),
        });
        const preparing = w.prepareWallet();
        await flush();
        expect(sdkWallet.listUnspents).toHaveBeenCalledOnce();
        await w.retryBackup();
        expect(w.isUsedElsewhere()).toBe(true);
        unspents.resolve([{ utxo: { colorable: true }, rgbAllocations: [{}] }]);
        await preparing;
        expect(sdkWallet.createUtxos).not.toHaveBeenCalled();
      });

      it('nothing refreshes a transfer until its upload is answered; refused as a conflict, it is not completed', async () => {
        const upload = deferred<number>();
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          vssBackup: vi.fn().mockReturnValue(upload.promise),
          decodeRGBInvoice: vi.fn().mockResolvedValue({ recipientId: 'bcrt:utxob:x', assignment: {} }),
          send: vi.fn().mockResolvedValue({ txid: 'aa'.repeat(32) }),
        });
        vi.useFakeTimers();
        try {
          const sending = w.transferToken('rgb:asset', 5n, 'rgb:~/~/~/invoice').catch((e) => e);
          await vi.advanceTimersByTimeAsync(0);
          expect(sdkWallet.send).toHaveBeenCalledOnce();
          const refreshes = (sdkWallet.refresh as ReturnType<typeof vi.fn>).mock.calls.length;
          const syncs = (sdkWallet.syncWallet as ReturnType<typeof vi.fn>).mock.calls.length;
          // The screens keep asking for the balance, and the loop that follows a sent transfer would have turned.
          await vi.advanceTimersByTimeAsync(60_000);
          await w.getOffchainBalance();
          expect((sdkWallet.syncWallet as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(syncs);
          expect(sdkWallet.refresh).toHaveBeenCalledTimes(refreshes);

          upload.reject(CONFLICT());
          const error = await sending;
          expect(error).toBeInstanceOf(RgbUsedElsewhereError);
          expect(error.message).toMatch(/not completed/);
          await vi.advanceTimersByTimeAsync(60_000);
          expect(sdkWallet.refresh).toHaveBeenCalledTimes(refreshes);
        } finally {
          vi.useRealTimers();
        }
      });

      it('the loop that follows an earlier transfer does not refresh while the next one is being handed over', async () => {
        const second = deferred<{ txid: string }>();
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          decodeRGBInvoice: vi.fn().mockResolvedValue({ recipientId: 'bcrt:utxob:x', assignment: {} }),
          send: vi
            .fn()
            .mockResolvedValueOnce({ txid: 'aa'.repeat(32) })
            .mockReturnValue(second.promise),
          listTransfers: vi.fn().mockResolvedValue([{ txid: 'aa'.repeat(32), kind: 'Send', status: 'WaitingCounterparty' }]),
        });
        vi.useFakeTimers();
        try {
          await w.transferToken('rgb:asset', 5n, 'rgb:~/~/~/invoice');
          const sending = w.transferToken('rgb:asset', 5n, 'rgb:~/~/~/invoice').catch((e) => e);
          await vi.advanceTimersByTimeAsync(0);
          expect(sdkWallet.send).toHaveBeenCalledTimes(2);
          const refreshes = (sdkWallet.refresh as ReturnType<typeof vi.fn>).mock.calls.length;
          // The engine runs its calls in turn: a refresh asked for now runs right after this send, before its upload.
          await vi.advanceTimersByTimeAsync(30_000);
          expect(sdkWallet.refresh).toHaveBeenCalledTimes(refreshes);

          second.resolve({ txid: 'bb'.repeat(32) });
          expect(await sending).toBe('bb'.repeat(32));
          await vi.advanceTimersByTimeAsync(30_000);
          expect((sdkWallet.refresh as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(refreshes);
          w.dispose();
        } finally {
          vi.useRealTimers();
        }
      });

      it('a transfer that the engine refuses lets refreshes go on', async () => {
        const { w } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          decodeRGBInvoice: vi.fn().mockResolvedValue({ recipientId: 'bcrt:utxob:x', assignment: {} }),
          send: vi.fn().mockRejectedValue(new Error('InvalidInvoice')),
        });
        await expect(w.transferToken('rgb:asset', 5n, 'rgb:~/~/~/invoice')).rejects.toThrow('InvalidInvoice');
        expect(w.canRefresh()).toBe(true);
      });

      it('a transfer whose upload goes through is refreshed afterwards until it is broadcast', async () => {
        const upload = deferred<number>();
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          vssBackup: vi.fn().mockReturnValue(upload.promise),
          decodeRGBInvoice: vi.fn().mockResolvedValue({ recipientId: 'bcrt:utxob:x', assignment: {} }),
          send: vi.fn().mockResolvedValue({ txid: 'aa'.repeat(32) }),
        });
        vi.useFakeTimers();
        try {
          const sending = w.transferToken('rgb:asset', 5n, 'rgb:~/~/~/invoice');
          await vi.advanceTimersByTimeAsync(0);
          const refreshes = (sdkWallet.refresh as ReturnType<typeof vi.fn>).mock.calls.length;
          upload.resolve(5);
          expect(await sending).toBe('aa'.repeat(32));
          await vi.advanceTimersByTimeAsync(60_000);
          expect((sdkWallet.refresh as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(refreshes);
        } finally {
          vi.useRealTimers();
        }
      });

      it('a transfer whose upload is refused as a conflict is reported as not completed, and is not refreshed', async () => {
        const conflict = Object.assign(new Error('conflict'), { code: 'VSS_VERSION_CONFLICT' });
        const { w, sdkWallet } = await open({
          vssBackupInfo: vi.fn().mockResolvedValue(OURS),
          vssBackup: vi.fn().mockRejectedValue(conflict),
          decodeRGBInvoice: vi.fn().mockResolvedValue({ recipientId: 'bcrt:utxob:x', assignment: {} }),
          send: vi.fn().mockResolvedValue({ txid: 'aa'.repeat(32) }),
        });
        vi.useFakeTimers();
        try {
          const error = await w.transferToken('rgb:asset', 5n, 'rgb:~/~/~/invoice').catch((e) => e);
          expect(error).toBeInstanceOf(RgbUsedElsewhereError);
          expect(error.message).toMatch(/not completed/);
          expect(error.txid).toBeUndefined();
          expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
          // Past the first turn of the loop that refreshes a sent transfer.
          await vi.advanceTimersByTimeAsync(60_000);
          expect(sdkWallet.refresh).not.toHaveBeenCalled();
        } finally {
          vi.useRealTimers();
        }
      });

      it('restoreFromCloud takes the cloud copy, then uploads once so the other install learns of it', async () => {
        const { w, sdkWallet, adapter } = await open(foreign());
        const restored = {
          ...sdkWallet,
          restoredFromCloud: true,
          vssBackup: vi.fn().mockResolvedValue(6),
          blindReceive: vi.fn().mockResolvedValue({ invoice: 'rgb:new', recipientId: 'r', expirationTimestamp: null }),
        };
        (adapter.replaceFromVss as ReturnType<typeof vi.fn>).mockResolvedValue(restored);

        await w.restoreFromCloud();
        await flush();
        expect(sdkWallet.dispose).toHaveBeenCalledOnce();
        expect(adapter.replaceFromVss).toHaveBeenCalledWith(expect.objectContaining({ network: 'testnet', mnemonic: MNEMONIC }));
        expect(w.isUsedElsewhere()).toBe(false);
        expect(w.getBackupStatus()).toMatchObject({ pendingMutations: 0, lastBackupError: null });
        expect(restored.vssBackup).toHaveBeenCalledOnce();
        expect(w.getSdk()).toBe(restored);
        await w.requestReceive();
        expect(restored.blindReceive).toHaveBeenCalledOnce();
      });

      it('restoreFromCloud asks once more first: a stop that was an upload of ours with no answer is lifted and nothing is replaced', async () => {
        // The upload that would have settled it got no answer when the wallet opened.
        const vssBackup = vi.fn().mockRejectedValueOnce(new Error('connect ETIMEDOUT')).mockResolvedValue(6);
        const { w, sdkWallet, adapter } = await open({ vssBackupInfo: vi.fn().mockResolvedValue(THEIRS), vssBackup });
        expect(w.isUsedElsewhere()).toBe(true);

        await w.restoreFromCloud();
        expect(w.isUsedElsewhere()).toBe(false);
        expect(adapter.replaceFromVss).not.toHaveBeenCalled();
        expect(sdkWallet.dispose).not.toHaveBeenCalled();
        expect(w.getSdk()).toBe(sdkWallet);
      });

      it('restoreFromCloud replaces the wallet when the server cannot be asked again', async () => {
        const vssBackupInfo = vi.fn().mockResolvedValueOnce(THEIRS).mockRejectedValue(new Error('connect ETIMEDOUT'));
        const { w, sdkWallet, adapter } = await open({ vssBackupInfo, vssBackup: vi.fn().mockRejectedValue(CONFLICT()) });
        (adapter.replaceFromVss as ReturnType<typeof vi.fn>).mockResolvedValue({ ...sdkWallet, restoredFromCloud: true, vssBackup: vi.fn().mockResolvedValue(6) });
        await w.restoreFromCloud();
        expect(vssBackupInfo).toHaveBeenCalledTimes(2);
        expect(adapter.replaceFromVss).toHaveBeenCalledOnce();
        expect(w.isUsedElsewhere()).toBe(false);
      });

      it('no upload runs while a request is being looked up, and a request asked for on a stopped wallet is refused', async () => {
        const transfers = deferred<object[]>();
        // The wallet made the request `rgb:~/~/~/old` for its Receive screen in an earlier start.
        const { w, sdkWallet } = await open(
          {
            vssBackupInfo: vi.fn().mockResolvedValue(OURS),
            vssBackup: vi.fn().mockRejectedValue(CONFLICT()),
            listTransfers: vi.fn().mockReturnValue(transfers.promise),
          },
          makeMemoryStorage({ [getRgbOwnRequestStorageKey(NETWORK_RGB_TESTNET, 0)]: 'rgb:~/~/~/old' })
        );
        const asking = w.requestReceive();
        const retry = w.retryBackup();
        await flush();
        expect(sdkWallet.vssBackup).not.toHaveBeenCalled();
        transfers.resolve([{ status: 'WaitingCounterparty', kind: 'ReceiveBlind', recipientId: 'utxob:abc', invoiceString: 'rgb:~/~/~/old', expiration: Math.floor(Date.now() / 1000) + 86_400 }]);
        // Handed out before anything said the wallet was stopped, and not a change: no upload of its own.
        expect((await asking).invoice).toBe('rgb:~/~/~/old');
        expect(await retry).toBe(false);
        expect(w.isUsedElsewhere()).toBe(true);
        await expect(w.requestReceive()).rejects.toBeInstanceOf(RgbUsedElsewhereError);
        expect(sdkWallet.listTransfers).toHaveBeenCalledOnce();
        expect(sdkWallet.blindReceive).not.toHaveBeenCalled();
      });

      it('a failed restoreFromCloud leaves the wallet open and still stopped', async () => {
        const { w, adapter } = await open(foreign());
        (adapter.replaceFromVss as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('VSS server unreachable'));
        await expect(w.restoreFromCloud()).rejects.toThrow('VSS server unreachable');
        expect(adapter.restoreFromVss).toHaveBeenCalledTimes(2);
        expect(w.isUsedElsewhere()).toBe(true);
        expect(() => w.getSdk()).not.toThrow();
      });

      it('a wallet that arrives from the cloud on its first open here is not checked, and uploads once', async () => {
        const { w, sdkWallet } = await open({ restoredFromCloud: true, vssBackupInfo: vi.fn().mockResolvedValue(THEIRS) });
        await flush();
        expect(w.wasMovedHere()).toBe(true);
        expect(w.isUsedElsewhere()).toBe(false);
        expect(sdkWallet.vssBackupInfo).not.toHaveBeenCalled();
        expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
      });

      it('an empty wallet the engine restores again on a later open is not a move: no upload, and the stale ledger is dropped', async () => {
        const storage = makeMemoryStorage({
          [getRgbInitializedStorageKey(NETWORK_RGB_TESTNET)]: 'true',
          [getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)]: JSON.stringify({ pendingMutations: 2, lastBackupAt: null, lastBackupError: { kind: 'network', at: 1, message: 'old' } }),
        });
        const { w, sdkWallet } = await open({ restoredFromCloud: true }, storage);
        await flush();
        expect(w.wasMovedHere()).toBe(false);
        expect(w.getBackupStatus()).toMatchObject({ pendingMutations: 0, lastBackupError: null });
        expect(sdkWallet.vssBackupInfo).not.toHaveBeenCalled();
        expect(sdkWallet.vssBackup).not.toHaveBeenCalled();
      });
    });

    describe('tryBackup ledger', () => {
      it('records a successful backup: pendingMutations -> 0, lastBackupAt set, no error', async () => {
        const { sdkWallet } = installAdapter();
        const storage = makeMemoryStorage();
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(storage);
        // issueAssetNia uploads what it made; the default vssBackup mock
        // resolves successfully.
        await w.issueAssetNia({ ticker: 'X', name: 'X', precision: 0, amounts: [1] });
        const status = w.getBackupStatus();
        expect(status.pendingMutations).toBe(0);
        expect(status.lastBackupAt).toBeTypeOf('number');
        expect(status.lastBackupError).toBeNull();
        expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
        // Persisted shape mirrors the in-memory state.
        const raw = storage._data[getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)];
        expect(JSON.parse(raw).pendingMutations).toBe(0);
      });

      it('classifies a network-style failure and leaves pendingMutations elevated', async () => {
        // Default tryBackup (non-critical) is used by createUtxos. Force the
        // SDK call to fail; ledger should record the error and the bumped
        // counter, but not throw.
        const { sdkWallet } = installAdapter({
          vssBackup: vi.fn().mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'NetworkError' })),
        });
        const storage = makeMemoryStorage();
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(storage);
        await w.createUtxos();
        const status = w.getBackupStatus();
        expect(status.pendingMutations).toBe(1);
        expect(status.lastBackupError?.kind).toBe('network');
        expect(sdkWallet.vssBackup).toHaveBeenCalledOnce();
        // Persistence held — a force-quit here would still surface the warning.
        const raw = storage._data[getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)];
        expect(JSON.parse(raw).lastBackupError.kind).toBe('network');
      });

      // An error here read as "not issued", and the second tap issued a
      // second asset of the same name. The asset exists: the failed upload is
      // for the ledger and the banner.
      it('an issued asset is returned also when its upload failed: the ledger has the failure', async () => {
        const { sdkWallet } = installAdapter({
          vssBackup: vi.fn().mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'NetworkError' })),
        });
        const storage = makeMemoryStorage();
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(storage);

        await expect(w.issueAssetNia({ ticker: 'X', name: 'X', precision: 0, amounts: [1] })).resolves.toMatchObject({ ticker: expect.any(String) });

        expect(sdkWallet.issueAssetNia).toHaveBeenCalledOnce();
        expect(w.getBackupStatus().pendingMutations).toBe(1);
        expect(w.getBackupStatus().lastBackupError?.kind).toBe('network');
      });

      it('an issued asset whose upload finds the cloud copy taken is refused: the copy that replaces this state does not have it', async () => {
        installAdapter({ vssBackup: vi.fn().mockRejectedValue(Object.assign(new Error('version conflict'), { code: 'VSS_VERSION_CONFLICT' })) });
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(makeMemoryStorage());

        await expect(w.issueAssetNia({ ticker: 'X', name: 'X', precision: 0, amounts: [1] })).rejects.toBeInstanceOf(RgbUsedElsewhereError);
      });

      it("does not throw when VSS is unavailable: the ledger records 'unavailable' and the banner takes over", async () => {
        // Mobile's shim throws a VssUnavailable-named error while UTEXO has no
        // VSS server. That's a permanent platform condition, not a failed
        // attempt: a successful transfer must not end in an error dialog, but
        // the ledger must still say "not backed up".
        const unavailable = Object.assign(new Error('VSS backup is not available: no VSS server URL is configured for this build'), { name: 'VssUnavailable' });
        const { sdkWallet } = installAdapter({
          vssBackup: vi.fn().mockRejectedValue(unavailable),
        });
        const storage = makeMemoryStorage();
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(storage);
        // The asset is issued; its upload has nowhere to go.
        await expect(w.issueAssetNia({ ticker: 'X', name: 'X', precision: 0, amounts: [1] })).resolves.toBeDefined();
        expect(sdkWallet.issueAssetNia).toHaveBeenCalledOnce();
        const status = w.getBackupStatus();
        expect(status.pendingMutations).toBe(1);
        expect(status.lastBackupAt).toBeNull();
        expect(status.lastBackupError?.kind).toBe('unavailable');
      });

      it('retryBackup clears pendingMutations and the recorded error on success', async () => {
        // Wire vssBackup to fail first, then succeed on the retry.
        const vssBackup = vi.fn().mockRejectedValueOnce(new Error('transient')).mockResolvedValueOnce(1);
        const { sdkWallet } = installAdapter({ vssBackup });
        const storage = makeMemoryStorage();
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(storage);
        await w.createUtxos(); // first attempt fails, ledger records it
        expect(w.getBackupStatus().pendingMutations).toBe(1);
        const ok = await w.retryBackup();
        expect(ok).toBe(true);
        expect(w.getBackupStatus().pendingMutations).toBe(0);
        expect(w.getBackupStatus().lastBackupError).toBeNull();
        expect(sdkWallet.vssBackup).toHaveBeenCalledTimes(2);
      });

      it('preserves pendingMutations across re-init by reading from persisted state', async () => {
        // A force-quit between mutation and successful backup must not
        // silently clear the warning state on next launch.
        const storage = makeMemoryStorage();
        {
          const { sdkWallet } = installAdapter({
            vssBackup: vi.fn().mockRejectedValue(new Error('boom')),
          });
          void sdkWallet;
          const w1 = new RgbWallet(NETWORK_RGB_TESTNET);
          w1.setSecret(MNEMONIC);
          await w1.init(storage);
          await w1.createUtxos();
          expect(w1.getBackupStatus().pendingMutations).toBe(1);
        }
        // Simulate fresh process: new wallet instance, same storage.
        installAdapter();
        const w2 = new RgbWallet(NETWORK_RGB_TESTNET);
        w2.setSecret(MNEMONIC);
        await w2.init(storage);
        // Counter survived the process boundary.
        expect(w2.getBackupStatus().pendingMutations).toBe(1);
      });

      it('retries an undone backup in the background on the next init', async () => {
        // The warning must not outlive the outage: once the server answers
        // again, the next launch uploads without waiting for a new mutation.
        const storage = makeMemoryStorage();
        installAdapter({ vssBackup: vi.fn().mockRejectedValue(new Error('boom')) });
        const w1 = new RgbWallet(NETWORK_RGB_TESTNET);
        w1.setSecret(MNEMONIC);
        await w1.init(storage);
        await w1.createUtxos();
        expect(w1.getBackupStatus().lastBackupError).not.toBeNull();

        const { sdkWallet } = installAdapter();
        const w2 = new RgbWallet(NETWORK_RGB_TESTNET);
        w2.setSecret(MNEMONIC);
        await w2.init(storage);
        await vi.waitFor(() => expect(w2.getBackupStatus().pendingMutations).toBe(0));
        expect(sdkWallet.vssBackup).toHaveBeenCalledTimes(1);
        expect(w2.getBackupStatus().lastBackupError).toBeNull();
      });
    });
  });
  describe('USDT on Bitcoin', () => {
    const USDT = RGB_USDT_ASSETS[NETWORK_RGB_TESTNET]!;
    const usdtAsset = { assetId: USDT.assetId, ticker: 'USDTBitcoin', name: 'USDTBitcoin', precision: 6, balance: { settled: 0, future: 0, spendable: 0 } };
    const OURS = { backupExists: true, backupRequired: false, serverVersion: 4, knownVersion: 4 };

    // An engine that learns the asset when its contract is imported.
    function engine(overrides: Partial<IRgbWallet> = {}) {
      let known = false;
      const importContract = vi.fn(async () => {
        known = true;
      });
      const listAssets = vi.fn(async () => ({ nia: [], uda: [], cfa: [], ifa: [], bfa: known ? [usdtAsset] : [] }));
      return { importContract, listAssets, vssBackupInfo: vi.fn().mockResolvedValue(OURS), ...overrides } as Partial<IRgbWallet>;
    }
    async function open(overrides: Partial<IRgbWallet>) {
      const installed = installAdapter(overrides);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init(makeMemoryStorage());
      return { ...installed, w };
    }

    it('a wallet that never received it learns it from the contract file, uploads that, and shows it as USDT', async () => {
      const { w, sdkWallet } = await open(engine());
      const uploads = (sdkWallet.vssBackup as ReturnType<typeof vi.fn>).mock.calls.length;
      await w.prepareWallet();
      expect(sdkWallet.importContract).toHaveBeenCalledExactlyOnceWith(USDT.contract);
      expect(sdkWallet.vssBackup).toHaveBeenCalledTimes(uploads + 1);

      await w.fetchTokenBalances();
      expect(w.getTokenBalances()).toEqual([expect.objectContaining({ id: USDT.assetId, symbol: 'USDT', name: 'Tether USD', decimals: 6, balance: '0' })]);
      // Once per wallet.
      await w.prepareWallet();
      expect(sdkWallet.importContract).toHaveBeenCalledOnce();
      w.dispose();
    });

    it('is not imported into a wallet that knows it', async () => {
      const { w, sdkWallet } = await open(engine({ listAssets: vi.fn().mockResolvedValue({ nia: [], uda: [], cfa: [], ifa: [], bfa: [usdtAsset] }) }));
      await w.prepareWallet();
      expect(sdkWallet.importContract).not.toHaveBeenCalled();
      // Asked once: an engine does not forget an asset.
      const asked = (sdkWallet.listAssets as ReturnType<typeof vi.fn>).mock.calls.length;
      await w.prepareWallet();
      expect((sdkWallet.listAssets as ReturnType<typeof vi.fn>).mock.calls.length).toBe(asked);
      w.dispose();
    });

    // After every start the wallet asks whether the engine knows the asset. Counted as a change, that question stood on
    // Receive as "Backup pending / 1 change is syncing to backup" for as long as the engine took to answer.
    const stored = (storage: { _data: Record<string, string> }) => JSON.parse(storage._data[getRgbBackupStateStorageKey(NETWORK_RGB_TESTNET, 0)] ?? '{"pendingMutations":0}').pendingMutations;
    async function openOn(storage: ReturnType<typeof makeMemoryStorage>, overrides: Partial<IRgbWallet>) {
      const installed = installAdapter(overrides);
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init(storage);
      return { ...installed, w };
    }

    it('asking a wallet that knows it is no change: nothing is counted while the engine answers, in storage or for the notice', async () => {
      const knows = { nia: [], uda: [], cfa: [], ifa: [], bfa: [usdtAsset] };
      const listAssets = vi.fn().mockResolvedValue(knows);
      const storage = makeMemoryStorage();
      const { w, sdkWallet } = await openOn(storage, engine({ listAssets }));
      let answer: ((assets: typeof knows) => void) | undefined;
      listAssets.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
      const preparing = w.prepareWallet();
      await vi.waitFor(() => expect(answer).toBeDefined());
      expect(stored(storage)).toBe(0);
      expect(w.getBackupStatus().pendingMutations).toBe(0);
      answer!(knows);
      await preparing;
      expect(sdkWallet.importContract).not.toHaveBeenCalled();
      expect(stored(storage)).toBe(0);
      w.dispose();
    });

    it('the import into a wallet that does not know it is counted before the engine is given the file', async () => {
      let imported: (() => void) | undefined;
      const importContract = vi.fn(() => new Promise<void>((resolve) => (imported = resolve)));
      const listAssets = vi
        .fn()
        .mockResolvedValueOnce({ nia: [], uda: [], cfa: [], ifa: [], bfa: [] })
        .mockResolvedValue({ nia: [], uda: [], cfa: [], ifa: [], bfa: [usdtAsset] });
      const storage = makeMemoryStorage();
      const { w } = await openOn(storage, engine({ importContract, listAssets }));
      const preparing = w.prepareWallet();
      await vi.waitFor(() => expect(imported).toBeDefined());
      // A wallet killed here opens with the warning.
      expect(stored(storage)).toBe(1);
      expect(w.getBackupStatus().pendingMutations).toBe(1);
      imported!();
      await preparing;
      await vi.waitFor(() => expect(w.getBackupStatus().pendingMutations).toBe(0));
      w.dispose();
    });

    it("is not imported into a wallet whose cloud copy is another install's", async () => {
      const conflict = Object.assign(new Error('The VSS backup changed'), { code: 'VSS_VERSION_CONFLICT' });
      const { w, sdkWallet } = await open(engine({ vssBackupInfo: vi.fn().mockResolvedValue({ ...OURS, serverVersion: 5 }), vssBackup: vi.fn().mockRejectedValue(conflict) }));
      expect(w.isUsedElsewhere()).toBe(true);
      await w.prepareWallet();
      expect(sdkWallet.importContract).not.toHaveBeenCalled();
      w.dispose();
    });

    it('a request that names it makes the engine know it first', async () => {
      const { w, sdkWallet } = await open(engine());
      await w.requestReceive({ assetId: USDT.assetId, amount: 1_000_000 });
      const imported = (sdkWallet.importContract as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
      expect(imported).toBeLessThan((sdkWallet.blindReceive as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]);
      expect(sdkWallet.blindReceive).toHaveBeenCalledWith(expect.objectContaining({ assetId: USDT.assetId }));
      w.dispose();
    });

    it('two callers at once import it once: the engine refuses a contract it knows', async () => {
      let known = false;
      const importContract = vi.fn(async () => {
        if (known) throw new Error('AssetAlreadyKnown');
        known = true;
      });
      const listAssets = vi.fn(async () => ({ nia: [], uda: [], cfa: [], ifa: [], bfa: known ? [usdtAsset] : [] }));
      const { w, sdkWallet } = await open(engine({ importContract, listAssets }));
      const preparing = w.prepareWallet();
      const made = await w.requestReceive({ assetId: USDT.assetId, amount: 1_000_000 });
      await preparing;
      expect(made.invoice).toBeTruthy();
      expect(importContract).toHaveBeenCalledOnce();
      expect(sdkWallet.blindReceive).toHaveBeenCalledOnce();
      w.dispose();
    });

    it('a contract file that makes another asset is an error, and that asset is marked instead of shown as USDT', async () => {
      const lookalike = { ...usdtAsset, assetId: 'rgb:lookalike' };
      const { w, sdkWallet } = await open(engine({ importContract: vi.fn(async () => {}), listAssets: vi.fn().mockResolvedValue({ nia: [], uda: [], cfa: [], ifa: [], bfa: [lookalike] }) }));
      const uploads = (sdkWallet.vssBackup as ReturnType<typeof vi.fn>).mock.calls.length;
      await expect(w.requestReceive({ assetId: USDT.assetId })).rejects.toThrow(/does not make/);
      // Whatever it made is in the engine now: uploaded like any change.
      expect(sdkWallet.vssBackup).toHaveBeenCalledTimes(uploads + 1);
      await w.fetchTokenBalances();
      expect(w.getTokenBalances()).toEqual([expect.objectContaining({ id: 'rgb:lookalike', symbol: 'unverified USDTBitcoin', name: 'Unverified: USDTBitcoin' })]);
      w.dispose();
    });
  });
});
