import { bip85ChildMnemonic } from './bip85';

/** "RGB" in ASCII (82, 71, 66). Far from the low indexes people pick by hand. */
export const RGB_EXTENSION_BIP85_INDEX = 827166;

/**
 * The phrase the RGB wallet of the browser extension runs on: a BIP-85 child
 * of the wallet phrase, so the extension and the mobile app never share RGB
 * keys.
 *
 * Their engines keep separate cloud backups and cannot see each other. On the
 * same keys each would spend outputs the other one counts on, and assets
 * would be lost with nothing to warn about it. With its own keys the
 * extension holds a separate RGB wallet: other addresses, other balances.
 */
export const rgbExtensionPhrase = (walletPhrase: string): string => bip85ChildMnemonic(walletPhrase, RGB_EXTENSION_BIP85_INDEX);

/** Shown on the RGB home of both apps: the one thing a user of both must know. */
export const RGB_SEPARATE_WALLETS_NOTE = 'RGB wallets in the mobile app and in the browser extension are separate, even with the same recovery phrase. To move assets between them, send them.';
