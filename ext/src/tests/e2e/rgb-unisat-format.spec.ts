import { expect, test } from './fixtures';
import { helperImportWallet, helperOpenRgbTestnet } from './helpers';
import { RGB_E2E_SEED } from './rgb-e2e-seeds';

// UniSat writes its payment requests through URLSearchParams: the endpoint is
// percent-encoded and the parameters come in another order than rgb-lib's.
// Both wallets share the public signet, so ours has to read that spelling.
test('rgb send reads a request spelled the way UniSat writes it', async ({ page, extensionId }) => {
  test.setTimeout(240_000);
  await helperImportWallet(page, extensionId, RGB_E2E_SEED);
  await helperOpenRgbTestnet(page, extensionId);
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

  // Read as a request: this wallet has nothing to send, and the screen says that, not that the request is wrong.
  for (const [name, text] of Object.entries(variants)) {
    await page.goto(`chrome-extension://${extensionId}/popup.html#/send-rgb`);
    await page.reload();
    await page.getByTestId('SendRgb.Recipient').fill(text);
    await page.getByTestId('SendRgb.Continue').click();
    await expect(page.locator('body'), name).toContainText('holds no assets', { timeout: 60_000 });
  }
});
