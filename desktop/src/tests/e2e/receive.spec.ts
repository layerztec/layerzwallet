import ecc from '@bitcoinerlab/secp256k1';
import BIP32Factory from 'bip32';
import { mnemonicToSeedSync } from 'bip39';
import { payments } from 'bitcoinjs-lib';

import { test, expect } from './fixtures';
import { createWallet, importWallet, PUBLIC_TEST_MNEMONIC, receiveAddress, selectNetwork } from './helpers';

// The first account of BIP44 for Ethereum of the public test mnemonic.
const EVM_ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';

/** The first receive addresses of a seed (BIP84), worked out here and not by the app. */
function bitcoinAddresses(mnemonic: string, count: number): string[] {
  const receive = BIP32Factory(ecc).fromSeed(mnemonicToSeedSync(mnemonic)).derivePath("m/84'/0'/0'/0");
  return Array.from({ length: count }, (_, index) => payments.p2wpkh({ pubkey: receive.derive(index).publicKey }).address as string);
}

// Not one fixed address: the app shows the first address that has no payments yet, and strangers keep paying
// to the addresses of the public mnemonic. It was the 22nd when this was written.
test('receive shows a bitcoin address of the imported seed', async ({ page }) => {
  await importWallet(page);

  await selectNetwork(page, 'bitcoin');
  expect(bitcoinAddresses(PUBLIC_TEST_MNEMONIC, 500)).toContain(await receiveAddress(page));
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
  expect(bitcoinAddresses(PUBLIC_TEST_MNEMONIC, 500)).not.toContain(address);
});
