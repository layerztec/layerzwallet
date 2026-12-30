import { expect, test } from './fixtures';
import { importWallet } from './helpers';

// Whether a release build got its API keys. An e2e build gets none: the tests need no secrets, and no test
// run reports to analytics. So these three fail here, and the verdict on the screen says FAILED.
const KEY_CHECKS = ['env APTABASE_KEY', 'env BREEZ_API_KEY', 'env GARDEN_APP_ID'];

// Every other check has to be there and pass. A check added to the app later is held to the same.
const CHECKS = [
  'Buffer polyfill',
  'crypto.randomUUID',
  'global/process shims',
  'Build env inlined',
  'Storage RPC round-trip',
  'Breez adapter wired',
  'Spark adapter wired',
  'EVM derivation (BIP44)',
  'Bitcoin derivation (BIP84)',
  'Encryption round-trip',
  'Spark wallet address',
  'Electrum connectivity',
];

// The app's own self-test (src/mainview/modules/self-diagnostics.ts), run in the real app: runtime shims,
// storage over the bridge to the Bun process, WASM adapters, key derivation, Spark and Electrum over the network.
test('self-diagnostics passes', async ({ page }) => {
  await importWallet(page);
  await page.getByTestId('settings-button').click();
  await page.getByTestId('run-diagnostics-button').click();

  // The verdict shows once every check has run. The last ones go over the network.
  await expect(page.getByTestId('diagnostics-status')).toBeVisible({ timeout: 60_000 });

  const rows = await page.locator('[data-testid^="diagnostic-row-"]').evaluateAll((elements) =>
    elements.map((element) => ({
      name: element.querySelector('.diagnostics-row-name')?.textContent ?? '',
      ok: element.classList.contains('diagnostics-row--ok'),
      detail: element.querySelector('.diagnostics-row-detail')?.textContent ?? '',
    }))
  );
  const checked = rows.filter((row) => !KEY_CHECKS.includes(row.name));

  expect(checked.filter((row) => !row.ok)).toEqual([]);
  expect(checked.map((row) => row.name)).toEqual(expect.arrayContaining(CHECKS));
});
