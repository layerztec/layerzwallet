import { expect, test } from './fixtures';
import { importWallet } from './helpers';

test('imports a wallet and lands on home', async ({ page }) => {
  await importWallet(page);

  await expect(page.getByTestId('ReceiveButton')).toBeVisible();
  await expect(page).toHaveURL(/#\/home$/);
});
