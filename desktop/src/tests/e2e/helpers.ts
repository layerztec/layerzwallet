import ecc from '@bitcoinerlab/secp256k1';
import { expect, test, type Locator, type Page } from '@playwright/test';
import BIP32Factory from 'bip32';
import { mnemonicToSeedSync } from 'bip39';
import { payments } from 'bitcoinjs-lib';

import { E2E_HIDE_SECRETS } from './e2e-config';
import { rememberSecret } from './secrets';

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
 * - What it types is taken out of the app's log when the test ends.
 */
export async function typeSecret(field: Locator, secret: string) {
  // Before it can reach the app: the app's log is cleaned of what is remembered here.
  rememberSecret(secret);
  await field.focus();
  await expect(field, 'a field that did not take the focus').toBeFocused();
  if (E2E_HIDE_SECRETS) await expect(field, 'a field that would show the seed').toHaveCSS('color', TRANSPARENT);
  await field.page().keyboard.insertText(secret);
}

export const TEST_PASSWORD = 'qwerty';

/** The password screen and the last screen of onboarding, the same after an import and after a new wallet. */
async function finishOnboarding(page: Page) {
  await page.getByPlaceholder('Enter password').fill(TEST_PASSWORD);
  await page.getByPlaceholder('Repeat password').fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Create Password' }).click();

  await page.getByRole('button', { name: /I have backed up my recovery phrase/ }).click();
  // Not a click: the label holds the Terms of Service link, which opens the system browser.
  await page.getByRole('checkbox').press('Space');
  await page.getByRole('button', { name: "Let's go" }).click();

  await page.getByTestId('ReceiveButton').waitFor();
}

/** From the first screen of a fresh app to the home screen of an imported wallet. */
export async function importWallet(page: Page, mnemonic: string = PUBLIC_TEST_MNEMONIC) {
  await page.getByRole('button', { name: 'Import Wallet' }).click();
  await typeSecret(page.getByPlaceholder(/recovery phrase/i), mnemonic);
  await page.getByRole('button', { name: 'Import' }).click();
  await finishOnboarding(page);
}

/** From the first screen of a fresh app to the home screen of a wallet with a new seed. */
export async function createWallet(page: Page) {
  await page.getByRole('button', { name: 'Create Wallet' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  // The recovery phrase. The button comes with it.
  await page.getByRole('heading', { name: 'This is your recovery phrase' }).waitFor();
  await page.getByRole('button', { name: 'Continue' }).click();
  await finishOnboarding(page);
}

/** On the home screen. */
export async function selectNetwork(page: Page, network: string) {
  await page.getByTestId('NetworkSwitcherTrigger').click();
  await page.getByTestId(`network-option-${network}`).click();
  await page.getByTestId(`selectedNetwork-${network}`).waitFor();
}

/** The first receive addresses of a seed (BIP84), worked out here and not by the app. */
export function bitcoinAddresses(mnemonic: string, count: number): string[] {
  const receive = BIP32Factory(ecc).fromSeed(mnemonicToSeedSync(mnemonic)).derivePath("m/84'/0'/0'/0");
  return Array.from({ length: count }, (_, index) => payments.p2wpkh({ pubkey: receive.derive(index).publicKey }).address as string);
}

/**
 * From the home screen: opens Receive and gives the address it shows.
 * Only for an address of up to 42 characters (Bitcoin segwit, EVM): the screen cuts the middle out of a longer one.
 */
export async function receiveAddress(page: Page): Promise<string> {
  await page.getByTestId('ReceiveButton').click();
  const bubble = page.locator('.wallet-address-bubble');
  // The screen is there before the address is.
  await expect(bubble).not.toBeEmpty({ timeout: 30_000 });
  // The bubble breaks the address into pieces: put them back together.
  return (await bubble.locator('span').allTextContents()).join('');
}

/**
 * A seed with funds, from the environment, or a skip of the test that asks for it. In the form the app imports
 * it, so that what a test works out from the seed is what the wallet has.
 * Only in a run that hides secrets: without it Playwright keeps a trace, and a trace holds what was typed.
 */
export function fundedMnemonic(): string {
  const mnemonic = process.env.TEST_MNEMONIC;
  test.skip(!mnemonic, 'TEST_MNEMONIC is not set');
  test.skip(!E2E_HIDE_SECRETS, 'a seed with funds is used only with LAYERZ_E2E_HIDE_SECRETS=1');
  return normalizeMnemonic(mnemonic as string);
}

/** A seed as the app keeps it after an import: lower case, one space between the words, none around them. */
export function normalizeMnemonic(mnemonic: string): string {
  return mnemonic.replace(/\s+/g, ' ').trim().toLowerCase();
}
