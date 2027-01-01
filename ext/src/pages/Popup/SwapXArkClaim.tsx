import assert from 'assert';
import BigNumber from 'bignumber.js';
import { Check, Loader2 } from 'lucide-react';
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NETWORK_BITCOIN, NETWORK_SPARK } from '@shared/types/networks';
import { SparkWallet, StaticDepositQuoteOutput } from '@shared/class/wallets/spark-wallet';
import { getDecimalsByNetwork } from '@shared/models/network-getters';
import { formatBalance } from '@shared/modules/string-utils';
import { CommonSwap } from '@shared/types/common-swap';
import { ArkWallet } from '@shared/class/wallets/ark-wallet';

import { BackgroundCaller } from '../../modules/background-caller';
import { Screen } from '../../components/Screen';
import { Button, WideButton } from './DesignSystem';

import './Swap.css';

export type SwapXArkClaimParams = {
  swapJson: string;
};

// for BTC -> Spark swap we can get a quote.
// but for BTC -> Ark we can not, so we just show the confirmation.

const SwapXArkClaim: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const wallet = useRef<SparkWallet | ArkWallet>(null);
  const { accountNumber } = useContext(AccountNumberContext);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string>('');
  const [quote, setQuote] = useState<StaticDepositQuoteOutput | undefined>(undefined);
  const [isClaiming, setIsClaiming] = useState(false);
  const [isRefunding, setIsRefunding] = useState(false);
  const [claimSuccess, setClaimSuccess] = useState(false);
  const [refundSuccess, setRefundSuccess] = useState(false);

  const params = location.state as SwapXArkClaimParams;
  const swap = useMemo(() => JSON.parse(params.swapJson) as CommonSwap, [params.swapJson]);
  const decimals = getDecimalsByNetwork(NETWORK_SPARK);
  const disabled = isClaiming || isRefunding;

  useEffect(() => {
    const getQuote = async () => {
      try {
        const w = await BackgroundCaller.lazyInitWallet(swap.network as any, accountNumber);
        assert(w instanceof SparkWallet || w instanceof ArkWallet, 'Not a XArk wallet');
        wallet.current = w;
        if (w instanceof SparkWallet) {
          const quote = await w.getDepositQuote(swap.id);
          setQuote(quote);
        }
        // For Ark wallets, we don't get quotes, just proceed with the swap data
      } catch (error: any) {
        setError(error.message);
      } finally {
        setIsLoading(false);
      }
    };
    getQuote();
  }, [swap.id, swap.network, accountNumber]);

  const handleClaim = async () => {
    if (!wallet.current) return;
    setIsClaiming(true);
    try {
      if (wallet.current instanceof SparkWallet) {
        if (!quote) return;
        await wallet.current.claimDepositSpark(quote);
      } else if (wallet.current instanceof ArkWallet) {
        await wallet.current.claimDepositArk(swap.id);
      }
      setClaimSuccess(true);
    } catch (error: any) {
      setError(error.message);
    } finally {
      setIsClaiming(false);
    }
  };

  const handleRefund = async () => {
    if (!wallet.current) return;
    setIsRefunding(true);
    try {
      // For refund, we need to get the destination address from Bitcoin wallet
      const destinationAddress = await BackgroundCaller.getAddress(NETWORK_BITCOIN, accountNumber);
      assert(destinationAddress, 'No destination address for refund');
      if (wallet.current instanceof SparkWallet) {
        await wallet.current.refundDeposit(swap.id, destinationAddress);
      } else if (wallet.current instanceof ArkWallet) {
        throw new Error('Refund not supported for Arkade');
      }
      setRefundSuccess(true);
    } catch (error: any) {
      setError(error.message);
    } finally {
      setIsRefunding(false);
    }
  };

  const handleBack = () => {
    navigate('/');
  };

  const title = `${swap.network === NETWORK_SPARK ? 'Spark' : 'Arkade'} Swap Claim`;

  if (claimSuccess) {
    return (
      <Screen title={title} network={swap.network} showBackButton={false} bodyClassName="swap-body--done" footer={<WideButton onClick={handleBack}>Back to Wallet</WideButton>}>
        <div className="lz-result">
          <div className="lz-result-icon" aria-hidden="true">
            <Check size={28} />
          </div>
          <h2 className="lz-result-title">Swap Claimed Successfully!</h2>
          <div className="lz-text swap-success-note">
            {quote && wallet.current instanceof SparkWallet && (
              <div>
                <strong>{formatBalance(quote.creditAmountSats.toString(), decimals)} BTC</strong> has been added to your {swap.network === NETWORK_SPARK ? 'Spark' : 'Arkade'} balance
              </div>
            )}
            {wallet.current instanceof ArkWallet && (
              <div>
                <strong>{formatBalance(swap.amount.toString(), getDecimalsByNetwork(swap.network))} BTC</strong> has been added to your Arkade balance
              </div>
            )}
          </div>
        </div>
      </Screen>
    );
  }

  if (refundSuccess) {
    return (
      <Screen title={title} network={swap.network} showBackButton={false} bodyClassName="swap-body--done" footer={<WideButton onClick={handleBack}>Back to Wallet</WideButton>}>
        <div className="lz-result">
          <div className="lz-result-icon" aria-hidden="true">
            <Check size={28} />
          </div>
          <h2 className="lz-result-title">Swap Refunded Successfully!</h2>
          <div className="lz-text swap-success-note">Your Bitcoin has been sent back to your wallet</div>
        </div>
      </Screen>
    );
  }

  const claimDisabled = disabled || (wallet.current instanceof SparkWallet && !quote);

  return (
    <Screen
      title={title}
      network={swap.network}
      footer={
        !isLoading ? (
          <div className="lz-btn-pair swap-actions">
            <WideButton onClick={handleClaim} disabled={claimDisabled}>
              {isClaiming && <Loader2 className="animate-spin" size={16} />}
              {isClaiming ? 'Claiming...' : 'Claim Swap'}
            </WideButton>

            <Button className="lz-btn--danger" onClick={handleRefund} disabled={disabled}>
              {isRefunding && <Loader2 className="animate-spin" size={16} />}
              {isRefunding ? 'Refunding...' : 'Refund Swap'}
            </Button>
          </div>
        ) : undefined
      }
    >
      {isLoading && (
        <div className="lz-loading">
          <Loader2 className="animate-spin" size={24} />
          <span>Loading swap details...</span>
        </div>
      )}

      {error && <div className="lz-alert">{error}</div>}

      {!isLoading && (
        <>
          <div className="lz-card">
            <h3 className="swap-card-title">Swap Details</h3>

            <div className="lz-row">
              <span className="lz-row-label">Amount In:</span>
              <span className="lz-row-value">{formatBalance(swap.amount.toString(), getDecimalsByNetwork(swap.network))} BTC</span>
            </div>

            {/* Calculate and show network fee for Spark only */}
            {quote && wallet.current instanceof SparkWallet && (
              <>
                <div className="lz-row">
                  <span className="lz-row-label">Network Fee:</span>
                  <span className="lz-row-value">
                    {(() => {
                      const amountInBN = new BigNumber(swap.amount.toString());
                      const creditAmountBN = new BigNumber(quote.creditAmountSats.toString());
                      const networkFee = amountInBN.minus(creditAmountBN);
                      return formatBalance(networkFee.toString(), decimals);
                    })()}{' '}
                    BTC
                  </span>
                </div>

                <div className="lz-row">
                  <span className="lz-row-label">You will receive:</span>
                  <span className="lz-row-value lz-success">{formatBalance(quote.creditAmountSats.toString(), decimals)} BTC</span>
                </div>
              </>
            )}

            {/* For Ark, just show the amount */}
            {wallet.current instanceof ArkWallet && (
              <div className="lz-row">
                <span className="lz-row-label">You will receive:</span>
                <span className="lz-row-value lz-success">{formatBalance(swap.amount.toString(), getDecimalsByNetwork(swap.network))} BTC</span>
              </div>
            )}

            <div className="lz-row">
              <span className="lz-row-label">Destination:</span>
              <span className="lz-row-value">{swap.network === NETWORK_SPARK ? 'Spark' : 'Arkade'} Balance</span>
            </div>
          </div>

          <p className="lz-muted swap-info">
            You can claim this swap to receive Bitcoin on your {swap.network === NETWORK_SPARK ? 'Spark' : 'Arkade'} balance, or refund it to get your sats back to your Bitcoin wallet.
          </p>
        </>
      )}
    </Screen>
  );
};

export default SwapXArkClaim;
