import { test, expect } from './fixtures';
import { createWallet, importWallet, receiveAddress, selectNetwork } from './helpers';

// Of the public test mnemonic: the first receive address of BIP84 and the first account of BIP44 for Ethereum.
const BITCOIN_ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const EVM_ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';

test('receive shows the address of the imported seed', async ({ page }) => {
  await importWallet(page);

  await selectNetwork(page, 'bitcoin');
  expect(await receiveAddress(page)).toBe(BITCOIN_ADDRESS);
  await expect(page.locator('#encResultQr')).toBeVisible();
});

test('receive follows the network', async ({ page }) => {
  await importWallet(page);

  await selectNetwork(page, 'rootstock');
  expect(await receiveAddress(page)).toBe(EVM_ADDRESS);
});

test('a new wallet gets a seed and an address of its own', async ({ page }) => {
  await createWallet(page);

  await selectNetwork(page, 'bitcoin');
  const address = await receiveAddress(page);
  expect(address).toMatch(/^bc1q[a-z0-9]{38}$/);
  expect(address).not.toBe(BITCOIN_ADDRESS);
});
