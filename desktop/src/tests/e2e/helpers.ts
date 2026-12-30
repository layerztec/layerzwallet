import type { Page } from '@playwright/test';

/** The public BIP39 test vector: never holds funds. */
export const PUBLIC_TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

/** From the first screen of a fresh app to the home screen of an imported wallet. */
export async function importWallet(page: Page, mnemonic: string = PUBLIC_TEST_MNEMONIC) {
  await page.getByRole('button', { name: 'Import Wallet' }).click();
  await page.getByPlaceholder(/recovery phrase/i).fill(mnemonic);
  await page.getByRole('button', { name: 'Import' }).click();

  await page.getByPlaceholder('Enter password').fill('qwerty');
  await page.getByPlaceholder('Repeat password').fill('qwerty');
  await page.getByRole('button', { name: 'Create Password' }).click();

  await page.getByRole('button', { name: /I have backed up my recovery phrase/ }).click();
  // Not a click: the label holds the Terms of Service link, which opens the system browser.
  await page.getByRole('checkbox').press('Space');
  await page.getByRole('button', { name: "Let's go" }).click();

  await page.getByTestId('ReceiveButton').waitFor();
}
