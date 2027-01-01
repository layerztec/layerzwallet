import type { BrowserContext, Page } from '@playwright/test';

import { expect, test } from './fixtures';
import { MessageType } from '@shared/types/IBackgroundCaller';
import { assertHome, assertOnboardingWelcome, fillOnboardingChoosePassword, helperImportWallet, helperSelectNetwork, stopServiceWorker } from './helpers';

const SITE = 'https://site.example/';

const isPanel = (page: Page) => page.url().includes('popup.html?view=panel');

const openSite = async (context: BrowserContext, page: Page) => {
  await context.route(`${SITE}**`, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' }));
  await page.goto(SITE);
};

/** A click on the toolbar icon in the browser window of `page`. */
const clickToolbarIcon = async (context: BrowserContext, page: Page, extensionId: string) => {
  const pageSession = await context.newCDPSession(page);
  const { targetInfo } = await pageSession.send('Target.getTargetInfo');
  const browser = await context.browser()!.newBrowserCDPSession();
  const { targetInfos } = await browser.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const tab = targetInfos.find((target) => target.url === targetInfo.url);
  await browser.send('Extensions.triggerAction' as any, { id: extensionId, targetId: tab!.targetId } as any);
};

/** `closing`: the panel of another window, which goes away when this one opens. */
const openPanel = async (context: BrowserContext, page: Page, extensionId: string, closing?: Page) => {
  const [worker] = context.serviceWorkers();
  await expect.poll(() => worker.evaluate(async () => (await chrome.sidePanel.getPanelBehavior()).openPanelOnActionClick)).toBe(true);
  await clickToolbarIcon(context, page, extensionId);
  const find = () => context.pages().find((candidate) => isPanel(candidate) && candidate !== closing);
  await expect.poll(() => !!find()).toBe(true);
  return find()!;
};

/** The window that opens for a request of the site on `page`. */
const openRequest = async (context: BrowserContext, page: Page) => {
  const opened = context.waitForEvent('page');
  const accounts = page.evaluate(() => (window as any).ethereum.request({ method: 'eth_requestAccounts', params: [] }));
  accounts.catch(() => {}); // not every test answers it
  return { window: await opened, accounts };
};

test('the toolbar icon opens the wallet in the side panel, one at a time', async ({ page, context, extensionId }) => {
  await openSite(context, page);
  const first = await openPanel(context, page, extensionId);
  await assertOnboardingWelcome(first);

  const [worker] = context.serviceWorkers();
  const secondSite = `${SITE}second`;
  const [otherWindow] = await Promise.all([context.waitForEvent('page'), worker.evaluate((url) => chrome.windows.create({ url }).then(() => undefined), secondSite)]);
  await otherWindow.waitForURL(secondSite);

  const closed = first.waitForEvent('close');
  const second = await openPanel(context, otherWindow, extensionId, first);
  await closed;
  await assertOnboardingWelcome(second);
});

test('an open side panel outlives the background script and follows the network a site asks for', async ({ page, context, extensionId }) => {
  await helperImportWallet(page, extensionId);
  await openSite(context, page);
  const panel = await openPanel(context, page, extensionId);
  const network = panel.getByTestId('NetworkSwitcherTrigger');
  const switchChain = (chainId: string) => page.evaluate((id) => (window as any).ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: id }] }), chainId);

  // The address of Stacks is made in the background, from the seed.
  await helperSelectNetwork(panel, 'stacks');
  await stopServiceWorker(context);
  await panel.goto(`chrome-extension://${extensionId}/popup.html?view=panel#/receive`);
  await expect(panel.locator('a[href*="/address/SP"]')).toBeVisible({ timeout: 30_000 });
  await panel.goto(`chrome-extension://${extensionId}/popup.html?view=panel#/home`);

  // Sites know EVM networks only: another one stays as the user picked it.
  const selected = () => panel.evaluate(async () => (await chrome.storage.local.get('STORAGE_SELECTED_NETWORK')).STORAGE_SELECTED_NETWORK);
  await switchChain('0x1e');
  await expect.poll(selected).toBe('rootstock');
  await expect(network).toContainText('Stacks');
  await helperSelectNetwork(panel, 'rootstock');
  await switchChain('0x1012');
  await expect(network).toContainText('Citrea');

  // Nor does it follow another wallet page to one that is not EVM.
  await panel.evaluate(() => chrome.storage.local.set({ STORAGE_SELECTED_NETWORK: 'spark' }));
  await panel.waitForTimeout(500);
  await expect(network).toContainText('Citrea');
});

