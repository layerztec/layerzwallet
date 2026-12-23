import assert from 'assert';
import { SingleKey } from '@arkade-os/sdk';
import { URL as ExpoURL } from 'expo/build/winter/url';
import { createRequire } from 'node:module';
import { utils as nostrUtils } from 'nostr-tools';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Canaries for the two runtime facts Arkade Lightning needs on a device: Expo's WHATWG `URL` (React
// Native's own can't parse `wss://`, which nostr-tools normalizes for every relay) and signing without
// `crypto.subtle` (Hermes has none). An Expo or SDK upgrade that changes either fails here, not on a phone.

const require = createRequire(import.meta.url);
const { normalizeURL } = nostrUtils; // the same function `@arkade-os/swap` imports from `nostr-tools/utils`
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

const RELAY_URLS = ['wss://nostr.arkade.sh', 'wss://nostr.arkade.sh/', 'wss://relay.example:443/a//b/?b=2&a=1#frag'];

describe("Expo's URL", () => {
  it('is installed by a module Metro runs before entry.js', async () => {
    // metro.config.js may export a config, a function returning one, or a promise of either.
    let config = await require('../../../metro.config.js');
    if (typeof config === 'function') config = await config();

    const modules: string[] = config.serializer.getModulesRunBeforeMainModule();
    assert.ok(
      modules.some((m) => m.replace(/\\/g, '/').endsWith('expo/build/winter/index.js')),
      `expo/build/winter/index.js is not run before the main module: ${JSON.stringify(modules)}`
    );
  });

  it("gives the same output as Node's WHATWG URL through nostr-tools' normalizeURL", () => {
    const expected = RELAY_URLS.map((relay) => normalizeURL(relay)); // Node's URL

    const RealURL = globalThis.URL;
    assert.notStrictEqual(ExpoURL, RealURL, "the test must run on Expo's URL, not Node's");
    (globalThis as any).URL = ExpoURL;
    try {
      assert.deepStrictEqual(
        RELAY_URLS.map((relay) => normalizeURL(relay)),
        expected
      );
    } finally {
      globalThis.URL = RealURL;
    }
  });
});

// Since sdk 0.5.22 the SDK signs with @noble/curves, so the app installs no crypto.subtle polyfill.
// The vectors come from sdk 0.5.21: the LNURL session token and swap preimages derive from these
// signatures, so they must not change.
describe('Arkade SDK signing without crypto.subtle', () => {
  let original: PropertyDescriptor;

  beforeEach(() => {
    original = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
    const { getRandomValues } = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues: getRandomValues.bind(globalThis.crypto) }, configurable: true });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'crypto', original);
  });

  const key = SingleKey.fromHex('11'.repeat(32));
  const message = new Uint8Array(32).fill(7);

  it('ECDSA (the LNURL session token) and deterministic Schnorr are the same signatures as before 0.5.22', async () => {
    expect((globalThis.crypto as { subtle?: unknown }).subtle).toBeUndefined();
    expect(hex(await key.signMessage(message, 'ecdsa'))).toBe('111f20b9521ba1924ecfb91595426246b152cc1187e83f798cbd61f95f2c4cb107da8d209539506429d1ecd4033b2c207b89267f7dd8674421737193cd84f1dc');
    expect(hex(await key.signSchnorrDeterministic(message))).toBe('e721509ac37ad3a5b7490f0b4f80a0b0f77c7dd40e5d46cda218f401788fcb59762c12a272259056c9975c959726ed6ef3b95dd29d5800c46cad2e0d816739c1');
  });
});
