import type { BrowserContext, Page } from '@playwright/test';

import { MessageType } from '@shared/types/IBackgroundCaller';
import { expect, test } from './fixtures';
import { helperImportWallet } from './helpers';

const SITE = 'https://site.example/';

const openSite = async (context: BrowserContext, page: Page) => {
  await context.route(`${SITE}**`, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Site</title>' }));
  await page.goto(SITE);
};

/** Sends an event of the site itself, not of the injected provider, and returns the answer if there is one. */
const sendEvent = (page: Page, request: Record<string, unknown>) =>
  page.evaluate(
    (detail) =>
      new Promise<unknown>((resolve) => {
        document.addEventListener('LayerzWalletExtension', (e) => {
          const answer = JSON.parse((e as CustomEvent).detail);
          if (answer.for === 'webpage' && answer.id === detail.id) resolve(answer.error ?? answer.response);
        });
        document.dispatchEvent(new CustomEvent('LayerzWalletExtension', { detail: JSON.stringify(detail) }));
      }),
    { for: 'contentScript', params: [], id: 1, ...request }
  );

test('the wallet takes the name of a site from the browser', async ({ page, context, extensionId }) => {
  await helperImportWallet(page, extensionId);
  const walletPage = await context.newPage();
  await walletPage.goto(`chrome-extension://${extensionId}/popup.html#/settings`);
  const allow = (site: string) => walletPage.evaluate((list) => chrome.storage.local.set({ STORAGE_KEY_WHITELIST: list }), JSON.stringify([site]));
  await openSite(context, page);
  await allow('other.example');
  expect(await sendEvent(page, { method: 'eth_accounts', from: 'other.example' })).toEqual([]);
  await allow('site.example');
  expect(await sendEvent(page, { method: 'eth_accounts', from: 'other.example', id: 2 })).toEqual(['0x9858EfFD232B4033E47d90003D41EC34EcaEda94']);

  const params = ['0x4578616d706c65', '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'];
  for (const request of [{ method: 'personal_sign', from: 'other.example' }, { method: 'personal_sign&from=other.example' }, { method: 'personal_sign', id: '1&from=other.example' }]) {
    const opened = context.waitForEvent('page');
    void sendEvent(page, { params, ...request }).catch(() => {}); // no answer: the window is closed below
    const window = await opened;
    await expect(window.getByText(request.method === 'personal_sign' ? 'site.example' : 'Unknown method')).toBeVisible(); // the window of an unknown method names no site
    await expect(window.getByText('other.example', { exact: true })).toBeHidden();
    await window.close();
  }
});

test('a sandboxed page does not pass for the site it comes from', async ({ page, context, extensionId }) => {
  await helperImportWallet(page, extensionId);
  await page.evaluate(() => chrome.storage.local.set({ STORAGE_KEY_WHITELIST: JSON.stringify(['site.example']) }));
  await context.route(SITE, (route) => route.fulfill({ contentType: 'text/html', headers: { 'content-security-policy': 'sandbox allow-scripts' }, body: '<!doctype html>' }));
  await page.goto(SITE);
  for (const [id, method] of ['eth_accounts', 'personal_sign'].entries()) expect(await sendEvent(page, { method, id })).toMatchObject({ code: 4100 });
});

test('the background script gives its content script no access to the seed', async ({ page, context, extensionId }) => {
  await helperImportWallet(page, extensionId);
  const seed = await page.evaluate((type) => chrome.runtime.sendMessage({ type, params: [] }), MessageType.GET_MASTER_SEED);
  expect(seed).toContain('abandon');

  const cdp = await context.newCDPSession(page);
  const contentScript = new Promise<number>((resolve) => {
    cdp.on('Runtime.executionContextCreated', ({ context: { id, origin } }) => origin === `chrome-extension://${extensionId}` && page.url() === SITE && resolve(id));
  });
  await openSite(context, page);
  await cdp.send('Runtime.enable');
  const { result } = await cdp.send('Runtime.evaluate', {
    contextId: await contentScript,
    expression: `chrome.runtime.sendMessage({ type: ${MessageType.GET_MASTER_SEED}, params: [] })`,
    awaitPromise: true,
    returnByValue: true,
  });
  expect(result.value).toEqual({ error: true, message: 'Not allowed' });
});