test('a wallet removed on another page is gone from the side panel and the background', async ({ page, context, extensionId }) => {
  await helperImportWallet(page, extensionId);
  await openSite(context, page);
  const panel = await openPanel(context, page, extensionId);
  await assertHome(panel);
  await page.goto(`chrome-extension://${extensionId}/popup.html#/settings`);
  page.on('dialog', (dialog) => void dialog.accept());

  // The panel takes its time to close and hands its seed to the background meanwhile, as a balance poll does.
  await panel.evaluate((type) => {
    const close = window.close.bind(window);
    window.close = () => {
      window.close = () => {};
      setTimeout(async () => {
        await chrome.runtime.sendMessage({ type, params: ['the seed of the removed wallet'] });
        close();
      }, 1500);
    };
  }, MessageType.SET_MASTER_SEED);
  await page.getByTestId('clear-storage').click();
  await assertOnboardingWelcome(page);
  await expect.poll(() => panel.isClosed()).toBe(true);
  expect(await page.evaluate((type) => chrome.runtime.sendMessage({ type, params: [] }), MessageType.GET_MASTER_SEED)).toBe('');
});

test('a wallet is set up on one page at a time, and ends up in the side panel', async ({ page, context, extensionId }) => {
  await openSite(context, page);
  // Without a wallet, the window for a request of a site shows the onboarding.
  const { window: first } = await openRequest(context, page);
  await first.getByRole('button', { name: 'Import wallet' }).click();
  const panel = await openPanel(context, page, extensionId);
  await assertOnboardingWelcome(panel);
  expect(first.isClosed()).toBe(false);
  await panel.getByRole('button', { name: 'Create wallet' }).click();
  await expect.poll(() => first.isClosed()).toBe(true);
  await expect(panel.getByRole('button', { name: 'Next' })).toBeEnabled();

  const { window: second } = await openRequest(context, page);
  await fillOnboardingChoosePassword(second);
  await second.getByRole('button', { name: 'Set password' }).click();
  await expect.poll(() => panel.isClosed()).toBe(true);
  await second.getByRole('button', { name: 'Accept Terms' }).click();
  await assertHome(second);

  await assertHome(await openPanel(context, page, extensionId, panel));
  await expect.poll(() => second.isClosed()).toBe(true);
});

test('the terms do not open a wallet whose seed the background script has lost', async ({ page, context, extensionId }) => {
  await helperImportWallet(page, extensionId);
  await page.goto(`chrome-extension://${extensionId}/popup.html#/settings`);
  await page.evaluate(() => chrome.storage.local.remove('STORAGE_KEY_ACCEPTED_TOS'));
  await stopServiceWorker(context);
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.reload();
  await page.getByRole('button', { name: 'Accept Terms' }).click();
  await expect(page.getByPlaceholder('Enter your password')).toBeVisible();
});

test('the recovery phrase does not stay in view when the side panel loses focus', async ({ page, context, extensionId }) => {
  await helperImportWallet(page, extensionId);
  await openSite(context, page);
  const panel = await openPanel(context, page, extensionId);
  await panel.goto(`chrome-extension://${extensionId}/popup.html?view=panel#/seed-backup`);
  const view = panel.getByRole('button', { name: 'View Seed Phrase' });
  await view.click();
  await panel.getByTestId('password-provider-input2').fill('qwerty');
  await panel.getByTestId('unlock-wallet-button').click();
  await expect(panel.getByAltText('Seed phrase QR code')).toBeVisible();

  // Playwright keeps every page focused, so the event comes from here.
  await panel.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(panel.getByAltText('Seed phrase QR code')).toBeHidden();
  await expect(panel.getByText('abandon')).toBeHidden();
  await expect(view).toBeVisible();
});

test('a request of a site survives the unlock, next to an open side panel', async ({ page, context, extensionId }) => {
  await helperImportWallet(page, extensionId);
  await openSite(context, page);
  const panel = await openPanel(context, page, extensionId);
  // Home asks for balances and would hand the seed to the next background script before the window opens.
  await panel.getByTestId('settings-button').click();
  await stopServiceWorker(context);

  const { window: request, accounts } = await openRequest(context, page);
  await request.getByPlaceholder('Enter your password').fill('qwerty');
  await request.getByRole('button', { name: 'Unlock', exact: true }).click();
  await request.getByRole('button', { name: 'Allow' }).click();
  expect(await accounts).toEqual(['0x9858EfFD232B4033E47d90003D41EC34EcaEda94']);
  await expect(panel.getByTestId('clear-storage')).toBeVisible();
});

test('a second password for the same wallet is refused', async ({ page, extensionId }) => {
  await helperImportWallet(page, extensionId, undefined, { untilRgbCheck: true });
  await expect(page.getByText('Verifying RGB backup…')).toBeVisible();
  await page.goBack();
  await page.fill('input[name="password"]', 'other');
  await page.fill('input[name="password_repeat"]', 'other');
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByRole('alert')).toContainText('This password was not set');
});
