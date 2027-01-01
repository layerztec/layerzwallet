import { beforeEach, describe, expect, it, vi } from 'vitest';

// The adapters are the library's own here: what is under test is that two of them on one client give a website one answer.
const mocks = vi.hoisted(() => {
  const heard = new Map<string, Set<(data: unknown) => void>>();
  const client = {
    on: (event: string, listener: (data: unknown) => void) => void (heard.get(event) ?? heard.set(event, new Set()).get(event)!).add(listener),
    off: (event: string, listener: (data: unknown) => void) => void heard.get(event)?.delete(listener),
    core: { expirer: { on: () => {}, off: () => {} } },
    getActiveSessions: () => sessions,
    approveSession: vi.fn(async (_: { namespaces: Record<string, { accounts: string[] }> }) => ({ topic: 't', peer: { metadata: { url: 'https://d.app' } } })),
    rejectSession: vi.fn(async () => {}),
    disconnectSession: vi.fn(async ({ topic }: { topic: string }) => void delete sessions[topic]),
    respondSessionRequest: vi.fn(async () => {}),
  };
  const sessions: Record<string, unknown> = {};
  return { heard, client, sessions, storage: new Map<string, string>() };
});

vi.mock('@walletconnect/core', () => ({ Core: class {} }));
vi.mock('@reown/walletkit', () => ({ WalletKit: { init: async () => mocks.client } }));
vi.mock('@/src/class/layerz-storage', () => ({
  LayerzStorage: { getItem: async (key: string) => mocks.storage.get(key) ?? '', setItem: async (key: string, value: string) => void mocks.storage.set(key, value) },
}));
vi.mock('../../features/walletconnect/modules/wc-provider', () => ({
  buildBackend: async () => ({ enable: async () => ({}), getInfo: async () => ({}) }),
  resolveAccount: async (network: string) => `rgb:${network}:id-of-${network}`,
  WC_NETWORKS: { mainnet: 'rgb', signet: 'rgb_testnet' },
  WC_METHODS: ['enable', 'getInfo', 'getAddress'],
  WC_RPC_METHODS: ['rgb_enable', 'rgb_getInfo', 'rgb_getAddress'],
}));

import { wcService } from '../../features/walletconnect/modules/wc-service';

const proposalFor = (network: string) => ({
  id: 1,
  params: {
    id: 1,
    expiryTimestamp: Math.floor(Date.now() / 1000) + 300,
    proposer: { publicKey: 'k', metadata: { name: 'dApp', description: '', url: 'https://d.app', icons: [] } },
    sessionProperties: { webrgb: 'webrgb:1' },
    requiredNamespaces: { rgb: { chains: [`rgb:${network}`], methods: ['rgb_enable', 'rgb_getInfo'], events: [] } },
    optionalNamespaces: { rgb: { chains: [`rgb:${network}`], methods: ['rgb_getAddress'], events: [] } },
  },
});

describe('a website that asks to connect, with both RGB wallets served', () => {
  beforeEach(async () => {
    vi.stubEnv('EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID', 'a'.repeat(32));
    await wcService.reset();
    mocks.storage.set('STORAGE_KEY_SETTINGS', JSON.stringify({ showTestnets: 'ON' }));
    mocks.heard.clear();
    for (const topic of Object.keys(mocks.sessions)) delete mocks.sessions[topic];
    vi.clearAllMocks();
    await wcService.ensureStarted();
  });

  const propose = (network: string) => mocks.heard.get('session_proposal')!.forEach((listener) => listener(proposalFor(network)));

  it.each(['mainnet', 'signet'])('on %s: is asked once, and gets that wallet and no refusal', async (network) => {
    propose(network);
    await vi.waitFor(() => expect(wcService.snapshot().prompt?.details).toContain(`Network: ${network}`));
    wcService.snapshot().prompt!.resolve(true);

    await vi.waitFor(() => expect(mocks.client.approveSession).toHaveBeenCalledTimes(1));
    expect(mocks.client.approveSession.mock.calls[0][0].namespaces.rgb.accounts).toEqual([`rgb:${network}:id-of-${network}`]);
    expect(mocks.client.rejectSession).not.toHaveBeenCalled();
    expect(wcService.snapshot().prompt).toBeNull();
  });

  it('on a network that is not served: one refusal, and the user is not asked', async () => {
    propose('other');

    await vi.waitFor(() => expect(mocks.client.rejectSession).toHaveBeenCalledTimes(1));
    expect(mocks.client.approveSession).not.toHaveBeenCalled();
    expect(wcService.snapshot().prompt).toBeNull();
  });
});

describe('websites connected in an earlier run, with both RGB wallets served', () => {
  const session = (topic: string, network: string, methods = ['rgb_enable', 'rgb_getInfo']) => ({
    topic,
    expiry: Math.floor(Date.now() / 1000) + 3600,
    sessionProperties: { webrgb: 'webrgb:1' },
    namespaces: { rgb: { accounts: [`rgb:${network}:id-of-${network}`], methods, events: [] } },
    peer: { metadata: { name: topic, url: 'https://d.app' } },
  });

  beforeEach(async () => {
    vi.stubEnv('EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID', 'a'.repeat(32));
    await wcService.reset();
    mocks.storage.set('STORAGE_KEY_SETTINGS', JSON.stringify({ showTestnets: 'ON' }));
    mocks.heard.clear();
    Object.assign(mocks.sessions, {
      onMainnet: session('onMainnet', 'mainnet'),
      onTest: session('onTest', 'signet'),
      tooWide: session('tooWide', 'signet', ['rgb_enable', 'rgb_getInfo', 'rgb_sendAsset']),
    });
    vi.clearAllMocks();
    await wcService.ensureStarted();
  });

  it('each is listed with its network, and one that was given more than is served now is disconnected', async () => {
    expect(wcService.snapshot().sessions.map((s) => [s.topic, s.network])).toEqual([
      ['onMainnet', 'mainnet'],
      ['onTest', 'signet'],
    ]);
    await vi.waitFor(() => expect(mocks.client.disconnectSession.mock.calls.map(([{ topic }]) => topic)).toEqual(['tooWide']));
  });

  it('the next launch starts for those of a wallet that is not served now', async () => {
    await wcService.reset();
    mocks.storage.set('STORAGE_KEY_SETTINGS', JSON.stringify({ showTestnets: 'OFF' }));
    Object.assign(mocks.sessions, { onTest: session('onTest', 'signet') });

    await wcService.ensureStarted();

    expect(wcService.snapshot().sessions).toEqual([]);
    await vi.waitFor(() => expect(mocks.storage.get('@layerz/wc-had-sessions')).toBe('true'));
  });

  it.each(['onMainnet', 'onTest'])('%s is disconnected by the user', async (topic) => {
    await wcService.disconnect(topic);

    expect(mocks.client.disconnectSession.mock.calls.map(([call]) => call.topic)).toContain(topic);
    expect(wcService.snapshot().sessions.map((s) => s.topic)).not.toContain(topic);
  });

  it.each([
    ['onMainnet', 'mainnet'],
    ['onTest', 'signet'],
  ])('a request of %s gets one answer', async (topic, network) => {
    mocks.heard.get('session_request')!.forEach((listener) => listener({ id: 7, topic, params: { chainId: `rgb:${network}`, request: { method: 'rgb_getInfo', params: [] } } }));

    await vi.waitFor(() => expect(mocks.client.respondSessionRequest).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.client.respondSessionRequest).toHaveBeenCalledTimes(1);
  });
});
