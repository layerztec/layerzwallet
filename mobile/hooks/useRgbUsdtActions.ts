import { useRouter } from 'expo-router';
import { useMemo } from 'react';

import { ReceiveRgbTokenProps } from '@/app/receive-rgb-token';
import { SendParams } from '@/app/send';
import { useSetting } from '@shared/hooks/useSettings';
import { getRgbUsdtForUsdtLayer } from '@shared/models/rgb-usdt';
import { getIsTestnet } from '@shared/models/network-getters';

/**
 * Send and receive entries for USDT on Bitcoin (an RGB asset) in the USDT
 * layer's menus. `undefined` while no such asset is available: mainnet is
 * not enabled yet, and the testnet one shows only with test networks on.
 */
export function useRgbUsdtActions() {
  const router = useRouter();
  const showTestnets = useSetting('showTestnets') === 'ON';

  return useMemo(() => {
    const asset = getRgbUsdtForUsdtLayer(showTestnets);
    if (!asset) return undefined;
    const suffix = getIsTestnet(asset.network) ? ' (Testnet)' : '';
    return {
      network: asset.network,
      sendText: `Send USDT via Bitcoin${suffix}`,
      receiveText: `Receive via Bitcoin${suffix}`,
      send: () => {
        const params: SendParams = { token: asset.assetId, network: asset.network };
        router.push({ pathname: '/send', params });
      },
      receive: () => {
        const params: ReceiveRgbTokenProps = { assetId: asset.assetId, network: asset.network };
        router.push({ pathname: '/receive-rgb-token', params });
      },
    };
  }, [router, showTestnets]);
}
