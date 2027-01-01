import { BrowserContext, Dialog, Locator, Page } from '@playwright/test';

import { expect } from './fixtures';

export const assertOnboardingWelcome = async (page: Page) => {
  await expect(page.locator('body')).toHaveText(/Import wallet/i);
  await expect(page.locator('body')).toHaveText(/Create wallet/i);
};

export const assertOnboardingImport = async (page: Page) => {
  await expect(page.locator('body')).toHaveText(/Enter your secret recovery phrase or private key to import your wallet./);
};

export const fillOnboardingImport = async (page: Page, seed?: string) => {
  await page.getByRole('textbox').fill(seed || 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
};

export const assertOnboardingChoosePassword = async (page: Page) => {
  await expect(page.locator('body')).toHaveText(/Create your password/);
};

export const fillOnboardingChoosePassword = async (page: Page) => {
  await page.fill('input[name="password"]', 'qwerty');
  await page.fill('input[name="password_repeat"]', 'qwerty');
};

export const assertOnboardingAcceptTermsOfService = async (page: Page) => {
  await expect(page.locator('body')).toHaveText(/Terms of service/, { timeout: 33000 });
};

export const assertHome = async (page: Page) => {
  await expect(page.locator('body')).toHaveText(/Send/, { timeout: 33000 });
  await expect(page.locator('body')).toHaveText(/Receive/, { timeout: 33000 });
};

/**
 * A wallet restored from its cloud copy uploads once when it first opens here
 * (see `RgbWallet.adoptCloudCopy`). The web engine keeps no record of an
 * upload in flight, so leaving the page during it stops the wallet at the
 * next open (rgb-sdk-web issue #32). Call this before navigating away.
 */
export const helperRgbUploadSettled = async (page: Page) => {
  const pending = () =>
    page.evaluate(async () => {
      const key = 'STORAGE_KEY_RGB_BACKUP_STATE_rgb_testnet_0';
      const raw = (await chrome.storage.local.get(key))[key];
      return raw ? (JSON.parse(String(raw)).pendingMutations as number) : -1;
    });
  // Opening a wallet for the first time loads the engine, then restores or
  // creates the wallet, then uploads it.
  await expect.poll(pending, { timeout: 120_000 }).toBe(0);
};

/**
 * Picks a backup file on the Settings page and returns what the wallet
 * answered. The wallet does one thing at a time and refuses what cannot start
 * within half a minute ("still finishing an earlier operation … Try again in a
 * moment"): one that has just opened can still be syncing. Nothing was done
 * then, the user tries again, and so does this. The page reloads itself after
 * every answer; this returns once that reload is over.
 */
export const helperImportRgbBackupFile = async (page: Page, file: Parameters<Locator['setInputFiles']>[0]) => {
  for (let attempt = 1; ; attempt += 1) {
    let answer: string | undefined;
    const onDialog = (dialog: Dialog) => {
      // The question before it ("Replace the RGB … wallet state …?") is accepted; the answer is the one read.
      if (dialog.message().startsWith('RGB backup')) answer = dialog.message();
      void dialog.accept();
    };
    page.on('dialog', onDialog);
    try {
      const reloaded = page.waitForEvent('load', { timeout: 150_000 });
      await page.getByTestId('import-rgb-backup-input').setInputFiles(file);
      await expect.poll(() => answer, { timeout: 120_000 }).toBeDefined();
      await reloaded;
    } finally {
      page.off('dialog', onDialog);
    }
    if (!answer!.includes('still finishing an earlier operation') || attempt === 4) return answer!;
  }
};

/**
 * A new wallet learns USDT from the pinned contract file a moment after it
 * opens. Screens that offer assets read the list when they open: wait for it.
 */
export const helperRgbKnowsItsAssets = async (page: Page) => {
  const stored = () =>
    page.evaluate(async () => {
      const key = 'STORAGE_KEY_CACHED_TOKEN_LIST_V2rgb_testnet0';
      const raw = (await chrome.storage.local.get(key))[key];
      return raw ? (JSON.parse(String(raw)) as unknown[]).length : 0;
    });
  await expect.poll(stored, { timeout: 90_000 }).toBeGreaterThan(0);
};

/** Turns test networks on, as the switch in Settings does, and selects RGB Testnet. The next document picks both up. */
export const helperSelectRgbTestnet = async (page: Page) => {
  await page.evaluate(async () => {
    const stored = (await chrome.storage.local.get('STORAGE_KEY_SETTINGS')).STORAGE_KEY_SETTINGS;
    const settings = { ...(stored ? JSON.parse(String(stored)) : {}), showTestnets: 'ON' };
    await chrome.storage.local.set({ STORAGE_KEY_SETTINGS: JSON.stringify(settings), STORAGE_SELECTED_NETWORK: 'rgb_testnet' });
  });
};

/**
 * RGB Testnet is hidden until test networks are on, and an import opens the
 * mainnet wallet only. This turns them on, lets the test wallet open on Home
 * and waits for its first upload. Leaves the page on Home, RGB Testnet selected.
 */
export const helperOpenRgbTestnet = async (page: Page, extensionId: string) => {
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await helperSelectRgbTestnet(page);
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await helperRgbUploadSettled(page);
};

/**
 * An import checks the backup of the RGB mainnet wallet on a screen of its own, then goes on to the terms. A seed
 * whose wallet already has a cloud backup (any seed these tests have used before) stops there on a notice about it.
 */
export const helperPassRgbCheck = async (page: Page) => {
  const notice = page.getByTestId('VerifyingRgbBackup.Continue');
  const terms = page.getByRole('button', { name: 'Accept Terms' });
  // The check loads the engine, then restores or creates the wallet.
  await expect(notice.or(terms)).toBeVisible({ timeout: 120_000 });
  if (await notice.isVisible()) await notice.click();
};

/** `untilRgbCheck`: stop once the password is set, on the screen that checks the RGB backup. */
export const helperImportWallet = async (page: Page, extensionId: string, seed?: string, options: { untilRgbCheck?: boolean } = {}) => {
  // importing wallet
  await page.goto(`chrome-extension://${extensionId}/popup.html`);

  await assertOnboardingWelcome(page);
  await page.getByRole('button', { name: 'Import wallet' }).click();

  await assertOnboardingImport(page);
  await fillOnboardingImport(page, seed);
  await page.getByRole('button', { name: 'Import' }).click();

  await assertOnboardingChoosePassword(page);
  await fillOnboardingChoosePassword(page);
  await page.getByRole('button', { name: 'Set password' }).click();
  if (options.untilRgbCheck) return;

  await helperPassRgbCheck(page);

  await assertOnboardingAcceptTermsOfService(page);
  await page.getByRole('button', { name: 'Accept Terms' }).click();

  await assertHome(page);
};

/** Picks a network in the switcher on Home. */
export const helperSelectNetwork = async (page: Page, network: string) => {
  await page.getByTestId('NetworkSwitcherTrigger').click();
  await page.getByTestId(`network-option-${network}`).click();
};

/** What Chrome does to a service worker that had nothing to do for half a minute. */
export const stopServiceWorker = async (context: BrowserContext) => {
  const browser = await context.browser()!.newBrowserCDPSession();
  const { targetInfos } = await browser.send('Target.getTargets');
  const worker = targetInfos.find((target) => target.type === 'service_worker');
  await browser.send('Target.closeTarget', { targetId: worker!.targetId });
  await expect.poll(async () => (await browser.send('Target.getTargets')).targetInfos.some((target) => target.targetId === worker!.targetId)).toBe(false);
};

export const sleep = async (ms: number) => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};

export const getPopupPage = (page: Page): Page => {
  const pages = page.context().pages();
  // just returning the last page in the context, typically it should be the thing we need.
  // in case it ever changes we might need to implement some more advanced filtering by page url or title
  return pages[pages.length - 1];
};
