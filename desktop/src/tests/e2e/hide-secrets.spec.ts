import { E2E_HIDE_SECRETS } from './e2e-config';
import { expect, test } from './fixtures';

test.skip(!E2E_HIDE_SECRETS, 'needs LAYERZ_E2E_HIDE_SECRETS=1');

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

test('a typed seed is drawn in transparent ink', async ({ page }) => {
  await page.getByRole('button', { name: 'Import Wallet' }).click();
  const seed = page.getByPlaceholder(/recovery phrase/i);
  await seed.fill('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');

  await expect(seed).toHaveCSS('color', TRANSPARENT);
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
