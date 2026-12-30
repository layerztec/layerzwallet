import { expect, type Locator, type Page } from '@playwright/test';

import { E2E_HIDE_SECRETS } from './e2e-config';

/** The public BIP39 test vector: never holds funds. */
export const PUBLIC_TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

/**
 * The only way a test may enter a seed. It adds to what the field holds, so call it once, on an empty field:
 * a check that fails on a field with text in it prints the start of that text.
 * - Not `fill()`: Playwright quotes the value in the log of a failed action, and that log is printed.
 * - The text goes to whatever has the focus, so the field must have taken it.
 * - In a run that hides secrets, the field must draw its text in transparent ink, or nothing is typed:
 *   a screenshot of a failed test would show the seed.
 */
export async function typeSecret(field: Locator, secret: string) {
  await field.focus();
  await expect(field, 'a field that did not take the focus').toBeFocused();
  if (E2E_HIDE_SECRETS) await expect(field, 'a field that would show the seed').toHaveCSS('color', TRANSPARENT);
  await field.page().keyboard.insertText(secret);
}

/** From the first screen of a fresh app to the home screen of an imported wallet. */
export async function importWallet(page: Page, mnemonic: string = PUBLIC_TEST_MNEMONIC) {
  await page.getByRole('button', { name: 'Import Wallet' }).click();
  await typeSecret(page.getByPlaceholder(/recovery phrase/i), mnemonic);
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
