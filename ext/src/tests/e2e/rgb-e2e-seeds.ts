import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

// Seeds for the RGB e2e tests, made anew for every run. A seed kept across runs grows: each test is a new install
// that restores the cloud copy and asks for new addresses and requests, the engine scans every address it ever gave
// out, and after some hundreds of them the wallet no longer opens in time.
export const RGB_E2E_SEED = generateMnemonic(wordlist);
// Its cloud copy is moved between two installs by rgb-two-installs.spec.ts.
export const RGB_E2E_TWO_INSTALLS_SEED = generateMnemonic(wordlist);
