import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { SingleKey } from '@arkade-os/sdk';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

// Hermes has crypto.getRandomValues (react-native-get-random-values) but no crypto.subtle.
// Since sdk 0.5.22 the SDK signs with @noble/curves, which hashes in JS, so the app installs
// no crypto.subtle polyfill. The vectors were computed with sdk 0.5.21: the LNURL session
// token and swap preimages are derived from these signatures, so they must not change.
describe('Arkade SDK signing on a runtime without crypto.subtle', () => {
  let original: PropertyDescriptor;

  beforeEach(() => {
    original = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
    const { getRandomValues } = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues: getRandomValues.bind(globalThis.crypto) },
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'crypto', original);
  });

  const key = SingleKey.fromHex('11'.repeat(32));
  const message = new Uint8Array(32).fill(7);

  test('ECDSA (the LNURL session token) is the same signature as before 0.5.22', async () => {
    expect((globalThis.crypto as { subtle?: unknown }).subtle).toBeUndefined();
    expect(hex(await key.signMessage(message, 'ecdsa'))).toBe('111f20b9521ba1924ecfb91595426246b152cc1187e83f798cbd61f95f2c4cb107da8d209539506429d1ecd4033b2c207b89267f7dd8674421737193cd84f1dc');
  });

  test('deterministic Schnorr is the same signature as before 0.5.22', async () => {
    expect(hex(await key.signSchnorrDeterministic(message))).toBe('e721509ac37ad3a5b7490f0b4f80a0b0f77c7dd40e5d46cda218f401788fcb59762c12a272259056c9975c959726ed6ef3b95dd29d5800c46cad2e0d816739c1');
  });

  test('randomised Schnorr signs', async () => {
    expect((await key.signMessage(message, 'schnorr')).length).toBe(64);
  });
});
