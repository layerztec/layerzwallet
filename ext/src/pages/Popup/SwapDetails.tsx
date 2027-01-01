import React, { useContext, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Copy, ExternalLink } from 'lucide-react';

import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useExchangeRate } from '@shared/hooks/useExchangeRate';
import { getDecimalsByNetwork, getTickerByNetwork } from '@shared/models/network-getters';
import { capitalizeFirstLetter, formatBalance, formatFiatBalance } from '@shared/modules/string-utils';
import { CommonSwap } from '@shared/types/common-swap';
import { NETWORK_ARK, NETWORK_ARK_MUTINYNET, NETWORK_SPARK } from '@shared/types/networks';

import { Screen } from '../../components/Screen';
import { Button, WideButton } from './DesignSystem';
import { SwapXArkClaimParams } from './SwapXArkClaim';

import './Swap.css';

export interface SwapDetailsParams {
  swap: CommonSwap;
}

const SwapDetails: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { network } = useContext(NetworkContext);
  const { swap } = location.state as SwapDetailsParams;

  const ticker = getTickerByNetwork(network);
  const decimals = getDecimalsByNetwork(network);
  const { exchangeRate } = useExchangeRate(network, 'USD');

  const [formattedDate, formattedDateWithTime] = useMemo(() => {
    if (!swap.timestamp) return ['—', '—'];
    const d = new Date(swap.timestamp);
    const dateStr = d.toLocaleDateString('en-US', {
      month: 'long',
      day: '2-digit',
      year: 'numeric',
    });
    const timeStr = d.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    return [dateStr, `${dateStr} - ${timeStr.toLowerCase()}`];
  }, [swap.timestamp]);

  const amountPrimary = useMemo(() => {
    return formatBalance(Math.abs(swap.amount).toString(), decimals);
  }, [swap.amount, decimals]);

  const amountUsd = useMemo(() => {
    if (!exchangeRate) return '';
    return `${formatFiatBalance(Math.abs(swap.amount).toString(), decimals, exchangeRate)} USD`;
  }, [swap.amount, decimals, exchangeRate]);

  const statusText = useMemo(() => {
    switch (swap.status) {
      case 'pending':
        return 'Pending...';
      case 'confirmed':
        return 'Confirmed';
      case 'failed':
        return 'Failed';
      case 'cancelled':
        return 'Cancelled';
      case 'claimable':
        return 'Claimable';
      default:
        return capitalizeFirstLetter(swap.status);
    }
  }, [swap.status]);

  const directionText = useMemo(() => {
    if (swap.direction === 'send') return 'Swap Out';
    if (swap.direction === 'receive') return 'Swap In';
    return 'Swap';
  }, [swap.direction]);

  const handleCopy = async (text?: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      console.error('Failed to copy to clipboard:', error);
    }
  };

  const handleOpenInExplorer = () => {
    if (swap.explorerUrl) {
      window.open(swap.explorerUrl, '_blank');
    }
  };

  const handleClaim = () => {
    if ((swap.network === NETWORK_SPARK || swap.network === NETWORK_ARK || swap.network === NETWORK_ARK_MUTINYNET) && swap.status === 'claimable') {
      const params: SwapXArkClaimParams = { swapJson: JSON.stringify(swap) };
      navigate('/swap-xark-claim', { state: params });
    }
  };

  const showClaimButton = (swap.network === NETWORK_SPARK || swap.network === NETWORK_ARK || swap.network === NETWORK_ARK_MUTINYNET) && swap.status === 'claimable';
  const showConfirmations = Boolean(swap.targetConfirmations);

  // The footer holds the one main action: the claim when there is one to make, the explorer otherwise.
  const footer = showClaimButton ? (
    <WideButton onClick={handleClaim}>Claim Swap</WideButton>
  ) : swap.explorerUrl ? (
    <WideButton onClick={handleOpenInExplorer}>
      <ExternalLink size={16} />
      Open in Explorer
    </WideButton>
  ) : undefined;

  return (
    <Screen title={directionText} footer={footer}>
      <div className="swap-hero">
        <div className="swap-amount">
          {amountPrimary} <span className="swap-amount-ticker">{ticker}</span>
        </div>
        {amountUsd && <div className="swap-fiat">{amountUsd}</div>}
        <div className="lz-muted swap-date">{formattedDateWithTime}</div>
        <div className={`swap-status swap-status--${swap.status}`}>{statusText}</div>
      </div>

      <div className="lz-card">
        <div className="swap-card-title">Swap Details</div>

        <div className="lz-row swap-id-row">
          <span className="lz-row-label">Swap ID</span>
          <span className="lz-row-value swap-id">
            <span className="lz-mono lz-scroll swap-id-text">{swap.id}</span>
            <button type="button" className="swap-copy" onClick={() => handleCopy(swap.id)} title="Copy ID" aria-label="Copy ID">
              <Copy size={14} />
            </button>
          </span>
        </div>

        <div className="lz-row">
          <span className="lz-row-label">Date</span>
          <span className="lz-row-value">{formattedDate}</span>
        </div>

        <div className="lz-row">
          <span className="lz-row-label">Type</span>
          <span className="lz-row-value">{directionText}</span>
        </div>

        <div className="lz-row">
          <span className="lz-row-label">Network</span>
          <span className="lz-row-value">{capitalizeFirstLetter(swap.network)}</span>
        </div>

        <div className="lz-row">
          <span className="lz-row-label">Status</span>
          <span className="lz-row-value">{capitalizeFirstLetter(swap.status)}</span>
        </div>

        {showConfirmations && (
          <div className="lz-row">
            <span className="lz-row-label">Confirmations</span>
            <span className="lz-row-value">
              {swap.confirmations} / {swap.targetConfirmations}
            </span>
          </div>
        )}
      </div>

      {showClaimButton && swap.explorerUrl && (
        <Button className="lz-btn--block" onClick={handleOpenInExplorer}>
          <ExternalLink size={16} />
          Open in Explorer
        </Button>
      )}
    </Screen>
  );
};

export default SwapDetails;
