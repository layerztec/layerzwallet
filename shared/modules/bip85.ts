import BIP32Factory, { BIP32Interface } from 'bip32';
import * as bip39 from 'bip39';
import ecc from '@bitcoinerlab/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex } from '@noble/hashes/utils';

const bip32 = BIP32Factory(ecc);

const HMAC_KEY = new TextEncoder().encode('bip-entropy-from-k');

/**
 * BIP-85 child phrase of a wallet: 12 English words made from the private key
 * at `m/83696968'/39'/0'/12'/index'`. The child tells nothing about the parent
 * or about the children at other indexes, and anyone holding the parent phrase
 * can derive it again with any BIP-85 tool.
 */
export function bip85ChildMnemonicFromRoot(root: BIP32Interface, index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new Error(`BIP-85 index out of range: ${index}`);
  const key = root.derivePath(`m/83696968'/39'/0'/12'/${index}'`).privateKey;
  if (!key) throw new Error('BIP-85 needs a private root key');
  return bip39.entropyToMnemonic(bytesToHex(hmac(sha512, HMAC_KEY, key).slice(0, 16)));
}

/** The same, from the parent phrase (no passphrase). */
export function bip85ChildMnemonic(mnemonic: string, index: number): string {
  return bip85ChildMnemonicFromRoot(bip32.fromSeed(bip39.mnemonicToSeedSync(mnemonic)), index);
}
