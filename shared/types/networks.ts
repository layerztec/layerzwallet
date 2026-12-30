export const NETWORK_BITCOIN = 'bitcoin' as const;
export const NETWORK_SEPOLIA = 'sepolia' as const;
export const NETWORK_ROOTSTOCK = 'rootstock' as const;
export const NETWORK_ALPEN_TESTNET = 'alpen_testnet' as const;
export const NETWORK_CITREA = 'citrea' as const;
export const NETWORK_CITREA_TESTNET = 'citrea_testnet' as const;
export const NETWORK_ARK_MUTINYNET = 'ark_mutinynet' as const;
export const NETWORK_ARK = 'arkade' as const;
export const NETWORK_LIQUID = 'liquid' as const;
export const NETWORK_LIQUID_TESTNET = 'liquid_testnet' as const;
export const NETWORK_SPARK = 'spark' as const;
export const NETWORK_LIGHTNING = 'lightning' as const;
export const NETWORK_USDT = 'USDT' as const;
export const NETWORK_STACKS = 'stacks' as const;
export const NETWORK_RGB = 'rgb' as const;
export const NETWORK_RGB_TESTNET = 'rgb_testnet' as const;

const NetworksIterator = {
  BITCOIN: NETWORK_BITCOIN,
  SEPOLIA: NETWORK_SEPOLIA,
  ROOTSTOCK: NETWORK_ROOTSTOCK,
  ALPEN_TESTNET: NETWORK_ALPEN_TESTNET,
  CITREA: NETWORK_CITREA,
  CITREA_TESTNET: NETWORK_CITREA_TESTNET,
  ARK_MUTINYNET: NETWORK_ARK_MUTINYNET,
  ARK: NETWORK_ARK,
  LIQUID: NETWORK_LIQUID,
  LIQUID_TESTNET: NETWORK_LIQUID_TESTNET,
  SPARK: NETWORK_SPARK,
  LIGHTNING: NETWORK_LIGHTNING,
  USDT: NETWORK_USDT,
  STACKS: NETWORK_STACKS,
  RGB: NETWORK_RGB,
  RGB_TESTNET: NETWORK_RGB_TESTNET,
} as const;

export type Networks = (typeof NetworksIterator)[keyof typeof NetworksIterator];

export const getAvailableNetworks = (): Networks[] => {
  // `ext/utils/add-sepolia.sh` (CI e2e) takes this filter out by its exact text.
  return Object.values(NetworksIterator).filter((network) => network !== NETWORK_SEPOLIA);
};

export type RgbNetworks = typeof NETWORK_RGB | typeof NETWORK_RGB_TESTNET;

export const isRgbNetwork = (network: Networks | undefined): network is RgbNetworks => network === NETWORK_RGB || network === NETWORK_RGB_TESTNET;

/**
 * A network named by a link into the app. Every screen can be opened by a link, from a web page too, so the RGB test
 * network is taken from one only when the network switcher would offer it to this user: opening its wallet creates it
 * and uploads its backup to a server of UTEXO's.
 */
export function networkFromLink(named: string | undefined, showTestnets: boolean): Networks | undefined {
  if (!named) return undefined;
  if (named === NETWORK_RGB_TESTNET && !showTestnets) return undefined;
  return named as Networks;
}
