import { isRgbNetwork, NETWORK_ARK, NETWORK_ARK_MUTINYNET, NETWORK_LIQUID, NETWORK_LIQUID_TESTNET, NETWORK_SPARK, NETWORK_STACKS, Networks } from '@shared/types/networks';

type Route = { path: string; state?: Record<string, string> };

/** Where the Send and Receive buttons of a token row lead, for `navigate(path, { state })`. */
export function tokenRowRoutes(network: Networks, tokenId: string): { send: Route; receive: Route } {
  // An RGB asset moves by payment request: the EVM token screen cannot send
  // it, and the bitcoin address of the plain receive screen cannot receive it.
  if (isRgbNetwork(network)) {
    const state = { assetId: tokenId };
    return { send: { path: '/send-rgb', state }, receive: { path: '/receive-rgb-token', state } };
  }

  const receive: Route = { path: '/receive' };
  if (network === NETWORK_LIQUID || network === NETWORK_LIQUID_TESTNET) return { send: { path: `/send-liquid?assetId=${tokenId}` }, receive };
  if (network === NETWORK_STACKS || network === NETWORK_SPARK || network === NETWORK_ARK || network === NETWORK_ARK_MUTINYNET)
    return { send: { path: '/send-token-stacks', state: { tokenPublicKey: tokenId } }, receive };
  return { send: { path: '/send-token-evm', state: { contractAddress: tokenId } }, receive };
}
