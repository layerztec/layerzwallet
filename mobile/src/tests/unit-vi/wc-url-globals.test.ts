import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';

const source = (name: string) => readFileSync(resolve(__dirname, '../../..', name), 'utf8');

// Stands in for react-native-url-polyfill/auto, which the package loads and which takes both globals over.
const shim = vi.fn(() => void Object.assign(globalThis, { URL: class {}, URLSearchParams: class {} }));

it('the WalletConnect shims that entry.js loads leave the URL globals as they were', () => {
  const { URL, URLSearchParams } = globalThis;
  const load = (name: string) => (name === '@walletconnect/react-native-compat' ? shim() : new Function('require', source(`${name}.js`))(load));
  try {
    for (const [, name] of source('entry.js').matchAll(/^import '(.*walletconnect.*)';/gm)) load(name);
    expect(shim).toHaveBeenCalledOnce();
    expect(globalThis.URL).toBe(URL);
    expect(globalThis.URLSearchParams).toBe(URLSearchParams);
  } finally {
    Object.assign(globalThis, { URL, URLSearchParams });
  }
});
