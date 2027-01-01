import type { WalletConnectBackend } from '@utexo/webrgb-walletconnect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RgbUsedElsewhereError, RgbWallet } from '@shared/class/wallets/rgb-wallet';

import { BackgroundExecutor } from '@/src/modules/background-executor';
import { buildBackend, resolveAccount } from '../../features/walletconnect/modules/wc-provider';

// The provider under the wrapper: every method is a spy, so a call that got
// through the wrapper is seen. Like the real one it asks the user before it
// makes a request, makes it through the engine handle it was given, and
// refreshes the engine from getTransferStatus and getReceivedMint.
const engine = vi.hoisted(() => ({
  current: undefined as any,
  approval: undefined as Promise<void> | undefined,
  // The real provider reports whatever the engine throws as a bare internal error.
  call: async <T>(action: () => Promise<T>): Promise<T> => {
    try {
      return await action();
    } catch {
      throw new Error('INTERNAL_ERROR');
    }
  },
}));
const provider = vi.hoisted(() => ({
  enable: vi.fn(async () => ({})),
  getInfo: vi.fn(async () => ({ ready: true, network: 'signet', protocol: '1', methods: ['listAssets'] })),
  getAddress: vi.fn(async () => 'tb1q'),
  blindReceive: vi.fn(async (params: unknown) => {
    await engine.approval;
    return engine.call(() => engine.current.blindReceive(params));
  }),
  witnessReceive: vi.fn(async (params: unknown) => {
    await engine.approval;
    return engine.call(() => engine.current.witnessReceive(params));
  }),
  // Not through refreshWallet: the engine refreshes incoming transfers itself.
  getReceivedMint: vi.fn(async () => {
    await engine.call(() => engine.current.getReceivedMint('recipient', { refreshIncoming: true }));
    return {};
  }),
  listAssets: vi.fn(async () => []),
  getAssetBalance: vi.fn(async () => ({})),
  listTransfers: vi.fn(async () => []),
  getTransferStatus: vi.fn(async () => {
    await engine.call(() => engine.current.refreshWallet());
    return {};
  }),
  decodeRgbInvoice: vi.fn(async () => ({})),
  revoke: vi.fn(),
}));
const wallet = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock('@utexo/rgb-sdk/webrgb', () => ({
  BurnOperations: class {},
  WebRgbProvider: class {
    constructor(sdk: unknown) {
      engine.current = sdk;
      return provider;
    }
  },
}));
vi.mock('@/src/modules/background-executor', () => ({ BackgroundExecutor: { lazyInitWallet: vi.fn(async () => wallet.current) } }));

// The real wallet class around a bare engine: the wrapper goes through the
// wallet's queue, and that is what is under test.
function makeWallet(state: { usedElsewhere: boolean; conflictOnUpload?: boolean; serverDown?: boolean }) {
  const sdk = {
    blindReceive: vi.fn(async () => ({ invoice: 'rgb:blind' })),
    witnessReceive: vi.fn(async () => ({ invoice: 'rgb:witness' })),
    refreshWallet: vi.fn(async () => {}),
    // The wallet's own refresh, which it runs before a refreshing call of the provider.
    refresh: vi.fn(async () => ({ transfers: {} })),
    failTransfers: vi.fn(async () => false),
    getReceivedMint: vi.fn(async () => ({})),
    vssBackup: vi.fn(async () => {
      if (state.conflictOnUpload) throw Object.assign(new Error('The VSS backup changed since this wallet last uploaded it'), { code: 'VSS_VERSION_CONFLICT' });
      if (state.serverDown) throw new Error('Network request failed');
      return 1;
    }),
  };
  const w = Object.assign(Object.create(RgbWallet.prototype), {
    _sdkWallet: sdk,
    _queue: Promise.resolve(),
    _queued: 0,
    _uploadsTaken: 0,
    _pendingMutationsSinceBackup: 0,
    _lastBackupAt: null,
    _lastBackupError: state.usedElsewhere ? { kind: 'conflict', at: 1, message: 'another install' } : null,
  }) as RgbWallet;
  wallet.current = w;
  return { w, sdk };
}

const context = { origin: 'https://d.app', assertAuthorized: () => {}, signal: new AbortController().signal, requestSignal: undefined } as never;
// Whether the user has test networks, and so RGB, shown.
const rgb = { shown: true };
const host = { enqueue: <T>(action: () => Promise<T>) => action(), confirm: async () => true, rgbShown: async () => rgb.shown };

const open = async () => (await buildBackend(context, host)) as Required<WalletConnectBackend>;

