import React, { createContext, useContext, useSyncExternalStore } from 'react';
import * as expoRouter from 'expo-router';
import TestRenderer, { type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthStateContext } from '@/src/hooks/AuthStateContext';
import { EStep, InitializationContext } from '@shared/hooks/InitializationContext';
import WalletConnectApproveModal from '../../features/walletconnect/components/WalletConnectApproveModal';
import { WcBootstrap } from '../../features/walletconnect/components/WcBootstrap';
import { wcService } from '../../features/walletconnect/modules/wc-service';

const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  resolveAccount: vi.fn(async () => 'rgb:signet:account'),
  walletKitInit: vi.fn(async () => ({ on: () => {}, core: { expirer: { on: () => {} } }, getActiveSessions: () => ({}) })),
  appState: new Set<(state: string) => void>(),
}));

// The native stack of expo-router: a call is queued and applied after the render at hand, `back()` pops whatever route
// is then on top, and a covered screen stays mounted.
const nav = vi.hoisted(() => {
  const nav = {
    stack: [] as string[],
    listeners: new Set<() => void>(),
    subscribe: (listener: () => void) => (nav.listeners.add(listener), () => void nav.listeners.delete(listener)),
    change: (apply: (stack: string[]) => string[]) =>
      void setImmediate(() => {
        nav.stack = apply(nav.stack);
        nav.listeners.forEach((listener) => listener());
      }),
  };
  return nav;
});
vi.mock('expo-router', () => {
  const router = {
    push: (route: string) => nav.change((stack) => [...stack, `${route}#${Math.random()}`]),
    back: () => nav.change((stack) => stack.slice(0, -1)),
    canGoBack: () => nav.stack.length > 1,
  };
  const FocusContext = createContext(true);
  return { router, useRouter: () => router, FocusContext, useIsFocused: () => useContext(FocusContext) };
});
vi.mock('react-native', () => ({
  AppState: { addEventListener: (_: string, listener: (state: string) => void) => (mocks.appState.add(listener), { remove: () => mocks.appState.delete(listener) }) },
  Platform: { OS: 'ios' },
  ScrollView: 'ScrollView',
  StyleSheet: { create: (s: unknown) => s },
  View: 'View',
}));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
vi.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: 'Icon' }));
vi.mock('@/components/Button', () => ({ default: 'Button' }));
vi.mock('@/components/DetachedSheet', () => ({ default: 'DetachedSheet' }));
vi.mock('@/components/ThemedText', () => ({ ThemedText: 'ThemedText' }));
vi.mock('@walletconnect/core', () => ({ Core: class {} }));
vi.mock('@reown/walletkit', () => ({ WalletKit: { init: mocks.walletKitInit } }));
vi.mock('@utexo/webrgb-walletconnect', () => ({ createWalletConnectWallet: () => ({ dispose: () => {} }) }));
vi.mock('@/src/class/layerz-storage', () => ({
  LayerzStorage: { getItem: async (key: string) => mocks.storage.get(key) ?? '', setItem: async (key: string, value: string) => void mocks.storage.set(key, value) },
}));
vi.mock('../../features/walletconnect/modules/wc-provider', () => ({ resolveAccount: mocks.resolveAccount, WC_NETWORK: 'signet', WC_METHODS: [], WC_RPC_METHODS: [] }));
vi.mock('@/src/features/walletconnect/modules/wc-service', () => import('../../features/walletconnect/modules/wc-service'));
vi.mock('@/src/hooks/AuthStateContext', () => ({ AuthStateContext: createContext({ isAuthenticated: true }) }));

const { FocusContext } = expoRouter as unknown as { FocusContext: React.Context<boolean> };
const SHEET = '/WalletConnectApproveModal';
const LOCK = '/BiometricLogin';

function App() {
  const stack = useSyncExternalStore(nav.subscribe, () => nav.stack);
  const isAuthenticated = !stack[stack.length - 1].startsWith(LOCK);
  return (
    <InitializationContext.Provider value={{ step: EStep.READY } as never}>
      <AuthStateContext.Provider value={{ isAuthenticated } as never}>
        <WcBootstrap />
        {stack.map((route, i) => (
          <FocusContext.Provider key={route} value={i === stack.length - 1}>
            {route.startsWith(SHEET) ? <WalletConnectApproveModal /> : null}
          </FocusContext.Provider>
        ))}
      </AuthStateContext.Provider>
    </InitializationContext.Provider>
  );
}

