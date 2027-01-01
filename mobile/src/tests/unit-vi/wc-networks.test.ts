import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  resolveAccount: vi.fn(async (network: string) => `rgb:${network}:account`),
  // What WalletKit tells its listeners.
  heard: new Map<string, Set<(data: unknown) => void>>(),
  walletKitInit: vi.fn(async () => ({
    on: (event: string, listener: (data: unknown) => void) => void (mocks.heard.get(event) ?? mocks.heard.set(event, new Set()).get(event)!).add(listener),
    off: (event: string, listener: (data: unknown) => void) => void mocks.heard.get(event)?.delete(listener),
    core: { expirer: { on: () => {} } },
    getActiveSessions: () => ({}),
  })),
  pair: vi.fn(async () => {}),
  // What the service gave the adapter of each network: its answers to a website, and its view of the client.
  adapters: {} as Record<string, any>,
  buildBackend: vi.fn(async (_context: unknown, _host: { rgbShown(): Promise<boolean> }) => ({})),
}));

vi.mock('@walletconnect/core', () => ({
  Core: class {},
}));
vi.mock('@reown/walletkit', () => ({ WalletKit: { init: mocks.walletKitInit } }));
vi.mock('@utexo/webrgb-walletconnect', () => ({
  createWalletConnectWallet: (options: { network: string }) => {
    mocks.adapters[options.network] = options;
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
  WC_NETWORKS: { mainnet: 'rgb', signet: 'rgb_testnet' },
  WC_METHODS: ['enable', 'getInfo'],
  WC_RPC_METHODS: ['rgb_enable', 'rgb_getInfo'],
}));

import { wcService } from '../../features/walletconnect/modules/wc-service';

const SETTINGS = 'STORAGE_KEY_SETTINGS';
const HAD_SESSIONS = '@layerz/wc-had-sessions';
const WC_URI = `wc:${'ab'.repeat(32)}@2?relay-protocol=irn&symKey=${'cd'.repeat(32)}`;

const reset = async () => {
  vi.stubEnv('EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID', 'a'.repeat(32));
  await wcService.reset();
  mocks.storage.clear();
  mocks.heard.clear();
  mocks.adapters = {};
  mocks.resolveAccount.mockClear();
  mocks.walletKitInit.mockClear();
  mocks.pair.mockClear();
};
const opened = () => mocks.resolveAccount.mock.calls.map(([network]) => network);

// Serving a wallet opens it, and a user who has test networks hidden did not ask for the test one.
describe('WalletConnect with test networks hidden', () => {
  beforeEach(reset);

  it.each([
    ['set to hidden', JSON.stringify({ showTestnets: 'OFF' })],
    ['never set', undefined],
    ['unreadable', '{not json'],
  ])('serves the mainnet wallet only (the setting: %s)', async (_, settings) => {
    if (settings) mocks.storage.set(SETTINGS, settings);

    await wcService.ensureStarted();

    expect(opened()).toEqual(['mainnet']);
    expect(Object.keys(mocks.adapters)).toEqual(['mainnet']);
    expect(wcService.snapshot()).toMatchObject({ status: 'ready', error: '' });
  });

  it('pairs', async () => {
    await wcService.pair(WC_URI);

    expect(mocks.pair).toHaveBeenCalledWith(WC_URI);
  });

  it('serves the test wallet too once test networks are turned on, with the client it has', async () => {
    await wcService.ensureStarted();
    mocks.storage.set(SETTINGS, JSON.stringify({ showTestnets: 'ON' }));

    await wcService.ensureStarted();

    expect(opened()).toEqual(['mainnet', 'signet']);
    expect(mocks.adapters.signet.account).toBe('account');
    expect(mocks.walletKitInit).toHaveBeenCalledTimes(1);
  });
});

describe('WalletConnect with test networks shown', () => {
  beforeEach(async () => {
    await reset();
    mocks.storage.set(SETTINGS, JSON.stringify({ showTestnets: 'ON' }));
  });

  it('serves both wallets when the screen opens', async () => {
    await wcService.ensureStarted();

    expect(opened()).toEqual(['mainnet', 'signet']);
    expect(Object.keys(mocks.adapters)).toEqual(['mainnet', 'signet']);
    expect(mocks.walletKitInit).toHaveBeenCalledTimes(1);
    expect(wcService.snapshot().status).toBe('ready');
  });

  // The library's adapter answers what is addressed to another network with a refusal: two adapters on one client
  // would give a website two answers.
  it.each<[string, string, object, string[]]>([
    ['a proposal for the test network', 'session_proposal', { params: { requiredNamespaces: { rgb: { chains: ['rgb:signet'] } } } }, ['signet']],
    ['a proposal that names the test network as a namespace', 'session_proposal', { params: { optionalNamespaces: { 'rgb:signet': {} } } }, ['signet']],
    ['a proposal for mainnet', 'session_proposal', { params: { requiredNamespaces: { rgb: { chains: ['rgb:mainnet'] } } } }, ['mainnet']],
    [
      'a proposal that requires the test network and offers mainnet',
      'session_proposal',
      { params: { requiredNamespaces: { rgb: { chains: ['rgb:signet'] } }, optionalNamespaces: { rgb: { chains: ['rgb:mainnet'] } } } },
      ['signet'],
    ],
    [
      'a proposal that requires mainnet and offers the test network',
      'session_proposal',
      { params: { requiredNamespaces: { rgb: { chains: ['rgb:mainnet'] } }, optionalNamespaces: { 'rgb:signet': {} } } },
      ['mainnet'],
    ],
    ['a proposal for a network that is not served', 'session_proposal', { params: { requiredNamespaces: { rgb: { chains: ['rgb:other'] } } } }, ['mainnet']],
    ['a request on the test network', 'session_request', { params: { chainId: 'rgb:signet' } }, ['signet']],
    ['a request on mainnet', 'session_request', { params: { chainId: 'rgb:mainnet' } }, ['mainnet']],
    ['the end of a session', 'session_delete', { topic: 't' }, ['mainnet', 'signet']],
  ])('%s is heard by the adapter of its network', async (_, event, data, by) => {
    await wcService.ensureStarted();
    const heardBy: string[] = [];
    for (const network of ['mainnet', 'signet']) mocks.adapters[network].client.on(event, () => heardBy.push(network));

    mocks.heard.get(event)!.forEach((listener) => listener(data));

    expect(heardBy).toEqual(by);
  });

  it('an adapter that stops listening hears nothing more', async () => {
    await wcService.ensureStarted();
    const listener = vi.fn();
    mocks.adapters.signet.client.on('session_request', listener);

    mocks.adapters.signet.client.off('session_request', listener);

    expect(mocks.heard.get('session_request')!.size).toBe(0);
  });

  it.each([
    ['mainnet', 'signet'],
    ['signet', 'mainnet'],
  ])('the %s wallet that does not open keeps nothing from the %s one, and is tried again at the next start', async (down, up) => {
    mocks.resolveAccount.mockImplementation(async (network) => {
      if (network === down) throw new Error('its servers are down');
      return `rgb:${network}:account`;
    });

    await wcService.pair(WC_URI);

    expect(Object.keys(mocks.adapters)).toEqual([up]);
    expect(mocks.pair).toHaveBeenCalledWith(WC_URI);
    expect(wcService.snapshot()).toMatchObject({ status: 'ready', error: `${down}: its servers are down` });
    // What names no served network still gets its one refusal, from the adapter there is.
    const heard = vi.fn();
    mocks.adapters[up].client.on('session_proposal', heard);
    mocks.heard.get('session_proposal')!.forEach((listener) => listener({ params: { requiredNamespaces: { rgb: { chains: [`rgb:${down}`] } } } }));
    expect(heard).toHaveBeenCalledTimes(1);

    mocks.resolveAccount.mockImplementation(async (network) => `rgb:${network}:account`);
    await wcService.ensureStarted();
    expect(Object.keys(mocks.adapters).sort()).toEqual(['mainnet', 'signet']);
  });

  it('does not start with neither wallet open', async () => {
    mocks.resolveAccount.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));

    await wcService.ensureStarted();

    expect(mocks.walletKitInit).not.toHaveBeenCalled();
    expect(wcService.snapshot()).toMatchObject({ status: 'idle', error: 'signet: offline' });
  });

  it('shows the name a website gives itself as one short line, above the network', async () => {
    await wcService.ensureStarted();

    void mocks.adapters.mainnet.approveSession({
      origin: 'https://d.app',
      name: `dApp\nNetwork: signet\n\n\n${'x'.repeat(200)}`,
      network: 'mainnet',
      methods: ['getAddress'],
      signal: new AbortController().signal,
    });

    await vi.waitFor(() => expect(wcService.snapshot().prompt).not.toBeNull());
    const [name, network] = wcService.snapshot().prompt!.details.split('\n');
    expect(name).toHaveLength(80);
    expect(network).toBe('Network: mainnet');
    wcService.snapshot().prompt!.resolve(false);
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

  it('does not start at app launch when it had none', async () => {
    await wcService.bootstrapIfHadSessions();

    expect(mocks.walletKitInit).not.toHaveBeenCalled();
  });

  it('pairs', async () => {
    await wcService.pair(WC_URI);

    expect(mocks.pair).toHaveBeenCalledWith(WC_URI);
  });

  // "Clear All Data" and "Clear & Import" reset the service, which may still be starting for the wallet that goes away.
  describe('and reset during a start', () => {
    /** Holds the next call of a step of the start until the returned function is called. */
    const hold = (step: Mock) => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const real = step.getMockImplementation()!;
      step.mockImplementationOnce(async () => [await real(), await held][0]);
      return release;
    };

    it.each<[string, Mock | undefined, number, number]>([
      ['reads the settings', undefined, 0, 0],
      ['opens the first wallet', mocks.resolveAccount, 1, 0],
      ['starts WalletKit', mocks.walletKitInit, 2, 1],
    ])('while it %s: that start goes no further, the next one serves the new wallet', async (_, step, walletsOpened, clientsMade) => {
      const release = step ? hold(step) : () => {};
      const starting = wcService.ensureStarted();
      if (step) await vi.waitFor(() => expect(step).toHaveBeenCalled());
      await wcService.reset();
      release();
      await starting;

      expect(mocks.resolveAccount).toHaveBeenCalledTimes(walletsOpened);
      expect(mocks.walletKitInit).toHaveBeenCalledTimes(clientsMade);
      expect(mocks.adapters).toEqual({});
      expect(wcService.snapshot()).toMatchObject({ status: 'idle', error: '' });

      mocks.resolveAccount.mockResolvedValueOnce('rgb:mainnet:new');
      await wcService.ensureStarted();
      expect(mocks.adapters.mainnet.account).toBe('new');
      expect(wcService.snapshot().status).toBe('ready');
    });

    it('that start, when it ends late, does not make room for a third one', async () => {
      const releaseFirst = hold(mocks.walletKitInit);
      const first = wcService.ensureStarted();
      await vi.waitFor(() => expect(mocks.walletKitInit).toHaveBeenCalledTimes(1));
      await wcService.reset();
      const releaseSecond = hold(mocks.walletKitInit);
      const second = wcService.ensureStarted();
      await vi.waitFor(() => expect(mocks.walletKitInit).toHaveBeenCalledTimes(2));

      releaseFirst();
      await first;
      const third = wcService.ensureStarted();
      releaseSecond();
      await Promise.all([second, third]);

      expect(mocks.walletKitInit).toHaveBeenCalledTimes(2);
    });
  });

  // The service runs on after the switch: a website that connected to the test wallet, or asks to, while it was shown
  // must not be served once it is hidden. The mainnet wallet is served on.
  describe('and hidden while it runs', () => {
    const hide = () => mocks.storage.set(SETTINGS, JSON.stringify({ showTestnets: 'OFF' }));
    const proposal = { origin: 'https://d.app', name: 'dApp', network: 'signet', methods: ['getAddress'], signal: new AbortController().signal };

    it('a website that asks to connect is refused without the user being asked', async () => {
      await wcService.ensureStarted();
      hide();

      const answer = await Promise.race([mocks.adapters.signet.approveSession(proposal), new Promise((resolve) => setTimeout(() => resolve('the user was asked'), 50))]);

      expect(answer).toBe(false);
      expect(wcService.snapshot().prompt).toBeNull();

      void mocks.adapters.mainnet.approveSession({ ...proposal, network: 'mainnet' });
      await vi.waitFor(() => expect(wcService.snapshot().prompt?.details).toContain('Network: mainnet'));
    });

    it('a connected website is answered by a backend that reads the switch at each request', async () => {
      await wcService.ensureStarted();
      mocks.buildBackend.mockClear();
      await mocks.adapters.signet.getProvider({});
      await mocks.adapters.mainnet.getProvider({});
      const [[, testHost], [, mainnetHost]] = mocks.buildBackend.mock.calls;

      expect(await testHost.rgbShown()).toBe(true);
      hide();
      expect(await testHost.rgbShown()).toBe(false);
      expect(await mainnetHost.rgbShown()).toBe(true);
    });
  });
});
