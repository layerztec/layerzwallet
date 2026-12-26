import { sha256 } from '@noble/hashes/sha256';

import type { RgbNetwork } from '../types/rgb-adapter';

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
