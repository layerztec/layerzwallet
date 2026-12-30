import type { IRgbWallet } from '../types/rgb-adapter';

// What the engine adapters of the apps share: the servers of each RGB network, and the wrapper around the SDK's wallet.

/**
 * RGB testnet = public Bitcoin signet, the chain the UTEXO Mint sandbox (`sandbox.gateway.mint.utexo.com`) mints
 * to. Confirmed by UTEXO 2026-11-20: the SDK network `utexo` is their private dev chain and must not be used.
 */
export const RGB_TESTNET_ENGINE_NETWORK = 'signet';

/**
 * The proxy the Mint sandbox delivers through (protocol 1.0). rgb-sdk-rn has
 * it as the signet default since beta.45; rgb-sdk-web (core beta.12) still
 * defaults to the generic iriswallet proxy, so it stays pinned here.
 */
export const RGB_TESTNET_PROXY = 'rpcs://sandbox.rgb-proxy.utexo.com/json-rpc';

/**
 * Esplora for both engines: the web one cannot speak Electrum, and the SDK's signet Electrum default for the
 * native one stopped resolving in December 2026. This is UTEXO's own server for the public signet (named by them
 * on 2026-12-20); it sends CORS headers. Blockstream's (`https://blockstream.info/signet/api`) works too but caps requests per hour.
 */
export const RGB_TESTNET_ESPLORA = 'https://sandbox.esplora-01.mint.utexo.com';

/**
 * USDT on Bitcoin is a BFA asset: validating a consignment means checking the USDT0 deposit behind every mint on
 * the Arbitrum bridge, so the engine needs an Arbitrum RPC, keyed by EVM chain id.
 */
export const RGB_EVM_RPC_URLS: Readonly<Record<string, string>> = { '42161': 'https://arb1.arbitrum.io/rpc' };

/**
 * Cloud backup (VSS) server for the RGB testnet: UTEXO's dev server. UTEXO says not to keep the only copy of a
 * backup there, so it is never the server of mainnet.
 */
export const RGB_TESTNET_VSS_URL = 'https://dev.vss-server.mint.utexo.com/vss';

/**
 * Cloud backup (VSS) server for mainnet: UTEXO's production server. An RGB wallet cannot be recovered from the seed
 * alone, so this is where real funds are recovered from. Never left to the engine: its own default is the dev server.
 */
export const RGB_MAINNET_VSS_URL = 'https://vss-server.utexo.com/vss';

/**
 * The proxy and the bitcoin indexer of mainnet: UTEXO's, the ones their Mint delivers through. Both SDKs default to
 * this proxy; the native one defaults to an Electrum server of a third party, so the indexer is pinned for both.
 */
export const RGB_MAINNET_PROXY = 'rpcs://rgb-proxy.utexo.com/json-rpc';
export const RGB_MAINNET_ESPLORA = 'https://esplora-01.mint.utexo.com';

/**
 * Present an SDK `UTEXOWallet` facade as the `IRgbWallet` the shared code speaks: `overrides` replace or add
 * members, everything else passes straight through to the facade.
 *
 * Two facade details make a naive `Reflect.get(target, prop, receiver)` break:
 *  - it keeps its engine in a `#private` field, so a getter (`protocol`, `capabilities`) or prototype method run
 *    with `this` = proxy throws a TypeError: read on the wallet itself and bind prototype methods to it;
 *  - engine extensions (`exportBackupToFile`, `getBfaCapabilities`, …) are read-only, non-configurable own
 *    properties, and a Proxy must return exactly such a property's value: they are returned untouched (and
 *    cannot be overridden).
 */
export function proxyRgbFacade(wallet: object, overrides: Record<string, unknown>): IRgbWallet {
  return new Proxy(wallet as IRgbWallet, {
    get(target, prop) {
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(overrides, prop)) return overrides[prop];
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function' || Object.prototype.hasOwnProperty.call(target, prop)) return value;
      return value.bind(target);
    },
  });
}
