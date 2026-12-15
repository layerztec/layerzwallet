import assert from 'assert';
import { URL as ExpoURL } from 'expo/build/winter/url';
import { createRequire } from 'node:module';
import { utils as nostrUtils } from 'nostr-tools';
import { describe, it } from 'vitest';

// React Native's own `URL` can't parse or edit `wss://` URLs, which nostr-tools normalizes for every
// relay the Arkade swap client talks to (Lightning send). Layerz needs no polyfill for it, because
// Expo installs a WHATWG `URL` before `entry.js` runs. These tests pin both facts, so an Expo upgrade
// that changes either one fails here instead of breaking Lightning on a device.

const require = createRequire(import.meta.url);

// the same function `@arkade-os/swap` imports from `nostr-tools/utils`
const { normalizeURL } = nostrUtils;

const RELAY_URLS = [
  'wss://nostr.arkade.sh',
  'wss://nostr.arkade.sh/',
  'wss://relay.example:443/a//b/?b=2&a=1#frag',
  'ws://localhost:8080/path',
  'WSS://NOSTR.ARKADE.SH:443',
  'wss://user:pass@relay.example:7777/x?b=2&a=1',
];

describe("Expo's URL", () => {
  it('is installed by a module Metro runs before entry.js', async () => {
    // metro.config.js may export a config, a function returning one, or a promise of either.
    let config = require('../../../metro.config.js');
    config = await config;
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
