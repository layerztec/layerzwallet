import { useRouter } from 'expo-router';
import { useMemo } from 'react';

import { ReceiveRgbTokenProps } from '@/app/receive-rgb-token';
import { SendParams } from '@/app/send';
import { RGB_USDT_MAINNET as asset } from '@shared/models/rgb-usdt';

/** Send and receive entries for USDT on Bitcoin (an RGB asset) in the USDT layer's menus. */
export function useRgbUsdtActions() {
  const router = useRouter();

  return useMemo(
    () => ({
      network: asset.network,
      sendText: 'Send USDT via Bitcoin',
      receiveText: 'Receive via Bitcoin',
      send: () => {
        const params: SendParams = { token: asset.assetId, network: asset.network };
        router.push({ pathname: '/send', params });
      },
      receive: () => {
        const params: ReceiveRgbTokenProps = { assetId: asset.assetId, network: asset.network };
        router.push({ pathname: '/receive-rgb-token', params });
      },
    }),
    [router]
  );
}
