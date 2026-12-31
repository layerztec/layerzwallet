import { test, expect } from './fixtures';
import { bitcoinAddresses, createWallet, importWallet, PUBLIC_TEST_MNEMONIC, receiveAddress, selectNetwork } from './helpers';

// The first account of BIP44 for Ethereum of the public test mnemonic.
const EVM_ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';

// Not one fixed address: the app shows the first address that has no payments yet, and strangers keep paying
// to the addresses of the public mnemonic. It was the 22nd when this was written. This is how many of them the
// tests work out: raise it when the first unused one gets past it.
const ADDRESSES = 500;

test('receive shows a bitcoin address of the imported seed', async ({ page }) => {
  await importWallet(page);

  await selectNetwork(page, 'bitcoin');
  const address = await receiveAddress(page);
  const known = bitcoinAddresses(PUBLIC_TEST_MNEMONIC, ADDRESSES).includes(address);
  expect(known, `${address} is not one of the first ${ADDRESSES} addresses of the public mnemonic. If all of those have payments by now, raise ADDRESSES.`).toBe(true);
  await expect(page.locator('#encResultQr')).toBeVisible();
});

test('receive follows the network', async ({ page }) => {
  await importWallet(page);

  await selectNetwork(page, 'rootstock');
  expect(await receiveAddress(page)).toBe(EVM_ADDRESS);
});

// Not that two new wallets differ: only that a new wallet has an address, and that it is not the seed the tests import.
test('a new wallet gets a bitcoin address that is not of the public seed', async ({ page }) => {
  await createWallet(page);

  await selectNetwork(page, 'bitcoin');
  const address = await receiveAddress(page);
  expect(address).toMatch(/^bc1q[a-z0-9]{38}$/);
  expect(bitcoinAddresses(PUBLIC_TEST_MNEMONIC, ADDRESSES)).not.toContain(address);
});
