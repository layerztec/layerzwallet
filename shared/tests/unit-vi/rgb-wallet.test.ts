import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RgbBackupLostError, RgbBackupServerUnreachableError, RgbWallet } from '../../class/wallets/rgb-wallet';
import { getRgbBackupStateStorageKey, getRgbInitializedStorageKey, IStorage } from '../../types/IStorage';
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
    refreshWallet: vi.fn(),
    syncWallet: vi.fn(),
    failTransfers: vi.fn(),
    listPaymentsRaw: vi.fn().mockResolvedValue([]),
    vssBackup: vi.fn().mockResolvedValue(1),
    // Default to "VSS reachable, no backup yet, no backup required" so the
    // probe-then-fresh-create path used by RgbWallet.init() works without
    // each test having to spell it out. See
    // tasks/ship-rgb.md.
    vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }),
    configureVssBackup: vi.fn(),
    disableVssAutoBackup: vi.fn(),
    getDefaultVssConfig: vi.fn(),
    ...overrides,
  } as unknown as IRgbWallet;

  const adapter: IRgbAdapter = {
    capabilities: { lightning: false },
    createWallet: vi.fn().mockResolvedValue(sdkWallet),
    restoreFromVss: vi.fn().mockResolvedValue(sdkWallet),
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
      installAdapter();
      expect(RgbWallet.isAddressValid('rgb:utxob:abcdef123456')).toBe(true);
    });

    it('accepts utxob: invoices', () => {
      installAdapter();
      expect(RgbWallet.isAddressValid('utxob:1abc2def3ghi')).toBe(true);
    });

    it('accepts taproot addresses', () => {
      installAdapter();
      expect(RgbWallet.isAddressValid('bc1ppkpnr0m9avzkpzrra6q57zdsrtzcf39qrzhxag9m4lq30v7r6a3srw0fxj')).toBe(true);
      expect(RgbWallet.isAddressValid('tb1ppkpnr0m9avzkpzrra6q57zdsrtzcf39qrzhxag9m4lq30v7r6a3s29ukdd')).toBe(true);
    });

    it('rejects bare prefixes (no payload)', () => {
      installAdapter();
      expect(RgbWallet.isAddressValid('rgb:')).toBe(false);
      expect(RgbWallet.isAddressValid('utxob:')).toBe(false);
      expect(RgbWallet.isAddressValid('rgb:abc')).toBe(false); // too short
    });

    it('rejects plain bc1q (segwit v0)', () => {
      installAdapter();
      expect(RgbWallet.isAddressValid('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')).toBe(false);
    });

    it('rejects garbage', () => {
      installAdapter();
      expect(RgbWallet.isAddressValid('nope')).toBe(false);
      expect(RgbWallet.isAddressValid('')).toBe(false);
      expect(RgbWallet.isAddressValid('   ')).toBe(false);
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
        capabilities: { lightning: false },
        createWallet: vi.fn().mockResolvedValue({ vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }) } as unknown as IRgbWallet),
        restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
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
        capabilities: { lightning: false },
        createWallet: vi.fn(),
        restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('network unreachable'), { statusCode: 503 })),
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
        capabilities: { lightning: false },
        createWallet: vi.fn(),
        restoreFromVss: vi.fn().mockRejectedValue(new Error('getaddrinfo ENOTFOUND vss.example.com — host not found')),
      };
      (globalThis as any).rgbAdapter = adapter;
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await expect(w.init({} as any)).rejects.toThrow(/host not found/);
      expect(adapter.createWallet).not.toHaveBeenCalled();
    });

    it('falls back on HTTP 404 from VSS', async () => {
      const adapter: IRgbAdapter = {
        capabilities: { lightning: false },
        createWallet: vi.fn().mockResolvedValue({ vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }) } as unknown as IRgbWallet),
        restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('vss bucket unavailable'), { statusCode: 404 })),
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
        capabilities: { lightning: false },
        createWallet: vi.fn().mockResolvedValue({ vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }) } as unknown as IRgbWallet),
        restoreFromVss: vi.fn().mockRejectedValue(err),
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
        capabilities: { lightning: false },
        createWallet: vi.fn().mockResolvedValue({ vssBackupInfo: vi.fn().mockResolvedValue({ backupExists: false, backupRequired: false, serverVersion: null }) } as unknown as IRgbWallet),
        restoreFromVss: vi.fn().mockRejectedValue(err),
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
      // RLN-era semantics (beta.32): `onchainSend` never reads the invoice's
      // embedded amount and throws "amount required" when the param is
      // missing, so transferToken must always pass it (after asserting it
      // matches the invoice). The old beta.9 rgb-lib had the opposite quirk
      // (duplicated amount → empty PSBT); that guard is gone with sendBegin.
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
        const before = (sdkWallet.refreshWallet as any).mock.calls.length;
        await vi.advanceTimersByTimeAsync(10_000);
        await vi.advanceTimersByTimeAsync(10_000);
        expect((sdkWallet.refreshWallet as any).mock.calls.length).toBe(before + 2);
        // Left the waiting state on the second look: no third refresh.
        await vi.advanceTimersByTimeAsync(60_000);
        expect((sdkWallet.refreshWallet as any).mock.calls.length).toBe(before + 2);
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
        const before = (sdkWallet.refreshWallet as any).mock.calls.length;
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect((sdkWallet.refreshWallet as any).mock.calls.length).toBe(before + 30);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect((sdkWallet.refreshWallet as any).mock.calls.length).toBe(before + 40);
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

    it('requestReceive: hands out the open default request again instead of reserving another output', async () => {
      const soon = Math.floor(Date.now() / 1000) + 3600;
      const later = Math.floor(Date.now() / 1000) + 20 * 3600;
      const listTransfers = vi.fn().mockResolvedValue([
        { status: 'WaitingCounterparty', kind: 'ReceiveBlind', recipientId: 'sb:utxob:soon', invoiceString: 'rgb:~/~/~/sb:utxob:soon?expiry=1', expiration: soon },
        { status: 'WaitingCounterparty', kind: 'ReceiveBlind', recipientId: 'sb:utxob:named', invoiceString: 'rgb:asset/~/~/sb:utxob:named', expiration: later },
        { status: 'Settled', kind: 'ReceiveBlind', recipientId: 'sb:utxob:paid', invoiceString: 'rgb:~/~/~/sb:utxob:paid', expiration: later },
        { status: 'WaitingCounterparty', kind: 'ReceiveBlind', recipientId: 'sb:utxob:open', invoiceString: 'rgb:~/~/~/sb:utxob:open?expiry=2', expiration: later },
      ]);
      const { sdkWallet } = installAdapter({ listTransfers });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const calls = (sdkWallet.blindReceive as any).mock.calls.length;

      await expect(w.requestReceive({})).resolves.toEqual({ invoice: 'rgb:~/~/~/sb:utxob:open?expiry=2', type: 'blind', recipientId: 'sb:utxob:open', expirationTimestamp: later });
      expect((sdkWallet.blindReceive as any).mock.calls.length).toBe(calls);

      // A request with an asset or an amount is always a new one.
      await w.requestReceive({ assetId: 'rgb:asset' });
      expect((sdkWallet.blindReceive as any).mock.calls.length).toBe(calls + 1);

      // Nothing open: a new default request.
      listTransfers.mockResolvedValue([]);
      await w.requestReceive({});
      expect((sdkWallet.blindReceive as any).mock.calls.length).toBe(calls + 2);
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
        bfa: [{ assetId: 'bfa-usdt', name: 'Tether USD', ticker: 'USDT', precision: 6, balance: { settled: 5000000, future: 5000000, spendable: 5000000 } }],
      });
      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      await w.ensureTokenBalancesLoaded();
      expect(w.getTokenBalances()).toEqual([expect.objectContaining({ id: 'bfa-usdt', symbol: 'USDT', decimals: 6, balance: '5000000' })]);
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
              kind: 'ReceiveBlind',
              assignments: [{ type: 'Fungible', amount: 5 }],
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
      expect(txs[0].direction).toBe('receive');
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
          status: 'WaitingCounterparty',
          kind: 'ReceiveBlind',
          assignments: [{ type: 'Fungible', amount: 100 }],
          transportEndpoints: [],
        },
      ]);

      const w = new RgbWallet(NETWORK_RGB_TESTNET);
      w.setSecret(MNEMONIC);
      await w.init({} as any);
      const txs = await w.getCommonTransactions();
      expect(txs).toHaveLength(1);
      expect(txs[0].timestamp).toBe(1784000000); // NOT 1784000 (i.e. NOT scaled down)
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

    it('listUnspents syncs (syncWallet + refreshWallet) before returning the SDK shape verbatim', async () => {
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
      expect(sdkWallet.refreshWallet).toHaveBeenCalled();
      expect(out).toBe(fake);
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
   * tasks/ship-rgb.md.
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
          capabilities: { lightning: false },
          createWallet: vi.fn().mockResolvedValue(probeWallet),
          restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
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
          capabilities: { lightning: false },
          createWallet: vi.fn().mockResolvedValue(probeWallet),
          restoreFromVss: vi.fn().mockRejectedValue(restoreErr),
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
          capabilities: { lightning: false },
          createWallet: vi.fn().mockResolvedValue(probeWallet),
          restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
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
          capabilities: { lightning: false },
          createWallet: vi.fn().mockResolvedValue(freshWallet),
          restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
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
          capabilities: { lightning: false },
          createWallet: vi.fn().mockResolvedValue(probeWallet),
          restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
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
          capabilities: { lightning: false },
          createWallet: vi.fn().mockResolvedValue(probeWallet),
          restoreFromVss: vi.fn().mockRejectedValue(Object.assign(new Error('not found'), { name: 'NotFoundError' })),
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
        expect(sdkWallet.vssBackupInfo).not.toHaveBeenCalled();
        expect(storage._data[getRgbInitializedStorageKey(NETWORK_RGB_TESTNET)]).toBe('true');
      });
    });

    describe('tryBackup ledger', () => {
      it('records a successful backup: pendingMutations -> 0, lastBackupAt set, no error', async () => {
        const { sdkWallet } = installAdapter();
        const storage = makeMemoryStorage();
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(storage);
        // issueAssetNia triggers a critical tryBackup; the default vssBackup
        // mock resolves successfully.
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

      it('throws on critical=true backup failure (transferToken / issueAssetNia path)', async () => {
        // Caller (send-confirm) needs to know about a failed backup so it
        // can surface a "your transfer happened but backup failed" dialog.
        const issueErr = Object.assign(new Error('connect ECONNREFUSED'), { code: 'NetworkError' });
        const { sdkWallet } = installAdapter({
          vssBackup: vi.fn().mockRejectedValue(issueErr),
        });
        const storage = makeMemoryStorage();
        const w = new RgbWallet(NETWORK_RGB_TESTNET);
        w.setSecret(MNEMONIC);
        await w.init(storage);
        await expect(w.issueAssetNia({ ticker: 'X', name: 'X', precision: 0, amounts: [1] })).rejects.toBe(issueErr);
        // The actual issuance still went through on the SDK — the ledger
        // reflects that we have a pending mutation that wasn't backed up.
        expect(sdkWallet.issueAssetNia).toHaveBeenCalledOnce();
        expect(w.getBackupStatus().pendingMutations).toBe(1);
      });

      it("does NOT throw on critical paths when VSS is unavailable — ledger records 'unavailable' and the banner takes over", async () => {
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
        // issueAssetNia runs tryBackup({critical: true}) — must resolve.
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
});
