import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import React, { useContext, useEffect, useImperativeHandle, useState, forwardRef } from 'react';
import { useNavigate } from 'react-router';

import { AccountNumberContext } from '@shared/hooks/AccountNumberContext';
import { NetworkContext } from '@shared/hooks/NetworkContext';
import { useRgbBackupStatus } from '@shared/hooks/useRgbBackupStatus';
import { useTokenBalance } from '@shared/hooks/useTokenBalance';
import { useTokenDiscovery } from '@shared/hooks/useTokenDiscovery';
import { isRgbNetwork, NETWORK_ARK, NETWORK_ARK_MUTINYNET, NETWORK_LIQUID, NETWORK_LIQUID_TESTNET, NETWORK_SPARK, NETWORK_STACKS } from '@shared/types/networks';
import { CachedTokenInfo } from '@shared/types/token-info';
import { getTokenIconColor } from '@shared/models/token-list';
import { formatBalance } from '@shared/modules/string-utils';

import { BackgroundCaller } from '../../../modules/background-caller';
import { LayerzStorage } from '../../../class/layerz-storage';
import { SectionContainer } from '../../../components/home/SectionContainer';
import '../../../components/home/HomeSections.css';

const TokenRow: React.FC<{ token: CachedTokenInfo; setShow: (show: boolean) => void }> = ({ token, setShow }) => {
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const navigate = useNavigate();

  const { balance } = useTokenBalance(network, accountNumber, token.id, BackgroundCaller);

  // Accepted but not confirmed yet (RGB): shown apart from what can be spent.
  const pendingBalance = token.pendingBalance && token.pendingBalance !== '0' ? formatBalance(token.pendingBalance, token.decimals, token.decimals) : undefined;

  useEffect(() => {
    if (!balance && !token.balance && !pendingBalance) return;
    setShow(true);
  }, [token, balance, pendingBalance, setShow]);

  if (!balance && !token.balance && !pendingBalance) return null;

  const formattedBalance = formatBalance(balance ?? token.balance ?? '0', token.decimals, token.decimals);

  // An RGB asset moves by payment request: the EVM token screen cannot send it, and the bitcoin address of the plain
  // receive screen cannot receive it.
  const rgbState = isRgbNetwork(network) ? { assetId: token.id } : undefined;

  const navigateToSendToken = () => {
    if (rgbState) return navigate('/send-rgb', { state: rgbState });
    if (network === NETWORK_LIQUID || network === NETWORK_LIQUID_TESTNET) return navigate(`/send-liquid?assetId=${token.id}`);
    if (network === NETWORK_STACKS || network === NETWORK_SPARK || network === NETWORK_ARK || network === NETWORK_ARK_MUTINYNET)
      return navigate('/send-token-stacks', { state: { tokenPublicKey: token.id } });
    navigate('/send-token-evm', { state: { contractAddress: token.id } });
  };

  // displaying token only if its balance is above the threshold. Threshold is arbitrary atm, probably
  // should be configurable per token
  if (+formattedBalance === 0 && !pendingBalance) return null;

  return (
    <div className="home-token-row" data-testid={`token-row-${token.id}`}>
      <div className="home-token-icon" style={{ backgroundColor: getTokenIconColor(token.name) }}>
        <span className="home-token-icon-fallback">{token.symbol?.charAt(0) || '?'}</span>
      </div>
      <div className="home-token-names">
        <span className="home-token-name">{token.name}</span>
        {token.symbol !== token.name ? <span className="home-token-symbol">{token.symbol}</span> : null}
      </div>
      <div className="home-token-amounts">
        <span className="home-token-balance">{balance ? formattedBalance : ''}</span>
        {pendingBalance ? <span className="home-token-pending">+{pendingBalance} pending</span> : null}
      </div>
      <div className="home-token-actions">
        <button type="button" className="home-token-action" onClick={navigateToSendToken} title="Send" aria-label={`Send ${token.name}`}>
          <ArrowUpRight size={16} />
        </button>
        <button
          type="button"
          className="home-token-action"
          onClick={() => navigate(rgbState ? '/receive-rgb-token' : '/receive', { state: rgbState })}
          title="Receive"
          aria-label={`Receive ${token.name}`}
        >
          <ArrowDownLeft size={16} />
        </button>
      </div>
    </div>
  );
};

const TokensView = forwardRef<{ refresh: () => void }>((props, ref) => {
  const { network } = useContext(NetworkContext);
  const { accountNumber } = useContext(AccountNumberContext);
  const { tokenList, error, mutate } = useTokenDiscovery(network, accountNumber, BackgroundCaller, LayerzStorage);
  const { openError: rgbWalletClosed } = useRgbBackupStatus(network, accountNumber, BackgroundCaller);
  const [show, setShow] = useState(false);

  useImperativeHandle(ref, () => ({
    refresh: () => {
      mutate();
    },
  }));

  // An RGB wallet that did not open: the notice on Home says why, and there
  // is nothing to list.
  if (rgbWalletClosed) return null;

  if (error) {
    return (
      <SectionContainer title="Tokens">
        <p className="home-section-error">Error: {error.message}</p>
      </SectionContainer>
    );
  }

  if (tokenList.length === 0) {
    return null;
  }

  return (
    <SectionContainer title="Tokens" className={!show ? 'home-section-hidden' : undefined}>
      <div className="home-tokens-list">
        {tokenList.map((token) => (
          <TokenRow key={token.id} token={token} setShow={setShow} />
        ))}
      </div>
    </SectionContainer>
  );
});

TokensView.displayName = 'TokensView';

export default TokensView;