let app: ReactTestRenderer;
// React and the stack above both work in immediates: twenty turns are enough for any chain of them here.
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};
const routes = () => nav.stack.map((route) => route.split('#')[0]);
const press = (testID: string) => app.root.findByProps({ testID }).props.onPress();
const closeSheet = () => app.root.findByType('DetachedSheet' as never).props.onClose();
const { push, back } = expoRouter.router;

beforeEach(async () => {
  vi.stubEnv('EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID', 'a'.repeat(32));
  mocks.storage.clear();
  await wcService.reset();
  vi.clearAllMocks();
});
afterEach(() => app.unmount());

const start = async () => {
  nav.stack = ['/(tabs)', '/WalletConnectSessions'];
  app = TestRenderer.create(<App />);
  await settle();
};
const ask = (title: string, signal?: AbortSignal) => wcService.confirm(title, 'https://d.app', 'details', Date.now() + 60_000, signal);

describe('the approval sheet', () => {
  it.each<[string, boolean, (websiteGivesUp: () => void) => void]>([
    ['approved', true, () => press('wc-approve')],
    ['rejected', false, () => press('wc-reject')],
    ['swiped down', false, () => closeSheet()],
    ['left with the back button', false, () => back()],
    ['given up by the website', false, (giveUp) => giveUp()],
  ])('%s: closes itself and nothing under it', async (_, approved, end) => {
    await start();
    const website = new AbortController();
    const answer = ask('one', website.signal);
    await settle();
    expect(routes()).toEqual(['/(tabs)', '/WalletConnectSessions', SHEET]);

    end(() => website.abort());
    await settle();

    expect(await answer).toBe(approved);
    expect(routes()).toEqual(['/(tabs)', '/WalletConnectSessions']);
  });

  it('asked for under the lock, opens only after it', async () => {
    await start();
    push(LOCK as never);
    await settle();
    void ask('one');
    await settle();
    expect(routes()).toEqual(['/(tabs)', '/WalletConnectSessions', LOCK]);

    back(); // unlocked
    await settle();
    expect(routes()).toEqual(['/(tabs)', '/WalletConnectSessions', SHEET]);
  });

  it('whose request ends under the lock leaves the lock alone, and is gone after it', async () => {
    await start();
    const website = new AbortController();
    void ask('one', website.signal);
    await settle();
    push(LOCK as never);
    await settle();

    website.abort();
    await settle();
    expect(routes()).toEqual(['/(tabs)', '/WalletConnectSessions', SHEET, LOCK]);

    back(); // unlocked
    await settle();
    expect(routes()).toEqual(['/(tabs)', '/WalletConnectSessions']);
  });

  it.each([
    ['before the sheet has rendered without it', async () => {}],
    ['before the sheet is gone', () => new Promise((resolve) => setImmediate(resolve))],
    ['after the sheet is gone', () => settle()],
  ])('does not answer the request behind its own, which comes %s', async (_, wait) => {
    await start();
    const first = ask('one');
    const second = first.then(wait).then(() => ask('two'));
    await settle();
    press('wc-approve');
    await settle();
    await settle();

    expect(wcService.snapshot().prompt?.title).toBe('two');
    expect(app.root.findAllByProps({ testID: 'wc-approve' })).toHaveLength(1);
    press('wc-approve');
    await settle();

    expect(await second).toBe(true);
    expect(routes()).toEqual(['/(tabs)', '/WalletConnectSessions']);
  });
});

describe('the start at app launch', () => {
  it('that failed is tried again when the app returns to the front, and not once it runs', async () => {
    mocks.storage.set('@layerz/wc-had-sessions', 'true').set('STORAGE_KEY_SETTINGS', JSON.stringify({ showTestnets: 'ON' }));
    mocks.resolveAccount.mockRejectedValueOnce(new Error('offline'));
    const appIs = async (state: string) => {
      mocks.appState.forEach((listener) => listener(state));
      await settle();
    };
    await start();
    expect(wcService.snapshot()).toMatchObject({ status: 'idle', error: 'offline' });

    await appIs('background');
    expect(mocks.resolveAccount).toHaveBeenCalledTimes(1);
    await appIs('active');
    expect(wcService.snapshot()).toMatchObject({ status: 'ready', error: '' });
    mocks.storage.set('@layerz/wc-had-sessions', 'true');
    await appIs('active');
    expect(mocks.walletKitInit).toHaveBeenCalledTimes(1);

    app.unmount();
    await settle();
    expect(mocks.appState.size).toBe(0);
  });
});
