import BIP32Factory, { BIP32Interface } from 'bip32';
import * as bip39 from 'bip39';
import ecc from '@bitcoinerlab/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex } from '@noble/hashes/utils';

import type { RgbNetwork } from '../types/rgb-adapter';

// The keys of an RGB wallet: the phrase its engine runs on, and the password of its backup files.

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

/** "RGB" in ASCII (82, 71, 66). Far from the low indexes people pick by hand. */
export const RGB_EXTENSION_BIP85_INDEX = 827166;

/**
 * The phrase the RGB wallet of the browser extension and of the desktop app runs on: a BIP-85 child of the wallet
 * phrase, so they never share RGB keys with the mobile app. The web and the mobile engine keep separate cloud backups
 * and cannot see each other: on the same keys each would spend outputs the other one counts on, and assets would be
 * lost with nothing to warn about it. The extension and the desktop app run the same engine on the same cloud backup:
 * the one that is not the last to have written it stops (see "two installs" in .agents/rgb.md).
 */
export const rgbExtensionPhrase = (walletPhrase: string): string => bip85ChildMnemonic(walletPhrase, RGB_EXTENSION_BIP85_INDEX);

/** Shown on the RGB home of the extension and the desktop app: what a user of more than one app must know. */
export const RGB_SEPARATE_WALLETS_NOTE =
  'The RGB wallet of the mobile app is separate from the one on a computer, even with the same recovery phrase: to move assets between them, send them. The browser extension and the desktop app share one RGB wallet: use it in one of them at a time.';

/**
 * Password of an RGB backup file. Derived from the seed, so "seed + file" is all a user needs to recover. The network
 * is part of it: the mobile engine restores a file of another network and only then refuses to open it. The mobile app
 * passes the wallet phrase, the extension the phrase its RGB engine runs on (`rgbExtensionPhrase`): a file of one never
 * opens in the other.
 */
export function rgbBackupPassword(mnemonic: string, network: RgbNetwork): string {
  const bytes = sha256(new TextEncoder().encode(`rgb-backup-v1\0${network}\0${mnemonic}`));
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}
