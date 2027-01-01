import { test, expect } from './fixtures';
import { importWallet, receiveAddress, selectNetwork, TEST_PASSWORD } from './helpers';

test('a wallet survives a restart and opens with its password', async ({ page, relaunch }) => {
  await importWallet(page);
  // Rootstock: an account has one address. A Bitcoin wallet moves on to the next one as payments come in.
  await selectNetwork(page, 'rootstock');
  const address = await receiveAddress(page);

  const reopened = await relaunch();

  // Locked: the password screen, not home.
  await expect(reopened.getByRole('heading', { name: 'Unlock wallet' })).toBeVisible();
  await expect(reopened.getByTestId('ReceiveButton')).toHaveCount(0);

  await reopened.getByTestId('EnterPasswordInput').fill('not the password');
  await reopened.getByTestId('UnlockPasswordButton').click();
  await expect(reopened.getByRole('alert')).toHaveText('Incorrect password. Please try again.');
  await expect(reopened.getByTestId('ReceiveButton')).toHaveCount(0);

  await reopened.getByTestId('EnterPasswordInput').fill(TEST_PASSWORD);
  await reopened.getByTestId('UnlockPasswordButton').click();
  await expect(reopened.getByTestId('ReceiveButton')).toBeVisible();

  // The same wallet, read back from the disk and decrypted: not a new one.
  await selectNetwork(reopened, 'rootstock');
  expect(await receiveAddress(reopened)).toBe(address);
});
