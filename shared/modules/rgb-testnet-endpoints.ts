/**
 * RGB testnet = public Bitcoin signet, the chain the UTEXO Mint sandbox
 * (`sandbox.gateway.mint.utexo.com`) mints to. Confirmed by UTEXO 2026-11-20:
 * the SDK network `utexo` is their private dev chain and must not be used.
 */
export const RGB_TESTNET_ENGINE_NETWORK = 'signet';

/**
 * The proxy the Mint sandbox delivers through (protocol 1.0). rgb-sdk-rn has
 * it as the signet default since beta.45; rgb-sdk-web (core beta.12) still
 * defaults to the generic iriswallet proxy, so it stays pinned here.
 */
export const RGB_TESTNET_PROXY = 'rpcs://sandbox.rgb-proxy.utexo.com/json-rpc';

/**
 * Esplora for engines that cannot speak Electrum (the web engine).
 * mempool.space rate-limits a syncing wallet (429s, timeouts); Blockstream's
 * does not and sends CORS headers.
 */
export const RGB_TESTNET_ESPLORA = 'https://blockstream.info/signet/api';

/**
 * USDT on Bitcoin is a BFA asset: validating a consignment means checking the
 * USDT0 deposit behind every mint on the Arbitrum bridge, so the engine needs
 * an Arbitrum RPC, keyed by EVM chain id.
 */
export const RGB_EVM_RPC_URLS: Readonly<Record<string, string>> = { '42161': 'https://arb1.arbitrum.io/rpc' };

/**
 * Cloud backup (VSS) server for the RGB testnet: UTEXO's dev server, the
 * default of rgb-sdk-rn since beta.45. UTEXO says not to keep the only copy
 * of a backup there, and there is no production server yet, so mainnet gets
 * no VSS at all.
 */
export const RGB_TESTNET_VSS_URL = 'https://dev.vss-server.mint.utexo.com/vss';
