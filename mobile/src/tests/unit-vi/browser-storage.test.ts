import { beforeEach, describe, expect, test, vi } from 'vitest';
import { STORAGE_KEY_BTC_XPUB, STORAGE_KEY_EVM_XPUB } from '@shared/types/IStorage';
import { BROWSER_STORAGE_KEYS, clearBrowserSession } from '../../modules/browser-storage';

const store = vi.hoisted(() => new Map<string, string>());

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    clear: async () => store.clear(),
    multiRemove: async (keys: string[]) => keys.forEach((key) => store.delete(key)),
  },
}));

describe('clearBrowserSession', () => {
  beforeEach(() => {
    store.clear();
    store.set(BROWSER_STORAGE_KEYS.TABS_KEY, '{"version":1,"tabs":[]}');
    store.set(BROWSER_STORAGE_KEYS.ACTIVE_TAB_KEY, 'tab-1');
    store.set(BROWSER_STORAGE_KEYS.SCREENSHOT_MANIFEST_KEY, '{}');
  });

  test('drops the saved tabs, the active tab and the screenshot index', async () => {
    await clearBrowserSession();

    expect([...store.keys()]).toEqual([]);
  });

  test('leaves everything else in app storage alone', async () => {
    // secure-storage.ts wipes the seed on iOS when the EVM xpub is missing at launch
    store.set(STORAGE_KEY_EVM_XPUB, 'xpub-of-the-wallet');
    store.set(STORAGE_KEY_BTC_XPUB + 0, 'zpub-of-the-wallet');
    store.set(BROWSER_STORAGE_KEYS.AUTOFILL_BTC_DISABLED_KEY, 'true');

    await clearBrowserSession();

    expect([...store.keys()].sort()).toEqual([STORAGE_KEY_BTC_XPUB + 0, STORAGE_KEY_EVM_XPUB, BROWSER_STORAGE_KEYS.AUTOFILL_BTC_DISABLED_KEY].sort());
  });
});
