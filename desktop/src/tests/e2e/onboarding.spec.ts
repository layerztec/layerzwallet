import { expect, test } from './fixtures';

test('imports a wallet and lands on home', async ({ page }) => {
  await page.getByRole('button', { name: 'Import Wallet' }).click();
  await page.getByPlaceholder(/recovery phrase/i).fill('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
  await page.getByRole('button', { name: 'Import' }).click();

  await page.getByPlaceholder('Enter password').fill('qwerty');
  await page.getByPlaceholder('Repeat password').fill('qwerty');
  await page.getByRole('button', { name: 'Create Password' }).click();

  await page.getByRole('button', { name: /I have backed up my recovery phrase/ }).click();
  // Not a click: the label holds the Terms of Service link, which opens the system browser.
  await page.getByRole('checkbox').press('Space');
  await page.getByRole('button', { name: "Let's go" }).click();

  await expect(page.getByTestId('ReceiveButton')).toBeVisible();
  await expect(page).toHaveURL(/#\/home$/);
});
