import { isRgbUsdt } from '@shared/models/rgb-usdt';
import { isRgbNetwork, Networks } from '@shared/types/networks';

export const TETHER_ICON = 'https://tether.to/images/tetherTokenWhite.svg';

// TODO: on the other networks too the lookup should be by token id, not by
// symbol (a scam token can call itself USDT).
const ICONS_BY_SYMBOL: Record<string, string> = {
  USDT: TETHER_ICON,
  'USD₮0': TETHER_ICON,
};

/** The icon the app ships for a token, if it has one. */
export function localTokenIcon(network: Networks, token: { id: string; symbol?: string; name?: string }): string | undefined {
  // On RGB anyone can issue an asset under any ticker and name: the icon
  // follows the pinned asset id and nothing else.
  if (isRgbNetwork(network)) return isRgbUsdt(network, token.id) ? TETHER_ICON : undefined;
  return ICONS_BY_SYMBOL[token.symbol?.toUpperCase() ?? ''] || ICONS_BY_SYMBOL[token.name?.toUpperCase() ?? ''];
}
