import BIP32Factory from 'bip32';
import * as bip39 from 'bip39';
import ecc from '@bitcoinerlab/secp256k1';
import { describe, expect, it } from 'vitest';

import { bip85ChildMnemonic, bip85ChildMnemonicFromRoot } from '../../modules/bip85';
import { RGB_EXTENSION_BIP85_INDEX, rgbExtensionPhrase } from '../../modules/rgb-extension-phrase';

const bip32 = BIP32Factory(ecc);

// The public test phrase of BIP-39; never a wallet of ours.
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('BIP-85 child phrase', () => {
  it('gives the 12 words of the test vector in the BIP', () => {
    // https://github.com/bitcoin/bips/blob/master/bip-0085.mediawiki, "BIP39, 12 English words".
    const root = bip32.fromBase58('xprv9s21ZrQH143K2LBWUUQRFXhucrQqBpKdRRxNVq2zBqsx8HVqFk2uYo8kmbaLLHRdqtQpUm98uKfu3vca1LqdGhUtyoFnCNkfmXRyPXLjbKb');
    expect(bip85ChildMnemonicFromRoot(root, 0)).toBe('girl mad pet galaxy egg matter matrix prison refuse sense ordinary nose');
  });

  // Expected values come from a separate implementation (Python, standard library only) that
  // also reproduces the vector above: phrase to seed, five hardened steps, HMAC, 16 bytes.
  it.each([
    [0, 'prosper short ramp prepare exchange stove life snack client enough purpose fold'],
    [1, 'sing slogan bar group gauge sphere rescue fossil loyal vital model desert'],
    [827166, 'sport victory rib license pool biology expire evil hawk valley physical winner'],
  ])('derives index %i from a wallet phrase', (index, expected) => {
    expect(bip85ChildMnemonic(ABANDON, index)).toBe(expected);
  });

  it('gives a valid phrase that is not the parent', () => {
    const child = bip85ChildMnemonic(ABANDON, 7);
    expect(bip39.validateMnemonic(child)).toBe(true);
    expect(child.split(' ')).toHaveLength(12);
    expect(child).not.toBe(ABANDON);
  });

  it.each([-1, 0.5, 2 ** 31, NaN])('refuses the index %s', (index) => {
    expect(() => bip85ChildMnemonic(ABANDON, index)).toThrow(/index/);
  });
});

describe('the phrase of the RGB wallet in the extension', () => {
  it('is the child at the index that spells RGB in ASCII', () => {
    expect(RGB_EXTENSION_BIP85_INDEX).toBe(827166);
    expect(rgbExtensionPhrase(ABANDON)).toBe('sport victory rib license pool biology expire evil hawk valley physical winner');
  });

  it('is another wallet than the one the phrase itself opens', () => {
    const own = bip32.fromSeed(bip39.mnemonicToSeedSync(ABANDON)).fingerprint;
    const child = bip32.fromSeed(bip39.mnemonicToSeedSync(rgbExtensionPhrase(ABANDON))).fingerprint;
    expect(Buffer.from(child).toString('hex')).not.toBe(Buffer.from(own).toString('hex'));
  });
});
