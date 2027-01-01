import { E2E_HIDE_SECRETS } from './e2e-config';
import { test, expect } from './fixtures';
import { bitcoinAddresses, fundedMnemonic, importWallet, selectNetwork } from './helpers';

// Small, so that it fits beside the fee when fees are high: the wallet holds little.
const AMOUNT = '0.00002';

// Here and not only in fundedMnemonic(): a test that is skipped at this point does not start the app.
test.skip(!process.env.TEST_MNEMONIC || !E2E_HIDE_SECRETS, 'needs TEST_MNEMONIC and LAYERZ_E2E_HIDE_SECRETS=1');

// Builds and signs a real payment from real coins, and never broadcasts it. So the runs of the three systems,
// and the extension's test on the same seed, cannot spend each other's coins.
test('a bitcoin payment is built, signed and shown for confirmation', async ({ page }) => {
  const mnemonic = fundedMnemonic();
  // To the wallet itself: if the payment were ever sent, it would cost its fee and nothing else.
  const [recipient] = bitcoinAddresses(mnemonic, 1);

  await importWallet(page, mnemonic);
  await selectNetwork(page, 'bitcoin');

  // The button that would broadcast takes the place of the one this test clicks. So the page is also made unable
  // to broadcast: the app sends a transaction to Electrum over a WebSocket, by this method.
  const blocked = await page.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (String(data).includes('blockchain.transaction.broadcast')) throw new Error('e2e: this test must not broadcast');
      return send.call(this, data);
    };
    try {
      WebSocket.prototype.send.call({}, '{"method":"blockchain.transaction.broadcast"}');
      return false;
    } catch (error) {
      return String(error).includes('must not broadcast');
    }
  });
  expect(blocked, 'the page can still broadcast').toBe(true);

  // The balance first, as a user would read it before sending. It also means the connection to Electrum is up:
  // Send opened while the app still connects used to break that connection.
  await expect(page.getByTestId('LayerActualBalance').locator('.home-balance-value')).toHaveText(/^0\.\d*[1-9]/, { timeout: 60_000 });

  await page.getByTestId('SendButton').click();
  await expect(page).toHaveURL(/#\/send-btc$/);

  await page.getByTestId('send-address-input').fill(recipient);
  await page.getByTestId('send-address-next-button').click();

  await page.getByTestId('send-amount-btc-input-field').fill(AMOUNT);
  // The fee rates come from Electrum. When that request fails the app asks for a rate instead: give it one,
  // this test is about the payment and not about the estimate.
  const customFee = page.getByTestId('send-custom-fee-input');
  await expect(page.getByTestId('send-fee-selector').or(customFee)).toBeVisible({ timeout: 60_000 });
  if (await customFee.isVisible()) await customFee.fill('2');
  // Enabled once the coins have come from Electrum too. The transaction is made on this click.
  await page.getByTestId('send-amount-btc-next-button').click({ timeout: 60_000 });

  // The confirmation: the button that would broadcast. It is not clicked.
  await expect(page.getByTestId('send-confirm-button')).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByTestId('send-success-text')).toHaveCount(0);

  // Total, amount and fee, in the order the screen shows them: the total is the amount plus a fee that is not zero.
  const sats = (text: string) => Math.round(parseFloat(text) * 1e8);
  const shown = (await page.getByText(/^[\d.]+ BTC$/).allTextContents()).map(sats);
  expect(shown).toHaveLength(3);
  const [total, amount, fee] = shown;
  expect(amount).toBe(sats(AMOUNT));
  expect(fee).toBeGreaterThan(0);
  expect(total).toBe(amount + fee);

  // And it pays the address it was given. The screen shows an address in pieces.
  const text = await page.evaluate(() => (document.body.textContent ?? '').replace(/\s/g, ''));
  expect(text.includes(recipient), 'the confirmation does not show the address the payment was made to').toBe(true);
});