describe('WalletConnect on an RGB wallet that is used elsewhere', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    engine.approval = undefined;
    rgb.shown = true;
  });

  it('refuses the calls that refresh the engine or make a request, and still serves reads', async () => {
    makeWallet({ usedElsewhere: true });
    const backend = await open();

    await expect(backend.getTransferStatus({} as never)).rejects.toBeInstanceOf(RgbUsedElsewhereError);
    await expect(backend.getReceivedMint({} as never)).rejects.toBeInstanceOf(RgbUsedElsewhereError);
    await expect(backend.blindReceive({} as never)).rejects.toBeInstanceOf(RgbUsedElsewhereError);
    await expect(backend.witnessReceive({} as never)).rejects.toBeInstanceOf(RgbUsedElsewhereError);
    expect(provider.getTransferStatus).not.toHaveBeenCalled();
    expect(provider.getReceivedMint).not.toHaveBeenCalled();
    expect(provider.blindReceive).not.toHaveBeenCalled();
    expect(provider.witnessReceive).not.toHaveBeenCalled();

    await backend.listAssets();
    expect(provider.listAssets).toHaveBeenCalledOnce();
  });

  it('a call that refreshes the engine waits for a change in the queue and its upload', async () => {
    const { w, sdk } = makeWallet({ usedElsewhere: false });
    const backend = await open();
    let finishSend!: () => void;
    const sending = w.runChange(() => new Promise<void>((resolve) => (finishSend = resolve)));
    const status = backend.getTransferStatus({} as never);
    const mint = backend.getReceivedMint({} as never);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sdk.refreshWallet).not.toHaveBeenCalled();
    expect(sdk.getReceivedMint).not.toHaveBeenCalled();
    await backend.listAssets();
    expect(provider.listAssets).toHaveBeenCalledOnce();

    finishSend();
    await sending;
    await status;
    await mint;
    expect(sdk.vssBackup.mock.invocationCallOrder[0]).toBeLessThan(sdk.refreshWallet.mock.invocationCallOrder[0]);
    // The wallet's own refresh comes first on that turn, so that what it moves is uploaded before the provider's call.
    expect(sdk.vssBackup.mock.invocationCallOrder[0]).toBeLessThan(sdk.refresh.mock.invocationCallOrder[0]);
    expect(sdk.refresh.mock.invocationCallOrder[0]).toBeLessThan(sdk.refreshWallet.mock.invocationCallOrder[0]);
    expect(sdk.vssBackup.mock.invocationCallOrder[0]).toBeLessThan(sdk.getReceivedMint.mock.invocationCallOrder[0]);
  });

  it('and is refused when that upload was refused as a conflict', async () => {
    const { w, sdk } = makeWallet({ usedElsewhere: false, conflictOnUpload: true });
    const backend = await open();
    const sending = w.runChange(async () => {}).catch((e) => e);
    const mint = backend.getReceivedMint({} as never).catch((e) => e);
    await expect(backend.getTransferStatus({} as never)).rejects.toBeInstanceOf(RgbUsedElsewhereError);
    expect(await mint).toBeInstanceOf(RgbUsedElsewhereError);
    expect(await sending).toBeInstanceOf(RgbUsedElsewhereError);
    expect(sdk.refreshWallet).not.toHaveBeenCalled();
    expect(sdk.getReceivedMint).not.toHaveBeenCalled();
  });

  it('does not hand out a request whose upload was refused as a conflict', async () => {
    const { sdk } = makeWallet({ usedElsewhere: false, conflictOnUpload: true });
    const backend = await open();
    await expect(backend.blindReceive({} as never)).rejects.toBeInstanceOf(RgbUsedElsewhereError);
    expect(sdk.blindReceive).toHaveBeenCalledOnce();
  });

  it('a request is made and uploaded as one step: the upload follows the request', async () => {
    const { w, sdk } = makeWallet({ usedElsewhere: false });
    const backend = await open();
    expect(await backend.blindReceive({} as never)).toEqual({ invoice: 'rgb:blind' });
    expect(sdk.vssBackup).toHaveBeenCalledOnce();
    expect(sdk.blindReceive.mock.invocationCallOrder[0]).toBeLessThan(sdk.vssBackup.mock.invocationCallOrder[0]);
    expect(w.getBackupStatus().pendingMutations).toBe(0);
  });

  // "Restore from cloud backup" closes the engine and opens another one in the same wallet, under a connected website.
  it.each([
    ['blindReceive', 'blindReceive'],
    ['witnessReceive', 'witnessReceive'],
    ['getReceivedMint', 'getReceivedMint'],
    ['getTransferStatus', 'refreshWallet'],
  ] as const)('%s goes to the engine that is open now', async (method, engineCall) => {
    const { w, sdk: closed } = makeWallet({ usedElsewhere: false });
    const backend = await open();
    const { sdk: reopened } = makeWallet({ usedElsewhere: false });
    Object.assign(w, { _sdkWallet: reopened });

    await backend[method]({} as never);

    expect(closed[engineCall]).not.toHaveBeenCalled();
    expect(reopened[engineCall]).toHaveBeenCalledOnce();
  });

  it('the wallet is not held while the user is asked: only making the request takes a turn in its queue', async () => {
    const { w, sdk } = makeWallet({ usedElsewhere: false });
    const backend = await open();
    let approve!: () => void;
    engine.approval = new Promise<void>((resolve) => (approve = resolve));
    const receiving = backend.blindReceive({} as never);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The prompt is open and unanswered: the wallet refreshes and changes as usual.
    expect(w.canRefresh()).toBe(true);
    await w.runChange(async () => {});
    expect(sdk.blindReceive).not.toHaveBeenCalled();

    approve();
    expect(await receiving).toEqual({ invoice: 'rgb:blind' });
    expect(sdk.vssBackup).toHaveBeenCalledTimes(2);
  });

  it('a wallet stopped while the user was asked makes no request', async () => {
    const { w, sdk } = makeWallet({ usedElsewhere: false });
    const backend = await open();
    let approve!: () => void;
    engine.approval = new Promise<void>((resolve) => (approve = resolve));
    const receiving = backend.blindReceive({} as never).catch((e) => e);
    await new Promise((resolve) => setTimeout(resolve, 0));
    (w as unknown as { _lastBackupError: unknown })._lastBackupError = { kind: 'conflict', at: 2, message: 'another install' };
    approve();
    expect(await receiving).toBeInstanceOf(RgbUsedElsewhereError);
    expect(sdk.blindReceive).not.toHaveBeenCalled();
  });

  // The website pays an invoice the moment it gets it, and shows nothing of
  // the wallet's backup notice. With the backup server down the invoice was
  // handed out all the same: its blinding data was then on this phone only.
  it('does not hand out a request whose upload failed, whatever the reason', async () => {
    const { w, sdk } = makeWallet({ usedElsewhere: false, serverDown: true });
    const backend = await open();

    await expect(backend.blindReceive({} as never)).rejects.toThrow();
    await expect(backend.witnessReceive({} as never)).rejects.toThrow();

    expect(sdk.blindReceive).toHaveBeenCalledOnce();
    expect(sdk.witnessReceive).toHaveBeenCalledOnce();
    // Not a stop: the wallet works on, and its notice says that the backup is due.
    expect(w.isUsedElsewhere()).toBe(false);
    expect(w.getBackupStatus().pendingMutations).toBe(2);
    expect(w.getBackupStatus().lastBackupError).toMatchObject({ kind: 'network' });
  });

  // Turning test networks off hides RGB and the list of connected websites
  // with it. A website connected before that kept reading the wallet and
  // could make it refresh, and the user had no screen left to disconnect it.
  it('serves nothing while RGB is hidden, and serves again once it is shown', async () => {
    makeWallet({ usedElsewhere: false });
    const backend = await open();
    rgb.shown = false;

    await expect(backend.getAddress()).rejects.toThrow('RGB is turned off');
    await expect(backend.listAssets()).rejects.toThrow('RGB is turned off');
    await expect(backend.getTransferStatus({} as never)).rejects.toThrow('RGB is turned off');
    await expect(backend.blindReceive({} as never)).rejects.toThrow('RGB is turned off');
    for (const method of [provider.getAddress, provider.listAssets, provider.getTransferStatus, provider.blindReceive]) expect(method).not.toHaveBeenCalled();

    rgb.shown = true;
    expect(await backend.getAddress()).toBe('tb1q');
  });
});

