import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

import { RGB_USDT_ASSETS } from '@shared/models/rgb-usdt';
import { RGB_TESTNET_VSS_URL } from '@shared/modules/rgb-testnet-endpoints';
import { NETWORK_RGB_TESTNET } from '@shared/types/networks';

import { expect, test } from './fixtures';
import { helperImportWallet, helperOpenRgbTestnet, helperRgbKnowsItsAssets, helperRgbUploadSettled } from './helpers';

// The backup server can be down when a request to receive is made. The
// request is still shown: receiving must not depend on that server. But the
// wallet state that knows the request is then only in this browser, and the
// screen has to say so, with a way to try the backup again.
test('a receive request made while the backup server is down comes with the backup notice', async ({ page, extensionId, context }) => {
  test.setTimeout(360_000);
  await helperImportWallet(page, extensionId, generateMnemonic(wordlist));
  await helperOpenRgbTestnet(page, extensionId);
  await helperRgbKnowsItsAssets(page);

  // A hash-only navigation keeps the document, and with it the old network.
  const receive = `chrome-extension://${extensionId}/popup.html#/receive-rgb-token`;
  await page.goto(receive);
  await page.reload();
  const invoice = page.getByTestId('ReceiveRgb.Invoice');
  await expect(invoice).toHaveText(/^rgb:/, { timeout: 120_000 });
  await helperRgbUploadSettled(page);
  // "Backup pending" may show for the moment an upload takes.
  const notice = page.getByTestId('RgbBackupBanner');
  await expect(notice).toBeHidden({ timeout: 20_000 });

  const backupServer = `${new URL(RGB_TESTNET_VSS_URL).origin}/**`;
  await context.route(backupServer, (route) => route.abort());

  // A request with an amount is always a new one.
  await page.getByTestId('ReceiveRgb.Options').click();
  await page.getByTestId('ReceiveRgb.Amount').fill('0.5');
  await page.getByTestId('ReceiveRgb.Submit').click();
  await expect(invoice).toContainText(RGB_USDT_ASSETS[NETWORK_RGB_TESTNET]!.assetId.replace(/^rgb:/, ''), { timeout: 120_000 });
  await expect(page.getByTestId('ReceiveRgb.Error')).toBeHidden();
  // With the request, not at the banner's next slow read of the ledger.
  await expect(notice).toContainText('Backup failed', { timeout: 10_000 });

  // The wallet holds something now (a request), so it opens from what this
  // browser has, without the backup server, and still says that the backup is due.
  await page.reload();
  await expect(invoice).toHaveText(/^rgb:/, { timeout: 120_000 });
  await expect(notice).toContainText('Backup failed', { timeout: 60_000 });

  // A retry while the server is still away says so in words, not in the engine's ("Backup store error: HTTP error: …").
  await notice.click();
  await expect(notice).toContainText('The RGB backup server cannot be reached right now. Check the connection and try again.', { timeout: 60_000 });
  await expect(page.locator('body')).not.toContainText(/Backup store error|Failed to fetch/);

  await context.unroute(backupServer);
  await notice.click();
  await expect(notice).toBeHidden({ timeout: 120_000 });
  await helperRgbUploadSettled(page);
});
