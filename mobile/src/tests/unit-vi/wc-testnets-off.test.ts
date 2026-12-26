import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  resolveAccount: vi.fn(async () => 'rgb:utexo:account'),
  walletKitInit: vi.fn(async () => ({ on: () => {}, core: { expirer: { on: () => {} } }, getActiveSessions: () => ({}) })),
  pair: vi.fn(async () => {}),
  coreCreated: vi.fn(),
  // What the service gave the transport: its answers to a website.
  transport: undefined as any,
  buildBackend: vi.fn(async (_context: unknown, _host: { rgbShown(): Promise<boolean> }) => ({})),
}));

vi.mock('@walletconnect/core', () => ({
  Core: class {
    constructor() {
      mocks.coreCreated();
    }
  },
}));
vi.mock('@reown/walletkit', () => ({ WalletKit: { init: mocks.walletKitInit } }));
vi.mock('@utexo/webrgb-walletconnect', () => ({
  createWalletConnectWallet: (options: unknown) => {
    mocks.transport = options;
    return { pair: mocks.pair, disconnect: async () => {}, dispose: () => {} };
  },
}));
vi.mock('@/src/class/layerz-storage', () => ({
  LayerzStorage: {
    getItem: async (key: string) => mocks.storage.get(key) ?? '',
    setItem: async (key: string, value: string) => void mocks.storage.set(key, value),
  },
}));
vi.mock('../../features/walletconnect/modules/wc-provider', () => ({
  buildBackend: mocks.buildBackend,
  resolveAccount: mocks.resolveAccount,
  WC_NETWORK: 'signet',
  WC_METHODS: ['enable', 'getInfo'],
  WC_RPC_METHODS: ['rgb_enable', 'rgb_getInfo'],
}));

import { wcService } from '../../features/walletconnect/modules/wc-service';

const SETTINGS = 'STORAGE_KEY_SETTINGS';
const HAD_SESSIONS = '@layerz/wc-had-sessions';
const WC_URI = `wc:${'ab'.repeat(32)}@2?relay-protocol=irn&symKey=${'cd'.repeat(32)}`;

// WalletConnect serves the RGB test network wallet, and starting it opens that
// wallet. A user who has test networks hidden never asked for either.
describe('WalletConnect with test networks hidden', () => {
  beforeEach(async () => {
    vi.stubEnv('EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID', 'a'.repeat(32));
    await wcService.reset();
    mocks.storage.clear();
    mocks.resolveAccount.mockClear();
    mocks.walletKitInit.mockClear();
    mocks.pair.mockClear();
    mocks.coreCreated.mockClear();
  });

  // Nothing of it exists: no relay client, no wallet opened, no WalletKit.
  const started = () => mocks.coreCreated.mock.calls.length + mocks.resolveAccount.mock.calls.length + mocks.walletKitInit.mock.calls.length;

  it('does not start when the screen opens, and says why', async () => {
    await wcService.ensureStarted();

    expect(started()).toBe(0);
    expect(wcService.snapshot().status).toBe('testnets-off');
    expect(wcService.snapshot().error).toBe('');
  });

  it('does not start at app launch for sessions left from before, and shows no error for it', async () => {
    mocks.storage.set(SETTINGS, JSON.stringify({ showTestnets: 'OFF' }));
    mocks.storage.set(HAD_SESSIONS, 'true');

    await wcService.bootstrapIfHadSessions();

    expect(started()).toBe(0);
    expect(wcService.snapshot().error).toBe('');
  });

  it('refuses to pair', async () => {
    await expect(wcService.pair(WC_URI)).rejects.toThrow(/test networks/i);

    expect(started()).toBe(0);
    expect(mocks.pair).not.toHaveBeenCalled();
  });

  it('treats settings it cannot read as hidden', async () => {
    mocks.storage.set(SETTINGS, '{not json');

    await wcService.ensureStarted();

    expect(started()).toBe(0);
    expect(wcService.snapshot().status).toBe('testnets-off');
  });
});

describe('WalletConnect with test networks shown', () => {
  beforeEach(async () => {
    vi.stubEnv('EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID', 'a'.repeat(32));
    await wcService.reset();
    mocks.storage.clear();
    mocks.storage.set(SETTINGS, JSON.stringify({ showTestnets: 'ON' }));
    mocks.resolveAccount.mockClear();
    mocks.walletKitInit.mockClear();
    mocks.pair.mockClear();
  });

  it('starts when the screen opens', async () => {
    await wcService.ensureStarted();

    expect(mocks.resolveAccount).toHaveBeenCalledTimes(1);
    expect(mocks.walletKitInit).toHaveBeenCalledTimes(1);
    expect(wcService.snapshot().status).toBe('ready');
  });

  it('starts once for two callers at the same time', async () => {
    await Promise.all([wcService.ensureStarted(), wcService.ensureStarted()]);

    expect(mocks.walletKitInit).toHaveBeenCalledTimes(1);
  });

  it('starts at app launch when a previous run had sessions', async () => {
    mocks.storage.set(HAD_SESSIONS, 'true');

    await wcService.bootstrapIfHadSessions();

    expect(mocks.walletKitInit).toHaveBeenCalledTimes(1);
  });

  it('pairs', async () => {
    await wcService.pair(WC_URI);

    expect(mocks.pair).toHaveBeenCalledWith(WC_URI);
  });

  it('leaves the "hidden" state once test networks are turned on', async () => {
    mocks.storage.set(SETTINGS, JSON.stringify({ showTestnets: 'OFF' }));
    await wcService.ensureStarted();
    expect(wcService.snapshot().status).toBe('testnets-off');

    mocks.storage.set(SETTINGS, JSON.stringify({ showTestnets: 'ON' }));
    await wcService.ensureStarted();

    expect(wcService.snapshot().status).toBe('ready');
  });

  // The service runs on after the switch: a website that connected, or asks
  // to, while RGB was shown must not be served once it is hidden.
  describe('and hidden while it runs', () => {
    const hide = () => mocks.storage.set(SETTINGS, JSON.stringify({ showTestnets: 'OFF' }));
    const proposal = { origin: 'https://d.app', name: 'dApp', network: 'signet', methods: ['getAddress'], signal: new AbortController().signal };

    it('a website that asks to connect is refused without the user being asked', async () => {
      await wcService.ensureStarted();
      hide();

      const answer = await Promise.race([mocks.transport.approveSession(proposal), new Promise((resolve) => setTimeout(() => resolve('the user was asked'), 50))]);

      expect(answer).toBe(false);
      expect(wcService.snapshot().prompt).toBeNull();
    });

    it('a connected website is answered by a backend that reads the switch at each request', async () => {
      await wcService.ensureStarted();
      mocks.buildBackend.mockClear();
      await mocks.transport.getProvider({});
      const host = mocks.buildBackend.mock.calls[0][1];

      expect(await host.rgbShown()).toBe(true);
      hide();
      expect(await host.rgbShown()).toBe(false);
    });
  });
});