describe('WalletConnect gives a website one address for a connection', () => {
  it("asks the engine once, again after a failure, and never takes the address of the wallet's own Receive", async () => {
    const { w, sdk } = makeWallet({ usedElsewhere: false });
    const getAddress = vi.fn().mockRejectedValueOnce(new Error('engine busy')).mockResolvedValueOnce('first').mockResolvedValue('another');
    Object.assign(sdk, { getAddress });
    const kept = vi.spyOn(w, 'getOffchainReceiveAddress');
    await open();

    await expect(engine.current.getAddress()).rejects.toThrow('engine busy');
    expect([await engine.current.getAddress(), await engine.current.getAddress()]).toEqual(['first', 'first']);
    expect(getAddress).toHaveBeenCalledTimes(2);
    expect(kept).not.toHaveBeenCalled();
  });
});

describe('WalletConnect serves the wallet of the network a website asked for', () => {
  it.each([
    ['mainnet', 'rgb'],
    ['signet', 'rgb_testnet'],
  ] as const)('a session on %s: the wallet of the network "%s", as the account and as the backend', async (network, wallet) => {
    Object.assign(makeWallet({ usedElsewhere: false }).sdk, { getAccountId: () => 'id' });
    vi.mocked(BackgroundExecutor.lazyInitWallet).mockClear();

    expect(await resolveAccount(network)).toBe(`rgb:${network}:id`);
    await buildBackend({ ...(context as object), network } as never, host);

    expect(vi.mocked(BackgroundExecutor.lazyInitWallet).mock.calls).toEqual([
      [wallet, 0],
      [wallet, 0],
    ]);
  });
});
