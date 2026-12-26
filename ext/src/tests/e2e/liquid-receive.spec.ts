import { expect, test } from './fixtures';
import { helperImportWallet } from './helpers';

// The Liquid engine (Breez) runs in the background script and loads its wasm
// file there, where the script has no page address to find files by. Nothing
// else in this suite opens Liquid, so a build that cannot load that file went
// out unnoticed.
test('liquid receive shows an address', async ({ page, extensionId }) => {
  await helperImportWallet(page, extensionId);
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await page.getByRole('button', { name: 'Liquid', exact: true }).click();
  await page.getByText(/Receive/).click();
  await expect(page).toHaveURL(new RegExp(`${extensionId}/popup.html#/receive`));
  await expect(page.locator('body')).toContainText(/lq1[0-9a-z]{6}/, { timeout: 90_000 });
});
