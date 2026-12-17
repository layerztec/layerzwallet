import AsyncStorage from '@react-native-async-storage/async-storage';

export const BROWSER_STORAGE_KEYS = {
  TABS_KEY: '@browser_tabs',
  ACTIVE_TAB_KEY: '@browser_active_tab',
  AUTOFILL_BTC_DISABLED_KEY: '@browser_autofill_btc_disabled',
  SCREENSHOT_MANIFEST_KEY: '@browser_screenshot_manifest',
} as const;

// Drops what the dApp browser saved about its session. Wallet data shares this storage, so never AsyncStorage.clear() here.
export async function clearBrowserSession() {
  await AsyncStorage.multiRemove([BROWSER_STORAGE_KEYS.TABS_KEY, BROWSER_STORAGE_KEYS.ACTIVE_TAB_KEY, BROWSER_STORAGE_KEYS.SCREENSHOT_MANIFEST_KEY]);
}
