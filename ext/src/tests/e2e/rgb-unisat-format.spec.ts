import { expect, test } from './fixtures';
import { helperImportWallet } from './helpers';

// UniSat writes its payment requests through URLSearchParams: the endpoint is
// percent-encoded and the parameters come in another order than rgb-lib's.
// Both wallets share the public signet, so ours has to read that spelling.
test('rgb send reads a request spelled the way UniSat writes it', async ({ page, extensionId }) => {
  test.setTimeout(240_000);
  await helperImportWallet(page, extensionId);
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.evaluate(async () => {
    const stored = (await chrome.storage.local.get('STORAGE_KEY_SETTINGS')).STORAGE_KEY_SETTINGS;
    const settings = { ...(stored ? JSON.parse(stored) : {}), showTestnets: 'ON' };
    await chrome.storage.local.set({ STORAGE_KEY_SETTINGS: JSON.stringify(settings), STORAGE_SELECTED_NETWORK: 'rgb_testnet' });
  });
  await page.goto(`chrome-extension://${extensionId}/popup.html#/receive-rgb-token`);
  await page.reload();
  const invoice = page.getByTestId('ReceiveRgb.Invoice');
  await expect(invoice).toHaveText(/^rgb:/, { timeout: 120_000 });
  const ours = (await invoice.innerText()).trim();

  const [path, query] = ours.split('?');
  const src = new URLSearchParams(query);
  const variants: Record<string, string> = {};
  const q1 = new URLSearchParams();
  q1.set('expiry', src.get('expiry')!);
  q1.set('endpoints', src.get('endpoints')!);
  q1.set('pk', src.get('pk')!);
  variants.encoded = `${path}?${q1}`;
  const q2 = new URLSearchParams(q1);
  q2.set('enc', '1');
  variants.encFlag = `${path}?${q2}`;
  const q3 = new URLSearchParams();
  q3.set('expiry', src.get('expiry')!);
  q3.set('endpoints', src.get('endpoints')!);
  variants.noPk = `${path}?${q3}`;
  console.log('OURS', ours);

  const results: Record<string, string> = {};
  for (const [name, text] of Object.entries(variants)) {
    await page.goto(`chrome-extension://${extensionId}/popup.html#/send-rgb`);
    await page.reload();
    await page.getByTestId('SendRgb.Recipient').fill(text);
    await page.getByTestId('SendRgb.Continue').click();
    await expect(page.locator('body')).toContainText(/holds no assets|decode|invalid|Invalid|not/i, { timeout: 60_000 });
    results[name] = (await page.locator('body').innerText())
      .split('\n')
      .filter((l) => /holds no assets|decode|nvalid|not /i.test(l))
      .join(' | ');
    console.log('VARIANT', name, text, '=>', results[name]);
  }
  for (const name of Object.keys(variants)) expect(results[name], name).toContain('holds no assets');
});
