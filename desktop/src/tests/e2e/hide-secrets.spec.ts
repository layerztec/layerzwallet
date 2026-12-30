import { E2E_HIDE_SECRETS } from './e2e-config';
import { expect, test } from './fixtures';
import { PUBLIC_TEST_MNEMONIC, typeSecret } from './helpers';

test.skip(!E2E_HIDE_SECRETS, 'needs LAYERZ_E2E_HIDE_SECRETS=1');

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

test('a typed seed is drawn in transparent ink', async ({ page }) => {
  await page.getByRole('button', { name: 'Import Wallet' }).click();
  const seed = page.getByPlaceholder(/recovery phrase/i);
  await typeSecret(seed, PUBLIC_TEST_MNEMONIC);

  // Not the words themselves: a failed assertion prints what it was given.
  await expect(seed).not.toHaveValue('');
  await expect(seed).toHaveCSS('color', TRANSPARENT);
});

test('a seed is not typed when its field did not take the focus', async ({ page }) => {
  await page.getByRole('button', { name: 'Import Wallet' }).click();
  const seed = page.getByPlaceholder(/recovery phrase/i);
  await seed.evaluate((element) => element.setAttribute('disabled', ''));

  await expect(typeSecret(seed, PUBLIC_TEST_MNEMONIC)).rejects.toThrow(/a field that did not take the focus/);
  await expect(seed).toHaveValue('');
});

test('a seed is not typed into a field that would show it', async ({ page }) => {
  await page.getByRole('button', { name: 'Import Wallet' }).click();
  const seed = page.getByPlaceholder(/recovery phrase/i);
  // What a change to the screen that drops the class would do.
  await seed.evaluate((element) => element.classList.remove('secret-text'));

  await expect(typeSecret(seed, PUBLIC_TEST_MNEMONIC)).rejects.toThrow(/a field that would show the seed/);
  await expect(seed).toHaveValue('');
});

test('a generated seed is drawn in transparent ink', async ({ page }) => {
  await page.getByRole('button', { name: 'Create Wallet' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();

  const words = page.locator('.onboarding-word__text');
  await expect(words).toHaveCount(12);
  await expect(words.first()).not.toBeEmpty();
  for (const word of await words.all()) {
    await expect(word).toHaveCSS('color', TRANSPARENT);
  }
});
