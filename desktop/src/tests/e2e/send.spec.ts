import { test, expect } from './fixtures';
import { fundedMnemonic, importWallet, selectNetwork } from './helpers';

// Not ours, and nothing is sent to it: the test stops at the confirmation.
const RECIPIENT = 'bc1qxdckp0adp8r8dka9mj03yf8xe0euss0ry3mq7a';
const AMOUNT = '0.0001';

// Builds and signs a real payment from real coins, and never broadcasts it. So the runs of the three systems,
// and the extension's test on the same seed, cannot spend each other's coins.
test('a bitcoin payment is built, signed and shown for confirmation', async ({ page }) => {
  await importWallet(page, fundedMnemonic());
  await selectNetwork(page, 'bitcoin');

  // The balance first, as a user would read it before sending. It also means the connection to Electrum is up:
  // Send opened while the app still connects starts a second connection, and the two close each other's sockets.
  await expect(page.getByTestId('LayerActualBalance').locator('.home-balance-value')).toHaveText(/^0\.\d*[1-9]/, { timeout: 60_000 });

  await page.getByTestId('SendButton').click();
  await expect(page).toHaveURL(/#\/send-btc$/);

  await page.getByTestId('send-address-input').fill(RECIPIENT);
  await page.getByTestId('send-address-next-button').click();

  await page.getByTestId('send-amount-btc-input-field').fill(AMOUNT);
  // Enabled once the coins and the fee rates have come from Electrum. The transaction is made on this click.
  await page.getByTestId('send-amount-btc-next-button').click({ timeout: 60_000 });

  // The confirmation: the button that would broadcast. It is not clicked.
  const confirm = page.getByTestId('send-confirm-button');
  await expect(confirm).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByText('Network Fee')).toBeVisible();
  await expect(page.getByText(`${AMOUNT} BTC`, { exact: true })).toBeVisible();
  await expect(page.getByTestId('send-success-text')).toHaveCount(0);
});
