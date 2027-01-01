import React, { useContext, useImperativeHandle, forwardRef } from 'react';
import { useNavigate } from 'react-router';

import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useSwaps } from '@shared/hooks/useSwaps';
import { CommonSwap } from '@shared/types/common-swap';
import { NETWORK_ARK, NETWORK_ARK_MUTINYNET, NETWORK_SPARK } from '@shared/types/networks';
import { formatBalance } from '@shared/modules/string-utils';
import { getDecimalsByNetwork } from '@shared/models/network-getters';
import { capitalizeFirstLetter } from '@shared/modules/string-utils';

import { BackgroundCaller } from '../../../modules/background-caller';
import { SwapXArkClaimParams } from '../SwapXArkClaim';
import { SwapDetailsParams } from '../SwapDetails';
import { SectionContainer } from '../../../components/home/SectionContainer';
import '../../../components/home/HomeSections.css';

interface SwapItemProps {
  swap: CommonSwap;
}

const SwapItem: React.FC<SwapItemProps> = ({ swap }) => {
  const navigate = useNavigate();
  const amount = formatBalance(swap.amount.toString(), getDecimalsByNetwork(swap.network));

  const formatSwapDate = () => {
    if (!swap.timestamp) {
      return '';
    }
    const date = new Date(swap.timestamp);
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
    });
  };

  const getSwapIcon = () => {
    return swap.direction === 'send' ? '↗' : '↙';
  };

  const handleClaim = () => {
    if ((swap.network === NETWORK_SPARK || swap.network === NETWORK_ARK || swap.network === NETWORK_ARK_MUTINYNET) && swap.status === 'claimable') {
      const params: SwapXArkClaimParams = { swapJson: JSON.stringify(swap) };
      navigate('/swap-xark-claim', { state: params });
    }
  };

  const handleSwapPress = () => {
    // Navigate to SwapDetails to show full information
    const params: SwapDetailsParams = { swap };
    navigate('/swap-details', { state: params });
  };

  const isClaimable = (swap.network === NETWORK_SPARK || swap.network === NETWORK_ARK || swap.network === NETWORK_ARK_MUTINYNET) && swap.status === 'claimable';

  return (
    <div className="home-swap-row" role="button" tabIndex={0} onClick={handleSwapPress} onKeyDown={(e) => (e.key === 'Enter' && e.target === e.currentTarget ? handleSwapPress() : undefined)}>
      <span className="home-swap-icon" aria-hidden>
        {getSwapIcon()}
      </span>

      <span>
        <span className="home-swap-amount">{amount}</span>
        <span className="home-swap-meta">{formatSwapDate()}</span>
        {swap.targetConfirmations ? (
          <span className="home-swap-meta">
            {swap.confirmations} / {swap.targetConfirmations} confirmations
          </span>
        ) : null}
      </span>

      {isClaimable ? (
        <button
          type="button"
          className="lz-btn home-swap-claim"
          onClick={(e) => {
            e.stopPropagation();
            handleClaim();
          }}
        >
          Claim
        </button>
      ) : (
        <span className="home-swap-status">{capitalizeFirstLetter(swap.status)}</span>
      )}
    </div>
  );
};

const SwapListView = forwardRef<{ refresh: () => void }>((props, ref) => {
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const { swaps, mutate } = useSwaps(network, accountNumber, BackgroundCaller);

  useImperativeHandle(ref, () => ({
    refresh: () => {
      mutate();
    },
  }));

  if (!swaps || swaps.length === 0) {
    return null;
  }

  return (
    <SectionContainer title="Swaps">
      {swaps.map((swap) => (
        <SwapItem key={swap.id} swap={swap} />
      ))}
    </SectionContainer>
  );
});

SwapListView.displayName = 'SwapListView';

export default SwapListView;
