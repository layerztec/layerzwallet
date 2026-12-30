import { useEffect, useState } from 'react';

import { RgbWallet } from '../class/wallets/rgb-wallet';
import { RgbFeeRates } from '../modules/rgb-screens';
import { IBackgroundCaller } from '../types/IBackgroundCaller';
import { isRgbNetwork, Networks } from '../types/networks';

/**
 * The fee rate of an RGB send: the rates its indexer estimates, and the one that will be paid. That is "medium" until
 * the user picks another, and the fixed rate of the network while no estimate has come.
 */
export function useRgbFeeRate(network: Networks, accountNumber: number, backgroundCaller: IBackgroundCaller) {
  const [rates, setRates] = useState<RgbFeeRates>();
  const [picked, setPicked] = useState<number>();
  // Read each time the screen opens, as the Bitcoin send does. Not through SWR: its cache is kept across starts.
  useEffect(() => {
    if (!isRgbNetwork(network)) return;
    let isCurrent = true;
    backgroundCaller
      .lazyInitWallet(network, accountNumber)
      .then((wallet) => (wallet instanceof RgbWallet ? wallet.feeRates() : undefined))
      .then((found) => isCurrent && setRates(found))
      .catch((e) => console.warn('RGB fee rates:', e));
    return () => {
      isCurrent = false;
    };
  }, [network, accountNumber, backgroundCaller]);
  return { rates, feeRate: picked ?? rates?.medium ?? RgbWallet.feeRateFor(network), setFeeRate: setPicked };
}
